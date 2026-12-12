import { BrainId, ThreadId } from "@cairn/domain/Ids";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Layer, Option, Queue, Redacted, Stream } from "effect";
import { Query } from "effect/ui";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Dismissal } from "effect/ui/kit";
import { Locator } from "effect/ui/testing";

import {
  earlierMatchesOf,
  findStepOf,
  FocusInput,
  HighlightFind,
  shownFindIndex,
} from "../src/features/thread/ThreadFindBar.ts";
import { ThreadViewNoDeps } from "../src/features/thread/ThreadView.ts";
import { BrainAccess } from "../src/queries/BrainAccess.ts";
import { LoadTranscriptThrough } from "../src/queries/BrainCommands.ts";
import { BrainHttp } from "../src/queries/BrainHttp.ts";
import type {
  BrainTarget,
  ThreadFindResult,
} from "../src/queries/BrainHttp.ts";
import { TranscriptPaging } from "../src/queries/TranscriptPaging.ts";
import { TranscriptQuery } from "../src/queries/TranscriptQuery.ts";
import {
  applyEarlier,
  applyEvent,
  emptyTranscript,
} from "../src/queries/TranscriptState.ts";
import type {
  TranscriptKey,
  TranscriptState,
} from "../src/queries/TranscriptState.ts";
import type {
  TranscriptItem,
  TranscriptWindow,
} from "../src/queries/TranscriptWire.ts";
import { ObserveList } from "../src/timeline/list/Place.ts";
import type { Dial, SeenRequest } from "./FakeBrain.ts";
import { fakeBrainsLayer, jsonRoute, serverOf, urlOf } from "./FakeBrain.ts";
import {
  BRAIN_A,
  detailOf,
  NO_GOAL,
  THREAD,
  threadRecord,
} from "./Fixtures.ts";

const ENTRIES = 300;

const itemAt = (
  offset: number,
  role: TranscriptItem["role"] = "user",
  content = `entry ${String(offset)}`
): TranscriptItem => ({
  offset,
  entryId: offset + 500,
  kind: "message",
  role,
  from: null,
  content,
  data: null,
  truncated: false,
});

const GARLIC = "Plant garlic by the gate";

const contentAt = (offset: number): string =>
  offset === 10 ? GARLIC : `entry ${String(offset)}`;

const pageOf = (start: number, end: number): TranscriptWindow => ({
  entriesOffset: start,
  activeEntries: ENTRIES,
  items: Array.from({ length: end - start }, (_, index) =>
    itemAt(start + index, "user", contentAt(start + index))
  ),
});

const KEY: TranscriptKey = {
  brainId: BrainId.make("brain-attic"),
  threadId: ThreadId.make("thread-1"),
};

const awaitState = (
  states: Queue.Queue<TranscriptState>,
  done: (state: TranscriptState) => boolean
): Effect.Effect<TranscriptState> =>
  Queue.take(states).pipe(
    Effect.filterOrElse(done, () => awaitState(states, done))
  );

const brainLayer = (
  attic: ReturnType<typeof serverOf>,
  seen: Array<SeenRequest>,
  dials: Queue.Queue<Dial>
) => {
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

  return {
    target,
    layer: TranscriptQuery.layer.pipe(
      Layer.provideMerge(Query.layer()),
      Layer.provideMerge(access),
      Layer.provideMerge(fakeBrainsLayer([attic], seen, dials, true))
    ),
  };
};

const historySearches = (seen: ReadonlyArray<SeenRequest>) =>
  seen
    .filter((request) => request.path.endsWith("/history"))
    .map((request) => request.search);

