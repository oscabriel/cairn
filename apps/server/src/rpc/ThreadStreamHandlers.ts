import { Internal, NotFound, Unavailable } from "@cairn/protocol/Errors";
import type { ThreadId } from "@cairn/protocol/Ids";
import { CairnRpcs } from "@cairn/protocol/Rpc";
import type {
  EntryInput,
  HistoryInput,
  SubscribeThreadInput,
} from "@cairn/protocol/Thread";
import { Duration, Effect, Layer, Option, Schedule, Stream } from "effect";

import type { HarnessError } from "../brain/HarnessSeam.ts";
import { HarnessSeam } from "../brain/HarnessSeam.ts";
import { LaunchStore } from "../threads/LaunchStore.ts";
import type { LaunchStoreError } from "../threads/LaunchStore.ts";
import { LaunchWait } from "../threads/Threads.ts";

const LAUNCH_POLL = Duration.millis(100);

const MISSING: Partial<Record<HarnessError["reason"], NotFound["resource"]>> = {
  thread_not_found: "thread",
  entry_not_found: "entry",
  submission_not_found: "submission",
  approval_not_found: "approval",
};

export const toLookupError = (
  failure: HarnessError,
  id: string
): NotFound | Unavailable | Internal => {
  const resource = MISSING[failure.reason];

  if (resource !== undefined) {
    return new NotFound({ message: failure.message, resource, id });
  }

  if (failure.reason === "unavailable") {
    return new Unavailable({ message: failure.message });
  }

  return new Internal({
    message: `The thread request failed inside the brain: ${failure.message}`,
  });
};

const launchesUnavailable = (failure: LaunchStoreError) =>
  new Unavailable({
    message: `The thread stream could not read the thread's launch: ${failure.message}`,
  });

export const threadStreamHandlers = Effect.gen(function* () {
  const seam = yield* HarnessSeam;
  const launches = yield* LaunchStore;

  const untilLaunched = Effect.fn("ThreadStreamHandlers.untilLaunched")(
    function* (threadId: ThreadId) {
      const pending = yield* launches
        .byThread(threadId)
        .pipe(Effect.mapError(launchesUnavailable));

      if (Option.isNone(pending)) {
        return;
      }

      const wait = yield* LaunchWait;

      const ended = launches.byThread(threadId).pipe(
        Effect.repeat({
          until: Option.isNone,
          schedule: Schedule.spaced(LAUNCH_POLL),
        }),
        Effect.mapError(launchesUnavailable)
      );

      const ensured = seam
        .whenEnsured(threadId)
        .pipe(Effect.mapError((failure) => toLookupError(failure, threadId)));

      yield* Effect.raceFirst(ensured, Effect.asVoid(ended)).pipe(
        Effect.timeoutOption(wait)
      );
    }
  );

  return {
    subscribe: (input: SubscribeThreadInput) =>
      Stream.unwrap(
        untilLaunched(input.threadId).pipe(
          Effect.as(
            seam
              .watch(input.threadId)
              .pipe(
                Stream.mapError((failure) =>
                  toLookupError(failure, input.threadId)
                )
              )
          )
        )
      ),
    history: (input: HistoryInput) =>
      seam
        .history(input.threadId, {
          before: input.before,
          limit: input.limit,
        })
        .pipe(
          Effect.mapError((failure) => toLookupError(failure, input.threadId))
        ),
    entry: (input: EntryInput) =>
      seam
        .entry(input.threadId, input.entryId)
        .pipe(
          Effect.mapError((failure) =>
            toLookupError(failure, `${input.threadId}/${input.entryId}`)
          )
        ),
  };
});

export const ThreadStreamHandlers = {
  layer: Layer.mergeAll(
    CairnRpcs.toLayerHandler(
      "thread.subscribe",
      Effect.map(threadStreamHandlers, (handlers) => handlers.subscribe)
    ),
    CairnRpcs.toLayerHandler(
      "thread.history",
      Effect.map(threadStreamHandlers, (handlers) => handlers.history)
    ),
    CairnRpcs.toLayerHandler(
      "thread.entry",
      Effect.map(threadStreamHandlers, (handlers) => handlers.entry)
    )
  ),
};
