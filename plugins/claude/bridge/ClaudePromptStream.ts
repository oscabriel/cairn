import type { Cause } from "effect";
import { Deferred, Effect, Option, Queue, Ref, Schema } from "effect";

import type { PromptMessage } from "./ClaudePrompt.ts";

export class PromptStreamClosed extends Schema.TaggedError<PromptStreamClosed>()(
  "PromptStreamClosed",
  {
    message: Schema.String,
  }
) {}

interface Item {
  readonly message: PromptMessage;
  readonly written: Deferred.Deferred<true, PromptStreamClosed>;
}

export interface PromptStream {
  push(message: PromptMessage): Effect.Effect<true, PromptStreamClosed>;
  send(message: PromptMessage): Effect.Effect<void, PromptStreamClosed>;
  readonly end: Effect.Effect<void>;
  fail(reason: string): Effect.Effect<boolean>;
  readonly take: Effect.Effect<Option.Option<PromptMessage>>;
}

export const openPromptStream: Effect.Effect<PromptStream> = Effect.gen(
  function* () {
    const queue = yield* Queue.unbounded<Item, Cause.Done>();
    const inflight = yield* Ref.make(Option.none<Item>());
    const failure = yield* Ref.make(Option.none<PromptStreamClosed>());

    const acknowledge = Effect.gen(function* () {
      const previous = yield* Ref.getAndSet(inflight, Option.none());

      if (Option.isSome(previous)) {
        yield* Deferred.succeed(previous.value.written, true);
      }
    });

    const enqueue = Effect.fnUntraced(function* (message: PromptMessage) {
      const failed = yield* Ref.get(failure);

      if (Option.isSome(failed)) {
        return yield* failed.value;
      }

      const written = yield* Deferred.make<true, PromptStreamClosed>();
      const accepted = yield* Queue.offer(queue, { message, written });

      if (!accepted) {
        return yield* new PromptStreamClosed({
          message:
            "Claude Code's input is closed; the message was not written.",
        });
      }

      return written;
    });

    const push = Effect.fn("PromptStream.push")(function* (
      message: PromptMessage
    ) {
      return yield* Deferred.await(yield* enqueue(message));
    });

    const send = (message: PromptMessage) => Effect.asVoid(enqueue(message));

    const fail = Effect.fn("PromptStream.fail")(function* (reason: string) {
      const error = new PromptStreamClosed({ message: reason });

      const first = yield* Ref.modify(failure, (current) =>
        Option.isSome(current) ? [false, current] : [true, Option.some(error)]
      );

      if (!first) {
        return false;
      }

      const queued = yield* Queue.clear(queue).pipe(
        Effect.orElseSucceed(() => [])
      );

      yield* Queue.end(queue);

      const current = yield* Ref.getAndSet(inflight, Option.none());

      for (const item of [...queued, ...Option.toArray(current)]) {
        yield* Deferred.fail(item.written, error);
      }

      return true;
    });

    const take = Effect.gen(function* () {
      yield* acknowledge;

      const failed = yield* Ref.get(failure);

      if (Option.isSome(failed)) {
        return Option.none<PromptMessage>();
      }

      const next = yield* Queue.take(queue).pipe(Effect.option);

      if (Option.isSome(next)) {
        yield* Ref.set(inflight, next);
      }

      return Option.map(next, (item) => item.message);
    });

    return {
      push,
      send,
      end: Effect.asVoid(Queue.end(queue)),
      fail,
      take,
    };
  }
);
