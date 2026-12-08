import * as Domain from "@alchemy.run/domain";
import { Context, Duration, Effect, Layer, Schedule, Schema } from "effect";
import { RpcMiddleware } from "effect/rpc";
import { Activity, DurableDeferred } from "effect/workflow";

export const ThreadId = Schema.String.pipe(Schema.brand("ThreadId"));
export type ThreadId = typeof ThreadId.Type;

export const ApprovalId = Schema.String.pipe(Schema.brand("ApprovalId"));
export type ApprovalId = typeof ApprovalId.Type;

export const SubagentId = Schema.String.pipe(Schema.brand("SubagentId"));
export type SubagentId = typeof SubagentId.Type;

export const ToolTaskId = Schema.Int;

export const ApprovalDecision = Schema.Literals([
  "accept_once",
  "accept_for_thread",
  "decline",
]);
export type ApprovalDecision = typeof ApprovalDecision.Type;

export const ApprovalState = Schema.Literals([
  "pending",
  "accepted",
  "declined",
  "cancelled",
]);
export type ApprovalState = typeof ApprovalState.Type;

export const ThreadActivity = Schema.Literals(["idle", "working"]);

export const Actor = Schema.Union([
  Schema.TaggedStruct("Device", { deviceId: Schema.String }),
  Schema.TaggedStruct("System", { name: Schema.String }),
]);
export type Actor = typeof Actor.Type;

export class CurrentActor extends Domain.RequestContext<CurrentActor>()(
  "CairnSpike/CurrentActor",
  Actor
) {}

export class Unauthenticated extends Schema.TaggedError<Unauthenticated>()(
  "Unauthenticated",
  {}
) {}

export class AuthMiddleware extends RpcMiddleware.Service<
  AuthMiddleware,
  { provides: CurrentActor }
>()("CairnSpike/AuthMiddleware", { error: Unauthenticated }) {}

export class ApprovalRequested extends Domain.Event("ApprovalRequested", {
  threadId: ThreadId,
  toolTaskId: ToolTaskId,
  toolName: Schema.String,
}) {}

export class ApprovalAnswered extends Domain.Event("ApprovalAnswered", {
  threadId: ThreadId,
  toolTaskId: ToolTaskId,
  toolName: Schema.String,
  decision: ApprovalDecision,
  answeredBy: Actor,
}) {}

export class ApprovalCancelled extends Domain.Event("ApprovalCancelled", {
  threadId: ThreadId,
  toolTaskId: ToolTaskId,
  toolName: Schema.String,
}) {}

export class ToolAllowedForThread extends Domain.Event("ToolAllowedForThread", {
  toolName: Schema.String,
}) {}

export class ThreadActivityChanged extends Domain.Event(
  "ThreadActivityChanged",
  { activity: ThreadActivity }
) {}

export class UnknownApproval extends Domain.Rejection(
  "UnknownApproval",
  {},
  { httpApiStatus: 404 }
) {}

export class ApprovalNotPending extends Domain.Rejection(
  "ApprovalNotPending",
  { state: ApprovalState },
  { httpApiStatus: 409 }
) {}

export class ApprovalOfAnotherThread extends Domain.Rejection(
  "ApprovalOfAnotherThread",
  {},
  { httpApiStatus: 409 }
) {}

export class RequestApproval extends Domain.Command("RequestApproval", {
  input: {
    approvalId: ApprovalId,
    threadId: ThreadId,
    toolTaskId: ToolTaskId,
    toolName: Schema.String,
  },
  events: [ApprovalRequested],
}) {}

export class CancelApproval extends Domain.Command("CancelApproval", {
  input: { approvalId: ApprovalId },
  events: [ApprovalCancelled],
}) {}

export class AnswerToolApproval extends Domain.Command(
  "AnswerToolApproval",
  {
    middleware: [AuthMiddleware],
    input: {
      approvalId: ApprovalId,
      threadId: ThreadId,
      decision: ApprovalDecision,
    },
    events: [ApprovalAnswered, ToolAllowedForThread],
    rejects: [UnknownApproval, ApprovalNotPending, ApprovalOfAnotherThread],
  },
  {
    description:
      "Answer a tool call that waits for approval: once, for the rest of the thread, or decline it.",
  }
) {}

export class MarkThreadActivity extends Domain.Command("MarkThreadActivity", {
  input: { threadId: ThreadId, activity: ThreadActivity },
  events: [ThreadActivityChanged],
}) {}

const Permissions = Schema.Struct({ allow: Schema.Array(Schema.String) });

export class Thread extends Domain.Aggregate("Thread", {
  id: ThreadId,
  state: Schema.Struct({ permissions: Permissions, activity: ThreadActivity }),
  initial: { permissions: { allow: [] }, activity: "idle" },
  commands: [MarkThreadActivity],
  events: [ToolAllowedForThread],
  keyOf: (command) => command.threadId,
  decide: {
    MarkThreadActivity: (thread, command) =>
      thread.activity === command.activity
        ? []
        : [new ThreadActivityChanged({ activity: command.activity })],
  },
  evolve: {
    ThreadActivityChanged: (thread, event) => ({
      ...thread,
      activity: event.activity,
    }),
    ToolAllowedForThread: (thread, event) =>
      thread.permissions.allow.includes(event.toolName)
        ? thread
        : {
            ...thread,
            permissions: {
              allow: [...thread.permissions.allow, event.toolName],
            },
          },
  },
}) {}

