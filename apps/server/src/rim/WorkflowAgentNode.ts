import {
  ConversationEntryId,
  RequestLaunch,
  Thread,
} from "@cairn/domain/aggregates/Thread";
import type { ForkPoint, ThreadRecord } from "@cairn/domain/aggregates/Thread";
import {
  RecordSpend,
  ReserveNode,
  SettleNode,
  StopNode,
  Workflow,
} from "@cairn/domain/aggregates/Workflow";
import type {
  WorkflowNode,
  WorkflowRecord,
} from "@cairn/domain/aggregates/Workflow";
import { asSystem } from "@cairn/domain/AsSystem";
import { NodeId, ThreadId } from "@cairn/domain/Ids";
import type { WorkflowId } from "@cairn/domain/Ids";
import { RequestId } from "@cairn/domain/Ports";
import {
  clampMode,
  DisplayText,
  isModeWithin,
  isNodeStatusFinal,
  ModelSpec,
  NO_LIMIT_BUDGET,
  Title,
} from "@cairn/domain/Types";
import type {
  NodeStatus,
  PermissionMode,
  RunFailureClass,
  Workspace,
} from "@cairn/domain/Types";
import { ThreadIndexView } from "@cairn/domain/views/ThreadIndexView";
import type { NodeCall, NodeOutcome } from "@cairn/harness/codemode/Codemode";
import { NODE_TIMEOUT_MAX_MINUTES } from "@cairn/harness/codemode/Prelude";
import type { PiHarness } from "@cairn/harness/pi/PiHarness";
import {
  acceptedResultOf,
  resultSchemaProblem,
} from "@cairn/harness/tools/TypedResult";
import {
  Duration,
  Effect,
  Option,
  Predicate,
  Result,
  Schedule,
  Schema,
} from "effect";

import { DomainAccess } from "../model/DomainAccess.ts";
import {
  conversationUsageOf,
  failureClassOf,
  lastAssistantText,
  receiptOfUsage,
} from "./CommitFeedRim.ts";
import { HarnessAccess } from "./HarnessAccess.ts";
import { NodeTurn, superviseNode } from "./WorkflowNodeTurns.ts";
import type { NodeTurns } from "./WorkflowNodeTurns.ts";

export const NODE_LAUNCH_TIMEOUT = Duration.minutes(2);

const LAUNCH_POLL = Schedule.spaced("100 millis");

const SYSTEM_NAME = "workflow";

const ID_PREFIX_CHARS = 100;

const MODEL_ERROR = "model_error";

const AgentArgs = Schema.Struct({
  prompt: Schema.String,
  label: Schema.optional(Schema.NullOr(Schema.String)),
  phase: Schema.optional(Schema.NullOr(Schema.String)),
  model: Schema.optional(Schema.NullOr(Schema.String)),
  returns: Schema.optional(Schema.NullOr(Schema.JsonObject)),
  resume: Schema.optional(Schema.NullOr(Schema.String)),
  timeoutMinutes: Schema.optional(Schema.NullOr(Schema.Finite)),
});

type AgentArgs = typeof AgentArgs.Type;

type EntryRecord = Effect.Success<
  ReturnType<PiHarness["Service"]["readEntries"]>
>[number];

type SettledSubmission = Option.Option.Value<
  Effect.Success<ReturnType<PiHarness["Service"]["awaitSubmission"]>>
>;

const decodeAgentArgs = Schema.decodeUnknownOption(AgentArgs);
const decodeDisplayText = Schema.decodeUnknownOption(DisplayText);
const decodeTitle = Schema.decodeUnknownOption(Title);
const decodeModelSpec = Schema.decodeUnknownOption(ModelSpec);

const refused = (reason: string): NodeOutcome => ({
  status: "refused",
  value: null,
  reason,
});

const failed = (reason: string): NodeOutcome => ({
  status: "failed",
  value: null,
  reason,
});

const nodeFailed = (plan: AgentPlan, reason: string): NodeOutcome => ({
  ...failed(reason),
  node: plan.nodeId,
});

export interface ResumedNode {
  readonly nodeId: NodeId;
  readonly childThreadId: ThreadId;
}

