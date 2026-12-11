import { fauxProvider } from "@earendil-works/pi-ai";
import type { ConversationId, EntryRecord } from "@earendil-works/pi-durable";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Option, Queue, Stream } from "effect";

import { autoCompactionAt, contextUsedOf } from "../src/pi/ContextUsage.ts";
import { durable } from "../src/pi/Durable.ts";
import type { LiveDelta } from "../src/transcript/TranscriptHub.ts";
import type {
  TranscriptEvent,
  TranscriptStream,
} from "../src/transcript/TranscriptStream.ts";
import { runTurn, specOf, startKit, textTurn, thread } from "./PiTestKit.ts";
import { testLimit } from "./TestKit.ts";

const WINDOW = 200_000;

const FAUX_REF = { provider: "faux", modelId: "faux-1" };

type ContextDelta = Extract<LiveDelta, { readonly _tag: "Context" }>;

const listen = Effect.fnUntraced(function* (
  transcript: TranscriptStream["Service"],
  conversationId: ConversationId
) {
  const events = yield* Queue.unbounded<TranscriptEvent>();

  yield* transcript.stream(conversationId).pipe(
    Stream.runForEach((event) => Queue.offer(events, event)),
    Effect.forkScoped
  );

  return events;
});

const contextOf = (event: TranscriptEvent): Option.Option<ContextDelta> =>
  event._tag === "Live" && event.delta._tag === "Context"
    ? Option.some(event.delta)
    : Option.none();

const nextContext = Effect.fnUntraced(function* (
  events: Queue.Queue<TranscriptEvent>,
  seen: Array<TranscriptEvent>
) {
  while (true) {
    const event = yield* Queue.take(events);

    seen.push(event);

    const found = contextOf(event);

    if (Option.isSome(found)) {
      return found.value;
    }
  }
});

const lastResponseTokens = (entries: ReadonlyArray<EntryRecord>): number => {
  const message = entries
    .filter((entry) => entry.kind === "pi.assistant")
    .flatMap((entry) => entry.model ?? [])
    .findLast((candidate) => candidate.role === "assistant");

  return message?.role === "assistant"
    ? message.usage.input +
        message.usage.cacheRead +
        message.usage.cacheWrite +
        message.usage.output
    : 0;
};

const BACKGROUND_START = WINDOW - 16_384 - 32_768;

describe("context usage", () => {
  it.effect(
    "streams the last response's tokens against the model's window, and gives a joiner the same at once",
    () =>
      Effect.gen(function* () {
        const faux = fauxProvider({
          models: [{ id: "faux-1", contextWindow: WINDOW }],
        });
        const kit = yield* startKit({ faux });
        const { pi, transcript } = yield* kit.current;
        const threadId = thread("thr_context_meter");
        const conversationId = yield* pi.createConversation(
          specOf(threadId, kit.dir)
        );

        faux.setResponses([
          textTurn("a first answer with a few words in it"),
          textTurn("a second, somewhat longer answer that adds to the context"),
        ]);

        const watcher = yield* listen(transcript, conversationId);

        yield* runTurn(pi, threadId, "req_1", "first question");

        const afterFirst = yield* nextContext(watcher, []);
        const firstTokens = lastResponseTokens(yield* pi.readEntries(threadId));

        yield* runTurn(pi, threadId, "req_2", "second question");

        const afterSecond = yield* nextContext(watcher, []);
        const secondTokens = lastResponseTokens(
          yield* pi.readEntries(threadId)
        );

        const joiner = yield* listen(transcript, conversationId);
        const joinedEvents: Array<TranscriptEvent> = [];
        const joined = yield* nextContext(joiner, joinedEvents);

        assert.isAbove(firstTokens, 0);
        assert.isAbove(secondTokens, firstTokens);
        assert.deepStrictEqual(afterFirst, {
          _tag: "Context",
          usedTokens: firstTokens,
          windowTokens: WINDOW,
          compactAt: BACKGROUND_START,
        });
        assert.strictEqual(afterSecond.usedTokens, secondTokens);
        assert.deepStrictEqual(joined, afterSecond);
        assert.deepStrictEqual(
          joinedEvents.map((event) => event._tag),
          ["Snapshot", "Live"]
        );
      }).pipe(Effect.scoped),
    testLimit(30_000)
  );

  it.effect(
    "forgets the measured tokens once a new context starts, until the next response",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const { pi } = yield* kit.current;
        const threadId = thread("thr_context_reset");
        const conversationId = yield* pi.createConversation(
          specOf(threadId, kit.dir)
        );

        kit.faux.setResponses([textTurn("before"), textTurn("after")]);

        const measured = contextUsedOf(
          yield* runTurn(pi, threadId, "req_1", "hello")
        );

        yield* durable("append-reset", async (context) => {
          await pi.harness.commit(
            async (tx) =>
              await tx.appendEntry(conversationId, {
                kind: "cairn.test-reset",
                head: "self",
              }),
            context
          );
        });

        const reset = contextUsedOf(yield* pi.readEntries(threadId));
        const entries = yield* runTurn(pi, threadId, "req_2", "again");

        assert.isTrue(Option.isSome(measured));
        assert.deepStrictEqual(reset, Option.none());
        assert.deepStrictEqual(
          contextUsedOf(entries),
          Option.some(lastResponseTokens(entries))
        );
      }).pipe(Effect.scoped),
    testLimit(30_000)
  );

  it("starts automatic compaction where the conversation's policy says", () => {
    const settings = {
      compaction: {
        reserveTokens: 10_000,
        backgroundTokens: 0,
        modelOverrides: { "faux/faux-1": { reserveTokens: 20_000 } },
      },
    };

    assert.deepStrictEqual(
      autoCompactionAt(settings, {}, FAUX_REF, WINDOW),
      Option.some(WINDOW - 20_000)
    );
    assert.deepStrictEqual(
      autoCompactionAt(
        settings,
        { compaction: { backgroundTokens: 5000 } },
        FAUX_REF,
        WINDOW
      ),
      Option.some(WINDOW - 20_000 - 5000)
    );
    assert.deepStrictEqual(
      autoCompactionAt(
        settings,
        { compaction: { enabled: false } },
        FAUX_REF,
        WINDOW
      ),
      Option.none()
    );
    assert.deepStrictEqual(
      autoCompactionAt({}, {}, FAUX_REF, WINDOW),
      Option.some(BACKGROUND_START)
    );
  });
});
