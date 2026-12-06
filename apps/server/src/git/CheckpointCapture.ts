import type { ThreadId } from "@cairn/protocol/Ids";
import {
  Context,
  DateTime,
  Effect,
  Layer,
  Match,
  Option,
  Schema,
  Semaphore,
  Stream,
} from "effect";

import type { HarnessEvent } from "../brain/HarnessSeam.ts";
import { HarnessSeam } from "../brain/HarnessSeam.ts";
import { Projects } from "../projects/Projects.ts";
import { isLiveThread, ThreadRows } from "../shell/ThreadRows.ts";
import { checkpointRef, checkpointRefsOf, Checkpoints } from "./Checkpoints.ts";
import type { CheckpointCommit, CheckpointPoint } from "./Checkpoints.ts";
import { Diffs, workspaceOf } from "./Diffs.ts";

export const MAX_ENTRY_FILES = 500;

export const CHECKPOINT_ENTRY_KIND = "cairn.checkpoint";

export const CheckpointEntryData = Schema.Struct({
  turn: Schema.Int,
  ref: Schema.String,
  headOid: Schema.NullOr(Schema.String),
  capturedAt: Schema.Int,
  files: Schema.Array(
    Schema.Struct({
      path: Schema.String,
      additions: Schema.Int,
      deletions: Schema.Int,
    })
  ),
  moreFiles: Schema.Int,
  userEntryId: Schema.optionalKey(Schema.Int),
});

export type CheckpointEntryData = typeof CheckpointEntryData.Type;

export class CheckpointEntryError extends Schema.TaggedError<CheckpointEntryError>()(
  "CheckpointEntryError",
  {
    message: Schema.String,
    threadId: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  }
) {}

export class CheckpointEntries extends Context.Service<
  CheckpointEntries,
  {
    write(
      threadId: ThreadId,
      requestId: string,
      data: CheckpointEntryData
    ): Effect.Effect<void, CheckpointEntryError>;
  }
>()("cairn/server/git/CheckpointEntries") {
  static readonly layerNone = Layer.succeed(
    CheckpointEntries,
    CheckpointEntries.of({ write: () => Effect.void })
  );
}

export const checkpointRequestId = (threadId: ThreadId, turn: number) =>
  `cairn-checkpoint:${threadId}:${String(turn)}`;

export interface EndTurnPlan {
  readonly turn: number;
  readonly existing: Option.Option<CheckpointCommit>;
}

export const planEndTurn = (
  captured: ReadonlyArray<CheckpointCommit>,
  runId: string
): EndTurnPlan => {
  const existing = Option.fromNullishOr(
    captured.find(
      (found) =>
        Option.contains(found.runId, runId) &&
        Option.contains(found.point, "end")
    )
  );

  return {
    turn: Option.match(existing, {
      onNone: () => Math.max(0, ...captured.map((found) => found.turn)) + 1,
      onSome: (found) => found.turn,
    }),
    existing,
  };
};

export const missedRunEnd = (
  captured: ReadonlyArray<CheckpointCommit>,
  completedAtMillis: number
) => {
  if (captured.length === 0) {
    return false;
  }

  const newest = Math.max(
    Number.NEGATIVE_INFINITY,
    ...captured.flatMap((found) =>
      Option.contains(found.point, "end") ? [found.capturedAtSeconds] : []
    )
  );

  return newest < Math.floor(completedAtMillis / 1000);
};

const logged = (operation: string, threadId: ThreadId) =>
  Effect.catchCause((cause) =>
    Effect.logWarning("checkpoint capture failed").pipe(
      Effect.annotateLogs({
        event: "checkpoint_capture_failed",
        operation,
        threadId,
        cause: String(cause),
      }),
      Effect.as(Option.none<CheckpointCommit>())
    )
  );

export class CheckpointCapture extends Context.Service<
  CheckpointCapture,
  {
    runStarted(
      threadId: ThreadId,
      runId: string
    ): Effect.Effect<Option.Option<CheckpointCommit>>;
    runEnded(
      threadId: ThreadId,
      runId: string,
      userEntryId: Option.Option<number>
    ): Effect.Effect<Option.Option<CheckpointCommit>>;
    readonly repair: Effect.Effect<void>;
  }