describe("loading history through a target", () => {
  it.effect(
    "loads back to an entry in one request and applies it as one change",
    () =>
      Effect.gen(function* () {
        const attic = serverOf("attic.example.test", "Attic", "attic-token");
        const seen: Array<SeenRequest> = [];
        const dials = yield* Queue.unbounded<Dial>();
        const states = yield* Queue.unbounded<TranscriptState>();
        const { layer } = brainLayer(attic, seen, dials);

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

          const dial = yield* Queue.take(dials);

          yield* Effect.sync(() => {
            dial.socket.message({
              _tag: "Snapshot",
              window: pageOf(250, ENTRIES),
            });
          });
          yield* awaitState(states, (state) => state.entriesOffset === 250);

          attic.history.push(pageOf(10, 250));

          assert.strictEqual(yield* paging.loadThrough(KEY, 10), "loaded");

          const landed = yield* Queue.take(states);

          assert.strictEqual(landed.entriesOffset, 10);
          assert.strictEqual(landed.items.length, ENTRIES - 10);
          assert.strictEqual(
            landed.items.find((item) => item.offset === 10)?.content,
            GARLIC
          );
          assert.deepStrictEqual(historySearches(seen), [
            "?beforeOffset=250&limit=50&through=10",
          ]);
          assert.strictEqual(yield* paging.loadThrough(KEY, 10), "nothing");
        }).pipe(Effect.provide(layer), Effect.scoped);
      })
  );

  it.effect(
    "reports a page that fails and keeps the transcript as it was",
    () =>
      Effect.gen(function* () {
        const attic = serverOf("attic.example.test", "Attic", "attic-token");
        const seen: Array<SeenRequest> = [];
        const dials = yield* Queue.unbounded<Dial>();
        const states = yield* Queue.unbounded<TranscriptState>();
        const { layer } = brainLayer(attic, seen, dials);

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

          const dial = yield* Queue.take(dials);

          yield* Effect.sync(() => {
            dial.socket.message({
              _tag: "Snapshot",
              window: pageOf(250, ENTRIES),
            });
          });
          yield* awaitState(states, (state) => state.entriesOffset === 250);

          attic.history.push(pageOf(200, 250));

          assert.strictEqual(yield* paging.loadThrough(KEY, 10), "failed");
          assert.strictEqual(yield* Queue.size(states), 0);

          attic.history.push(pageOf(200, 250));

          assert.strictEqual(yield* paging.loadEarlier(KEY), "loaded");
          assert.strictEqual(
            (yield* awaitState(states, () => true)).entriesOffset,
            200
          );
        }).pipe(Effect.provide(layer), Effect.scoped);
      })
  );

  it.effect("asks the brain to find a query across the whole thread", () =>
    Effect.gen(function* () {
      const attic = serverOf("attic.example.test", "Attic", "attic-token");
      const seen: Array<SeenRequest> = [];
      const dials = yield* Queue.unbounded<Dial>();
      const { layer, target } = brainLayer(attic, seen, dials);
      const answer: ThreadFindResult = {
        total: 2,
        matches: [{ offset: 10, entryId: 510, count: 2 }],
        truncated: false,
      };

      attic.routes.push(
        jsonRoute(attic, "GET", "/api/threads/thread-1/find", () => answer)
      );

      const found = yield* Effect.gen(function* () {
        const http = yield* BrainHttp;

        return yield* http.findInThread(target, KEY.threadId, "garlic bed");
      }).pipe(Effect.provide(layer), Effect.scoped);

      assert.deepStrictEqual(found, answer);
      assert.deepStrictEqual(
        seen
          .filter((request) => request.path.endsWith("/find"))
          .map((request) => request.search),
        ["?q=garlic%20bed"]
      );
    })
  );
});

const windowed: TranscriptState = applyEvent(
  emptyTranscript({ brainId: BRAIN_A, threadId: THREAD }),
  {
    _tag: "Snapshot",
    window: {
      entriesOffset: 250,
      activeEntries: ENTRIES,
      items: [
        itemAt(298, "user", "Water the beds"),
        itemAt(299, "assistant", "Watered along the south fence."),
      ],
    },
  }
);

const throughTen = applyEarlier(windowed, {
  entriesOffset: 0,
  activeEntries: ENTRIES,
  items: [
    itemAt(10, "user", GARLIC),
    itemAt(11, "assistant", "Garlic goes in this week."),
  ],
});

const threadProps = {
  brainId: BRAIN_A,
  threadId: THREAD,
  sendShortcut: "enter",
  followUp: "queue",
  timestampFormat: "relative",
  toolVisibility: "showAll",
  panel: "none",
  keyboardScope: "page",
  overlayActive: false,
  isProjectThread: false,
  projectRoot: Option.none(),
} as const;

const LIST_ID = `transcript-${THREAD}`;

const input = HtmlLocator.role("searchbox", { name: "Find" });

const status = (text: string) =>
  Locator.and(HtmlLocator.role("status"), Locator.text(text));

