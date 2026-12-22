import type { Scope } from "effect";
import { Context, Effect, Layer, PubSub, Ref, Semaphore, Stream } from "effect";

export const DEFAULT_SLOTS = 4;

export const ONE_SHOT_SLOTS = 2;

const without = (list: ReadonlyArray<string>, id: string) => {
  const index = list.indexOf(id);

  return index === -1 ? list : list.toSpliced(index, 1);
};

export interface SlotWait {
  readonly sessionId: string;
  readonly waiting: boolean;
}

export class ClaudeSlots extends Context.Service<
  ClaudeSlots,
  {
    acquire(sessionId: string): Effect.Effect<void>;
    readonly takeOneShot: Effect.Effect<void, never, Scope.Scope>;
    release(sessionId: string): Effect.Effect<void>;
    readonly size: Effect.Effect<number>;
    resize(permits: number): Effect.Effect<void>;
    readonly waiting: Effect.Effect<ReadonlyArray<string>>;
    readonly generating: Effect.Effect<ReadonlyArray<string>>;
    readonly waits: Stream.Stream<SlotWait>;
  }
>()("cairn/bridge/ClaudeSlots") {
  static readonly layer: Layer.Layer<ClaudeSlots> = Layer.effect(
    ClaudeSlots,
    Effect.gen(function* () {
      let permits = DEFAULT_SLOTS;

      const semaphore = yield* Semaphore.make(permits);
      const oneShots = yield* Semaphore.make(Math.min(ONE_SHOT_SLOTS, permits));
      const waitingRef = yield* Ref.make<ReadonlyArray<string>>([]);
      const holders = yield* Ref.make<ReadonlyArray<string>>([]);
      const changes = yield* PubSub.unbounded<SlotWait>();

      const setWaiting = (sessionId: string, waiting: boolean) =>
        Effect.andThen(
          Ref.update(waitingRef, (list) =>
            waiting ? [...list, sessionId] : without(list, sessionId)
          ),
          PubSub.publish(changes, { sessionId, waiting })
        );

      const acquire = Effect.fn("ClaudeSlots.acquire")(function* (
        sessionId: string
      ) {
        const immediate = yield* Semaphore.takeIfAvailable(semaphore, 1);

        yield* Effect.uninterruptibleMask((restore) =>
          Effect.gen(function* () {
            if (!immediate) {
              yield* setWaiting(sessionId, true);
              yield* restore(Semaphore.take(semaphore, 1)).pipe(
                Effect.ensuring(setWaiting(sessionId, false))
              );
            }

            yield* Ref.update(holders, (list) => [...list, sessionId]);
          })
        );
      });

      const release = Effect.fn("ClaudeSlots.release")(function* (
        sessionId: string
      ) {
        const held = yield* Ref.modify(holders, (list) =>
          list.includes(sessionId)
            ? [true, without(list, sessionId)]
            : [false, list]
        );

        if (held) {
          yield* Semaphore.release(semaphore, 1);
        }
      });

      const resize = Effect.fn("ClaudeSlots.resize")(function* (size: number) {
        permits = Math.max(1, Math.trunc(size));
        yield* Semaphore.resize(semaphore, permits);
        yield* Semaphore.resize(oneShots, Math.min(ONE_SHOT_SLOTS, permits));
      });

      return ClaudeSlots.of({
        acquire,
        takeOneShot: Semaphore.takeScoped(oneShots, 1),
        release,
        size: Effect.sync(() => permits),
        resize,
        waiting: Ref.get(waitingRef),
        generating: Ref.get(holders),
        waits: Stream.fromPubSub(changes),
      });
    })
  );
}
