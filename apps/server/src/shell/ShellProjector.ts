import { goalOf, goalTallyOf } from "@cairn/client-logic/GoalProgress";
import { byCardOrder } from "@cairn/client-logic/PendingRequests";
import type { RequestOrderKey } from "@cairn/client-logic/PendingRequests";
import { tallyOfRegistry } from "@cairn/client-logic/SubagentTally";
import { isAddedUserPart } from "@cairn/protocol/Attachments";
import type { ThreadId } from "@cairn/protocol/Ids";
import { GOAL_DOCUMENT } from "@cairn/protocol/Policy";
import { ThreadShell } from "@cairn/protocol/Shell";
import type {
  LatestVisibleMessage,
  PendingRuntimeRequest,
  RunFailureClass,
  ThreadActivity,
} from "@cairn/protocol/Shell";
import { NO_SUBAGENTS, SUBAGENTS_DOCUMENT } from "@cairn/protocol/Subagents";
import type { ConversationView } from "@cairn/protocol/Thread";
import {
  Array as Arr,
  Cause,
  Clock,
  Config,
  Context,
  DateTime,
  Duration,
  Effect,
  Layer,
  Match,
  Option,
  Predicate,
  Schema,
  Semaphore,
  Stream,
} from "effect";
import type { Equivalence } from "effect";

import { HarnessSeam } from "../brain/HarnessSeam.ts";
import type {
  HarnessError,
  HarnessEvent,
  LastRunFailure,
  LiveThreadState,
  PendingApproval,
  RunFailureInfo,
  RuntimeRequestUpdated,
} from "../brain/HarnessSeam.ts";
import { RunEnds } from "../brain/RunEnds.ts";
import { EventSink } from "./EventSink.ts";
import { ProjectorSignals } from "./ProjectorSignals.ts";
import type { ProjectorSignal } from "./ProjectorSignals.ts";
import { ReconciledEnds } from "./ReconciledEnds.ts";
import { emptyActivityPatch, ThreadActivityUpdate } from "./ShellCommands.ts";
import type { ThreadActivityPatch } from "./ShellCommands.ts";
import type { ShellStoreError } from "./ShellStoreError.ts";
import { isLiveThread, ThreadRows } from "./ThreadRows.ts";

export const PROJECTOR_WINDOW = Duration.millis(50);

const FLUSH_RETRY_DELAY = Duration.seconds(1);

const PREVIEW_LIMIT = 4096;

export type DerivedFields = Pick<
  ThreadShell,
  | "activity"
  | "activeRunId"
  | "latestRunRequestedAt"
  | "latestRunStartedAt"
  | "latestRunCompletedAt"
  | "queueLength"
  | "lastError"
  | "lastErrorClass"
  | "usageLimitResetAt"
  | "waitingFor"
  | "pendingRuntimeRequest"
  | "pendingCount"
  | "latestVisibleMessage"
  | "latestUserMessageAt"
  | "subagents"
  | "goal"
>;

export type RunOutcome = "completed" | "interrupted" | "failed";

export interface ThreadProjection {
  readonly fields: DerivedFields;
  readonly changed: Partial<DerivedFields>;
  readonly outcome: Option.Option<RunOutcome>;
  readonly approvals: ReadonlyArray<PendingRuntimeRequest>;
}

export const FAILURE_TEXT: Readonly<Record<RunFailureClass, string>> = {
  usage_limit:
    "The model plan's usage limit was reached. The thread can run again when the limit resets.",
  provider_error:
    "The model provider refused the request. Send again to retry.",
  transport_error:
    "The model provider could not be reached. Send again to retry.",
  brain_restart:
    "The brain restarted while the model was answering. Send again to retry.",
  unknown: "The run failed. Send again to retry.",
};

const BUSY: ReadonlySet<ThreadActivity> = new Set(["running", "waiting"]);

