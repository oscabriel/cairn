import { ThreadId } from "@cairn/protocol/Ids";
import { Context, Effect, Layer, Option, Queue, Schema, Stream } from "effect";
import type { Array as Arr } from "effect";

import { cutText, Notifier } from "../push/Notifier.ts";
import type { PushMessage } from "../push/Notifier.ts";
import { ThreadRows } from "../shell/ThreadRows.ts";
import type { WorkflowBudgetPush as Push } from "./WorkflowBudget.ts";

const TITLE_LIMIT = 80;

const BODY_LIMIT = 240;

const decodeThreadId = Schema.decodeUnknownOption(ThreadId);

export interface DeadLetterPush {
  readonly reactor: string;
  readonly eventId: number;
  readonly kind: string;
  readonly error: string;
}

export class WorkflowPushes extends Context.Service<
  WorkflowPushes,
  {
    send(push: Push): Effect.Effect<void>;
    readonly pushes: Stream.Stream<Push>;
    sendDeadLetter(letter: DeadLetterPush): Effect.Effect<void>;
    readonly deadLetters: Stream.Stream<DeadLetterPush>;
  }
>()("cairn/server/workflows/WorkflowPushes") {
  static readonly layer = Layer.effect(
    WorkflowPushes,
    Effect.gen(function* () {
      const queue = yield* Queue.unbounded<Push>();
      const letters = yield* Queue.unbounded<DeadLetterPush>();

      return WorkflowPushes.of({
        send: (push) => Queue.offer(queue, push).pipe(Effect.asVoid),
        pushes: Stream.fromQueue(queue),
        sendDeadLetter: (letter) =>
          Queue.offer(letters, letter).pipe(Effect.asVoid),
        deadLetters: Stream.fromQueue(letters),
      });
    })
  );
}

export const LETTER_WINDOW = "5 seconds";

const LETTER_BATCH = 500;

export const lettersByReactor = (
  letters: ReadonlyArray<DeadLetterPush>
): ReadonlyArray<Arr.NonEmptyReadonlyArray<DeadLetterPush>> => {
  const groups = new Map<string, [DeadLetterPush, ...Array<DeadLetterPush>]>();

  for (const letter of letters) {
    const group = groups.get(letter.reactor);

    if (group === undefined) {
      groups.set(letter.reactor, [letter]);
    } else {
      group.push(letter);
    }
  }

  return [...groups.values()];
};

export const deadLetterMessage = (
  letters: Arr.NonEmptyReadonlyArray<DeadLetterPush>,
  badge: number
): PushMessage => {
  const last = letters.at(-1) ?? letters[0];
  const others = letters.length - 1;

  return {
    title:
      others === 0
        ? "An event was skipped"
        : `${String(letters.length)} events were skipped`,
    body: cutText(
      `${last.reactor} could not handle event ${String(last.eventId)} (${last.kind}) and passed it${others === 0 ? "" : `, with ${String(others)} more`}: ${last.error}`,
      BODY_LIMIT
    ),
    tag: `dead-letter:${last.reactor}`,
    url: "/",
    badge,
  };
};

export const workflowPushMessage = (
  push: Push,
  title: Option.Option<string>,
  badge: number
): PushMessage => {
  const threadId = decodeThreadId(push.threadId);

  return {
    title: cutText(
      Option.getOrElse(title, () => "Workflow budget"),
      TITLE_LIMIT
    ),
    body: cutText(push.text, BODY_LIMIT),
    tag: Option.match(threadId, {
      onNone: () => `budget:workflow:${push.workflowId}`,
      onSome: (id) => `budget:${id}`,
    }),
    url: Option.match(threadId, {
      onNone: () => "/",
      onSome: (id) => `/t/${id}`,
    }),
    badge,
  };
};

export const WorkflowBudgetPush = Layer.effectDiscard(
  Effect.gen(function* () {
    const outbox = yield* WorkflowPushes;
    const notifier = yield* Notifier;
    const threads = yield* ThreadRows;

    const { badge } = notifier;

    const titleOf = (threadId: string) =>
      Option.match(decodeThreadId(threadId), {
        onNone: () => Effect.succeed(Option.none<string>()),
        onSome: (id) =>
          threads.get(id).pipe(
            Effect.map(Option.map((row) => row.shell.title)),
            Effect.orElseSucceed(() => Option.none<string>())
          ),
      });

    yield* outbox.pushes.pipe(
      Stream.runForEach((push) =>
        Effect.gen(function* () {
          const message = workflowPushMessage(
            push,
            yield* titleOf(push.threadId),
            yield* badge
          );

          yield* notifier.sendToAll(message);
        })
      ),
      Effect.forkScoped
    );

    yield* outbox.deadLetters.pipe(
      Stream.groupedWithin(LETTER_BATCH, LETTER_WINDOW),
      Stream.runForEach((batch) =>
        Effect.flatMap(badge, (count) =>
          Effect.forEach(
            lettersByReactor(batch),
            (letters) => notifier.sendToAll(deadLetterMessage(letters, count)),
            { discard: true }
          )
        )
      ),
      Effect.forkScoped
    );
  })
);
