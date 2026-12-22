import type { RunReport } from "@cairn/domain/aggregates/Thread";
import type { RunId, ThreadId } from "@cairn/domain/Ids";
import {
  Cause,
  Context,
  DateTime,
  Duration,
  Effect,
  Layer,
  Option,
  Queue,
  Ref,
  Schedule,
  Semaphore,
} from "effect";

import type { PiDurableError } from "./Durable.ts";
import { PiHarness, runIdOfTask } from "./PiHarness.ts";
import { isEnded, RunLedger } from "./RunLedger.ts";
import type { RunTask } from "./RunLedger.ts";
import { RunRecorder } from "./RunRecorder.ts";
import type { RunRecording } from "./RunRecorder.ts";
import {
  receiptOfUsage,
  runUsageOf,
  settlementOf,
  successorIn,
  UNPRICED_RECEIPT,
} from "./RunSettlement.ts";

export const SETTLE_SWEEP = Duration.minutes(1);

export const SETTLE_RETRY = Duration.seconds(2);

export const runCommandId = (
  threadId: ThreadId,
  runId: RunId,
  phase: "started" | "settled"
): string => `pi-run:${threadId}:${runId}:${phase}`;

type Successors = ReadonlyMap<number, Option.Option<RunId>>;

type Progress = "open" | "settled" | "failed";

const atOr = (millis: Option.Option<number>, now: DateTime.Utc) =>
  Option.getOrElse(Option.flatMap(millis, DateTime.make), () => now);

export type RunRepair = "live" | "settled" | "failed";

export class RunSettler extends Context.Service<
  RunSettler,
  {
    observe(committed: ReadonlyArray<RunTask>): Effect.Effect<void>;
    readonly catchUp: Effect.Effect<"done" | "behind", PiDurableError>;
    repair(
      threadId: ThreadId,
      runId: RunId
    ): Effect.Effect<RunRepair, PiDurableError>;
  }