export const projectionOf = (
  shell: ThreadShell,
  approvals: Option.Option<ReadonlyArray<PendingRuntimeRequest>> = Option.none()
): ThreadProjection => ({
  fields: {
    activity: shell.activity,
    activeRunId: shell.activeRunId,
    latestRunRequestedAt: shell.latestRunRequestedAt,
    latestRunStartedAt: shell.latestRunStartedAt,
    latestRunCompletedAt: shell.latestRunCompletedAt,
    queueLength: shell.queueLength,
    lastError: shell.lastError,
    lastErrorClass: shell.lastErrorClass,
    usageLimitResetAt: shell.usageLimitResetAt,
    waitingFor: shell.waitingFor,
    pendingRuntimeRequest: shell.pendingRuntimeRequest,
    pendingCount: shell.pendingCount,
    latestVisibleMessage: shell.latestVisibleMessage,
    latestUserMessageAt: shell.latestUserMessageAt,
    subagents: shell.subagents,
    goal: shell.goal,
  },
  changed: {},
  outcome: Option.none(),
  approvals: Option.getOrElse(approvals, () =>
    Option.toArray(shell.pendingRuntimeRequest)
  ),
});

export const activityOf = (projection: ThreadProjection): ThreadActivity => {
  const { fields, outcome } = projection;

  if (Option.isSome(fields.activeRunId)) {
    return Option.isSome(fields.pendingRuntimeRequest) ? "waiting" : "running";
  }

  if (Option.isSome(outcome)) {
    return outcome.value === "failed" ? "failed" : "idle";
  }

  return BUSY.has(fields.activity) ? "idle" : fields.activity;
};

const withFields = (
  projection: ThreadProjection,
  changes: Partial<DerivedFields>
): ThreadProjection => {
  const next = {
    ...projection,
    fields: { ...projection.fields, ...changes },
    changed: { ...projection.changed, ...changes },
  };

  return { ...next, fields: { ...next.fields, activity: activityOf(next) } };
};

const orderKeyOf = (request: PendingRuntimeRequest): RequestOrderKey => ({
  id: request.id,
  kind: request.kind,
  askedAt: DateTime.toEpochMillis(request.createdAt),
});

const withApprovals = (
  projection: ThreadProjection,
  approvals: ReadonlyArray<PendingRuntimeRequest>
): ThreadProjection =>
  withFields(
    { ...projection, approvals },
    {
      pendingRuntimeRequest: Option.fromUndefinedOr(
        approvals.toSorted((a, b) =>
          byCardOrder(orderKeyOf(a), orderKeyOf(b))
        )[0]
      ),
      pendingCount: approvals.length,
    }
  );

const withQuestion = (
  projection: ThreadProjection,
  update: Pick<typeof RuntimeRequestUpdated.Type, "kind" | "status" | "route">
): ThreadProjection => {
  if (update.kind !== "user-input") {
    return projection;
  }

  if (update.status === "pending" && update.route === "parent") {
    return projection.fields.waitingFor === "parent"
      ? projection
      : withFields(projection, { waitingFor: "parent" });
  }

  return projection.fields.waitingFor === "parent"
    ? withFields(projection, { waitingFor: "none" })
    : projection;
};

const preview = (text: string) => text.slice(0, PREVIEW_LIMIT);

const isLater = (
  candidate: DateTime.Utc,
  current: Option.Option<DateTime.Utc>
) =>
  Option.match(current, {
    onNone: () => true,
    onSome: (time) => DateTime.isGreaterThanOrEqualTo(candidate, time),
  });

const failureFields = (
  projection: ThreadProjection,
  failure: Option.Option<RunFailureInfo>
): Partial<DerivedFields> => {
  const info = Option.getOrElse(failure, () => ({
    class: "unknown" as const,
    retryable: false,
    resetAt: Option.none<DateTime.Utc>(),
    plan: Option.none(),
  }));

  return {
    lastError: Option.some(FAILURE_TEXT[info.class]),
    lastErrorClass: Option.some(info.class),
    usageLimitResetAt: Option.orElse(
      info.resetAt,
      () => projection.fields.usageLimitResetAt
    ),
  };
};

