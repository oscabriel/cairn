import { BrainId, ThreadId } from "@cairn/domain/Ids";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Layer, Option, Queue, Redacted, Stream } from "effect";
import { TestClock } from "effect/testing";
import { Query } from "effect/ui";

import { ThreadCache } from "../src/domain/ThreadCache.ts";
import { BrainAccess } from "../src/queries/BrainAccess.ts";
import type { BrainTarget } from "../src/queries/BrainHttp.ts";
import { TICKET_PARAM } from "../src/queries/TicketWebSocket.ts";
import { TranscriptPaging } from "../src/queries/TranscriptPaging.ts";
import {
  redialDelay,
  resumeUrlOf,
  TranscriptQuery,
} from "../src/queries/TranscriptQuery.ts";
import {
  applyEarlier,
  applyEvent,
  emptyTranscript,
  resumePointOf,
} from "../src/queries/TranscriptState.ts";
import type {
  TranscriptKey,
  TranscriptState,
} from "../src/queries/TranscriptState.ts";
import type {
  QueuedRow,
  TranscriptEvent,
  TranscriptItem,
  TranscriptRole,
  TranscriptWindow,
} from "../src/queries/TranscriptWire.ts";
import type { Dial, FakeServer, SeenRequest } from "./FakeBrain.ts";
import { fakeBrainsLayer, serverOf, urlOf } from "./FakeBrain.ts";

const KEY: TranscriptKey = {
  brainId: BrainId.make("brain-attic"),
  threadId: ThreadId.make("thread-1"),
};

const itemAt = (
  offset: number,
  role: TranscriptRole = "user",
  entryId: number = offset + 100
): TranscriptItem => ({
  offset,
  entryId,
  kind: "message",
  role,
  from: null,
  content: `entry ${String(offset)}`,
  data: null,
  truncated: false,
});

const windowOf = (
  entriesOffset: number,
  activeEntries: number,
  items: ReadonlyArray<TranscriptItem>
): TranscriptWindow => ({ entriesOffset, activeEntries, items });

const queuedRow = (requestId: string): QueuedRow => ({
  submissionId: 7,
  requestId: Option.some(requestId),
  mode: "followUp",
  from: "user",
  text: "later",
  attachments: [],
});

const fold = (
  state: TranscriptState,
  events: ReadonlyArray<TranscriptEvent>
): TranscriptState => {
  let folded = state;

  for (const event of events) {
    folded = applyEvent(folded, event);
  }

  return folded;
};

const offsetsOf = (state: TranscriptState) =>
  state.items.map((item) => item.offset);

const resumeOf = (dial: Dial) => [
  dial.url.searchParams.get("afterEntryId"),
  dial.url.searchParams.get("afterOffset"),
];

const awaitState = (
  states: Queue.Queue<TranscriptState>,
  done: (state: TranscriptState) => boolean
): Effect.Effect<TranscriptState> =>
  Queue.take(states).pipe(
    Effect.filterOrElse(done, () => awaitState(states, done))
  );

const targetOf = (server: FakeServer): BrainTarget => ({
  baseUrl: urlOf(`http://${server.host}`),
  token: Option.some(Redacted.make("attic-token")),
});

const accessTo = (target: BrainTarget) =>
  Layer.succeed(
    BrainAccess,
    BrainAccess.of({
      targetOf: () => Effect.succeed(target),
      report: () => Effect.void,
    })
  );

const cacheHolding = (held: Option.Option<TranscriptState>) =>
  Layer.succeed(
    ThreadCache,
    ThreadCache.of({
      window: () => Effect.succeed(held),
      keep: () => Effect.void,
    })
  );

const follow = Effect.fnUntraced(function* (
  states: Queue.Queue<TranscriptState>
) {
  yield* TranscriptQuery.changes(KEY).pipe(
    Stream.runForEach((result) =>
      result._tag === "Success"
        ? Queue.offer(states, result.value)
        : Effect.void
    ),
    Effect.forkScoped
  );
});