const Requested = Schema.TaggedStruct("Requested", {
  threadId: ThreadId,
  toolTaskId: ToolTaskId,
  toolName: Schema.String,
  state: ApprovalState,
  decision: Schema.optionalKey(ApprovalDecision),
});

const settledState = (decision: ApprovalDecision): ApprovalState =>
  decision === "decline" ? "declined" : "accepted";

export class Approval extends Domain.Aggregate("Approval", {
  id: ApprovalId,
  state: Schema.Union([Schema.TaggedStruct("Unrequested", {}), Requested]),
  initial: { _tag: "Unrequested" },
  commands: [RequestApproval, CancelApproval],
  events: [ApprovalAnswered],
  keyOf: (command) => command.approvalId,
  decide: {
    RequestApproval: (approval, command) =>
      approval._tag === "Requested"
        ? []
        : [
            new ApprovalRequested({
              threadId: command.threadId,
              toolTaskId: command.toolTaskId,
              toolName: command.toolName,
            }),
          ],
    CancelApproval: (approval) =>
      approval._tag === "Requested" && approval.state === "pending"
        ? [
            new ApprovalCancelled({
              threadId: approval.threadId,
              toolTaskId: approval.toolTaskId,
              toolName: approval.toolName,
            }),
          ]
        : [],
  },
  evolve: {
    ApprovalRequested: (_, event) => ({
      _tag: "Requested" as const,
      threadId: event.threadId,
      toolTaskId: event.toolTaskId,
      toolName: event.toolName,
      state: "pending" as const,
    }),
    ApprovalAnswered: (approval, event) =>
      approval._tag === "Requested"
        ? {
            ...approval,
            state: settledState(event.decision),
            decision: event.decision,
          }
        : approval,
    ApprovalCancelled: (approval) =>
      approval._tag === "Requested"
        ? { ...approval, state: "cancelled" as const }
        : approval,
  },
}) {}

interface AnswerKeys {
  readonly approval: ApprovalId;
  readonly thread: ThreadId;
}

interface AnswerReads {
  readonly approval: Domain.Decision.Read<typeof Approval>;
  readonly thread: Domain.Decision.Read<typeof Thread>;
}

const decideAnswer = Effect.fn(function* (
  { approval, thread }: AnswerReads,
  command: AnswerToolApproval
) {
  const actor = yield* CurrentActor;
  const asked = approval.state;

  if (asked._tag !== "Requested") {
    return yield* new UnknownApproval();
  }

  if (asked.threadId !== thread.id) {
    return yield* new ApprovalOfAnotherThread();
  }

  if (asked.state !== "pending") {
    return yield* new ApprovalNotPending({ state: asked.state });
  }

  const answered = approval.record(
    new ApprovalAnswered({
      threadId: asked.threadId,
      toolTaskId: asked.toolTaskId,
      toolName: asked.toolName,
      decision: command.decision,
      answeredBy: actor,
    })
  );

  return command.decision === "accept_for_thread" &&
    !thread.state.permissions.allow.includes(asked.toolName)
    ? [
        answered,
        thread.record(new ToolAllowedForThread({ toolName: asked.toolName })),
      ]
    : [answered];
});

export class AnswerToolApprovalDecision extends Domain.Decision(
  AnswerToolApproval,
  {
    reads: { approval: Approval, thread: Thread },
    keyOf: (command: AnswerToolApproval): AnswerKeys => ({
      approval: command.approvalId,
      thread: command.threadId,
    }),
    decide: decideAnswer,
  }
) {}

export const SignalOutcome = Schema.Literals([
  "delivered",
  "duplicate",
  "invalid",
  "closed",
  "not_found",
]);
export type SignalOutcome = typeof SignalOutcome.Type;

export const SettledSignal = Schema.Literals([
  "delivered",
  "duplicate",
  "closed",
]);
export type SettledSignal = typeof SettledSignal.Type;

export class PiSignalFailed extends Schema.TaggedError<PiSignalFailed>()(
  "PiSignalFailed",
  { toolTaskId: ToolTaskId, message: Schema.String }
) {}

export class PiSignalPort extends Context.Service<
  PiSignalPort,
  {
    readonly signalApproval: (
      toolTaskId: number,
      approvalId: ApprovalId,
      decision: ApprovalDecision
    ) => Effect.Effect<SettledSignal, PiSignalFailed>;
  }
>()("cairn/domain-sqlite/kill-gate/PiSignalPort") {}

export class DeliverApprovalSignal extends Domain.Policy(
  "DeliverApprovalSignal",
  { from: Approval, on: [ApprovalAnswered] }
) {}

