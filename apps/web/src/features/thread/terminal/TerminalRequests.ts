import { ThreadId } from "@cairn/domain/Ids";
import {
  Context,
  Effect,
  HashMap,
  Layer,
  Option,
  PubSub,
  Queue,
  Schema,
  Stream,
  SynchronizedRef,
} from "effect";
import { Command, UiSchema } from "effect/ui";

import { TerminalNumber } from "./TerminalWire.ts";

export const TerminalRequest = UiSchema.TaggedEnum({
  Toggle: {},
  Open: {},
  Run: { command: Schema.String },
});

export type TerminalRequest = typeof TerminalRequest.Type;

interface AddressedRequest {
  readonly threadId: ThreadId;
  readonly request: TerminalRequest;
}

const typingKeyOf = (threadId: ThreadId, terminalId: number): string =>
  `${threadId}\n${String(terminalId)}`;

export class TerminalRequests extends Context.Service<
  TerminalRequests,
  {
    publish(threadId: ThreadId, request: TerminalRequest): Effect.Effect<void>;
    requests(threadId: ThreadId): Stream.Stream<TerminalRequest>;
    type(
      threadId: ThreadId,
      terminalId: number,
      text: string
    ): Effect.Effect<void>;
    typed(threadId: ThreadId, terminalId: number): Stream.Stream<string>;
  }
>()("cairn/web/features/thread/terminal/TerminalRequests") {
  static readonly layer = Layer.effect(
    TerminalRequests,
    Effect.gen(function* () {
      const hub = yield* PubSub.unbounded<AddressedRequest>();
      const boxes = yield* SynchronizedRef.make(
        HashMap.empty<string, Queue.Queue<string>>()
      );

      const boxOf = (key: string) =>
        SynchronizedRef.modifyEffect(boxes, (held) =>
          Option.match(HashMap.get(held, key), {
            onSome: (box) => Effect.succeed([box, held] as const),
            onNone: () =>
              Effect.map(
                Queue.unbounded<string>(),
                (box) => [box, HashMap.set(held, key, box)] as const
              ),
          })
        );

      const publish = Effect.fn("TerminalRequests.publish")(function* (
        threadId: ThreadId,
        request: TerminalRequest
      ) {
        yield* PubSub.publish(hub, { threadId, request });
      });

      const requests = (threadId: ThreadId): Stream.Stream<TerminalRequest> =>
        Stream.fromPubSub(hub).pipe(
          Stream.filter((addressed) => addressed.threadId === threadId),
          Stream.map((addressed) => addressed.request)
        );

      const type = Effect.fn("TerminalRequests.type")(function* (
        threadId: ThreadId,
        terminalId: number,
        text: string
      ) {
        const box = yield* boxOf(typingKeyOf(threadId, terminalId));

        yield* Queue.offer(box, text);
      });

      const typed = (
        threadId: ThreadId,
        terminalId: number
      ): Stream.Stream<string> =>
        Stream.unwrap(
          Effect.map(boxOf(typingKeyOf(threadId, terminalId)), (box) =>
            Stream.fromEffectRepeat(Queue.take(box))
          )
        );

      return TerminalRequests.of({ publish, requests, type, typed });
    })
  );
}

export class RequestTerminal extends Command.Service<RequestTerminal>()(
  "cairn/web/RequestTerminal",
  { args: { threadId: ThreadId, request: TerminalRequest } }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const requests = yield* TerminalRequests;

      return ({ threadId, request }) => requests.publish(threadId, request);
    })
  );
}

export class TypeInTerminal extends Command.Service<TypeInTerminal>()(
  "cairn/web/TypeInTerminal",
  {
    args: {
      threadId: ThreadId,
      terminalId: TerminalNumber,
      text: Schema.String,
    },
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const requests = yield* TerminalRequests;

      return ({ terminalId, text, threadId }) =>
        requests.type(threadId, terminalId, text);
    })
  );
}
