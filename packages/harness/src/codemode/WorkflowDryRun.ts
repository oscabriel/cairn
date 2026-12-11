import {
  DisplayText,
  ModelSpec,
  NonNegativeInt,
  PositiveInt,
  Title,
  WorkflowEstimate,
} from "@cairn/domain/Types";
import { CodemodeSandbox } from "@earendil-works/pi-codemode";
import type { CodemodeResult, CodemodeTool } from "@earendil-works/pi-codemode";
import { Effect, Option, Schema } from "effect";

import {
  NODE_AGENT,
  NODE_APPROVE,
  NODE_BUDGET,
  NODE_LOG,
  NODE_PHASE,
  NODE_VERIFY,
  rewriteScript,
  sourcePositionOf,
  TOO_MANY_ITEMS,
  WORKFLOW_BEGIN,
} from "./Prelude.ts";
import type { SourcePosition, WorkflowSource } from "./Prelude.ts";

export const DRY_RUN_WORKFLOW_ID = "dry-run";

export const DRY_RUN_ANSWER = "(dry run: no answer)";

export const SANDBOX_WRAPPER_COLUMNS = "(async () => {".length;

export const NODE_TOKENS_ASSUMED = { low: 100_000, high: 1_000_000 } as const;

const LABEL_MAX = 80;

export interface DryRunLimits {
  readonly nodeCap: number;
  readonly callCap: number;
  readonly timeoutMs: number;
  readonly memoryLimitBytes: number;
}

export const dryRunLimits = (memoryLimitBytes: number): DryRunLimits => ({
  nodeCap: 1000,
  callCap: 20_000,
  timeoutMs: 10_000,
  memoryLimitBytes,
});

export const DryRunSite = Schema.Struct({
  line: PositiveInt,
  column: PositiveInt,
  model: Schema.Option(ModelSpec),
  label: DisplayText,
  phase: Schema.Option(Title),
  runs: PositiveInt,
  bounded: Schema.Boolean,
});

export type DryRunSite = typeof DryRunSite.Type;

export const DryRunPlan = Schema.Struct({
  sites: Schema.Array(DryRunSite),
  nodeCount: NonNegativeInt,
  unbounded: Schema.Boolean,
  estimate: WorkflowEstimate,
});

export type DryRunPlan = typeof DryRunPlan.Type;

export const DryRunRefusalReason = Schema.Literals([
  "script_failed",
  "too_many_items",
  "timed_out",
  "too_many_calls",
  "no_nodes",
  "no_site",
  "sandbox_failed",
]);

export type DryRunRefusalReason = typeof DryRunRefusalReason.Type;

export class DryRunRefused extends Schema.TaggedError<DryRunRefused>()(
  "DryRunRefused",
  {
    workflow: Schema.String,
    reason: DryRunRefusalReason,
    line: Schema.Option(PositiveInt),
    retryable: Schema.Boolean,
    message: Schema.String,
    cause: Schema.Defect(),
  }
) {}

export interface DryRunInput {
  readonly name: string;
  readonly script: WorkflowSource;
  readonly args: Schema.Json;
  readonly budgetTokens: Option.Option<number>;
  readonly limits: DryRunLimits;
}

const AgentStubCall = Schema.Struct({
  site: Schema.NullOr(Schema.String),
  prompt: Schema.String,
  label: Schema.NullOr(Schema.String),
  phase: Schema.NullOr(Schema.String),
  model: Schema.NullOr(Schema.String),
});

type AgentStubCall = typeof AgentStubCall.Type;

const PhaseStubCall = Schema.Struct({ title: Schema.String });

const decodeAgentCall = Schema.decodeUnknownOption(AgentStubCall);

const decodePhaseCall = Schema.decodeUnknownOption(PhaseStubCall);

const decodeModelSpec = Schema.decodeUnknownOption(ModelSpec);

const decodeTitle = Schema.decodeUnknownOption(Title);

const decodePlan = Schema.decodeUnknownEffect(DryRunPlan);

const SITE = /^(?<line>\d+):(?<column>\d+)$/u;

const FRAME = /codemode\.js:(?<line>\d+):(?<column>\d+)/gu;

interface SiteGroup {
  readonly position: SourcePosition;
  readonly model: Option.Option<ModelSpec>;
  readonly label: string;
  lastLabel: string;
  readonly phase: Option.Option<Title>;
  runs: number;
  late: boolean;
}

const ok = (value: Schema.Json) => ({ status: "ok", value, reason: null });

const clipped = (line: string): string =>
  line.length > LABEL_MAX ? `${line.slice(0, LABEL_MAX - 1)}…` : line;

const labelOf = (call: AgentStubCall): string => {
  const written = (call.label ?? "").trim();
  const text =
    written === ""
      ? (call.prompt.split("\n").find((line) => line.trim() !== "") ?? "")
      : written;
  return clipped(text.trim());
};

const parsedSite = (site: string | null): Option.Option<SourcePosition> =>
  Option.flatMap(Option.fromNullishOr(site), (text) =>
    Option.map(Option.fromNullishOr(SITE.exec(text)?.groups), (groups) => ({
      line: Number(groups.line),
      column: Number(groups.column),
    }))
  );

