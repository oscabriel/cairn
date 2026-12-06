import type { Context as ChordContext } from "@earendil-works/chord/context";
import type {
  ConversationDocToken,
  ConversationId,
  DocumentObserver,
  JsonObject,
  WatchCall,
} from "@earendil-works/pi-durable";
import { Effect, Option, Queue, Stream } from "effect";

import { documentCall, durable, handOff } from "../brain/Durable.ts";
import type { DurableCallError, DurableRunner } from "../brain/Durable.ts";

export const awaitDoc = <T extends JsonObject, A>(
  observer: DocumentObserver,
  token: ConversationDocToken<T>,
  conversationId: ConversationId,
  pick: (value: Readonly<T> | null) => Option.Option<A>
): Effect.Effect<Option.Option<A>, DurableCallError> =>
  Stream.callback<Readonly<T> | null, DurableCallError>(
    (queue) =>
      Effect.gen(function* () {
        const watch = yield* Effect.acquireRelease(
          durable(
            "subagents.watch",
            async (context) =>
              await observer.watchDoc(token, conversationId, context)
          ),
          (handle) =>
            Effect.promise(async () => {
              await handle?.stop();
            })
        );

        if (watch === undefined) {
          yield* Queue.end(queue);
        } else {
          Queue.offerUnsafe(queue, watch.value);
          watch.start(
            handOff((call: WatchCall<Readonly<T>>) => {
              for (const value of Option.toArray(documentCall(call))) {
                Queue.offerUnsafe(queue, value);
              }
            })
          );
        }
      }),
    { bufferSize: 1, strategy: "sliding" }
  ).pipe(
    Stream.map(pick),
    Stream.filter(Option.isSome),
    Stream.map((found) => found.value),
    Stream.runHead
  );

export const runWait = async <A>(
  run: DurableRunner,
  wait: Effect.Effect<A, DurableCallError>,
  context: ChordContext
): Promise<A> => await run.promise(wait, { signal: context.abortSignal });
