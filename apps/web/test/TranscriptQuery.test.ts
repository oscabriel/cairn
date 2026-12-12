import { BrainId, ThreadId } from "@cairn/domain/Ids";
import { assert, describe, it } from "@effect/vitest";
import {
  Duration,
  Effect,
  Layer,
  Option,
  Queue,
  Redacted,
  Stream,
} from "effect";
import { TestClock } from "effect/testing";
import { Query } from "effect/ui";

import { BrainAccess } from "../src/queries/BrainAccess.ts";
import type { BrainTarget } from "../src/queries/BrainHttp.ts";
import { TICKET_PARAM } from "../src/queries/TicketWebSocket.ts";
import { TranscriptPaging } from "../src/queries/TranscriptPaging.ts";
import {
  redialDelay,
  REDIAL_CAP,
  TranscriptQuery,
  transcriptUrlOf,
} from "../src/queries/TranscriptQuery.ts";
import {
  applyEarlier,
  applyEvent,
  emptyTranscript,
  hasEarlier,
  mergeItems,
} from "../src/queries/TranscriptState.ts";
import type {
  TranscriptKey,
  TranscriptState,
} from "../src/queries/TranscriptState.ts";
import type {
  TranscriptEvent,
  TranscriptItem,
  TranscriptRole,
  TranscriptWindow,
} from "../src/queries/TranscriptWire.ts";
import type { Dial, SeenRequest } from "./FakeBrain.ts";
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

const fold = (events: ReadonlyArray<TranscriptEvent>): TranscriptState => {
  let state = emptyTranscript(KEY);

  for (const event of events) {
    state = applyEvent(state, event);
  }

  return state;
};

const offsetsOf = (state: TranscriptState) =>
  state.items.map((item) => item.offset);

describe("folding transcript events", () => {
  it("takes the snapshot, then folds live deltas and durable commits", () => {
    const state = fold([
      {
        _tag: "Snapshot",
        window: windowOf(2, 4, [itemAt(2), itemAt(3, "assistant")]),
      },
      { _tag: "Live", delta: { _tag: "ThinkingDelta", text: "hmm" } },
      { _tag: "Live", delta: { _tag: "TextDelta", text: "Hel" } },
      { _tag: "Live", delta: { _tag: "TextDelta", text: "lo" } },
      {
        _tag: "Live",
        delta: { _tag: "ToolOutput", callId: "call-1", chunk: "a" },
      },
      {
        _tag: "Live",
        delta: { _tag: "ToolOutput", callId: "call-1", chunk: "b" },
      },
    ]);

    assert.deepStrictEqual(offsetsOf(state), [2, 3]);
    assert.strictEqual(state.entriesOffset, 2);
    assert.strictEqual(state.activeEntries, 4);
    assert.deepStrictEqual(state.live, {
      text: "Hello",
      thinking: "hmm",
      toolOutput: { "call-1": "ab" },
      tools: [],
      compacting: false,
      retry: Option.none(),
    });
    assert.isTrue(hasEarlier(state));

    const committed = applyEvent(state, {
      _tag: "Appended",
      item: itemAt(4, "assistant"),
    });

    assert.deepStrictEqual(offsetsOf(committed), [2, 3, 4]);
    assert.strictEqual(committed.activeEntries, 5);
    assert.deepStrictEqual(committed.live, {
      text: "",
      thinking: "",
      toolOutput: { "call-1": "ab" },
      tools: [],
      compacting: false,
      retry: Option.none(),
    });

    const toolDone = applyEvent(committed, {
      _tag: "Appended",
      item: itemAt(5, "tool_result"),
    });

    assert.deepStrictEqual(toolDone.live.toolOutput, {});
  });

  it("adds earlier pages without duplicating the rows it holds", () => {
    const latest = fold([
      { _tag: "Snapshot", window: windowOf(4, 6, [itemAt(4), itemAt(5)]) },
    ]);
    const paged = applyEarlier(
      latest,
      windowOf(2, 6, [itemAt(2), itemAt(3), itemAt(4)])
    );
    const first = applyEarlier(paged, windowOf(0, 6, [itemAt(0), itemAt(1)]));

    assert.deepStrictEqual(offsetsOf(paged), [2, 3, 4, 5]);
    assert.deepStrictEqual(offsetsOf(first), [0, 1, 2, 3, 4, 5]);
    assert.isFalse(hasEarlier(first));
    assert.deepStrictEqual(
      offsetsOf(applyEarlier(first, windowOf(0, 6, [itemAt(0)]))),
      [0, 1, 2, 3, 4, 5]
    );
  });

  it("keeps earlier pages across a fresh snapshot of the same thread", () => {
    const held = applyEarlier(
      fold([
        { _tag: "Snapshot", window: windowOf(2, 4, [itemAt(2), itemAt(3)]) },
        { _tag: "Live", delta: { _tag: "TextDelta", text: "partial" } },
      ]),
      windowOf(0, 4, [itemAt(0), itemAt(1)])
    );
    const resnapped = applyEvent(held, {
      _tag: "Snapshot",
      window: windowOf(2, 5, [itemAt(2), itemAt(3), itemAt(4)]),
    });

    assert.deepStrictEqual(offsetsOf(resnapped), [0, 1, 2, 3, 4]);
    assert.strictEqual(resnapped.entriesOffset, 0);
    assert.strictEqual(resnapped.live.text, "");
  });

  it("drops what it held when a snapshot shows another lineage", () => {
    const held = applyEarlier(
      fold([{ _tag: "Snapshot", window: windowOf(2, 3, [itemAt(2)]) }]),
      windowOf(0, 3, [itemAt(0), itemAt(1)])
    );
    const reset = applyEvent(held, {
      _tag: "Snapshot",
      window: windowOf(1, 2, [itemAt(1, "reset", 900)]),
    });

    assert.deepStrictEqual(offsetsOf(reset), [1]);
    assert.strictEqual(reset.entriesOffset, 1);
  });

  it("merges by offset and keeps the order", () => {
    assert.deepStrictEqual(
      mergeItems([itemAt(3), itemAt(1)], [itemAt(2), itemAt(1)]).map(
        (item) => item.offset
      ),
      [1, 2, 3]
    );
  });

  it("keeps the output of tools still running when one tool finishes", () => {
    const running = fold([
      { _tag: "Snapshot", window: windowOf(0, 1, [itemAt(0)]) },
      {
        _tag: "Live",
        delta: { _tag: "ToolOutput", callId: "call-1", chunk: "one" },
      },
      {
        _tag: "Live",
        delta: { _tag: "ToolOutput", callId: "call-2", chunk: "two" },
      },
    ]);
    const finished = applyEvent(running, {
      _tag: "Appended",
      item: {
        ...itemAt(1, "tool_result"),
        content: [{ role: "toolResult", toolCallId: "call-1" }],
      },
    });

    assert.deepStrictEqual(finished.live.toolOutput, { "call-2": "two" });
  });

  it("drops every live slot and compaction when a snapshot arrives", () => {
    const stale = fold([
      { _tag: "Snapshot", window: windowOf(0, 1, [itemAt(0)]) },
      {
        _tag: "Live",
        delta: {
          _tag: "ToolSlots",
          tools: [
            {
              callId: "call-1",
              name: "bash",
              status: "running",
              argsPreview: "{}",
            },
          ],
        },
      },
      { _tag: "Live", delta: { _tag: "Compaction", active: true } },
    ]);
    const reconnected = applyEvent(stale, {
      _tag: "Snapshot",
      window: windowOf(0, 1, [itemAt(0)]),
    });

    assert.deepStrictEqual(reconnected.live.tools, []);
    assert.isFalse(reconnected.live.compacting);
  });
});