export const applyHarnessEvent = (
  projection: ThreadProjection,
  event: HarnessEvent,
  now: DateTime.Utc
): ThreadProjection =>
  Match.valueTags(event, {
    ThreadEnsured: () => projection,
    SubagentUpdated: (updated) =>
      withFields(projection, { subagents: updated.tally }),
    SubagentTallyUpdated: (updated) =>
      withFields(projection, { subagents: updated.tally }),
    GoalUpdated: (updated) => withFields(projection, { goal: updated.tally }),
    RunStarted: (started) =>
      withFields(
        { ...projection, outcome: Option.none() },
        {
          activeRunId: Option.some(started.runId),
          latestRunStartedAt: Option.some(started.at),
          latestRunRequestedAt: isLater(
            started.at,
            projection.fields.latestRunRequestedAt
          )
            ? Option.some(started.at)
            : projection.fields.latestRunRequestedAt,
          lastError: Option.none(),
          lastErrorClass: Option.none(),
          usageLimitResetAt: Option.none(),
        }
      ),
    RunTerminal: (ended) => {
      const errorFields =
        ended.status === "failed"
          ? failureFields(projection, ended.failure)
          : {
              lastError: Option.none(),
              lastErrorClass: Option.none(),
              usageLimitResetAt: projection.fields.usageLimitResetAt,
            };

      return withFields(
        { ...projection, outcome: Option.some(ended.status) },
        {
          activeRunId: Option.none(),
          latestRunCompletedAt: Option.some(ended.at),
          waitingFor: "none",
          ...errorFields,
        }
      );
    },
    MessageCommitted: (message) =>
      withFields(projection, {
        latestVisibleMessage: Option.some({
          entryId: message.entryId,
          role: message.role,
          text: preview(message.text),
          at: message.at,
        }),
        latestUserMessageAt:
          message.role === "user"
            ? Option.some(message.at)
            : projection.fields.latestUserMessageAt,
        latestRunRequestedAt:
          message.role === "user"
            ? Option.some(message.at)
            : projection.fields.latestRunRequestedAt,
      }),
    QueueChanged: (queue) =>
      withFields(projection, { queueLength: queue.length }),
    RuntimeRequestUpdated: (update) => {
      const others = projection.approvals.filter(
        (approval) => approval.id !== update.id
      );

      if (update.status !== "pending" || update.route === "parent") {
        return withQuestion(withApprovals(projection, others), update);
      }

      return withQuestion(
        projection.approvals.some((approval) => approval.id === update.id)
          ? projection
          : withApprovals(projection, [
              ...projection.approvals,
              {
                id: update.id,
                kind: update.kind,
                createdAt: now,
                origin: Option.fromUndefinedOr(update.origin),
              },
            ]),
        update
      );
    },
    UsageUpdated: () => projection,
    CompactionStarted: () => projection,
    CompactionEnded: () => projection,
  });

export const applySignal = (
  projection: ThreadProjection,
  signal: ProjectorSignal
): ThreadProjection =>
  withFields(projection, {
    waitingFor:
      projection.fields.waitingFor === "parent"
        ? "parent"
        : Option.getOrElse(
            signal.patch.waitingFor,
            () => projection.fields.waitingFor
          ),
    usageLimitResetAt: Option.getOrElse(
      signal.patch.usageLimitResetAt,
      () => projection.fields.usageLimitResetAt
    ),
  });

const hasLiveWork = (state: LiveThreadState): boolean =>
  Option.isSome(state.runId) ||
  state.queueLength > 0 ||
  state.pendingApprovals.length > 0;

export const endedUnseen = (
  projection: ThreadProjection,
  live: Option.Option<LiveThreadState>
): boolean =>
  Option.isNone(Option.flatMap(live, (state) => state.runId)) &&
  (BUSY.has(projection.fields.activity) ||
    Option.isSome(projection.fields.activeRunId));

export const unseenFailureOf = (
  projection: ThreadProjection,
  live: Option.Option<LiveThreadState>
): Option.Option<LastRunFailure> =>
  endedUnseen(projection, live)
    ? Option.filter(
        Option.flatMap(live, (state) => state.lastRunFailure),
        (found) =>
          !Option.exists(found.at, (at) =>
            Option.exists(projection.fields.latestRunRequestedAt, (requested) =>
              DateTime.isLessThan(at, requested)
            )
          )
      )
    : Option.none();

export const reconciledEndOf = (
  failure: Option.Option<LastRunFailure>,
  runEnd: Option.Option<DateTime.Utc>,
  now: DateTime.Utc
): { readonly at: DateTime.Utc; readonly dated: "run" | "reconcile" } =>
  Option.match(
    Option.orElse(
      Option.flatMap(failure, (found) => found.at),
      () => runEnd
    ),
    {
      onNone: () => ({ at: now, dated: "reconcile" as const }),
      onSome: (at) => ({ at, dated: "run" as const }),
    }
  );

