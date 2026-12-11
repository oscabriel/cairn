import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai";
import type { ConversationId, EntryRecord } from "@earendil-works/pi-durable";
import { assert, describe, it } from "@effect/vitest";
import { Context, Effect, Layer, Option, Queue, Stream } from "effect";

import { freshLiveCursor, liveDeltasOf } from "../src/pi/PiHarness.ts";
import type { PiHarness } from "../src/pi/PiHarness.ts";
import { TranscriptHub } from "../src/transcript/TranscriptHub.ts";
import type { LiveDelta } from "../src/transcript/TranscriptHub.ts";
import { TranscriptSource } from "../src/transcript/TranscriptSource.ts";
import { TranscriptStream } from "../src/transcript/TranscriptStream.ts";
import type { TranscriptEvent } from "../src/transcript/TranscriptStream.ts";
import {
  request,
  runTurn,
  specOf,
  startKit,
  textTurn,
  thread,
} from "./PiTestKit.ts";
import { testLimit } from "./TestKit.ts";

const OPENING = "The opening line of a long reply. ";

const LONG_REPLY = `${OPENING}${"It keeps going for a while. ".repeat(60)}The end.`;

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

const takeUntil = Effect.fnUntraced(function* (
  events: Queue.Queue<TranscriptEvent>,
  seen: Array<TranscriptEvent>,
  done: (seen: ReadonlyArray<TranscriptEvent>) => boolean
) {
  while (!done(seen)) {
    seen.push(yield* Queue.take(events));
  }

  return seen;
});

const liveDeltas = (
  events: ReadonlyArray<TranscriptEvent>
): ReadonlyArray<LiveDelta> =>
  events.flatMap((event) => (event._tag === "Live" ? [event.delta] : []));

const textDeltas = (events: ReadonlyArray<TranscriptEvent>) =>
  liveDeltas(events).flatMap((delta) =>
    delta._tag === "TextDelta" ? [delta.text] : []
  );

const answered = (events: ReadonlyArray<TranscriptEvent>): number =>
  events.findIndex(
    (event) => event._tag === "Appended" && event.item.role === "assistant"
  );

const submit = (pi: PiHarness["Service"], threadId: string, text: string) =>
  pi.submitTurn({
    threadId: thread(threadId),
    requestId: request(`req_${threadId}`),
    kind: "follow_up",
    inputKind: "user",
    text: Option.some(text),
    attachments: [],
  });