export const SIGNAL_RETRY = Schedule.exponential(Duration.millis(25)).pipe(
  Schedule.upTo({ times: 6 })
);

export const DeliverApprovalSignalLive = DeliverApprovalSignal.toLayer(
  Effect.gen(function* () {
    const port = yield* PiSignalPort;

    return Effect.fn(function* ({ source, event }) {
      const outcome = yield* port
        .signalApproval(event.toolTaskId, source.id, event.decision)
        .pipe(Effect.orDie);

      yield* Effect.logDebug("approval signal settled").pipe(
        Effect.annotateLogs({ approvalId: source.id, outcome })
      );
    });
  }),
  { retry: SIGNAL_RETRY }
);

export const SubagentSettled = DurableDeferred.make("subagent-settled", {
  success: Schema.Literals(["answered", "failed"]),
});

export class StartSubagent extends Domain.Saga("StartSubagent", {
  key: SubagentId,
  input: { threadId: ThreadId, task: Schema.String },
  result: {
    childThreadId: ThreadId,
    outcome: Schema.Literals(["answered", "failed"]),
  },
}) {}

export const StartSubagentLive = StartSubagent.toLayer(
  Effect.succeed(
    Effect.fn(function* ({ key, threadId }) {
      const childThreadId = yield* Activity.make({
        name: "spawn",
        success: ThreadId,
        execute: Effect.succeed(ThreadId.make(`${threadId}/subagent/${key}`)),
      });

      const outcome = yield* DurableDeferred.await(SubagentSettled);

      return { childThreadId, outcome };
    })
  )
);

const PendingApproval = Schema.Struct({
  approvalId: ApprovalId,
  toolTaskId: ToolTaskId,
  toolName: Schema.String,
});

const SettledApproval = Schema.Struct({
  approvalId: ApprovalId,
  toolName: Schema.String,
  state: ApprovalState,
});

export const ThreadApprovals = Schema.Struct({
  pending: Schema.Array(PendingApproval),
  settled: Schema.Array(SettledApproval),
  allowedTools: Schema.Array(Schema.String),
  activity: ThreadActivity,
});
export type ThreadApprovals = typeof ThreadApprovals.Type;

const settle = (
  view: ThreadApprovals,
  approvalId: ApprovalId,
  toolName: string,
  state: ApprovalState
): ThreadApprovals => ({
  ...view,
  pending: view.pending.filter((entry) => entry.approvalId !== approvalId),
  settled: view.settled.some((entry) => entry.approvalId === approvalId)
    ? view.settled
    : [...view.settled, { approvalId, toolName, state }],
});

export class ThreadApprovalsView extends Domain.View(
  "ThreadApprovalsView",
  {
    from: [Approval, Thread],
    key: Thread,
    middleware: [AuthMiddleware],
    state: ThreadApprovals,
    initial: { pending: [], settled: [], allowedTools: [], activity: "idle" },
    keyOf: {
      Approval: ({ event }) => Thread.ref(event.threadId),
    },
    evolve: {
      ApprovalRequested: (view, event, { source }) =>
        view.pending.some((entry) => entry.approvalId === source.id)
          ? view
          : {
              ...view,
              pending: [
                ...view.pending,
                {
                  approvalId: source.id,
                  toolTaskId: event.toolTaskId,
                  toolName: event.toolName,
                },
              ],
            },
      ApprovalAnswered: (view, event, { source }) =>
        settle(view, source.id, event.toolName, settledState(event.decision)),
      ApprovalCancelled: (view, event, { source }) =>
        settle(view, source.id, event.toolName, "cancelled"),
      ToolAllowedForThread: (view, event) =>
        view.allowedTools.includes(event.toolName)
          ? view
          : { ...view, allowedTools: [...view.allowedTools, event.toolName] },
      ThreadActivityChanged: (view, event) => ({
        ...view,
        activity: event.activity,
      }),
    },
  },
  {
    description:
      "One thread's approvals: those waiting for an answer, those settled, and the tools it allows.",
  }
) {}

export const ThreadApprovalsViewLive = ThreadApprovalsView.toLayer(
  Effect.succeed(
    Effect.fn(function* () {
      yield* CurrentActor;
    })
  )
);

export class CairnSpike extends Domain.Model("CairnSpike", {
  aggregates: [Thread, Approval],
  decisions: [AnswerToolApprovalDecision],
  views: [ThreadApprovalsView],
  policies: [DeliverApprovalSignal],
  sagas: [StartSubagent],
}) {}

export const CairnSpikeHandlers = Layer.mergeAll(
  DeliverApprovalSignalLive,
  StartSubagentLive,
  ThreadApprovalsViewLive
);

export class CairnSpikeApi extends Domain.Api(
  "CairnSpikeApi",
  {
    model: CairnSpike,
    commands: ["AnswerToolApproval"],
    views: ["ThreadApprovalsView"],
    streams: [],
    queries: [],
  },
  { description: "What a paired device may do: answer approvals, watch them." }
) {}