>()("cairn/harness/pi/RunSettler") {
  static readonly layerNoDeps = Layer.effect(
    RunSettler,
    Effect.gen(function* () {
      const pi = yield* PiHarness;
      const ledger = yield* RunLedger;
      const recorder = yield* RunRecorder;
      const turn = yield* Semaphore.make(1);
      const wakes = yield* Queue.sliding<true>(1);
      const successors = yield* Ref.make<Successors>(new Map());
      const started = yield* Ref.make<ReadonlySet<number>>(new Set());

      const receiptFor = (threadId: ThreadId, taskId: number) =>
        pi.readEntries(threadId).pipe(
          Effect.map((entries) => receiptOfUsage(runUsageOf(entries, taskId))),
          Effect.catchCause((cause) =>
            Effect.logWarning("could not price a run", cause).pipe(
              Effect.annotateLogs({ threadId, taskId }),
              Effect.as(UNPRICED_RECEIPT)
            )
          )
        );

      const record = (
        threadId: ThreadId,
        runId: RunId,
        report: RunReport
      ): Effect.Effect<RunRecording> =>
        recorder.record({
          threadId,
          runId,
          report,
          commandId: runCommandId(
            threadId,
            runId,
            report._tag === "Started" ? "started" : "settled"
          ),
        });

      const successorOf = Effect.fnUntraced(function* (
        run: RunTask,
        read: ReadonlyArray<RunTask>
      ) {
        return Option.getOrElse(
          Option.fromUndefinedOr((yield* Ref.get(successors)).get(run.id)),
          () => successorIn(read, run)
        );
      });

      const recordSettled = Effect.fnUntraced(function* (
        threadId: ThreadId,
        run: RunTask,
        read: ReadonlyArray<RunTask>
      ) {
        const settlement = settlementOf(run);

        if (Option.isNone(settlement)) {
          return "open" as const;
        }

        const recording = yield* record(threadId, runIdOfTask(run.id), {
          _tag: "Settled",
          at: atOr(run.endedAt, yield* DateTime.now),
          ...settlement.value,
          receipt: yield* receiptFor(threadId, run.id),
          continuedBy: yield* successorOf(run, read),
        });

        return recording === "failed" ? "failed" : "settled";
      });

      const recordStarted = Effect.fnUntraced(function* (
        threadId: ThreadId,
        run: RunTask
      ) {
        if ((yield* Ref.get(started)).has(run.id)) {
          return "recorded" as const;
        }

        const recording = yield* record(threadId, runIdOfTask(run.id), {
          _tag: "Started",
          at: atOr(run.startedAt, yield* DateTime.now),
        });

        if (recording === "recorded") {
          yield* Ref.update(started, (ids) => new Set([...ids, run.id]));
        }

        return recording;
      });

      const advance = Effect.fnUntraced(function* (
        run: RunTask,
        read: ReadonlyArray<RunTask>
      ): Effect.fn.Return<Progress, PiDurableError> {
        const threadId = yield* ledger.threadOf(run.conversationId);

        if (Option.isNone(threadId)) {
          return "settled";
        }

        const start = yield* recordStarted(threadId.value, run);

        if (start === "recorded") {
          return yield* recordSettled(threadId.value, run, read);
        }

        return start === "failed" ? "failed" : "settled";
      });

      const pass = Effect.gen(function* () {
        const hinted = yield* Ref.get(successors);
        const read = yield* ledger.unsettled;
        const behind = new Set<number>();
        const settled = new Set<number>();

        for (const run of read) {
          if (behind.has(run.conversationId)) {
            continue;
          }

          const progress = yield* advance(run, read);

          if (progress === "settled") {
            settled.add(run.id);
          }

          if (progress === "failed") {
            behind.add(run.conversationId);
          }
        }

        yield* ledger.settle(read, settled);

        const open = new Set(
          read.flatMap((run) => (settled.has(run.id) ? [] : [run.id]))
        );

        yield* Ref.update(
          started,
          (ids) => new Set([...ids].filter((id) => open.has(id)))
        );
        yield* Ref.update(
          successors,
          (known) =>
            new Map(
              [...known].filter(([id]) => open.has(id) || !hinted.has(id))
            )
        );

        return behind.size > 0 ? ("behind" as const) : ("done" as const);
      });

      const catchUp = turn.withPermit(pass);

      const observe = Effect.fn("RunSettler.observe")(function* (
        committed: ReadonlyArray<RunTask>
      ) {
        yield* Ref.update(
          successors,
          (known) =>
            new Map([
              ...known,
              ...committed
                .filter(isEnded)
                .map((run) => [run.id, successorIn(committed, run)] as const),
            ])
        );
        yield* Queue.offer(wakes, true);
      });

      const repair = Effect.fn("RunSettler.repair")(
        function* (
          threadId: ThreadId,
          runId: RunId
        ): Effect.fn.Return<RunRepair, PiDurableError> {
          const run = yield* ledger.find(runId);

          if (Option.isNone(run)) {
            const recording = yield* record(threadId, runId, {
              _tag: "Settled",
              at: yield* DateTime.now,
              outcome: "failed",
              errorClass: Option.some("brain_restart"),
              errorDetail: Option.none(),
              receipt: UNPRICED_RECEIPT,
              continuedBy: Option.none(),
            });

            return recording === "failed" ? "failed" : "settled";
          }

          const progress = yield* recordSettled(
            threadId,
            run.value,
            yield* ledger.unsettled
          );

          return progress === "open" ? "live" : progress;
        },
        (effect) => turn.withPermit(effect)
      );

      const catchUpOnWake = Effect.gen(function* () {
        const progress = yield* catchUp.pipe(
          Effect.catchCauseIf(
            (cause) => !Cause.hasInterruptsOnly(cause),
            (cause) =>
              Effect.logWarning(
                "could not catch up with finished runs; trying again",
                cause
              ).pipe(Effect.as("behind" as const))
          )
        );

        yield* Effect.timeoutOption(
          Queue.take(wakes),
          progress === "behind" ? SETTLE_RETRY : SETTLE_SWEEP
        );
      });

      yield* Effect.forkScoped(Effect.repeat(catchUpOnWake, Schedule.forever));

      return RunSettler.of({ observe, catchUp, repair });
    })
  );
}
