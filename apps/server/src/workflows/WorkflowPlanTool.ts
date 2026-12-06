import type { ThinkingLevel } from "@cairn/protocol/Models";
import { WorkflowLaunch } from "@cairn/protocol/Policy";
import type { Context as ChordContext } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import type {
  ToolExecutionApi,
  ToolExecutionResult,
} from "@earendil-works/pi-durable";
import { defineTool, LiveDoc } from "@earendil-works/pi-durable";
import { Effect, Option, Result, Schema } from "effect";
import { Type } from "typebox";

import {
  copyRecord,
  UNDECIDED,
  approvalIdOf,
  approvalLedger,
} from "../approvals/ApprovalLedger.ts";
import { Approvals } from "../brain/CairnDocs.ts";
import type { ApprovalRecord } from "../brain/CairnDocs.ts";
import type { DurableRunner } from "../brain/Durable.ts";
import { emit } from "../brain/Events.ts";
import { cutSummary, readPermissions } from "../brain/Permissions.ts";
import { plainCopy } from "../brain/SubagentDocs.ts";
import type {
  WorkflowItemState,
  WorkflowsState,
} from "../brain/WorkflowsDoc.ts";
import { WorkflowsDoc } from "../brain/WorkflowsDoc.ts";
import { budgetAsked, MAX_TOKENS, MAX_USD } from "../usage/DefaultBudget.ts";
import type { DefaultBudgetAccess } from "../usage/DefaultBudget.ts";
import {
  BUILT_IN_RECIPES,
  recipeReferenceOf,
} from "./recipes/BuiltInRecipes.ts";
import { PROJECT_RECIPES_DIR } from "./recipes/Recipes.ts";
import {
  LaunchRunsDoc,
  proposedRecord,
  resultRefOf,
  workflowIdOf,
  WorkflowSourcesDoc,
} from "./WorkflowDocs.ts";
import {
  applyLaunchAnswer,
  LAUNCH_TOOL,
  LAUNCH_TTL_MILLIS,
  SAMPLE_SIZE,
} from "./WorkflowLaunch.ts";
import { refused } from "./WorkflowNodes.ts";
import { estimateRun, historyTokens, toLaunch } from "./WorkflowPlan.ts";
import type {
  DryRun,
  NodeHistory,
  PlanInput,
  ThreadModel,
} from "./WorkflowPlan.ts";

export interface PlanAccess {
  readonly dryRun: (
    source: string,
    input: PlanInput
  ) => Promise<Result.Result<DryRun, string>>;
  readonly projectRecipe: (
    root: string,
    name: string
  ) => Promise<Option.Option<string>>;
  readonly defaults: DefaultBudgetAccess;
}

export const NO_PROJECT_RECIPES: PlanAccess["projectRecipe"] = async () =>
  await Promise.resolve(Option.none());

export const UNKNOWN_RECIPE_REFUSAL = (
  name: string,
  root: Option.Option<string>
): string =>
  `No built-in recipe and no project recipe ${Option.match(root, {
    onNone: () => "(this thread has no folder)",
    onSome: (dir) => `under ${dir}/${PROJECT_RECIPES_DIR}`,
  })} is named \`${name}\`. Built-ins: ${[...BUILT_IN_RECIPES.keys()].map((known) => `\`${known}\``).join(", ")}; workflow.list gives the project's. Otherwise write the whole script.`;

