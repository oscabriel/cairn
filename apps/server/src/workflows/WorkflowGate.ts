import type { Context as ChordContext } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import type {
  HookApi,
  HookRegistration,
  LiveState,
  ToolHookCall,
} from "@earendil-works/pi-durable";
import { hook, LiveDoc, ToolTask } from "@earendil-works/pi-durable";
import { CODEMODE_TOOL_NAME } from "@earendil-works/pi-durable/codemode";
import { Effect, Exit, Option, Predicate, Result } from "effect";

import type { DurableRunner } from "../brain/Durable.ts";
import type {
  WorkflowItemState,
  WorkflowsState,
} from "../brain/WorkflowsDoc.ts";
import { WorkflowsDoc } from "../brain/WorkflowsDoc.ts";
import { NODE_TOOLS, rewriteScript } from "./Prelude.ts";
import {
  BUILT_IN_RECIPES,
  recipeReferenceOf,
} from "./recipes/BuiltInRecipes.ts";
import {
  isLaunchOfRun,
  LaunchRunsDoc,
  WorkflowSourcesDoc,
} from "./WorkflowDocs.ts";
import type { LaunchRunsState, WorkflowSourcesState } from "./WorkflowDocs.ts";
import {
  isWorkflowSource,
  parseWorkflowScript,
  resolveRecipe,
} from "./WorkflowScript.ts";
import type { WorkflowScript } from "./WorkflowScript.ts";

export const GATE_MEMO = "cairn.workflow-gate";

export interface GateMark {
  [key: string]: JsonValue;
  workflowId: string;
  scriptHash: string;
}

export const NODE_TOOL_REFUSAL = (name: string) =>
  `${name} runs only inside an approved workflow script, called by the prelude. Write the workflow as a codemode script and launch it after its plan is approved.`;

export const UNAPPROVED_REFUSAL = (name: string) =>
  `Workflow ${name} has no approved launch for this exact script in this run. Propose it with workflow_plan and wait for Go, then run the same script with codemode; a script changed after Go, or a launch approved in an earlier run, needs a new launch.`;

const isNodeTool = (name: string): boolean =>
  NODE_TOOLS.some((tool) => tool === name);

export interface GateView {
  readonly ledger: Readonly<WorkflowsState> | undefined;
  readonly runs: Readonly<LaunchRunsState> | undefined;
  readonly run: Option.Option<number>;
  readonly earlier: ReadonlySet<number>;
}

const launchable = (view: GateView): ReadonlyArray<WorkflowItemState> =>
  Object.values(view.ledger?.items ?? {}).filter(
    (row) =>
      isLaunchOfRun(view.runs, row.id, view.run) &&
      (row.state === "approved" ||
        (row.codemodeTaskId !== null && view.earlier.has(row.codemodeTaskId)))
  );

const nthApproved = <A extends { readonly row: WorkflowItemState }>(
  rows: ReadonlyArray<A>,
  nth: number
): Option.Option<A> =>
  Option.filter(
    Option.fromUndefinedOr(rows[nth]),
    (each) => each.row.state === "approved"
  );

export const approvedRowFor = (
  view: GateView,
  hash: string,
  nth: number
): Option.Option<WorkflowItemState> =>
  Option.map(
    nthApproved(
      launchable(view)
        .filter((row) => row.scriptHash === hash)
        .map((row) => ({ row })),
      nth
    ),
    (each) => each.row
  );

export const bakedSource = (
  script: WorkflowScript,
  row: Readonly<WorkflowItemState>
): string =>
  rewriteScript(script, {
    workflowId: row.id,
    sample: Option.fromNullOr(row.sample),
    budgetTokens: Option.fromNullOr(row.budget.maxTokens),
    args: row.args,
  });

export const projectLaunchFor = (
  view: GateView,
  sources: Readonly<WorkflowSourcesState> | undefined,
  name: string,
  nth: number
): Option.Option<{
  readonly row: WorkflowItemState;
  readonly source: string;
}> =>
  nthApproved(
    launchable(view).flatMap((row) => {
      const kept = sources?.items[row.id];

      return kept?.name === name ? [{ row, source: kept.source }] : [];
    }),
    nth
  );

const scriptOf = (
  runner: DurableRunner,
  code: string
): Result.Result<WorkflowScript, string> => {
  const parsed = runner.syncExit(
    Effect.flatMap(resolveRecipe(code), parseWorkflowScript)
  );

  if (Exit.isFailure(parsed)) {
    return Result.fail(
      Option.match(Exit.findErrorOption(parsed), {
        onNone: () => "Workflow script cannot be read.",
        onSome: (refusal) => refusal.message,
      })
    );
  }

  return Result.succeed(parsed.value);
};

const ROUND_SLACK = 32;

const launchKeyOf = (
  runner: DurableRunner,
  code: string
): Option.Option<string> => {
  if (!isWorkflowSource(code)) {
    return Option.none();
  }

  const named = Option.filter(
    recipeReferenceOf(code),
    (name) => !BUILT_IN_RECIPES.has(name)
  );

  if (Option.isSome(named)) {
    return Option.some(`recipe:${named.value}`);
  }

  return Option.map(
    Result.getSuccess(scriptOf(runner, code)),
    (script) => `script:${script.hash}`
  );
};