>()("cairn/server/git/CheckpointCapture") {
  static readonly layerNoDeps = Layer.effect(
    CheckpointCapture,
    Effect.gen(function* () {
      const checkpoints = yield* Checkpoints;
      const diffs = yield* Diffs;
      const entries = yield* CheckpointEntries;
      const rows = yield* ThreadRows;
      const projects = yield* Projects;

      const locks = new Map<string, Semaphore.Semaphore>();

      const lockOf = (threadId: ThreadId) => {
        const found = locks.get(threadId);

        if (found !== undefined) {
          return found;
        }

        const made = Semaphore.makeUnsafe(1);
        locks.set(threadId, made);

        return made;
      };

      const folderOf = Effect.fnUntraced(function* (threadId: ThreadId) {
        const workspace = yield* workspaceOf(rows, projects, threadId);

        if (workspace.kind !== "folder") {
          return Option.none<string>();
        }

        return (yield* checkpoints.isRepository(workspace.cwd))
          ? Option.some(workspace.cwd)
          : Option.none<string>();
      });

      const captureAt = Effect.fnUntraced(function* (
        cwd: string,
        threadId: ThreadId,
        turn: number,
        runId: string,
        point: CheckpointPoint
      ) {
        const captured = yield* checkpoints.capture({
          cwd,
          ref: checkpointRef(threadId, turn),
          runId,
          point,
        });

        yield* Effect.logInfo("checkpoint captured").pipe(
          Effect.annotateLogs({
            event: "checkpoint_captured",
            threadId,
            turn,
            point,
          })
        );

        return captured;
      });

      const writeEntry = Effect.fnUntraced(function* (
        cwd: string,
        threadId: ThreadId,
        captured: ReadonlyArray<CheckpointCommit>,
        checkpoint: CheckpointCommit,
        userEntryId: Option.Option<number>
      ) {
        const previous = captured.findLast(
          (found) => found.turn < checkpoint.turn
        );

        const files =
          previous === undefined
            ? []
            : (yield* diffs.summary(cwd, previous.ref, checkpoint.ref)).files;

        yield* entries.write(
          threadId,
          checkpointRequestId(threadId, checkpoint.turn),
          {
            turn: checkpoint.turn,
            ref: checkpoint.ref,
            headOid: Option.getOrNull(checkpoint.headOid),
            capturedAt: checkpoint.capturedAtSeconds * 1000,
            files: files.slice(0, MAX_ENTRY_FILES).map((file) => ({
              path: file.path,
              additions: file.additions,
              deletions: file.deletions,
            })),
            moreFiles: Math.max(0, files.length - MAX_ENTRY_FILES),
            ...Option.match(userEntryId, {
              onNone: () => ({}),
              onSome: (id) => ({ userEntryId: id }),
            }),
          }
        );
      });

      const runStarted = Effect.fn("CheckpointCapture.runStarted")(
        function* (threadId: ThreadId, runId: string) {
          const cwd = yield* folderOf(threadId);

          if (Option.isNone(cwd)) {
            return Option.none<CheckpointCommit>();
          }

          const captured = yield* checkpoints.list(
            cwd.value,
            checkpointRefsOf(threadId)
          );

          if (captured.length > 0) {
            return Option.none<CheckpointCommit>();
          }

          return Option.some(
            yield* captureAt(cwd.value, threadId, 0, runId, "start")
          );
        },
        (effect, threadId) =>
          lockOf(threadId)
            .withPermits(1)(effect)
            .pipe(logged("runStarted", threadId))
      );

      const endUnlocked = Effect.fnUntraced(function* (
        threadId: ThreadId,
        runId: string,
        userEntryId: Option.Option<number>
      ) {
        const cwd = yield* folderOf(threadId);

        if (Option.isNone(cwd)) {
          return Option.none<CheckpointCommit>();
        }

        const refs = checkpointRefsOf(threadId);
        const before = yield* checkpoints.list(cwd.value, refs);
        const plan = planEndTurn(before, runId);

        const checkpoint = Option.isSome(plan.existing)
          ? plan.existing.value
          : yield* captureAt(cwd.value, threadId, plan.turn, runId, "end");

        const captured = Option.isSome(plan.existing)
          ? before
          : [...before, checkpoint];

        yield* writeEntry(
          cwd.value,
          threadId,
          captured,
          checkpoint,
          userEntryId
        );

        return Option.some(checkpoint);
      });

      const runEnded = Effect.fn("CheckpointCapture.runEnded")(
        function* (
          threadId: ThreadId,
          runId: string,
          userEntryId: Option.Option<number>
        ) {
          return yield* endUnlocked(threadId, runId, userEntryId);
        },
        (effect, threadId) =>
          lockOf(threadId)
            .withPermits(1)(effect)
            .pipe(logged("runEnded", threadId))
      );

      const repairThread = Effect.fnUntraced(function* (
        threadId: ThreadId,
        completedAt: Option.Option<DateTime.Utc>
      ) {
        const cwd = yield* folderOf(threadId);

        if (Option.isNone(cwd)) {
          return;
        }

        const swept = yield* checkpoints.sweepScratch(cwd.value);

        if (swept > 0) {
          yield* Effect.logInfo("checkpoint scratch index swept").pipe(
            Effect.annotateLogs({
              event: "checkpoint_scratch_swept",
              threadId,
              files: swept,
            })
          );
        }

        if (Option.isNone(completedAt)) {
          return;
        }

        const completedMillis = DateTime.toEpochMillis(completedAt.value);

        const captured = yield* checkpoints.list(
          cwd.value,
          checkpointRefsOf(threadId)
        );

        const newestEnd = Option.fromNullishOr(
          captured.findLast((found) => Option.contains(found.point, "end"))
        );

        if (Option.isSome(newestEnd)) {
          yield* lockOf(threadId).withPermits(1)(
            writeEntry(
              cwd.value,
              threadId,
              captured,
              newestEnd.value,
              Option.none()
            )
          );
        }

        if (missedRunEnd(captured, completedMillis)) {
          yield* runEnded(
            threadId,
            `repair-${String(completedMillis)}`,
            Option.none()
          );
        }
      });

      const repair = Effect.gen(function* () {
        const live = yield* rows.listLive;

        yield* Effect.forEach(
          live.filter(isLiveThread),
          (row) =>
            Option.isSome(row.shell.activeRunId)
              ? Effect.void
              : repairThread(row.shell.id, row.shell.latestRunCompletedAt).pipe(
                  logged("repair", row.shell.id)
                ),
          { discard: true }
        );
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("checkpoint repair failed").pipe(
            Effect.annotateLogs({
              event: "checkpoint_repair_failed",
              cause: String(cause),
            })
          )
        ),
        Effect.withSpan("CheckpointCapture.repair")
      );

      return CheckpointCapture.of({ runStarted, runEnded, repair });
    })
  );

  static readonly layer = Layer.effect(
    CheckpointCapture,
    Effect.gen(function* () {
      const harness = yield* HarnessSeam;
      const capture = yield* CheckpointCapture;
      const scope = yield* Effect.scope;

      const lastUser = new Map<string, number>();

      const fork = (effect: Effect.Effect<unknown>) =>
        Effect.forkIn(effect, scope, { startImmediately: true }).pipe(
          Effect.asVoid
        );

      const onEvent = (event: HarnessEvent) =>
        Match.value(event).pipe(
          Match.tag("MessageCommitted", (committed) =>
            Effect.sync(() => {
              if (committed.role === "user") {
                lastUser.set(committed.threadId, committed.entryId);
              }
            })
          ),
          Match.tag("RunStarted", (started) =>
            fork(capture.runStarted(started.threadId, String(started.runId)))
          ),
          Match.tag("RunTerminal", (ended) =>
            fork(
              capture.runEnded(
                ended.threadId,
                String(ended.runId),
                Option.fromNullishOr(lastUser.get(ended.threadId))
              )
            )
          ),
          Match.orElse(() => Effect.void)
        );

      yield* Stream.runForEach(harness.events, onEvent).pipe(
        Effect.forkScoped({ startImmediately: true })
      );
      yield* Effect.yieldNow;

      return capture;
    })
  ).pipe(
    Layer.provide(this.layerNoDeps),
    Layer.provide(Diffs.layer),
    Layer.provide(Checkpoints.layer)
  );
}