export const PLAN_DESCRIPTION = [
  "Propose a workflow script for the user's Go before running it. A workflow fans work out to subagent nodes from code: the script starts with `export const meta = { name, description, phases: [{ title }] };` and then calls agent(prompt, { model, schema, label, phase, readonly }), verify(result, { claim, model }), parallel([...thunks]), pipeline(items, ...stages), phase(title), log(text), approve({ summary }) and reads args and budget.",
  'A node runs on this thread\'s model and thinking level unless it names another as model: "provider/modelId[:level]" (the models tool lists what is ready); name one only when the user asks for it. There are no roles.',
  "agent() and verify() resolve with the node's value, or null when the node was refused, stopped or failed, so handle null. A node without a schema answers text; in the dry run every node answers at once with a placeholder shaped by its schema.",
  "A saved recipe runs by name: propose `export const meta = { name: \"council\" };` with its args and, on Go, run that same line with codemode. That works for the built-in council and for a project recipe (workflow.list names them, from the project's .cairn/workflows). The council takes { question, scope, nonGoals, evidence, advisors?: [two to four models, each provider/modelId[:level] or null for this thread's; leave it out for two advisors on this thread's model], judge?: a model, maxPasses? }. agent()'s resume option continues a settled node of the same run in a fork of its conversation; a resumed node runs on this thread's model unless it names one.",
  "This tool dry-runs the script with stub nodes, shows the user its call sites, node count, estimate and budget, and waits for the answer. On Go, call codemode with exactly the same script, unchanged: any change needs a new proposal. Run on 1 first runs it with pipeline() taking only its first item; propose it again to run on all. A node the plan did not show (another model, a writer where it showed a reader, more nodes than it counted) asks the user before it starts.",
].join(" ");

const decodeLaunch = Schema.decodeUnknownOption(WorkflowLaunch);

const encodeLaunch = Schema.encodeSync(WorkflowLaunch);

const historyOf = (
  ledger: Readonly<WorkflowsState> | undefined
): ReadonlyArray<NodeHistory> =>
  Object.values(ledger?.items ?? {})
    .flatMap((row) => Object.values(row.nodes))
    .toSorted((a, b) => (a.endedAt ?? 0) - (b.endedAt ?? 0))
    .flatMap((node): Array<NodeHistory> =>
      node.state !== "settled" ||
      node.receipt === null ||
      node.provider === null ||
      node.modelId === null
        ? []
        : [
            {
              model: { provider: node.provider, modelId: node.modelId },
              totalTokens: historyTokens(node.receipt),
              listMicros: Option.fromNullOr(node.receipt.listMicros),
            },
          ]
    );

export const threadModelOf = (agent: {
  readonly model?: { readonly provider: string; readonly modelId: string };
  readonly thinkingLevel?: ThinkingLevel;
}): Option.Option<ThreadModel> =>
  Option.map(Option.fromUndefinedOr(agent.model), (model) => ({
    model: { provider: model.provider, modelId: model.modelId },
    thinkingLevel: Option.fromUndefinedOr(agent.thinkingLevel),
  }));

const launchRecord = (
  api: ToolExecutionApi,
  launch: WorkflowLaunch
): ApprovalRecord => {
  const askedAt = api.now();
  const { count, unbounded } = launch.nodes;

  return {
    id: approvalIdOf(api.taskId),
    toolTaskId: api.taskId,
    tool: LAUNCH_TOOL,
    kind: "brief",
    summary: cutSummary(
      `Run workflow ${launch.name}: ${unbounded ? "at least " : ""}${String(count)} node${count === 1 ? "" : "s"}`
    ),
    status: "pending",
    askedAt,
    expiresAt: askedAt + LAUNCH_TTL_MILLIS,
    answeredAt: null,
    run: null,
    executorRequestId: null,
    ...UNDECIDED,
    payload: plainCopy(encodeLaunch(launch)),
  };
};

const copyRow = (row: Readonly<WorkflowItemState>): WorkflowItemState => ({
  ...row,
  budget: {
    ...row.budget,
    planGuard:
      row.budget.planGuard === null ? null : { ...row.budget.planGuard },
  },
});