describe("find across a thread's whole history", () => {
  it.effect(
    "counts a match in entry 10 and loads through it when Next reaches it",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(ThreadViewNoDeps, threadProps);

        s.loaded("detail", detailOf(threadRecord()))
          .loaded("goal", NO_GOAL)
          .keepPending("sidebar")
          .loaded("transcript", windowed)
          .expectMount(ObserveList({ id: LIST_ID }))
          .fireDocument("keydown", { key: "f", ctrl: true })
          .expectMount(HighlightFind({ listId: LIST_ID, query: "" }))
          .expectMount(Dismissal.TrackDismissal({ reasons: ["escape-key"] }))
          .expectMount(FocusInput({ focusToken: 1 }))
          .type(input, "garlic")
          .expectMount(HighlightFind({ listId: LIST_ID, query: "garlic" }))
          .loaded("find", {
            total: 2,
            matches: [
              { offset: 10, entryId: 510, count: 1 },
              { offset: 11, entryId: 511, count: 1 },
            ],
            truncated: false,
          })
          .expect(status("2 of 2"))
          .toExist()
          .click(HtmlLocator.role("button", { name: "Next match" }))
          .expectExact(LoadTranscriptThrough);

        assert.deepStrictEqual(s.pending[0]?.command.args, {
          brainId: BRAIN_A,
          threadId: THREAD,
          offset: 10,
        });

        s.expect(status("1 of 2"))
          .toExist()
          .loaded("transcript", throughTen)
          .resolve(LoadTranscriptThrough, "loaded")
          .expect(Locator.attr("data-jump-key", "entry:510"))
          .toExist()
          .expect(status("1 of 2"))
          .toExist()
          .click(HtmlLocator.role("button", { name: "Next match" }))
          .expect(Locator.attr("data-jump-key", "assistant:511:0"))
          .toExist()
          .expect(status("2 of 2"))
          .toExist();

        assert.strictEqual(s.pending.length, 0);
      })
  );

  it.effect(
    "counts a loaded entry once and skips tool arguments while earlier pages are not loaded",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(ThreadViewNoDeps, threadProps);
        const toolWorded = applyEvent(
          emptyTranscript({ brainId: BRAIN_A, threadId: THREAD }),
          {
            _tag: "Snapshot",
            window: {
              entriesOffset: 250,
              activeEntries: ENTRIES,
              items: [
                itemAt(297, "user", "Where does the garlic go?"),
                {
                  ...itemAt(298, "assistant"),
                  content: [
                    {
                      role: "assistant",
                      content: [
                        { type: "text", text: "Garlic goes by the gate." },
                        {
                          type: "toolCall",
                          id: "call-garlic",
                          name: "read_file",
                          arguments: { path: "garlic-beds.md" },
                        },
                      ],
                      stopReason: "toolUse",
                    },
                  ],
                },
                {
                  ...itemAt(299, "tool_result"),
                  content: [
                    {
                      role: "toolResult",
                      toolCallId: "call-garlic",
                      toolName: "read_file",
                      content: [{ type: "text", text: "Rows of garlic." }],
                      isError: false,
                    },
                  ],
                },
              ],
            },
          }
        );

        s.loaded("detail", detailOf(threadRecord()))
          .loaded("goal", NO_GOAL)
          .keepPending("sidebar")
          .loaded("transcript", toolWorded)
          .expectMount(ObserveList({ id: LIST_ID }))
          .fireDocument("keydown", { key: "f", ctrl: true })
          .expectMount(HighlightFind({ listId: LIST_ID, query: "" }))
          .expectMount(Dismissal.TrackDismissal({ reasons: ["escape-key"] }))
          .expectMount(FocusInput({ focusToken: 1 }))
          .type(input, "garlic")
          .expectMount(HighlightFind({ listId: LIST_ID, query: "garlic" }))
          .loaded("find", {
            total: 3,
            matches: [
              { offset: 10, entryId: 510, count: 1 },
              { offset: 297, entryId: 797, count: 1 },
              { offset: 298, entryId: 798, count: 1 },
            ],
            truncated: false,
          })
          .expect(status("2 of 3"))
          .toExist();
      })
  );

  it("numbers the matches not loaded yet before the loaded ones", () => {
    const earlier = earlierMatchesOf(
      Option.some([
        { offset: 4, entryId: 504, count: 3 },
        { offset: 40, entryId: 540, count: 1 },
        { offset: 260, entryId: 760, count: 1 },
      ]),
      250
    );

    assert.deepStrictEqual(
      earlier.map(({ offset }) => offset),
      [4, 40]
    );
    assert.strictEqual(shownFindIndex(0, earlier.length, 3), 2);
    assert.strictEqual(shownFindIndex(0, earlier.length, 0), 1);
    assert.deepStrictEqual(findStepOf(0, -1, earlier, 3), {
      _tag: "Earlier",
      findIndex: -1,
      jump: { entryId: 540, offset: 40 },
    });
    assert.deepStrictEqual(findStepOf(2, 1, earlier, 3), {
      _tag: "Earlier",
      findIndex: -2,
      jump: { entryId: 504, offset: 4 },
    });
    assert.deepStrictEqual(findStepOf(0, 1, earlier, 3), {
      _tag: "Loaded",
      index: 1,
    });
    assert.deepStrictEqual(findStepOf(0, 1, [], 0), { _tag: "None" });
  });
});
