import { ThreadId } from "@cairn/domain/Ids";
import {
  Context,
  Effect,
  HashMap,
  Layer,
  Option,
  Queue,
  Schema,
  Stream,
  SynchronizedRef,
} from "effect";
import { Command, Subscription } from "effect/ui";

export const FindRequest = Schema.Struct({
  query: Schema.String,
  entryId: Schema.Finite,
  offset: Schema.Finite,
});

export type FindRequest = typeof FindRequest.Type;

export class FindRequests extends Context.Service<
  FindRequests,
  {
    publish(threadId: ThreadId, request: FindRequest): Effect.Effect<void>;
    requests(threadId: ThreadId): Stream.Stream<FindRequest>;
  }
>()("cairn/web/features/thread/FindRequests") {
  static readonly layer = Layer.effect(
    FindRequests,
    Effect.gen(function* () {
      const boxes = yield* SynchronizedRef.make(
        HashMap.empty<ThreadId, Queue.Queue<FindRequest>>()
      );

      const boxOf = (threadId: ThreadId) =>
        SynchronizedRef.modifyEffect(boxes, (held) =>
          Option.match(HashMap.get(held, threadId), {
            onSome: (box) => Effect.succeed([box, held] as const),
            onNone: () =>
              Effect.map(
                Queue.sliding<FindRequest>(1),
                (box) => [box, HashMap.set(held, threadId, box)] as const
              ),
          })
        );

      const publish = Effect.fn("FindRequests.publish")(function* (
        threadId: ThreadId,
        request: FindRequest
      ) {
        const box = yield* boxOf(threadId);

        yield* Queue.offer(box, request);
      });

      const requests = (threadId: ThreadId): Stream.Stream<FindRequest> =>
        Stream.unwrap(
          Effect.map(boxOf(threadId), (box) =>
            Stream.fromEffectRepeat(Queue.take(box))
          )
        );

      return FindRequests.of({ publish, requests });
    })
  );
}

export class OpenFindAt extends Command.Service<OpenFindAt>()(
  "cairn/web/OpenFindAt",
  { args: { threadId: ThreadId, request: FindRequest } }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const requests = yield* FindRequests;

      return ({ request, threadId }) => requests.publish(threadId, request);
    })
  );
}

export const findRequestsOf = <Msg>(
  threadId: ThreadId,
  toMessage: (request: FindRequest) => Msg
) =>
  Subscription.make("find-requests", threadId, () =>
    Stream.unwrap(
      FindRequests.use((requests) =>
        Effect.succeed(requests.requests(threadId))
      )
    ).pipe(Stream.map(toMessage))
  );