const answerText = (
  row: Readonly<WorkflowItemState>,
  record: Readonly<ApprovalRecord>
): string => {
  const reason = record.reason === null ? "" : `: ${record.reason}`;

  if (row.state === "approved" || record.status === "accepted") {
    const sample =
      row.sample === null
        ? ""
        : ` to run on ${String(SAMPLE_SIZE)} item first (pipeline() takes only its first item; propose it again afterwards to run on all, with nothing carried over)`;

    return `Go: workflow ${row.id} (${row.name}) is approved${sample}. Now call codemode with exactly the same script, unchanged. A node the plan did not show will ask the user before it starts.`;
  }

  if (record.status === "expired") {
    return `The launch of workflow ${row.name} expired without an answer. Nothing ran; do not run the script.`;
  }

  if (record.status === "revised") {
    return `The user sent workflow ${row.name} back${reason}. Nothing ran; do not run this script. Propose a revised one with workflow_plan that does what the notes ask.`;
  }

  if (record.status === "cancelled") {
    return `The launch of workflow ${row.name} was cancelled. Nothing ran; do not run the script.`;
  }

  return `The user declined workflow ${row.name}${reason}. Nothing ran; do not run the script.`;
};

const settle = async (api: ToolExecutionApi, context: ChordContext) =>
  await api.commit(async (tx) => {
    const rows = await tx.doc(WorkflowsDoc, api.conversationId);
    const approvals = await tx.doc(Approvals, api.conversationId);
    const row = rows.items[workflowIdOf(api.taskId)];
    const record = approvals.items[approvalIdOf(api.taskId)];

    if (row !== undefined && record !== undefined) {
      applyLaunchAnswer(row, record);
    }

    return row === undefined || record === undefined
      ? Option.none()
      : Option.some({ row: copyRow(row), record: copyRecord(record) });
  }, context);

const bindToLiveRun = async (
  api: ToolExecutionApi,
  workflowId: string,
  context: ChordContext
): Promise<void> => {
  const bound = await api.snapshot(LaunchRunsDoc, api.conversationId, context);
  const live = await api.snapshot(LiveDoc, api.conversationId, context);
  const first = live?.run?.first;

  if (bound?.items[workflowId] !== undefined || first === undefined) {
    return;
  }

  await api.commit(async (tx) => {
    const runs = await tx.doc(LaunchRunsDoc, api.conversationId);

    runs.items[workflowId] ??= { run: first };
  }, context);
};