const awaitState = (
  states: Queue.Queue<TranscriptState>,
  done: (state: TranscriptState) => boolean
): Effect.Effect<TranscriptState> =>
  Queue.take(states).pipe(
    Effect.filterOrElse(done, () => awaitState(states, done))
  );

describe(TranscriptQuery, () => {
  it.effect(
    "follows the transcript socket, pages earlier entries and redials with a fresh ticket",
    () =>
      Effect.gen(function* () {
        const attic = serverOf("attic.example.test", "Attic", "attic-token");
        const seen: Array<SeenRequest> = [];
        const dials = yield* Queue.unbounded<Dial>();
        const states = yield* Queue.unbounded<TranscriptState>();
        const target: BrainTarget = {
          baseUrl: urlOf(`http://${attic.host}`),
          token: Option.some(Redacted.make("attic-token")),
        };
        const access = Layer.succeed(
          BrainAccess,
          BrainAccess.of({
            targetOf: () => Effect.succeed(target),
            report: () => Effect.void,
          })
        );
        const layer = TranscriptQuery.layer.pipe(
          Layer.provideMerge(Query.layer()),
          Layer.provideMerge(access),
          Layer.provideMerge(fakeBrainsLayer([attic], seen, dials, true))
        );

        yield* Effect.gen(function* () {
          const paging = yield* TranscriptPaging;

          yield* TranscriptQuery.changes(KEY).pipe(
            Stream.runForEach((result) =>
              result._tag === "Success"
                ? Queue.offer(states, result.value)
                : Effect.void
            ),
            Effect.forkScoped
          );

          const first = yield* Queue.take(dials);

          assert.strictEqual(first.url.protocol, "ws:");
          assert.strictEqual(first.url.host, attic.host);
          assert.strictEqual(
            first.url.pathname,
            "/api/threads/thread-1/transcript"
          );
          assert.strictEqual(
            first.url.searchParams.get(TICKET_PARAM),
            "attic-ticket-1"
          );
          assert.strictEqual(first.argumentCount, 1);

          yield* Effect.sync(() => {
            first.socket.message({
              _tag: "Snapshot",
              window: windowOf(2, 4, [itemAt(2), itemAt(3, "assistant")]),
            });
            first.socket.message({
              _tag: "Live",
              delta: { _tag: "TextDelta", text: "Hel" },
            });
            first.socket.message({
              _tag: "Live",
              delta: { _tag: "TextDelta", text: "lo" },
            });
          });

          const streaming = yield* awaitState(
            states,
            (state) => state.live.text === "Hello"
          );

          assert.deepStrictEqual(offsetsOf(streaming), [2, 3]);

          yield* Effect.sync(() => {
            first.socket.message({
              _tag: "Appended",
              item: itemAt(4, "assistant"),
            });
          });

          const committed = yield* awaitState(
            states,
            (state) => state.items.length === 3
          );

          assert.deepStrictEqual(offsetsOf(committed), [2, 3, 4]);
          assert.strictEqual(committed.live.text, "");

          attic.history.push(windowOf(0, 5, [itemAt(0), itemAt(1), itemAt(2)]));

          assert.strictEqual(yield* paging.loadEarlier(KEY), "loaded");

          const paged = yield* awaitState(
            states,
            (state) => state.entriesOffset === 0
          );

          assert.deepStrictEqual(offsetsOf(paged), [0, 1, 2, 3, 4]);

          const historyRequests = seen.filter((request) =>
            request.path.endsWith("/history")
          );

          assert.deepStrictEqual(
            historyRequests.map((request) => [
              request.path,
              request.search,
              request.authorization,
            ]),
            [
              [
                "/api/threads/thread-1/history",
                "?beforeOffset=2&limit=50",
                Option.some("Bearer attic-token"),
              ],
            ]
          );

          yield* paging.loadEarlier(KEY);
          yield* Effect.sync(() => {
            first.socket.message({
              _tag: "Live",
              delta: { _tag: "ThinkingDelta", text: "next" },
            });
          });
          yield* awaitState(states, (state) => state.live.thinking === "next");

          assert.strictEqual(
            seen.filter((request) => request.path.endsWith("/history")).length,
            1
          );

          yield* Effect.sync(() => {
            first.socket.drop();
          });
          yield* TestClock.adjust(redialDelay(0));

          const second = yield* Queue.take(dials);

          assert.strictEqual(
            second.url.searchParams.get(TICKET_PARAM),
            "attic-ticket-2"
          );

          yield* Effect.sync(() => {
            second.socket.message({
              _tag: "Snapshot",
              window: windowOf(2, 5, [
                itemAt(2),
                itemAt(3, "assistant"),
                itemAt(4, "assistant"),
              ]),
            });
          });

          const resnapped = yield* awaitState(
            states,
            (state) => state.live.thinking === ""
          );

          assert.deepStrictEqual(offsetsOf(resnapped), [0, 1, 2, 3, 4]);
          assert.strictEqual(resnapped.entriesOffset, 0);
          assert.strictEqual(resnapped.activeEntries, 5);
        }).pipe(Effect.provide(layer), Effect.scoped);
      })
  );

  it.effect(
    "stops dialing and reports the brain when its ticket is refused",
    () =>
      Effect.gen(function* () {
        const attic = serverOf("attic.example.test", "Attic", "attic-token");
        const seen: Array<SeenRequest> = [];
        const dials = yield* Queue.unbounded<Dial>();
        const reports: Array<string> = [];
        const target: BrainTarget = {
          baseUrl: urlOf(`http://${attic.host}`),
          token: Option.some(Redacted.make("revoked-token")),
        };
        const access = Layer.succeed(
          BrainAccess,
          BrainAccess.of({
            targetOf: () => Effect.succeed(target),
            report: (brainId, failed) =>
              Effect.sync(() => {
                reports.push(`${brainId}:${failed.reason}`);
              }),
          })
        );
        const layer = TranscriptQuery.layer.pipe(
          Layer.provideMerge(Query.layer()),
          Layer.provideMerge(access),
          Layer.provideMerge(fakeBrainsLayer([attic], seen, dials, true))
        );
        const ticketRequests = () =>
          seen.filter((request) => request.path === "/api/auth/ws-ticket")
            .length;

        yield* Effect.gen(function* () {
          yield* TranscriptQuery.changes(KEY).pipe(
            Stream.runDrain,
            Effect.forkScoped
          );
          yield* TestClock.adjust(redialDelay(0));
          yield* TestClock.adjust(Duration.times(REDIAL_CAP, 10));
        }).pipe(Effect.provide(layer), Effect.scoped);

        assert.deepStrictEqual(
          {
            tickets: ticketRequests(),
            dials: yield* Queue.size(dials),
            reports,
          },
          {
            tickets: 1,
            dials: 0,
            reports: [`${KEY.brainId}:unauthenticated`],
          }
        );
      })
  );

  it("backs off redials up to a cap", () => {
    assert.deepStrictEqual(
      [0, 1, 2, 3, 10].map((failures) =>
        Duration.toMillis(redialDelay(failures))
      ),
      [1000, 2000, 4000, 8000, 30_000]
    );
  });

  it("builds the transcript socket URL from the brain's address", () => {
    assert.strictEqual(
      transcriptUrlOf(
        {
          baseUrl: urlOf("https://brain.example.test/cairn"),
          token: Option.none(),
        },
        { brainId: KEY.brainId, threadId: ThreadId.make("a:b") }
      ),
      "wss://brain.example.test/cairn/api/threads/a%3Ab/transcript"
    );
  });
});