export const reconcileProjection = (
  projection: ThreadProjection,
  live: Option.Option<LiveThreadState>,
  runEnd: Option.Option<DateTime.Utc>,
  now: DateTime.Utc
): ThreadProjection => {
  const { fields } = projection;

  const runId = Option.flatMap(live, (state) => state.runId);

  const pending = Option.match(live, {
    onNone: (): ReadonlyArray<PendingApproval> => [],
    onSome: (state) => state.pendingApprovals,
  });

  const known = new Map(
    projection.approvals.map((approval) => [approval.id, approval])
  );

  const approvals = pending
    .filter((found) => found.route === "user")
    .map(
      (found): PendingRuntimeRequest =>
        known.get(found.id) ?? {
          id: found.id,
          kind: found.kind,
          createdAt: DateTime.makeUnsafe(found.askedAt),
          origin: found.origin,
        }
    );

  const asking = pending.some((found) => found.route === "parent");

  const ended = endedUnseen(projection, live);

  const failure = unseenFailureOf(projection, live);

  const kept: Partial<DerivedFields> = {
    activeRunId: runId,
    queueLength: Option.match(live, {
      onNone: () => 0,
      onSome: (state) => state.queueLength,
    }),
    waitingFor: asking ? "parent" : "none",
    latestRunCompletedAt: ended
      ? Option.some(reconciledEndOf(failure, runEnd, now).at)
      : fields.latestRunCompletedAt,
  };

  const changes = Option.match(failure, {
    onNone: () => kept,
    onSome: (found) => ({
      ...kept,
      ...failureFields(projection, Option.some(found.failure)),
    }),
  });

  return withApprovals(
    withFields(
      {
        ...projection,
        outcome: Option.isSome(failure) ? Option.some("failed") : Option.none(),
      },
      changes
    ),
    approvals
  );
};

const { fields: shellFields } = ThreadShell;

const sameTally = Schema.toEquivalence(shellFields.subagents);

const same = {
  activity: Schema.toEquivalence(shellFields.activity),
  activeRunId: Schema.toEquivalence(shellFields.activeRunId),
  time: Schema.toEquivalence(shellFields.latestRunStartedAt),
  queueLength: Schema.toEquivalence(shellFields.queueLength),
  lastError: Schema.toEquivalence(shellFields.lastError),
  lastErrorClass: Schema.toEquivalence(shellFields.lastErrorClass),
  waitingFor: Schema.toEquivalence(shellFields.waitingFor),
  pendingRuntimeRequest: Schema.toEquivalence(
    shellFields.pendingRuntimeRequest
  ),
  pendingCount: Schema.toEquivalence(shellFields.pendingCount),
  latestVisibleMessage: Schema.toEquivalence(shellFields.latestVisibleMessage),
  subagents: Schema.toEquivalence(shellFields.subagents),
  goal: Schema.toEquivalence(shellFields.goal),
};

const diff = <A>(
  equivalent: Equivalence.Equivalence<A>,
  before: A,
  after: A
): Option.Option<A> =>
  equivalent(before, after) ? Option.none() : Option.some(after);

export const rebase = (
  row: ThreadShell,
  projection: ThreadProjection
): ThreadProjection => {
  const fresh = projectionOf(row, Option.some(projection.approvals));

  if (Object.keys(projection.changed).length === 0) {
    return fresh;
  }

  const rebased: ThreadProjection = {
    ...projection,
    fields: { ...fresh.fields, ...projection.changed, activity: row.activity },
  };

  return {
    ...rebased,
    fields: { ...rebased.fields, activity: activityOf(rebased) },
  };
};

