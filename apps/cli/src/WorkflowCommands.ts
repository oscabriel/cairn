import { isWorkflowEnded } from "@cairn/domain/aggregates/Workflow";
import { BRAIN_KEY, WorkflowId } from "@cairn/domain/Ids";
import { WorkflowRunLine } from "@cairn/domain/views/WorkflowRunsView";
import { WorkflowStep } from "@cairn/domain/views/WorkflowStepsView";
import { Effect, Option, Schema } from "effect";

import {
  hasSwitch,
  optionOf,
  parseArgs,
  positionalAt,
  requirePositional,
  UsageError,
} from "./Args.ts";
import type { ArgSpec, ParsedArgs } from "./Args.ts";
import { BrainRequestFailed } from "./BrainClient.ts";
import type { BrainTarget } from "./BrainClient.ts";
import { CliOutput } from "./CliOutput.ts";
import { configDirOf } from "./CliPaths.ts";
import { printableJson, readDomain } from "./DomainClient.ts";
import { HostsStore } from "./HostsStore.ts";
import { resolveTarget, TARGET_OPTIONS } from "./Targets.ts";

export const WORKFLOW_SPEC: ArgSpec = {
  command: "workflow",
  options: TARGET_OPTIONS,
  switches: ["json"],
};

export const StopOutcome = Schema.Literals(["stopped", "already_ended"]);

export type StopOutcome = typeof StopOutcome.Type;

type StopAnswer = StopOutcome | "not_found";

export const StoppedRun = Schema.Struct({
  workflowId: WorkflowId,
  outcome: StopOutcome,
  run: Schema.OptionFromNullOr(WorkflowRunLine),
});

export type StoppedRun = typeof StoppedRun.Type;

const RunLines = Schema.Array(WorkflowRunLine);

const decodeWorkflowId = Schema.decodeOption(WorkflowId);

export const runLine = (run: WorkflowRunLine): string =>
  [
    run.workflowId,
    run.status.padEnd(8),
    `${String(run.doneCount)}/${String(run.nodeCount)} nodes`,
    run.name,
    `thread ${run.threadId}`,
    run.needsYou ? "needs you" : "",
  ]
    .join("  ")
    .trimEnd();

export const runLines = (
  runs: ReadonlyArray<WorkflowRunLine>
): ReadonlyArray<string> =>
  runs.length === 0 ? ["no workflow runs on this brain"] : runs.map(runLine);

export const stepLines = (step: WorkflowStep): ReadonlyArray<string> => [
  ...step.phases.map(
    (phase) =>
      `  phase ${phase.state.padEnd(7)}  ${phase.title}  (${String(phase.nodeIds.length)} nodes)`
  ),
  ...step.workflow.nodes.map((node) =>
    [
      `  node  ${node.status.padEnd(7)}`,
      node.nodeId,
      node.label,
      node.model,
      Option.match(node.childThreadId, {
        onNone: () => "",
        onSome: (threadId) => `thread ${threadId}`,
      }),
    ]
      .join("  ")
      .trimEnd()
  ),
];

const workflowIdOf = Effect.fn("WorkflowCommands.workflowIdOf")(function* (
  parsed: ParsedArgs
) {
  const raw = yield* requirePositional(parsed, 1, "a workflow run id");
  const workflowId = decodeWorkflowId(raw.trim());

  if (Option.isNone(workflowId)) {
    return yield* new UsageError({
      message: `cairn workflow ${raw} is not a workflow run id. Run cairn workflow list for the ids.`,
      command: parsed.command,
    });
  }

  return workflowId.value;
});

const readRuns = Effect.fn("WorkflowCommands.readRuns")(function* (
  target: BrainTarget
) {
  const runs = yield* readDomain(target, "listing workflow runs", (api) =>
    api.WorkflowRunsView.get(BRAIN_KEY)
  );

  return runs === null ? [] : runs.runs;
});

const runOf = Effect.fn("WorkflowCommands.runOf")(function* (
  target: BrainTarget,
  workflowId: WorkflowId
) {
  const runs = yield* readRuns(target);

  return Option.fromUndefinedOr(
    runs.find((run) => run.workflowId === workflowId)
  );
});

const noSuchRun = (workflowId: WorkflowId, operation: string) =>
  new BrainRequestFailed({
    message: `The brain has no workflow run ${workflowId} among its newest runs. Run cairn workflow list for the ids.`,
    operation,
    reason: "refused",
    retryable: false,
  });