describe("folding a resume batch", () => {
  it("merges the missed entries without dropping earlier pages", () => {
    const paged = applyEarlier(
      fold(emptyTranscript(KEY), [
        {
          _tag: "Snapshot",
          window: windowOf(2, 4, [itemAt(2), itemAt(3, "assistant")]),
        },
      ]),
      windowOf(0, 4, [itemAt(0), itemAt(1, "assistant")])
    );
    const away = fold(paged, [
      { _tag: "Queue", items: [queuedRow("req-later")], held: false },
      { _tag: "Live", delta: { _tag: "TextDelta", text: "half a rep" } },
    ]);
    const resumed = fold(away, [
      {
        _tag: "Batch",
        activeEntries: 6,
        items: [itemAt(3, "assistant"), itemAt(4), itemAt(5, "assistant")],
      },
      { _tag: "Live", delta: { _tag: "TextDelta", text: "half a reply" } },
    ]);

    assert.deepStrictEqual(offsetsOf(resumed), [0, 1, 2, 3, 4, 5]);
    assert.deepStrictEqual(
      [resumed.entriesOffset, resumed.activeEntries],
      [0, 6]
    );
    assert.strictEqual(resumed.live.text, "half a reply");
    assert.deepStrictEqual(resumed.queue.items, []);
    assert.deepStrictEqual(
      resumed.departed.map((departed) => departed.requestId),
      ["req-later"]
    );
    assert.deepStrictEqual(
      resumePointOf(resumed),
      Option.some({ afterEntryId: 105, afterOffset: 5 })
    );
  });

  it("names no resume point for a transcript that holds nothing", () => {
    assert.isTrue(Option.isNone(resumePointOf(emptyTranscript(KEY))));
    assert.strictEqual(
      resumeUrlOf(
        targetOf(serverOf("attic.example.test", "Attic", "t")),
        KEY,
        Option.some({ afterEntryId: 9, afterOffset: 3 })
      ),
      "ws://attic.example.test/api/threads/thread-1/transcript?afterEntryId=9&afterOffset=3"
    );
  });
});

describe("redialing the transcript socket", () => {
  it.effect(
    "sends the last entry it holds on a redial and applies the Batch the brain answers",
    () =>
      Effect.gen(function* () {
        const attic = serverOf("attic.example.test", "Attic", "attic-token");
        const seen: Array<SeenRequest> = [];
        const dials = yield* Queue.unbounded<Dial>();
        const states = yield* Queue.unbounded<TranscriptState>();
        const target = targetOf(attic);
        const layer = TranscriptQuery.layerNoDeps.pipe(
          Layer.provideMerge(TranscriptPaging.layer),
          Layer.provide(cacheHolding(Option.none())),
          Layer.provideMerge(Query.layer()),
          Layer.provideMerge(accessTo(target)),
          Layer.provideMerge(fakeBrainsLayer([attic], seen, dials, true))
        );

        yield* Effect.gen(function* () {
          yield* follow(states);

          const first = yield* Queue.take(dials);

          assert.deepStrictEqual(resumeOf(first), [null, null]);

          yield* Effect.sync(() => {
            first.socket.message({
              _tag: "Snapshot",
              window: windowOf(2, 4, [itemAt(2), itemAt(3, "assistant")]),
            });
            first.socket.message({
              _tag: "Appended",
              item: itemAt(4),
            });
          });
          yield* awaitState(states, (state) => state.items.length === 3);
          yield* Effect.sync(() => {
            first.socket.drop();
          });
          yield* TestClock.adjust(redialDelay(0));

          const second = yield* Queue.take(dials);

          assert.deepStrictEqual(resumeOf(second), ["104", "4"]);
          assert.strictEqual(
            second.url.searchParams.get(TICKET_PARAM),
            "attic-ticket-2"
          );

          yield* Effect.sync(() => {
            second.socket.message({
              _tag: "Batch",
              activeEntries: 7,
              items: [itemAt(5, "assistant"), itemAt(6)],
            });
          });

          const resumed = yield* awaitState(
            states,
            (state) => state.activeEntries === 7
          );

          assert.deepStrictEqual(offsetsOf(resumed), [2, 3, 4, 5, 6]);
          assert.strictEqual(resumed.entriesOffset, 2);
        }).pipe(Effect.provide(layer), Effect.scoped);
      })
  );

  it.effect("opens a thread this device kept with the last entry it kept", () =>
    Effect.gen(function* () {
      const attic = serverOf("attic.example.test", "Attic", "attic-token");
      const seen: Array<SeenRequest> = [];
      const dials = yield* Queue.unbounded<Dial>();
      const states = yield* Queue.unbounded<TranscriptState>();
      const kept = fold(emptyTranscript(KEY), [
        {
          _tag: "Snapshot",
          window: windowOf(0, 2, [itemAt(0), itemAt(1, "assistant")]),
        },
      ]);
      const layer = TranscriptQuery.layerNoDeps.pipe(
        Layer.provideMerge(TranscriptPaging.layer),
        Layer.provide(cacheHolding(Option.some(kept))),
        Layer.provideMerge(Query.layer()),
        Layer.provideMerge(accessTo(targetOf(attic))),
        Layer.provideMerge(fakeBrainsLayer([attic], seen, dials, true))
      );

      yield* Effect.gen(function* () {
        yield* follow(states);

        const first = yield* Queue.take(dials);

        assert.deepStrictEqual(resumeOf(first), ["101", "1"]);

        yield* Effect.sync(() => {
          first.socket.message({
            _tag: "Batch",
            activeEntries: 3,
            items: [itemAt(2)],
          });
        });

        const resumed = yield* awaitState(
          states,
          (state) => state.activeEntries === 3
        );

        assert.deepStrictEqual(offsetsOf(resumed), [0, 1, 2]);
      }).pipe(Effect.provide(layer), Effect.scoped);
    })
  );
});