export interface AgentPlan {
  readonly workflowId: WorkflowId;
  readonly nodeId: NodeId;
  readonly childThreadId: ThreadId;
  readonly parentThreadId: ThreadId;
  readonly parent: ThreadRecord;
  readonly prompt: DisplayText;
  readonly label: DisplayText;
  readonly phase: Option.Option<Title>;
  readonly model: ModelSpec;
  readonly write: boolean;
  readonly mode: PermissionMode;
  readonly returns: Option.Option<Schema.JsonObject>;
  readonly resume: Option.Option<ResumedNode>;
  readonly limit: Option.Option<Duration.Duration>;
}

export const nodeIdsOf = (workflowId: WorkflowId, taskId: number) => {
  const prefix = workflowId.slice(0, ID_PREFIX_CHARS);
  const task = String(Math.trunc(taskId));

  return {
    nodeId: NodeId.make(`${prefix}.n${task}`),
    childThreadId: ThreadId.make(`${prefix}.c${task}`),
  };
};

export const widestMode = (
  modes: ReadonlyArray<PermissionMode>
): Option.Option<PermissionMode> => {
  let widest = Option.none<PermissionMode>();

  for (const mode of modes) {
    if (Option.isNone(widest) || isModeWithin(widest.value, mode)) {
      widest = Option.some(mode);
    }
  }

  return widest;
};

const opened = (child: Option.Option<ThreadRecord>): boolean =>
  Option.exists(
    child,
    (thread) =>
      thread.launched ||
      thread.stopRequested ||
      thread.run.activity === "failed" ||
      thread.run.activity === "stopped"
  );

const childWorkspaceOf = (parent: ThreadRecord): Workspace =>
  parent.workspace._tag === "ScratchDir"
    ? { _tag: "ScratchDir", path: Option.none() }
    : { _tag: "ProjectCheckout", branch: Option.none(), path: Option.none() };

const SETTLED_NODE: ReadonlySet<NodeStatus> = new Set<NodeStatus>([
  "done",
  "failed",
  "stopped",
]);

const resumedNodeOf = (
  args: AgentArgs,
  workflow: WorkflowRecord
): Option.Option<WorkflowNode | string> =>
  Option.map(Option.fromNullishOr(args.resume), (nodeId) => {
    const node = workflow.nodes.find((found) => found.nodeId === nodeId);

    if (node === undefined) {
      return `agent's resume names no node of this workflow: ${nodeId}.`;
    }

    if (!SETTLED_NODE.has(node.status) || Option.isNone(node.childThreadId)) {
      return `agent can resume only a settled node that ran a thread, and node ${nodeId} is ${node.status}.`;
    }

    return Predicate.isNotNullish(args.model)
      ? "A resumed node keeps the model of the node it continues; drop model."
      : node;
  });

const limitOf = (
  args: AgentArgs
): Result.Result<Option.Option<Duration.Duration>, string> =>
  Option.match(Option.fromNullishOr(args.timeoutMinutes), {
    onNone: () => Result.succeed(Option.none()),
    onSome: (minutes) =>
      minutes > 0 && minutes <= NODE_TIMEOUT_MAX_MINUTES
        ? Result.succeed(Option.some(Duration.millis(minutes * 60_000)))
        : Result.fail(
            `agent's timeoutMinutes must be a number of minutes above 0 and at most ${String(NODE_TIMEOUT_MAX_MINUTES)}.`
          ),
  });

const minutesText = (limit: Duration.Duration): string => {
  const minutes = Duration.toMillis(limit) / 60_000;

  return minutes === 1 ? "1 minute" : `${String(minutes)} minutes`;
};

export const timedOutText = (limit: Duration.Duration): string =>
  `The node's thread was not done after ${minutesText(limit)}, its time limit, and was stopped.`;

export const failedRunText = (
  failure: RunFailureClass,
  retried: boolean
): string =>
  retried
    ? `The node's run failed (${failure}), and failed again when it was tried once more.`
    : `The node's run failed (${failure}).`;

export interface SubmissionEnd {
  readonly answered: boolean;
  readonly reason: Option.Option<string>;
  readonly detail: Option.Option<string>;
}

const submissionEndOf = (record: SettledSubmission): SubmissionEnd => ({
  answered: record.status === "done",
  reason: Option.fromNullishOr(record.reason),
  detail: Option.filter(
    Option.fromNullishOr(record.detail),
    Predicate.isString
  ),
});

