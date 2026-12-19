import { assert, describe, it } from "@effect/vitest";
import { Effect, Option } from "effect";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";

import {
  historyLoadInit,
  MAX_AUTO_PAGES,
  prefetchDistance,
  scrolledHistory,
} from "../src/features/thread/HistoryAutoLoad.ts";
import { ThreadViewNoDeps } from "../src/features/thread/ThreadView.ts";
import { LoadEarlierTranscript } from "../src/queries/BrainCommands.ts";
import { applyEvent, emptyTranscript } from "../src/queries/TranscriptState.ts";
import type { TranscriptItem } from "../src/queries/TranscriptWire.ts";
import { Message } from "../src/timeline/list/Message.ts";
import { Place } from "../src/timeline/list/Model.ts";
import { ObserveList } from "../src/timeline/list/Place.ts";
import {
  BRAIN_A,
  detailOf,
  NO_GOAL,
  THREAD,
  threadRecord,
} from "./Fixtures.ts";

const VIEWPORT = 600;

const itemAt = (
  offset: number,
  role: TranscriptItem["role"],
  content: string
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

const longThread = applyEvent(
  emptyTranscript({ brainId: BRAIN_A, threadId: THREAD }),
  {
    _tag: "Snapshot",
    window: {
      entriesOffset: 250,
      activeEntries: 300,
      items: [
        itemAt(298, "user", "Water the beds"),
        itemAt(299, "assistant", "Watered along the south fence."),
      ],
    },
  }
);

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

const LIST = ObserveList({ id: `transcript-${THREAD}` });

const scrolled = (scrollTop: number, byUser: boolean) =>
  Message.Scrolled({
    scrollTop,
    viewportHeight: VIEWPORT,
    place: Place.Row({ key: "entry:798", offset: 0 }),
    byUser,
    jumpSeq: 0,
  });

const opened = Effect.gen(function* () {
  const s = yield* HtmlScene.make(ThreadViewNoDeps, threadProps);

  return s
    .loaded("detail", detailOf(threadRecord()))
    .loaded("goal", NO_GOAL)
    .keepPending("sidebar")
    .loaded("transcript", longThread)
    .expectMount(LIST);
});

const retry = HtmlLocator.role("button", { name: "Retry" });

describe("loading older history ahead of the reader", () => {
  it.effect(
    "requests a page on a fast upward scroll 1,000 px from the top",
    () =>
      Effect.gen(function* () {
        const s = yield* opened;

        s.mounted(LIST, scrolled(1600, true))
          .mounted(LIST, scrolled(1000, true))
          .expectExact(LoadEarlierTranscript);

        assert.deepStrictEqual(s.pending[0]?.command.args, {
          brainId: BRAIN_A,
          threadId: THREAD,
        });

        s.resolve(LoadEarlierTranscript, "loaded");
      })
  );

  it.effect("waits on a slow scroll at the same place", () =>
    Effect.gen(function* () {
      const s = yield* opened;

      s.mounted(LIST, scrolled(1010, true)).mounted(LIST, scrolled(1000, true));

      assert.strictEqual(s.pending.length, 0);
    })
  );

  it("reaches further ahead the faster the reader scrolls, up to a cap", () => {
    const resting = prefetchDistance(VIEWPORT, 0);
    const quick = prefetchDistance(VIEWPORT, 1000);

    assert.strictEqual(resting, 750);
    assert.isAbove(quick, resting);
    assert.strictEqual(prefetchDistance(VIEWPORT, 100_000), 2400);
    assert.strictEqual(prefetchDistance(1200, 0), 1500);

    const down = scrolledHistory(
      scrolledHistory(
        historyLoadInit,
        { scrollTop: 100, viewportHeight: VIEWPORT, byUser: true },
        true
      ).load,
      { scrollTop: 200, viewportHeight: VIEWPORT, byUser: true },
      true
    );

    assert.isFalse(down.requestPage);
  });

  it.effect(
    "keeps loading while the reader stays near the top, four pages in a row at most",
    () =>
      Effect.gen(function* () {
        const s = yield* opened;

        s.mounted(LIST, scrolled(1600, true))
          .mounted(LIST, scrolled(1000, true))
          .expectExact(LoadEarlierTranscript);

        for (let page = 2; page <= MAX_AUTO_PAGES; page += 1) {
          s.resolve(LoadEarlierTranscript, "loaded")
            .mounted(LIST, scrolled(120, false))
            .expectExact(LoadEarlierTranscript);
        }

        s.resolve(LoadEarlierTranscript, "loaded").mounted(
          LIST,
          scrolled(120, false)
        );

        assert.strictEqual(s.pending.length, 0);
      })
  );

  it.effect(
    "pauses on a failed page, offers Retry and loads the same page again",
    () =>
      Effect.gen(function* () {
        const s = yield* opened;

        s.expect(retry)
          .toBeAbsent()
          .mounted(LIST, scrolled(900, true))
          .mounted(LIST, scrolled(300, true))
          .expectExact(LoadEarlierTranscript)
          .resolve(LoadEarlierTranscript, "failed")
          .expect(retry)
          .toExist()
          .expect(HtmlLocator.role("button", { name: "Load earlier" }))
          .toExist()
          .mounted(LIST, scrolled(900, true))
          .mounted(LIST, scrolled(200, true));

        assert.strictEqual(s.pending.length, 0);

        s.click(retry).expectExact(LoadEarlierTranscript);

        assert.deepStrictEqual(s.pending[0]?.command.args, {
          brainId: BRAIN_A,
          threadId: THREAD,
        });

        s.resolve(LoadEarlierTranscript, "loaded")
          .expect(retry)
          .toBeAbsent()
          .mounted(LIST, scrolled(900, true))
          .mounted(LIST, scrolled(300, true))
          .expectExact(LoadEarlierTranscript)
          .resolve(LoadEarlierTranscript, "loaded");
      })
  );
});