export const patchFor = (
  row: ThreadShell,
  projection: ThreadProjection
): Option.Option<ThreadActivityPatch> => {
  const { fields } = projection;

  const patch: ThreadActivityPatch = {
    ...emptyActivityPatch,
    activity: diff(same.activity, row.activity, fields.activity),
    activeRunId: diff(same.activeRunId, row.activeRunId, fields.activeRunId),
    latestRunRequestedAt: diff(
      same.time,
      row.latestRunRequestedAt,
      fields.latestRunRequestedAt
    ),
    latestRunStartedAt: diff(
      same.time,
      row.latestRunStartedAt,
      fields.latestRunStartedAt
    ),
    latestRunCompletedAt: diff(
      same.time,
      row.latestRunCompletedAt,
      fields.latestRunCompletedAt
    ),
    queueLength: diff(same.queueLength, row.queueLength, fields.queueLength),
    lastError: diff(same.lastError, row.lastError, fields.lastError),
    lastErrorClass: diff(
      same.lastErrorClass,
      row.lastErrorClass,
      fields.lastErrorClass
    ),
    usageLimitResetAt: diff(
      same.time,
      row.usageLimitResetAt,
      fields.usageLimitResetAt
    ),
    waitingFor: diff(same.waitingFor, row.waitingFor, fields.waitingFor),
    pendingRuntimeRequest: diff(
      same.pendingRuntimeRequest,
      row.pendingRuntimeRequest,
      fields.pendingRuntimeRequest
    ),
    pendingCount: diff(
      same.pendingCount,
      row.pendingCount,
      fields.pendingCount
    ),
    latestVisibleMessage: diff(
      same.latestVisibleMessage,
      row.latestVisibleMessage,
      fields.latestVisibleMessage
    ),
    latestUserMessageAt: diff(
      same.time,
      row.latestUserMessageAt,
      fields.latestUserMessageAt
    ),
    subagents: diff(same.subagents, row.subagents, fields.subagents),
    goal: diff(same.goal, row.goal, fields.goal),
  };

  const changes: ReadonlyArray<boolean> = [
    Option.isSome(patch.activity),
    Option.isSome(patch.activeRunId),
    Option.isSome(patch.latestRunRequestedAt),
    Option.isSome(patch.latestRunStartedAt),
    Option.isSome(patch.latestRunCompletedAt),
    Option.isSome(patch.queueLength),
    Option.isSome(patch.lastError),
    Option.isSome(patch.lastErrorClass),
    Option.isSome(patch.usageLimitResetAt),
    Option.isSome(patch.waitingFor),
    Option.isSome(patch.pendingRuntimeRequest),
    Option.isSome(patch.pendingCount),
    Option.isSome(patch.latestVisibleMessage),
    Option.isSome(patch.latestUserMessageAt),
    Option.isSome(patch.subagents),
    Option.isSome(patch.goal),
  ];

  return changes.includes(true) ? Option.some(patch) : Option.none();
};

const PreviewMessage = Schema.Struct({
  role: Schema.Literals(["user", "assistant"]),
  content: Schema.Union([
    Schema.String,
    Schema.Array(
      Schema.Struct({
        type: Schema.String,
        text: Schema.optionalKey(Schema.String),
      })
    ),
  ]),
  timestamp: Schema.Finite,
});

const decodePreviewMessage = Schema.decodeUnknownOption(PreviewMessage);

const MESSAGE_KINDS: ReadonlySet<string> = new Set([
  "pi.user",
  "cairn.user",
  "pi.assistant",
]);

export const latestMessageOf = (
  view: ConversationView
): Option.Option<LatestVisibleMessage> => {
  for (let index = view.entries.length - 1; index >= 0; index -= 1) {
    const entry = view.entries[index];

    if (entry !== undefined && MESSAGE_KINDS.has(entry.kind)) {
      const message = decodePreviewMessage(entry.model?.[0]);

      if (Option.isSome(message)) {
        const { content, role, timestamp } = message.value;

        const text = Schema.is(Schema.String)(content)
          ? content
          : content
              .flatMap((part) =>
                part.type === "text" &&
                part.text !== undefined &&
                !(role === "user" && isAddedUserPart(part.text))
                  ? [part.text]
                  : []
              )
              .join(role === "user" ? "\n\n" : "");

        return Option.some({
          entryId: entry.id,
          role,
          text: preview(text),
          at: DateTime.makeUnsafe(timestamp),
        });
      }
    }
  }

  return Option.none();
};

export interface ReconcileReport {
  readonly threads: number;
  readonly live: number;
  readonly patched: number;
}

const readFailed = (failure: ShellStoreError) =>
  Effect.logWarning("projector could not read a thread row").pipe(
    Effect.annotateLogs({
      event: "projector_read_failed",
      error: failure.message,
    })
  );

const emptyReport: ReconcileReport = { threads: 0, live: 0, patched: 0 };

