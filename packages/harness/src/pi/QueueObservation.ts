import type { Context as ChordContext } from "@earendil-works/chord/context";
import { InboxDoc, LiveDoc } from "@earendil-works/pi-durable";
import type { ConversationId, Harness } from "@earendil-works/pi-durable";
import { Effect, Queue, Stream } from "effect";
import type { Cause } from "effect";

import {
  EMPTY_QUEUE,
  queueStateOf,
  sameQueueState,
} from "../transcript/QueueState.ts";
import type { QueueState } from "../transcript/QueueState.ts";
import { queuedRowsOf } from "../transcript/TranscriptQueue.ts";
import type { QueuedRow } from "../transcript/TranscriptQueue.ts";
import { durable } from "./Durable.ts";

type QueueSignal =
  | { readonly _tag: "Inbox"; readonly items: ReadonlyArray<QueuedRow> }
  | { readonly _tag: "Live"; readonly runLive: boolean };

interface Observed {
  readonly items: ReadonlyArray<QueuedRow>;
  readonly runLive: boolean;
  readonly shown: QueueState;
}

const observedAfter = (
  observed: Observed,
  signals: ReadonlyArray<QueueSignal>
): Observed => {
  let { items, runLive } = observed;

  for (const signal of signals) {
    if (signal._tag === "Inbox") {
      ({ items } = signal);
    } else {
      ({ runLive } = signal);
    }
  }

  return { items, runLive, shown: queueStateOf(items, runLive) };
};

const changesAfter = (
  observed: Observed,
  signals: ReadonlyArray<QueueSignal>
): readonly [Observed, ReadonlyArray<QueueState>] => {
  const next = observedAfter(observed, signals);

  return sameQueueState(observed.shown, next.shown)
    ? [{ ...next, shown: observed.shown }, []]
    : [next, [next.shown]];
};

export const observeQueueState = Effect.fnUntraced(function* (
  harness: Harness,
  conversationId: ConversationId
) {
  const signals = yield* Queue.unbounded<QueueSignal, Cause.Done>();
  const inbox = yield* Effect.acquireRelease(
    durable(
      "observe-queue-inbox",
      async (context: ChordContext) =>
        await harness.observeDoc(
          InboxDoc,
          conversationId,
          {
            advance: (call) => {
              if (call.kind === "value") {
                Queue.offerUnsafe(signals, {
                  _tag: "Inbox",
                  items: queuedRowsOf(call.value.items),
                });
              }
            },
            end: () => {
              Queue.endUnsafe(signals);
            },
          },
          context
        )
    ),
    (found) =>
      Effect.sync(() => {
        found?.detach();
      })
  );
  const live = yield* Effect.acquireRelease(
    durable(
      "observe-queue-run",
      async (context: ChordContext) =>
        await harness.observeDoc(
          LiveDoc,
          conversationId,
          {
            advance: (call) => {
              if (call.kind === "value") {
                Queue.offerUnsafe(signals, {
                  _tag: "Live",
                  runLive: call.value.run !== undefined,
                });
              }
            },
            end: () => {
              Queue.endUnsafe(signals);
            },
          },
          context
        )
    ),
    (found) =>
      Effect.sync(() => {
        found?.detach();
      })
  );

  if (inbox === undefined || live === undefined) {
    return Stream.succeed(EMPTY_QUEUE);
  }

  const items = queuedRowsOf(inbox.value.items);
  const runLive = live.value.run !== undefined;
  const first: Observed = {
    items,
    runLive,
    shown: queueStateOf(items, runLive),
  };

  return Stream.concat(
    Stream.succeed(first.shown),
    Stream.fromQueue(signals).pipe(
      Stream.mapAccumArray(() => first, changesAfter)
    )
  );
});