export const turnOfSubmission = (
  settled: Option.Option<SubmissionEnd>
): NodeTurn =>
  Option.match(settled, {
    onNone: () => NodeTurn.Unanswered(),
    onSome: (end) => {
      if (end.answered) {
        return NodeTurn.Answered();
      }

      if (Option.contains(end.reason, "aborted")) {
        return NodeTurn.Stopped();
      }

      return Option.match(
        Option.filter(end.detail, () =>
          Option.contains(end.reason, MODEL_ERROR)
        ),
        {
          onNone: () => NodeTurn.Unanswered(),
          onSome: (detail) =>
            NodeTurn.Failed({
              failure: failureClassOf(detail),
              retried: false,
            }),
        }
      );
    },
  });

export const planAgentNode = (
  call: NodeCall,
  args: AgentArgs,
  workflow: WorkflowRecord,
  parent: ThreadRecord
): Option.Option<AgentPlan> | string => {
  const prompt = decodeDisplayText(args.prompt.trim());

  if (Option.isNone(prompt)) {
    return "agent takes a prompt of 1 to 4096 characters.";
  }

  const returns = Option.fromNullishOr(args.returns);
  const problem = Option.flatMap(returns, resultSchemaProblem);

  if (Option.isSome(problem)) {
    return `agent's returns: ${problem.value}`;
  }

  const limit = limitOf(args);

  if (Result.isFailure(limit)) {
    return limit.failure;
  }

  const resumed = resumedNodeOf(args, workflow);

  if (Option.isSome(resumed) && Predicate.isString(resumed.value)) {
    return resumed.value;
  }

  const earlier = Option.filter(
    resumed,
    (node): node is WorkflowNode => !Predicate.isString(node)
  );
  const model = Option.orElse(
    Option.orElse(
      Option.map(earlier, (node) => node.model),
      () => Option.flatMap(Option.fromNullishOr(args.model), decodeModelSpec)
    ),
    () => Option.fromUndefinedOr(workflow.envelope.models[0]?.spec)
  );
  const ceiling = widestMode(workflow.envelope.modes);

  if (Option.isNone(model) || Option.isNone(ceiling)) {
    return "The workflow's envelope grants no model or mode to run a node with.";
  }

  const ids = nodeIdsOf(call.workflowId, call.taskId);

  return Option.some({
    workflowId: call.workflowId,
    ...ids,
    parentThreadId: workflow.threadId,
    parent,
    prompt: prompt.value,
    label: Option.getOrElse(
      Option.flatMap(Option.fromNullishOr(args.label), decodeDisplayText),
      () => DisplayText.make(prompt.value.slice(0, 200))
    ),
    phase: Option.flatMap(Option.fromNullishOr(args.phase), decodeTitle),
    model: model.value,
    write: workflow.envelope.models.some(
      (granted) => granted.spec === model.value && granted.write
    ),
    mode: clampMode(parent.permissions.mode, ceiling.value),
    returns,
    resume: Option.flatMap(earlier, (node) =>
      Option.map(node.childThreadId, (childThreadId) => ({
        nodeId: node.nodeId,
        childThreadId,
      }))
    ),
    limit: limit.success,
  });
};

const ownEntries = (
  entries: ReadonlyArray<EntryRecord>,
  forkFrom: Option.Option<ForkPoint>
): ReadonlyArray<EntryRecord> =>
  Option.match(forkFrom, {
    onNone: () => entries,
    onSome: (point) => entries.filter((entry) => entry.id > point.entryId),
  });

const answerOf = (
  plan: AgentPlan,
  entries: ReadonlyArray<EntryRecord>,
  answered: boolean
): Result.Result<Schema.Json, string> =>
  Option.match(plan.returns, {
    onNone: () =>
      Result.fromOption(
        Option.filter(lastAssistantText(entries), () => answered),
        () => "The node's thread gave no answer."
      ),
    onSome: () =>
      Result.fromOption(
        Option.map(
          Option.fromUndefinedOr(
            entries
              .flatMap((entry) => Option.toArray(acceptedResultOf(entry)))
              .at(-1)
          ),
          (result) => result.value
        ),
        () =>
          "The node's thread submitted no result that fits its returns schema."
      ),
  });