const lineCount = (source: string): number => source.split("\n").length;

const AGENT_CALL = `${NODE_AGENT}(`;

const CALL_LOOKBACK_LINES = 10;

const offsetOf = (lines: ReadonlyArray<string>, at: SourcePosition): number =>
  lines
    .slice(0, at.line - 1)
    .reduce((sum, line) => sum + line.length + 1, at.column - 1);

const positionAt = (source: string, offset: number): SourcePosition => {
  const before = source.slice(0, offset);

  return {
    line: lineCount(before),
    column: offset - before.lastIndexOf("\n"),
  };
};

export const agentCallAt = (
  source: string,
  at: SourcePosition
): SourcePosition => {
  const found = source.lastIndexOf(
    AGENT_CALL,
    offsetOf(source.split("\n"), at)
  );

  if (found === -1) {
    return at;
  }

  const call = positionAt(source, found);

  return call.line >= at.line - CALL_LOOKBACK_LINES ? call : at;
};

const failedLine = (
  result: CodemodeResult,
  script: WorkflowSource
): Option.Option<number> => {
  if (result.ok) {
    return Option.none();
  }

  const last = lineCount(script.source);

  for (const frame of (result.error.stack ?? "").matchAll(FRAME)) {
    const line = Number(frame.groups?.line);

    if (line <= last) {
      return Option.some(line);
    }
  }

  return Option.none();
};

const makeRecorder = (input: DryRunInput) => {
  const groups = new Map<string, SiteGroup>();
  const stop = new AbortController();
  let nodes = 0;
  let calls = 0;
  let capReached = false;
  let callCapReached = false;
  let unplaced = false;
  let phase = Option.none<Title>();

  const counted = (): boolean => {
    calls += 1;

    if (calls > input.limits.callCap) {
      callCapReached = true;
      stop.abort();

      return false;
    }

    return true;
  };

  const record = (call: AgentStubCall): boolean => {
    const at = parsedSite(call.site);

    if (Option.isNone(at)) {
      unplaced = true;

      return false;
    }

    const position = agentCallAt(
      input.script.source,
      sourcePositionOf(input.script, at.value, SANDBOX_WRAPPER_COLUMNS)
    );
    const model = Option.flatMap(
      Option.fromNullishOr(call.model),
      decodeModelSpec
    );
    const key = `${String(position.line)}:${String(position.column)}|${Option.getOrElse(model, () => "")}`;
    const late = nodes >= input.limits.nodeCap;
    const group = groups.get(key);

    const label = labelOf(call);

    if (group === undefined) {
      groups.set(key, {
        position,
        model,
        label,
        lastLabel: label,
        phase: Option.orElse(
          Option.flatMap(Option.fromNullishOr(call.phase), decodeTitle),
          () => phase
        ),
        runs: 1,
        late,
      });
    } else if (late) {
      group.late = true;
    } else {
      group.runs += 1;
      group.lastLabel = label;
    }

    if (late) {
      capReached = true;

      return false;
    }

    nodes += 1;

    return true;
  };

  const tools: Array<CodemodeTool> = [
    {
      name: WORKFLOW_BEGIN,
      execute: () => (counted() ? ok(null) : null),
    },
    {
      name: NODE_AGENT,
      execute: (args) => {
        if (!counted()) {
          return null;
        }

        return Option.match(decodeAgentCall(args), {
          onNone: () => ({
            status: "refused",
            value: null,
            reason: "malformed call",
          }),
          onSome: (call) =>
            record(call)
              ? ok(DRY_RUN_ANSWER)
              : {
                  status: "refused",
                  value: null,
                  reason: "the dry run's node cap is reached",
                },
        });
      },
    },
    {
      name: NODE_VERIFY,
      execute: () =>
        counted() ? ok({ verdict: "verified", reason: "(dry run)" }) : null,
    },
    {
      name: NODE_APPROVE,
      execute: () => (counted() ? ok(true) : null),
    },
    {
      name: NODE_PHASE,
      execute: (args) => {
        if (counted()) {
          phase = Option.orElse(
            Option.flatMap(decodePhaseCall(args), (call) =>
              decodeTitle(call.title)
            ),
            () => phase
          );
        }

        return ok(null);
      },
    },
    {
      name: NODE_LOG,
      execute: () => (counted() ? ok(null) : null),
    },
    {
      name: NODE_BUDGET,
      execute: () =>
        counted()
          ? ok({
              spent: 0,
              remaining: Option.getOrNull(input.budgetTokens),
            })
          : null,
    },
  ];

  return {
    tools,
    stop,
    summary: () => ({
      nodes,
      capReached,
      callCapReached,
      unplaced,
      groups: [...groups.values()],
    }),
  };
};

const refusal = (
  input: DryRunInput,
  reason: DryRunRefusalReason,
  message: string,
  line: Option.Option<number> = Option.none(),
  cause: unknown = null
) =>
  new DryRunRefused({
    workflow: input.name,
    reason,
    line,
    retryable: reason === "sandbox_failed",
    message,
    cause,
  });