const skipDefect =
  (tag: string, threadId: ThreadId) =>
  <E, R>(effect: Effect.Effect<void, E, R>) =>
    effect.pipe(
      Effect.catchCauseIf(
        (cause) => !Cause.hasInterruptsOnly(cause),
        (cause) =>
          Effect.logError("projector skipped an event").pipe(
            Effect.annotateLogs({
              event: "projector_event_skipped",
              tag,
              threadId,
              cause: Cause.pretty(cause),
            })
          )
      )
    );

const failedReconcile =
  (operation: string) => (failure: HarnessError | ShellStoreError) =>
    Effect.logError("projector reconcile failed").pipe(
      Effect.annotateLogs({
        event: "projector_reconcile_failed",
        operation,
        error: failure.message,
      }),
      Effect.as(emptyReport)
    );

export class ShellProjector extends Context.Service<
  ShellProjector,
  {
    readonly reconcile: Effect.Effect<ReconcileReport>;
    readonly flushAll: Effect.Effect<void>;
  }
>()("cairn/server/shell/ShellProjector") {
  static readonly layer = Layer.effect(
    ShellProjector,
    Effect.gen(function* () {
      const harness = yield* HarnessSeam;
      const sink = yield* EventSink;
      const rows = yield* ThreadRows;
      const signals = yield* ProjectorSignals;
      const reconciled = yield* ReconciledEnds;
      const runEnds = yield* RunEnds;
      const scope = yield* Effect.scope;

      const lock = yield* Semaphore.make(1);

      const hold = yield* Config.option(
        Config.Int("CAIRN_JUDGE_HOLD_PROJECTOR_MS")
      ).pipe(Effect.orElseSucceed(() => Option.none<number>()));

      const pending = new Map<ThreadId, ThreadProjection>();

      const scheduled = new Set<ThreadId>();
      const lastCommit = new Map<ThreadId, number>();

      const approvalMemory = new Map<
        ThreadId,
        ReadonlyArray<PendingRuntimeRequest>
      >();

      const loadRow = (threadId: ThreadId) =>
        rows
          .get(threadId)
          .pipe(
            Effect.map(Option.filter((row) => Option.isNone(row.deletedAt)))
          );

      const load = Effect.fnUntraced(function* (threadId: ThreadId) {
        const held = pending.get(threadId);

        if (held !== undefined) {
          return Option.some(held);
        }

        const row = yield* loadRow(threadId);

        return Option.map(row, (found) =>
          projectionOf(
            found.shell,
            Option.fromUndefinedOr(approvalMemory.get(threadId))
          )
        );
      });

      const inspectLive = harness.inspect.pipe(
        Effect.map(
          (states) =>
            new Map(states.map((state) => [state.threadId, state] as const))
        )
      );

      const commit = Effect.fnUntraced(function* (
        threadId: ThreadId,
        patch: ThreadActivityPatch
      ) {
        yield* sink.commitCommand(
          ThreadActivityUpdate.make({
            commandId: yield* sink.mintCommandId,
            threadId,
            patch,
          })
        );
        lastCommit.set(threadId, yield* Clock.currentTimeMillis);
      });

      const write = Effect.fnUntraced(function* (
        threadId: ThreadId,
        projection: ThreadProjection
      ) {
        approvalMemory.set(threadId, projection.approvals);

        const row = yield* loadRow(threadId);

        if (Option.isNone(row)) {
          return false;
        }

        const patch = patchFor(
          row.value.shell,
          rebase(row.value.shell, projection)
        );

        if (Option.isNone(patch)) {
          return false;
        }

        yield* commit(threadId, patch.value);

        return true;
      });

      const ignoreRejection = <A>(
        effect: Effect.Effect<
          A,
          ShellStoreError | Effect.Error<ReturnType<typeof sink.commitCommand>>
        >,
        fallback: A
      ) =>
        effect.pipe(
          Effect.catchTags({
            ShellTargetNotFound: () => Effect.succeed(fallback),
            ProjectWorkspaceConflictError: () => Effect.succeed(fallback),
            ShellCommandInvalid: () => Effect.succeed(fallback),
            ShellCommandConflict: () => Effect.succeed(fallback),
          })
        );

      const flushUnlocked = Effect.fnUntraced(function* (threadId: ThreadId) {
        const held = pending.get(threadId);

        if (held === undefined) {
          return false;
        }

        pending.delete(threadId);

        const projection = held;

        if (Option.isSome(hold) && Option.isSome(projection.outcome)) {
          yield* Effect.logInfo("projector holding").pipe(
            Effect.annotateLogs({ event: "projector_holding", threadId })
          );
          yield* Effect.sleep(Duration.millis(hold.value));
        }

        return yield* ignoreRejection(write(threadId, projection), false).pipe(
          Effect.as(false),
          Effect.catchTag("ShellStoreError", (failure) =>
            Effect.gen(function* () {
              yield* Effect.logWarning("projector commit failed").pipe(
                Effect.annotateLogs({
                  event: "projector_commit_failed",
                  threadId,
                  error: failure.message,
                })
              );

              if (!pending.has(threadId)) {
                pending.set(threadId, projection);
              }

              return true;
            })
          )
        );
      });

      const schedule = (
        threadId: ThreadId,
        delay: Duration.Duration
      ): Effect.Effect<void> =>
        Effect.suspend(() => {
          if (scheduled.has(threadId)) {
            return Effect.void;
          }

          scheduled.add(threadId);

          return Effect.gen(function* () {
            let wait = delay;

            while (true) {
              if (!Duration.isZero(wait)) {
                yield* Effect.sleep(wait);
              }

              const retry = yield* lock.withPermits(1)(
                Effect.suspend(() => {
                  scheduled.delete(threadId);

                  return flushUnlocked(threadId);
                })
              );

              if (!retry) {
                return;
              }

              scheduled.add(threadId);
              wait = FLUSH_RETRY_DELAY;
            }
          }).pipe(
            Effect.catchCause((cause) =>
              Effect.logError("projector flush failed").pipe(
                Effect.annotateLogs({
                  event: "projector_flush_failed",
                  threadId,
                  cause: String(cause),
                }),
                Effect.andThen(
                  Effect.sync(() => {
                    scheduled.delete(threadId);
                  })
                )
              )
            ),
            Effect.forkIn(scope),
            Effect.asVoid
          );
        });

      const touch = Effect.fnUntraced(function* (threadId: ThreadId) {
        const now = yield* Clock.currentTimeMillis;
        const last = lastCommit.get(threadId);
        const windowMillis = Duration.toMillis(PROJECTOR_WINDOW);

        const delay =
          last === undefined ? 0 : Math.max(0, last + windowMillis - now);

        yield* schedule(threadId, Duration.millis(delay));
      });

      const update = Effect.fnUntraced(function* (
        threadId: ThreadId,
        apply: (projection: ThreadProjection) => ThreadProjection
      ) {
        const loaded = yield* load(threadId);

        if (Option.isNone(loaded)) {
          return;
        }

        const next = apply(loaded.value);

        pending.set(threadId, next);

        yield* touch(threadId);
      });

      const onEvent = (event: HarnessEvent) =>
        Effect.gen(function* () {
          const now = yield* DateTime.now;

          yield* update(event.threadId, (projection) =>
            applyHarnessEvent(projection, event, now)
          );
        }).pipe(
          Effect.catchTag("ShellStoreError", readFailed),
          lock.withPermits(1),
          skipDefect(event._tag, event.threadId)
        );

      const onSignal = (signal: ProjectorSignal) =>
        update(signal.threadId, (projection) =>
          applySignal(projection, signal)
        ).pipe(
          Effect.catchTag("ShellStoreError", readFailed),
          lock.withPermits(1),
          skipDefect("ProjectorSignal", signal.threadId)
        );

      const flushAllUnlocked = Effect.gen(function* () {
        for (const threadId of Arr.fromIterable(pending.keys())) {
          if (yield* flushUnlocked(threadId)) {
            yield* schedule(threadId, FLUSH_RETRY_DELAY);
          }
        }
      });

      const snapshotOf = (threadId: ThreadId) =>
        harness.watch(threadId).pipe(
          Stream.take(1),
          Stream.runHead,
          Effect.map((frame) =>
            Option.flatMap(frame, (item) =>
              Predicate.isTagged(item, "Snapshot")
                ? Option.some(item.view)
                : Option.none()
            )
          ),
          Effect.timeout("2 seconds"),
          Effect.orElseSucceed(() => Option.none<ConversationView>())
        );

      const documentOf = (threadId: ThreadId, kind: string) =>
        harness
          .document(threadId, kind)
          .pipe(Effect.timeout("2 seconds"), Effect.option);

      const unseenRunEnd = (
        threadId: ThreadId,
        projection: ThreadProjection,
        ended: boolean
      ): Effect.Effect<Option.Option<DateTime.Utc>> =>
        ended
          ? Option.match(projection.fields.activeRunId, {
              onNone: () => Effect.succeedNone,
              onSome: (runId) => runEnds.endOf(threadId, runId),
            })
          : Effect.succeedNone;

      const reconcileThreads = Effect.fnUntraced(function* (
        only: Option.Option<ThreadId>,
        withMessages: boolean
      ) {
        yield* flushAllUnlocked;

        const live = yield* inspectLive;
        const now = yield* DateTime.now;

        const all = Option.match(only, {
          onNone: () => rows.listLive,
          onSome: (threadId) =>
            Effect.map(rows.get(threadId), (row) =>
              Option.toArray(Option.filter(row, isLiveThread))
            ),
        });

        const targets = yield* all;
        let patched = 0;

        const boot = Option.isNone(only);

        const parents = new Set(
          boot
            ? targets.flatMap((row) =>
                Option.toArray(
                  Option.map(
                    row.shell.lineage,
                    (lineage) => lineage.parentThreadId
                  )
                )
              )
            : []
        );

        for (const row of targets) {
          const threadId = row.shell.id;
          const state = Option.fromUndefinedOr(live.get(threadId));

          const before = projectionOf(
            row.shell,
            Option.fromUndefinedOr(approvalMemory.get(threadId))
          );

          const ended = endedUnseen(before, state);
          const runEnd = yield* unseenRunEnd(threadId, before, ended);

          let projection = reconcileProjection(before, state, runEnd, now);

          if (
            ended &&
            reconciledEndOf(unseenFailureOf(before, state), runEnd, now)
              .dated === "reconcile"
          ) {
            yield* reconciled.record(threadId, now);
          }

          const mayHaveMissed =
            BUSY.has(row.shell.activity) || Option.exists(state, hasLiveWork);

          const readMessage = withMessages && mayHaveMissed;

          const readTally =
            boot &&
            (parents.has(threadId) ||
              !sameTally(row.shell.subagents, NO_SUBAGENTS));

          const readGoal =
            boot &&
            Option.isNone(row.shell.lineage) &&
            (mayHaveMissed || Option.isSome(row.shell.goal));

          if (readGoal) {
            const goal = yield* documentOf(threadId, GOAL_DOCUMENT);

            if (Option.isSome(goal)) {
              projection = withFields(projection, {
                goal: goalTallyOf(goalOf(Option.getOrUndefined(goal.value))),
              });
            }
          }

          if (readTally) {
            const registry = yield* documentOf(threadId, SUBAGENTS_DOCUMENT);

            if (Option.isSome(registry)) {
              projection = withFields(projection, {
                subagents: tallyOfRegistry(
                  Option.getOrUndefined(registry.value)
                ),
              });
            }
          }

          if (readMessage) {
            const message = Option.flatMap(
              yield* snapshotOf(threadId),
              latestMessageOf
            );

            if (Option.isSome(message)) {
              projection = withFields(projection, {
                latestVisibleMessage: message,
                latestUserMessageAt:
                  message.value.role === "user"
                    ? Option.some(message.value.at)
                    : projection.fields.latestUserMessageAt,
              });
            }
          }

          const wrote = yield* ignoreRejection(
            write(threadId, projection),
            false
          );

          patched += wrote ? 1 : 0;
        }

        return { threads: targets.length, live: live.size, patched };
      });

      const reconcile = reconcileThreads(Option.none(), true).pipe(
        Effect.catchTags({
          HarnessError: failedReconcile("reconcile"),
          ShellStoreError: failedReconcile("reconcile"),
        }),
        lock.withPermits(1),
        Effect.withSpan("ShellProjector.reconcile")
      );

      yield* Stream.runForEach(harness.events, onEvent).pipe(
        Effect.forkScoped({ startImmediately: true })
      );
      yield* Stream.runForEach(signals.signals, onSignal).pipe(
        Effect.forkScoped({ startImmediately: true })
      );
      yield* Effect.yieldNow;
      yield* Effect.yieldNow;

      return ShellProjector.of({
        reconcile,
        flushAll: lock.withPermits(1)(flushAllUnlocked),
      });
    })
  );
}