export const makeAgentNode = Effect.gen(function* () {
  const access = yield* DomainAccess;
  const harnessAccess = yield* HarnessAccess;

  const read = (call: NodeCall) =>
    access.run(
      Effect.gen(function* () {
        const workflows = yield* Workflow;
        const threads = yield* ThreadIndexView;
        const workflow = yield* workflows.get(call.workflowId);

        if (workflow._tag !== "Workflow") {
          return Option.none<readonly [WorkflowRecord, ThreadRecord]>();
        }

        const parent = yield* threads.get(Thread.ref(workflow.threadId));

        return Option.isSome(parent) &&
          parent.value._tag === "Thread" &&
          !parent.value.deleted
          ? Option.some([workflow, parent.value] as const)
          : Option.none<readonly [WorkflowRecord, ThreadRecord]>();
      })
    );

  const reserve = (plan: AgentPlan) =>
    access
      .run(
        Effect.gen(function* () {
          const workflows = yield* Workflow;

          yield* workflows.send(
            new ReserveNode({
              workflowId: plan.workflowId,
              nodeId: plan.nodeId,
              phase: plan.phase,
              label: plan.label,
              model: plan.model,
              write: plan.write,
              mode: plan.mode,
              briefId: Option.none(),
            }),
            { commandId: `reserve:${plan.nodeId}` }
          );
        })
      )
      .pipe(
        Effect.as(Option.none<string>()),
        Effect.catchTags({
          BudgetSpent: () =>
            Effect.succeedSome("The workflow's budget is spent."),
          EnvelopeExceeded: (error) =>
            Effect.succeedSome(
              `The node falls outside the approved envelope (${error.reason}).`
            ),
          InvalidWorkflowTransition: () =>
            Effect.succeedSome("The workflow is not running."),
          WorkflowNotFound: () =>
            Effect.succeedSome("The workflow is not known to this brain."),
        })
      );

  const settleAs = (
    plan: AgentPlan,
    status: "running" | "held" | "done" | "failed" | "stopped",
    commandId: string
  ) =>
    access.run(
      Effect.gen(function* () {
        const workflows = yield* Workflow;

        yield* workflows.send(
          new SettleNode({
            workflowId: plan.workflowId,
            nodeId: plan.nodeId,
            status,
            childThreadId: Option.some(plan.childThreadId),
          }),
          { commandId }
        );
      })
    );

  const settle = (
    plan: AgentPlan,
    status: "running" | "done" | "failed" | "stopped"
  ) => settleAs(plan, status, `settle:${plan.nodeId}:${status}`);

  const stopNode = (plan: AgentPlan) =>
    access.run(
      Effect.gen(function* () {
        const workflows = yield* Workflow;

        yield* workflows
          .send(
            new StopNode({ workflowId: plan.workflowId, nodeId: plan.nodeId }),
            { commandId: `time-limit:${plan.nodeId}` }
          )
          .pipe(asSystem(SYSTEM_NAME));
      })
    );

  const launch = (plan: AgentPlan, forkFrom: Option.Option<ForkPoint>) =>
    access.run(
      Effect.gen(function* () {
        const threads = yield* Thread;
        const root = Option.match(plan.parent.lineage, {
          onNone: () => plan.parentThreadId,
          onSome: (lineage) => lineage.rootThreadId,
        });

        yield* threads
          .send(
            new RequestLaunch({
              threadId: plan.childThreadId,
              projectId: plan.parent.projectId,
              lineage: Option.some({
                parentThreadId: plan.parentThreadId,
                rootThreadId: root,
                relation: "workflow_node",
              }),
              launch: {
                title: decodeTitle(plan.label.slice(0, 200)),
                model: Option.some(plan.model),
                workspace: childWorkspaceOf(plan.parent),
                modeCeiling: plan.mode,
                permissions: { mode: plan.mode, allow: [] },
                budget: NO_LIMIT_BUDGET,
              },
              initialPrompt: Option.none(),
              doneWhen: Option.none(),
              forkFrom,
            }),
            { commandId: `launch:${plan.nodeId}` }
          )
          .pipe(
            asSystem(SYSTEM_NAME),
            Effect.asVoid,
            Effect.catchTag("ThreadExists", () =>
              Effect.logDebug("the node's thread already exists")
            )
          );
      })
    );

  const threadState = (threadId: ThreadId) =>
    access.run(
      Effect.gen(function* () {
        const threads = yield* ThreadIndexView;
        const child = yield* threads.get(Thread.ref(threadId));

        return Option.filter(
          child,
          (state): state is ThreadRecord =>
            state._tag === "Thread" && !state.deleted
        );
      })
    );

  const childState = (plan: AgentPlan) => threadState(plan.childThreadId);

  const stoppedOrSettled = (plan: AgentPlan) =>
    Effect.gen(function* () {
      const child = yield* childState(plan);
      const workflow = yield* access.run(
        Effect.gen(function* () {
          const workflows = yield* Workflow;

          return yield* workflows.get(plan.workflowId);
        })
      );
      const settled =
        workflow._tag === "Workflow" &&
        workflow.nodes.some(
          (node) =>
            node.nodeId === plan.nodeId && isNodeStatusFinal(node.status)
        );

      return settled || Option.exists(child, (thread) => thread.stopRequested);
    });

  const awaitOpen = (plan: AgentPlan) =>
    childState(plan).pipe(
      Effect.repeat({ until: opened, schedule: LAUNCH_POLL }),
      Effect.andThen(childState(plan)),
      Effect.timeoutOption(NODE_LAUNCH_TIMEOUT),
      Effect.map(Option.flatten)
    );

  const forkPointOf = (resumed: ResumedNode) =>
    Effect.gen(function* () {
      const earlier = yield* threadState(resumed.childThreadId);

      if (Option.isNone(earlier) || !earlier.value.launched) {
        return Option.none<ForkPoint>();
      }

      const harness = yield* harnessAccess.harness;

      yield* harness.waitForIdle(resumed.childThreadId);

      const entries = yield* harness.readEntries(resumed.childThreadId);

      return Option.map(
        Option.fromUndefinedOr(entries.at(-1)),
        (entry): ForkPoint => ({
          threadId: resumed.childThreadId,
          entryId: ConversationEntryId.make(entry.id),
        })
      );
    });

  const recordSpend = (plan: AgentPlan, forkFrom: Option.Option<ForkPoint>) =>
    Effect.gen(function* () {
      const harness = yield* harnessAccess.harness;
      const entries = ownEntries(
        yield* harness.readEntries(plan.childThreadId),
        forkFrom
      );
      const receipt = receiptOfUsage(conversationUsageOf(entries));

      yield* access.run(
        Effect.gen(function* () {
          const workflows = yield* Workflow;

          yield* workflows.send(
            new RecordSpend({
              workflowId: plan.workflowId,
              nodeId: plan.nodeId,
              receipt,
            }),
            { commandId: `spend:${plan.nodeId}` }
          );
        })
      );

      return entries;
    });

  const converse = (
    plan: AgentPlan,
    text: Option.Option<DisplayText>,
    key: string
  ) =>
    Effect.gen(function* () {
      const harness = yield* harnessAccess.harness;

      yield* harness.waitForIdle(plan.childThreadId);

      const submitted = yield* harness.submitTurn({
        threadId: plan.childThreadId,
        requestId: RequestId.make(`node:${plan.nodeId}:${key}`),
        kind: "follow_up",
        inputKind: "brain",
        text,
        attachments: [],
      });
      const settled = yield* Option.match(submitted.submissionId, {
        onNone: () => Effect.succeedNone,
        onSome: (id) => harness.awaitSubmission(id),
      });

      yield* harness.waitForIdle(plan.childThreadId);

      return turnOfSubmission(Option.map(settled, submissionEndOf));
    });

  const prompt = (plan: AgentPlan) =>
    Effect.gen(function* () {
      const harness = yield* harnessAccess.harness;
      const requestId = RequestId.make(`node:${plan.nodeId}:prompt`);

      yield* harness.waitForIdle(plan.childThreadId);

      if (
        Option.isSome(plan.returns) &&
        !(yield* harness.admittedRequest(plan.childThreadId, requestId))
      ) {
        yield* harness.askResult(plan.childThreadId, plan.returns);
      }

      return yield* converse(plan, Option.some(plan.prompt), "prompt");
    });

  type TurnsError =
    | Effect.Error<ReturnType<typeof prompt>>
    | Effect.Error<ReturnType<typeof settleAs>>
    | Effect.Error<ReturnType<typeof stopNode>>
    | Effect.Error<ReturnType<typeof childState>>;

  const turnsOf = (plan: AgentPlan): NodeTurns<TurnsError, never> => ({
    prompt: prompt(plan),
    goOn: (key: string) => converse(plan, Option.none(), key),
    hold: (round: number) =>
      settleAs(plan, "held", `settle:${plan.nodeId}:held:${String(round)}`),
    release: (round: number) =>
      settleAs(
        plan,
        "running",
        `settle:${plan.nodeId}:running:${String(round)}`
      ),
    stopped: stoppedOrSettled(plan),
    stop: stopNode(plan),
  });

  const finish = (
    plan: AgentPlan,
    forkFrom: Option.Option<ForkPoint>,
    turn: NodeTurn
  ) =>
    Effect.gen(function* () {
      const harness = yield* harnessAccess.harness;

      if (turn._tag === "TimedOut") {
        yield* harness.waitForIdle(plan.childThreadId);
      }

      const entries = yield* recordSpend(plan, forkFrom);

      if (turn._tag === "TimedOut") {
        yield* settle(plan, "stopped");

        return nodeFailed(plan, timedOutText(turn.limit));
      }

      const child = yield* childState(plan);
      const stopped =
        turn._tag === "Stopped" ||
        Option.exists(child, (thread) => thread.stopRequested);

      if (stopped) {
        yield* settle(plan, "stopped");

        return nodeFailed(plan, "The node's thread was stopped.");
      }

      if (turn._tag === "Failed") {
        yield* settle(plan, "failed");

        return nodeFailed(plan, failedRunText(turn.failure, turn.retried));
      }

      const answer = answerOf(plan, entries, turn._tag === "Answered");

      if (Result.isFailure(answer)) {
        yield* settle(plan, "failed");

        return nodeFailed(plan, answer.failure);
      }

      yield* settle(plan, "done");

      return {
        status: "ok",
        value: answer.success,
        reason: null,
        node: plan.nodeId,
      } satisfies NodeOutcome;
    });

  const execute = (plan: AgentPlan) =>
    Effect.gen(function* () {
      const refusal = yield* reserve(plan);

      if (Option.isSome(refusal)) {
        return refused(refusal.value);
      }

      const forkFrom = yield* Option.match(plan.resume, {
        onNone: () => Effect.succeedNone,
        onSome: forkPointOf,
      });

      if (Option.isSome(plan.resume) && Option.isNone(forkFrom)) {
        yield* settle(plan, "failed");

        return nodeFailed(
          plan,
          "The node to resume has no conversation to continue."
        );
      }

      yield* launch(plan, forkFrom);
      yield* settle(plan, "running");

      const child = yield* awaitOpen(plan);

      if (Option.isNone(child) || !child.value.launched) {
        yield* settle(plan, "failed");

        return nodeFailed(plan, "The node's thread did not open.");
      }

      if (child.value.stopRequested) {
        yield* settle(plan, "stopped");

        return nodeFailed(plan, "The node's thread was stopped.");
      }

      const turn = yield* superviseNode(turnsOf(plan), plan.limit);

      return yield* finish(plan, forkFrom, turn);
    }).pipe(
      Effect.onInterrupt(() =>
        settle(plan, "stopped").pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("could not settle an interrupted node", cause)
          )
        )
      )
    );

  const run = (call: NodeCall): Effect.Effect<NodeOutcome> =>
    Effect.gen(function* () {
      const args = decodeAgentArgs(call.args);

      if (Option.isNone(args)) {
        return refused(
          "agent takes a prompt and optional label, phase, model, returns (a JSON Schema object), resume (a node id) and timeoutMinutes."
        );
      }

      const found = yield* read(call);

      if (Option.isNone(found)) {
        return refused(
          "The workflow or its thread is not known to this brain."
        );
      }

      const [workflow, parent] = found.value;
      const plan = planAgentNode(call, args.value, workflow, parent);

      if (typeof plan === "string") {
        return refused(plan);
      }

      return Option.isNone(plan)
        ? refused("The node could not be planned.")
        : yield* execute(plan.value);
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("the agent node failed", cause).pipe(
          Effect.annotateLogs({ workflowId: call.workflowId }),
          Effect.as(failed("The node could not run."))
        )
      )
    );

  return run;
});

const VerifyArgs = Schema.Struct({
  result: Schema.optional(Schema.NullOr(Schema.Json)),
});

const decodeVerifyArgs = Schema.decodeUnknownOption(VerifyArgs);

const isEmptyResult = (result: Schema.Json): boolean =>
  Predicate.isString(result) && result.trim().length === 0;

export const verifyOutcome = (args: Schema.Json): NodeOutcome => {
  const result = Option.flatMap(decodeVerifyArgs(args), (decoded) =>
    Option.fromNullishOr(decoded.result)
  );
  const empty = Option.isNone(result) || isEmptyResult(result.value);

  return {
    status: "ok",
    value: empty
      ? { verdict: "failed", reason: "The node gave no result to check." }
      : {
          verdict: "unverified",
          reason:
            "This brain records the claim but has no verifier to check it.",
        },
    reason: null,
  };
};
