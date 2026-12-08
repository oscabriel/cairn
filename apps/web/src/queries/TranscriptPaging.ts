import { Context, Effect, Layer, Queue, Ref } from "effect";
import type { Scope } from "effect";

import { transcriptKeyOf } from "./TranscriptState.ts";
import type { TranscriptKey } from "./TranscriptState.ts";

export type TranscriptSignal =
  | { readonly _tag: "Frame"; readonly data: string | Uint8Array }
  | { readonly _tag: "LoadEarlier" };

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
    loadEarlier(key: TranscriptKey): Effect.Effect<boolean>;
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

      const loadEarlier = Effect.fn("TranscriptPaging.loadEarlier")(function* (
        key: TranscriptKey
      ) {
        const queues =
          (yield* Ref.get(listeners)).get(transcriptKeyOf(key)) ?? [];

        yield* Effect.forEach(
          queues,
          (queue) => Queue.offer(queue, { _tag: "LoadEarlier" }),
          { discard: true }
        );

        return queues.length > 0;
      });

      return TranscriptPaging.of({ listen, loadEarlier });
    })
  );
}