const listRuns = Effect.fn("WorkflowCommands.listRuns")(function* (
  parsed: ParsedArgs,
  target: BrainTarget
) {
  const output = yield* CliOutput;
  const runs = yield* readRuns(target);

  const lines = hasSwitch(parsed, "json")
    ? [yield* printableJson(RunLines, runs)]
    : runLines(runs);

  return yield* Effect.forEach(lines, (line) => output.out(line), {
    discard: true,
  });
});

const showRun = Effect.fn("WorkflowCommands.showRun")(function* (
  parsed: ParsedArgs,
  target: BrainTarget
) {
  const output = yield* CliOutput;
  const workflowId = yield* workflowIdOf(parsed);
  const operation = `reading workflow run ${workflowId}`;
  const run = yield* runOf(target, workflowId);

  if (Option.isNone(run)) {
    return yield* noSuchRun(workflowId, operation);
  }

  const steps = yield* readDomain(target, operation, (api) =>
    api.WorkflowStepsView.get(run.value.threadId)
  );
  const step = Option.fromUndefinedOr(
    steps?.workflows.find((shown) => shown.workflowId === workflowId)
  );

  if (Option.isNone(step)) {
    return yield* noSuchRun(workflowId, operation);
  }

  const lines = hasSwitch(parsed, "json")
    ? [yield* printableJson(WorkflowStep, step.value)]
    : [runLine(run.value), ...stepLines(step.value)];

  return yield* Effect.forEach(lines, (line) => output.out(line), {
    discard: true,
  });
});

const stopRun = Effect.fn("WorkflowCommands.stopRun")(function* (
  parsed: ParsedArgs,
  target: BrainTarget
) {
  const output = yield* CliOutput;
  const workflowId = yield* workflowIdOf(parsed);
  const operation = `stopping workflow run ${workflowId}`;
  const before = yield* runOf(target, workflowId);
  const endedBefore = Option.exists(before, (run) =>
    isWorkflowEnded(run.status)
  );
  const answer: StopAnswer = endedBefore
    ? "already_ended"
    : yield* readDomain(target, operation, (api) =>
        api.StopWorkflow({ workflowId }, { consistency: "strong" }).pipe(
          Effect.as<StopAnswer>("stopped"),
          Effect.catchTags({
            InvalidWorkflowTransition: () =>
              Effect.succeed<StopAnswer>("already_ended"),
            WorkflowNotFound: () => Effect.succeed<StopAnswer>("not_found"),
          })
        )
      );

  if (answer === "not_found") {
    return yield* noSuchRun(workflowId, operation);
  }

  const outcome: StopOutcome = answer;
  const after =
    outcome === "stopped" ? yield* runOf(target, workflowId) : before;

  if (outcome === "already_ended") {
    yield* output.err(
      `workflow run ${workflowId} has already ended; nothing to stop.`
    );
  }

  if (hasSwitch(parsed, "json")) {
    return yield* output.out(
      yield* printableJson(StoppedRun, { workflowId, outcome, run: after })
    );
  }

  return yield* output.out(
    Option.match(after, {
      onNone: () =>
        `${workflowId}  ${outcome === "stopped" ? "stopped" : "already ended"}`,
      onSome: runLine,
    })
  );
});

export const runWorkflow = Effect.fn("WorkflowCommands.runWorkflow")(function* (
  argv: ReadonlyArray<string>
) {
  const parsed = yield* parseArgs(argv, WORKFLOW_SPEC);
  const configDir = yield* configDirOf(
    "workflow",
    optionOf(parsed, "config-dir")
  );
  const action = Option.getOrElse(positionalAt(parsed, 0), () => "list");

  return yield* Effect.gen(function* () {
    const resolved = yield* resolveTarget(parsed);

    switch (action) {
      case "list": {
        return yield* listRuns(parsed, resolved.target);
      }
      case "show": {
        return yield* showRun(parsed, resolved.target);
      }
      case "stop": {
        return yield* stopRun(parsed, resolved.target);
      }
      default: {
        return yield* new UsageError({
          message: `cairn workflow has no ${action} action. Use list, show or stop.`,
          command: "workflow",
        });
      }
    }
  }).pipe(Effect.provide(HostsStore.layerFile({ configDir })));
});