const atLine = (line: Option.Option<number>): string =>
  Option.match(line, {
    onNone: () => "",
    onSome: (found) => ` at line ${String(found)}`,
  });

const scriptRefusal = (input: DryRunInput, result: CodemodeResult) => {
  if (result.ok) {
    return Option.none<DryRunRefused>();
  }

  const { error } = result;
  const subject = `The dry run of workflow ${input.name}`;

  switch (error.kind) {
    case "timeout": {
      return Option.some(
        refusal(
          input,
          "timed_out",
          `${subject} did not finish in ${String(input.limits.timeoutMs / 1000)} s with every agent() call answering at once. Look for a loop that never awaits a node, then propose it again.`
        )
      );
    }
    case "sandbox":
    case "aborted": {
      return Option.some(
        refusal(
          input,
          "sandbox_failed",
          `${subject} lost its sandbox (${error.message}). Nothing ran; propose it again.`,
          Option.none(),
          error
        )
      );
    }
    case "script": {
      const line = failedLine(result, input.script);
      const message = error.message.replace(/\.$/u, "");

      return Option.some(
        refusal(
          input,
          message.includes(TOO_MANY_ITEMS) ? "too_many_items" : "script_failed",
          `${subject} failed${atLine(line)}: ${message}. Every agent() call answered at once with the text "${DRY_RUN_ANSWER}". Fix the script, then propose it again.`,
          line
        )
      );
    }
    default: {
      return error.kind satisfies never;
    }
  }
};

export const estimateOf = (nodes: number): WorkflowEstimate => ({
  tokensLow: nodes * NODE_TOKENS_ASSUMED.low,
  tokensHigh: nodes * NODE_TOKENS_ASSUMED.high,
});

const groupLabel = (group: SiteGroup): string => {
  const first = group.label === "" ? "Node" : group.label;

  return group.lastLabel === group.label
    ? first
    : clipped(`${first} to ${group.lastLabel}`);
};

const siteOf = (group: SiteGroup, capReached: boolean) => ({
  line: group.position.line,
  column: group.position.column,
  model: group.model,
  label: groupLabel(group),
  phase: group.phase,
  runs: group.runs,
  bounded: !group.late && !(capReached && group.runs > 1),
});

export const dryRunWorkflow = Effect.fn("WorkflowDryRun.run")(function* (
  input: DryRunInput
) {
  const recorder = makeRecorder(input);
  const code = rewriteScript(input.script, {
    workflowId: DRY_RUN_WORKFLOW_ID,
    scriptHash: input.script.hash,
    args: input.args,
    budgetTokens: Option.getOrNull(input.budgetTokens),
    sample: null,
  });

  const result = yield* Effect.acquireUseRelease(
    Effect.sync(
      () =>
        new CodemodeSandbox({
          tools: recorder.tools,
          timeoutMs: input.limits.timeoutMs,
          memoryLimitBytes: input.limits.memoryLimitBytes,
        })
    ),
    (sandbox) =>
      Effect.tryPromise({
        try: async (signal) =>
          await sandbox.execute(code, {
            signal: AbortSignal.any([signal, recorder.stop.signal]),
          }),
        catch: (cause) =>
          refusal(
            input,
            "sandbox_failed",
            `The dry run of workflow ${input.name} could not start its sandbox. Nothing ran; propose it again.`,
            Option.none(),
            cause
          ),
      }),
    (sandbox) =>
      Effect.ignore(
        Effect.tryPromise(async () => {
          await sandbox.close();
        })
      )
  );
  const seen = recorder.summary();

  if (seen.callCapReached && !seen.capReached) {
    return yield* refusal(
      input,
      "too_many_calls",
      `The dry run of workflow ${input.name} made over ${String(input.limits.callCap)} calls without finishing. Bound its loops, then propose it again.`
    );
  }

  if (!seen.capReached) {
    const failed = scriptRefusal(input, result);

    if (Option.isSome(failed)) {
      return yield* failed.value;
    }
  }

  if (seen.unplaced) {
    return yield* refusal(
      input,
      "no_site",
      `The dry run of workflow ${input.name} could not tell where a call to agent() was made. Call agent() from the script itself, not from evaluated code, then propose it again.`
    );
  }

  if (seen.nodes === 0) {
    return yield* refusal(
      input,
      "no_nodes",
      `Workflow ${input.name} started no agent() node in its dry run. A workflow fans work out to nodes with agent(); do small work directly instead.`
    );
  }

  return yield* decodePlan({
    sites: seen.groups.map((group) => siteOf(group, seen.capReached)),
    nodeCount: seen.nodes,
    unbounded: seen.capReached,
    estimate: estimateOf(seen.nodes),
  }).pipe(
    Effect.mapError((issue) =>
      refusal(
        input,
        "script_failed",
        `The dry run of workflow ${input.name} recorded a call the launch card cannot show: ${issue.message}. Fix the call, then propose it again.`
      )
    )
  );
});