describe("joining a live reply", () => {
  it.effect(
    "gives a client that joins mid-reply the whole text streamed so far",
    () =>
      Effect.gen(function* () {
        const faux = fauxProvider({
          tokensPerSecond: 200,
          tokenSize: { min: 1, max: 1 },
        });
        const kit = yield* startKit({ faux });
        const { pi, transcript } = yield* kit.current;
        const threadId = "thr_join_mid_reply";
        const conversationId = yield* pi.createConversation(
          specOf(thread(threadId), kit.dir)
        );

        faux.setResponses([textTurn(LONG_REPLY)]);

        const watcher = yield* listen(transcript, conversationId);

        yield* submit(pi, threadId, "tell me a long story");
        yield* takeUntil(
          watcher,
          [],
          (seen) => textDeltas(seen).join("").length > OPENING.length + 40
        );

        const joiner = yield* listen(transcript, conversationId);
        const joined = yield* takeUntil(
          joiner,
          [],
          (seen) => textDeltas(seen).length > 0
        );
        const [caughtUp = ""] = textDeltas(joined);

        yield* takeUntil(joiner, joined, (seen) => answered(seen) >= 0);

        const beforeAnswer = textDeltas(joined.slice(0, answered(joined))).join(
          ""
        );

        yield* pi.waitForIdle(thread(threadId));

        assert.strictEqual(joined[0]?._tag, "Snapshot");
        assert.isTrue(
          caughtUp.startsWith(OPENING),
          `the first live text was ${JSON.stringify(caughtUp.slice(0, 60))}`
        );
        assert.isAbove(caughtUp.length, OPENING.length + 40);
        assert.isTrue(LONG_REPLY.startsWith(beforeAnswer));
      }).pipe(Effect.scoped),
    testLimit(30_000)
  );

  it.effect(
    "sends the caught-up text before an answer that commits while the client joins",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit();
        const { pi } = yield* kit.current;
        const threadId = "thr_join_commit_race";
        const conversationId = yield* pi.createConversation(
          specOf(thread(threadId), kit.dir)
        );

        kit.faux.setResponses([textTurn("committed while joining")]);

        const entries = yield* runTurn(
          pi,
          thread(threadId),
          "req_join_commit_race",
          "hello"
        );
        const answerAt = entries.findLastIndex(
          (entry) => entry.kind === "pi.assistant"
        );
        const answer = entries[answerAt];

        assert.isDefined(answer);

        const before = entries.slice(0, answerAt);
        const commits = yield* Queue.unbounded<EntryRecord>();
        const caughtUp: LiveDelta = {
          _tag: "TextDelta",
          text: "committed while joining",
        };
        const source = Layer.succeed(
          TranscriptSource,
          TranscriptSource.of({
            activeEntries: () => Effect.succeed(before),
            appended: () => Effect.succeed(Stream.fromQueue(commits)),
            liveTokens: () =>
              Effect.gen(function* () {
                yield* Queue.offer(commits, answer);

                return { caughtUp: [caughtUp], deltas: Stream.never };
              }),
            queue: () => Effect.succeed(Stream.empty),
          })
        );
        const raced = yield* Layer.build(
          TranscriptStream.layerNoDeps.pipe(
            Layer.provide(Layer.mergeAll(TranscriptHub.layer, source))
          )
        );
        const events = yield* listen(
          Context.get(raced, TranscriptStream),
          conversationId
        );
        const order = yield* takeUntil(events, [], (seen) => seen.length === 3);

        assert.deepStrictEqual(
          order.map((event) =>
            event._tag === "Live" ? `Live:${event.delta._tag}` : event._tag
          ),
          ["Snapshot", "Live:TextDelta", "Appended"]
        );
      }).pipe(Effect.scoped),
    testLimit(30_000)
  );

  it("reads a provider retry once, then its end when the next attempt starts", () => {
    const cursor = freshLiveCursor();
    const waiting = {
      generation: { attempt: 1, retry: { at: 12_000, error: "overloaded" } },
    };
    const first = liveDeltasOf(cursor, waiting, {
      maxAttempts: 4,
      nowMs: 10_000,
    });
    const again = liveDeltasOf(cursor, waiting, {
      maxAttempts: 4,
      nowMs: 11_000,
    });
    const resumed = liveDeltasOf(
      cursor,
      { generation: { attempt: 2 } },
      { maxAttempts: 4, nowMs: 12_000 }
    );

    assert.deepStrictEqual(first, [
      { _tag: "Retry", attempt: 2, maxAttempts: 4, delayMs: 2000 },
    ]);
    assert.deepStrictEqual(again, []);
    assert.deepStrictEqual(resumed, [{ _tag: "RetryEnded" }]);
  });

  it.live(
    "streams a retry while the provider is retried, and its end once it answers",
    () =>
      Effect.gen(function* () {
        const kit = yield* startKit({
          settings: { retry: { baseDelayMs: 300 } },
        });
        const { pi, transcript } = yield* kit.current;
        const threadId = "thr_retry_live";
        const conversationId = yield* pi.createConversation(
          specOf(thread(threadId), kit.dir)
        );

        kit.faux.setResponses([
          fauxAssistantMessage("", {
            stopReason: "error",
            errorMessage: "overloaded",
          }),
          textTurn("recovered"),
        ]);

        const events = yield* listen(transcript, conversationId);

        yield* runTurn(pi, thread(threadId), "req_retry", "hello");

        const seen = yield* takeUntil(events, [], (all) =>
          liveDeltas(all).some((delta) => delta._tag === "RetryEnded")
        );
        const retries = liveDeltas(seen).flatMap((delta) =>
          delta._tag === "Retry" ? [delta] : []
        );

        assert.strictEqual(retries.length, 1);
        assert.strictEqual(retries[0]?.attempt, 2);
        assert.strictEqual(retries[0]?.maxAttempts, 4);
        assert.isAtMost(retries[0]?.delayMs ?? -1, 300);
        assert.isAtLeast(retries[0]?.delayMs ?? -1, 0);
      }).pipe(Effect.scoped),
    testLimit(30_000)
  );
});
