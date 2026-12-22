import { RecordRunState, Thread } from "@cairn/domain/aggregates/Thread";
import { RunRecorder } from "@cairn/harness/pi/RunRecorder";
import { Effect, Layer, Schedule } from "effect";

import { DomainAccess } from "../model/DomainAccess.ts";

export const RECORD_RETRY = Schedule.exponential("50 millis").pipe(
  Schedule.upTo({ times: 3 })
);

export const RunRecorderLive = Layer.effect(
  RunRecorder,
  Effect.gen(function* () {
    const access = yield* DomainAccess;

    return RunRecorder.of({
      record: Effect.fn("RunRecorder.record")(function* ({
        threadId,
        runId,
        report,
        commandId,
      }) {
        return yield* access
          .run(
            Effect.gen(function* () {
              const threads = yield* Thread;

              yield* threads.send(
                new RecordRunState({ threadId, runId, report }),
                { commandId }
              );

              return "recorded" as const;
            }).pipe(
              Effect.catchTags({
                CommandIdReused: () => Effect.succeed("recorded" as const),
                ThreadNotFound: () => Effect.succeed("no_thread" as const),
              })
            )
          )
          .pipe(
            Effect.retry(RECORD_RETRY),
            Effect.catchCause((cause) =>
              Effect.logWarning(
                "could not record a run state; it will be tried again",
                cause
              ).pipe(
                Effect.annotateLogs({ threadId, runId, report: report._tag }),
                Effect.as("failed" as const)
              )
            )
          );
      }),
    });
  })
);