export const planTool = (plan: PlanAccess, runner: DurableRunner) => {
  const propose = async (
    api: ToolExecutionApi,
    args: {
      readonly script: string;
      readonly args?: JsonValue;
      readonly max_tokens?: number;
      readonly max_usd?: number;
      readonly max_nodes?: number;
    },
    context: ChordContext
  ): Promise<Option.Option<string>> => {
    const workflowId = workflowIdOf(api.taskId);

    const ledger = await api.snapshot(
      WorkflowsDoc,
      api.conversationId,
      context
    );

    if (ledger?.items[workflowId] !== undefined) {
      await bindToLiveRun(api, workflowId, context);

      return Option.none();
    }

    const launchArgs: Schema.Json = args.args ?? {};

    const fallback = await plan.defaults.read();

    if (Result.isFailure(fallback)) {
      return Option.some(fallback.failure);
    }

    const asked = budgetAsked(fallback.success, {
      maxTokens: Option.fromUndefinedOr(args.max_tokens),
      maxUsd: Option.fromUndefinedOr(args.max_usd),
    });

    if (Result.isFailure(asked)) {
      return Option.some(asked.failure);
    }

    const budget = asked.success;

    const named = Option.filter(
      recipeReferenceOf(args.script),
      (name) => !BUILT_IN_RECIPES.has(name)
    );

    let { script } = args;
    const agent = await api.agent(context);

    if (Option.isSome(named)) {
      const root = Option.fromUndefinedOr(agent.cwd);

      const found = Option.isSome(root)
        ? await plan.projectRecipe(root.value, named.value)
        : Option.none<string>();

      if (Option.isNone(found)) {
        return Option.some(UNKNOWN_RECIPE_REFUSAL(named.value, root));
      }

      script = found.value;
    }

    const run = await plan.dryRun(script, {
      args: launchArgs,
      budget,
      sample: Option.none(),
      threadModel: threadModelOf(agent),
    });

    if (Result.isFailure(run)) {
      return Option.some(run.failure);
    }

    const history = historyOf(ledger);
    const { mode } = await readPermissions(api, context);

    const live = await api.snapshot(LiveDoc, api.conversationId, context);
    const proposingRun = live?.run?.first;

    if (proposingRun === undefined) {
      return Option.some(
        "workflow_plan runs only inside a run of this thread, and none is live. Nothing was proposed."
      );
    }

    const launch = toLaunch(run.success, {
      workflowId,
      scriptRef: resultRefOf(api.taskId),
      args: launchArgs,
      budget,
      estimate: Option.some(estimateRun(run.success, history)),
      maxNodes: Option.fromUndefinedOr(args.max_nodes),
      modes: [mode],
      writes: [],
    });

    await api.commit(async (tx) => {
      const rows = await tx.doc(WorkflowsDoc, api.conversationId);
      const approvals = await tx.doc(Approvals, api.conversationId);
      const runs = await tx.doc(LaunchRunsDoc, api.conversationId);
      const record = launchRecord(api, launch);

      if (rows.items[workflowId] !== undefined) {
        return;
      }

      rows.items[workflowId] = proposedRecord({
        launch,
        approvalId: record.id,
        sample: Option.none(),
      });
      runs.items[workflowId] = { run: proposingRun };
      approvals.items[record.id] = record;

      if (Option.isSome(named)) {
        const sources = await tx.doc(WorkflowSourcesDoc, api.conversationId);

        sources.items[workflowId] = { name: named.value, source: script };
      }

      await emit(tx, {
        name: "workflow.proposed",
        data: {
          workflowId,
          approvalId: record.id,
          scriptHash: launch.scriptHash,
        },
        at: record.askedAt,
        context: Option.none(),
      });
    }, context);

    return Option.none();
  };

  return defineTool({
    name: LAUNCH_TOOL,
    description: PLAN_DESCRIPTION,
    parameters: Type.Object({
      script: Type.String({
        description:
          "The whole workflow script, starting with `export const meta = {...}`.",
      }),
      args: Type.Optional(
        Type.Unsafe<JsonValue>({
          description:
            "Launch arguments the script reads as `args`: plain JSON, small (paths and ids, not file contents).",
        })
      ),
      max_tokens: Type.Optional(
        Type.Integer({
          minimum: 1,
          maximum: MAX_TOKENS,
          description:
            "A token budget for the whole workflow; leave it out for the user's default.",
        })
      ),
      max_usd: Type.Optional(
        Type.Number({
          minimum: 1e-6,
          maximum: MAX_USD,
          description:
            "A list-price dollar budget for the whole workflow; leave it out for the user's default.",
        })
      ),
      max_nodes: Type.Optional(
        Type.Integer({
          minimum: 1,
          maximum: 1000,
          description:
            "How many nodes Go covers; by default the dry run's count. Nodes past it ask the user.",
        })
      ),
    }),
    structuredOutputSchema: Type.Unsafe<{ [key: string]: JsonValue }>({
      type: "object",
    }),
    callers: ["model"],
    replay: "safe",
    execute: async (args, api, context): Promise<ToolExecutionResult> => {
      const problem = await propose(api, args, context);

      if (Option.isSome(problem)) {
        return refused(problem.value);
      }

      const settlement = await runner.promise(
        approvalLedger(api).awaitSettlement.pipe(Effect.result),
        { signal: context.abortSignal }
      );

      if (Result.isFailure(settlement)) {
        return refused(`workflow_plan: ${settlement.failure.message}`);
      }

      const settled = await settle(api, context);

      if (Option.isNone(settled)) {
        return refused(
          "workflow_plan: the proposal's row or record is missing. Propose it again."
        );
      }

      const { row, record } = settled.value;
      const approved = row.state === "approved";

      const maxNodes = Option.map(
        Option.flatMap(Option.fromNullOr(record.payload), decodeLaunch),
        (found) => found.envelope.maxNodes
      );

      return {
        output: [{ type: "text", text: answerText(row, record) }],
        structuredOutput: {
          approved,
          workflowId: row.id,
          sample: row.sample,
          budget: { ...row.budget },
          maxNodes: Option.getOrNull(maxNodes),
        },
      };
    },
  });
};
