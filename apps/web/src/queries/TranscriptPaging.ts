import {
  Context,
  Deferred,
  Effect,
  Layer,
  Option,
  Queue,
  Ref,
  Schema,
} from "effect";
import type { Scope } from "effect";

import { transcriptKeyOf } from "./TranscriptState.ts";
import type { TranscriptKey } from "./TranscriptState.ts";

export const PageOutcome = Schema.Literals(["loaded", "failed", "nothing"]);

export type PageOutcome = typeof PageOutcome.Type;

export type TranscriptSignal =
  | { readonly _tag: "Frame"; readonly data: string | Uint8Array }
  | {
      readonly _tag: "LoadEarlier";
      readonly through: Option.Option<number>;
      readonly outcome: Deferred.Deferred<PageOutcome>;
    };

type Listeners = ReadonlyMap<
  string,
  ReadonlyArray<Queue.Queue<TranscriptSignal>>
>;

export class TranscriptPaging extends Context.Service<
  TranscriptPaging,
  {
    listen(
      key: TranscriptKey,
      signals: Queue.Queue<TranscriptSignal>
    ): Effect.Effect<void, never, Scope.Scope>;
    loadEarlier(key: TranscriptKey): Effect.Effect<PageOutcome>;
    loadThrough(key: TranscriptKey, offset: number): Effect.Effect<PageOutcome>;
  }
>()("cairn/web/queries/TranscriptPaging") {
  static readonly layer = Layer.effect(
    TranscriptPaging,
    Effect.gen(function* () {
      const listeners = yield* Ref.make<Listeners>(new Map());

      const listen = Effect.fn("TranscriptPaging.listen")(function* (
        key: TranscriptKey,
        signals: Queue.Queue<TranscriptSignal>
      ) {
        const id = transcriptKeyOf(key);

        yield* Effect.acquireRelease(
          Ref.update(
            listeners,
            (current) =>
              new Map([...current, [id, [...(current.get(id) ?? []), signals]]])
          ),
          () =>
            Ref.update(listeners, (current) => {
              const kept = (current.get(id) ?? []).filter(
                (queue) => queue !== signals
              );

              return kept.length === 0
                ? new Map([...current].filter(([known]) => known !== id))
                : new Map([...current, [id, kept]]);
            })
        );
      });

      const request = Effect.fnUntraced(function* (
        key: TranscriptKey,
        through: Option.Option<number>
      ) {
        const queues =
          (yield* Ref.get(listeners)).get(transcriptKeyOf(key)) ?? [];

        if (queues.length === 0) {
          return "nothing" as const;
        }

        const outcome = yield* Deferred.make<PageOutcome>();

        yield* Effect.forEach(
          queues,
          (queue) =>
            Queue.offer(queue, { _tag: "LoadEarlier", through, outcome }),
          { discard: true }
        );

        return yield* Deferred.await(outcome);
      });

      const loadEarlier = Effect.fn("TranscriptPaging.loadEarlier")(
        (key: TranscriptKey) => request(key, Option.none())
      );

      const loadThrough = Effect.fn("TranscriptPaging.loadThrough")(
        (key: TranscriptKey, offset: number) =>
          request(key, Option.some(offset))
      );

      return TranscriptPaging.of({ listen, loadEarlier, loadThrough });
    })
  );
}