const roundOf = async (
  runner: DurableRunner,
  call: ToolHookCall,
  code: string,
  live: Readonly<LiveState> | undefined,
  api: HookApi,
  context: ChordContext
): Promise<{ readonly nth: number; readonly earlier: ReadonlySet<number> }> => {
  const slots = live?.tools ?? [];
  const at = slots.findIndex((slot) => slot.callId === call.id);

  const before = slots
    .slice(0, Math.max(at, 0))
    .filter((slot) => slot.name === CODEMODE_TOOL_NAME);

  if (before.length === 0) {
    return { nth: 0, earlier: new Set() };
  }

  const page = await api.entries(
    { order: "descending" },
    slots.length + ROUND_SLACK,
    undefined,
    context
  );

  const sources = new Map<string, string>();

  for (const entry of page.items) {
    const message = entry.model?.[0];

    if (
      message?.role === "assistant" &&
      message.content.some(
        (part) => part.type === "toolCall" && part.id === call.id
      )
    ) {
      for (const part of message.content) {
        const source: unknown =
          part.type === "toolCall" ? part.arguments.code : undefined;

        if (part.type === "toolCall" && Predicate.isString(source)) {
          sources.set(part.id, source);
        }
      }

      break;
    }
  }

  const own = launchKeyOf(runner, code);

  return {
    nth: before.filter((slot) => {
      const source = sources.get(slot.callId);

      return (
        source !== undefined &&
        Option.exists(own, (key) =>
          Option.contains(launchKeyOf(runner, source), key)
        )
      );
    }).length,
    earlier: new Set(
      before.flatMap((slot) =>
        slot.taskId === undefined ? [] : [Number(slot.taskId)]
      )
    ),
  };
};

const run = async (
  script: WorkflowScript,
  row: Readonly<WorkflowItemState>,
  call: ToolHookCall,
  api: HookApi,
  context: ChordContext
): Promise<
  | { readonly block: string }
  | { readonly arguments: { [key: string]: JsonValue } }
> => {
  const mark = await api.memo<GateMark>(
    GATE_MEMO,
    { workflowId: row.id, scriptHash: script.hash },
    context
  );

  if (mark.workflowId !== row.id) {
    return {
      block: `This codemode call is already bound to workflow ${mark.workflowId}; run workflow ${row.id} as its own call.`,
    };
  }

  return {
    arguments: { ...call.arguments, code: bakedSource(script, row) },
  };
};

const decide = async (
  runner: DurableRunner,
  call: ToolHookCall,
  api: HookApi,
  context: ChordContext
): Promise<
  | undefined
  | { readonly block: string }
  | { readonly arguments: { [key: string]: JsonValue } }
> => {
  if (isNodeTool(call.name)) {
    return call.parent === undefined
      ? { block: NODE_TOOL_REFUSAL(call.name) }
      : undefined;
  }

  if (call.name !== CODEMODE_TOOL_NAME || call.parent !== undefined) {
    return undefined;
  }

  const { code } = call.arguments;

  if (!Predicate.isString(code) || !isWorkflowSource(code)) {
    return undefined;
  }

  const decided = (
    outcome: "admitted" | "refused",
    workflowId: string | null,
    why: string | null
  ) => {
    runner.line(`workflow launch ${outcome}`, {
      event: "workflow_launch_gated",
      conversationId: api.conversationId,
      callId: call.id,
      outcome,
      workflowId,
      why,
    });
  };

  const refuse = (why: string, text: string) => {
    decided("refused", null, why);

    return { block: text };
  };

  const admit = async (
    script: WorkflowScript,
    row: Readonly<WorkflowItemState>
  ) => {
    const ran = await run(script, row, call, api, context);

    const bound = Predicate.hasProperty(ran, "block");

    decided(
      bound ? "refused" : "admitted",
      row.id,
      bound ? "task-bound-to-another-workflow" : null
    );

    return ran;
  };

  const live = await api.snapshot(LiveDoc, api.conversationId, context);
  const round = await roundOf(runner, call, code, live, api, context);

  const view: GateView = {
    ledger: await api.snapshot(WorkflowsDoc, api.conversationId, context),
    runs: await api.snapshot(LaunchRunsDoc, api.conversationId, context),
    run: Option.fromUndefinedOr(live?.run?.first),
    earlier: round.earlier,
  };

  const named = Option.filter(
    recipeReferenceOf(code),
    (name) => !BUILT_IN_RECIPES.has(name)
  );

  if (Option.isSome(named)) {
    const sources = await api.snapshot(
      WorkflowSourcesDoc,
      api.conversationId,
      context
    );

    const launch = projectLaunchFor(view, sources, named.value, round.nth);

    if (Option.isNone(launch)) {
      return refuse("unapproved", UNAPPROVED_REFUSAL(named.value));
    }

    const kept = scriptOf(runner, launch.value.source);

    return Result.isFailure(kept)
      ? refuse("unreadable", kept.failure)
      : await admit(kept.success, launch.value.row);
  }

  const read = scriptOf(runner, code);

  if (Result.isFailure(read)) {
    return refuse("unreadable", read.failure);
  }

  const row = approvedRowFor(view, read.success.hash, round.nth);

  if (Option.isNone(row)) {
    return refuse("unapproved", UNAPPROVED_REFUSAL(read.success.meta.name));
  }

  return await admit(read.success, row.value);
};

export const workflowGate = (runner: DurableRunner): HookRegistration =>
  hook(ToolTask, {
    beforeTool: async (call, api, context) =>
      await decide(runner, call, api, context),
  });
