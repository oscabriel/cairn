import { assert, describe, it } from "@effect/vitest";
import { Effect, Option } from "effect";
import { HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import {
  ComposerEvents,
  ComposerNoDeps,
} from "../src/features/thread/Composer.ts";
import { ThreadViewNoDeps } from "../src/features/thread/ThreadView.ts";
import { applyEvent, emptyTranscript } from "../src/queries/TranscriptState.ts";
import type { TranscriptItem } from "../src/queries/TranscriptWire.ts";
import type { Rows } from "../src/timeline/list/Layout.ts";
import { layoutOf } from "../src/timeline/list/Layout.ts";
import { Message } from "../src/timeline/list/Message.ts";
import type { Model } from "../src/timeline/list/Model.ts";
import {
  init,
  isFollowingEnd,
  JUMP_OFFSET_PX,
  Place,
} from "../src/timeline/list/Model.ts";
import { ObserveList } from "../src/timeline/list/Place.ts";
import { anchorRow, scrollToEnd, update } from "../src/timeline/list/Update.ts";
import {
  BRAIN_A,
  detailOf,
  NO_GOAL,
  THREAD,
  threadRecord,
} from "./Fixtures.ts";

const ROW_PX = 100;

const VIEWPORT_PX = 1000;

const rowsOf = (count: number, tall: Record<string, number> = {}): Rows => ({
  keys: Array.from({ length: count }, (_, index) => `r${String(index)}`),
  estimate: (index) => tall[`r${String(index)}`] ?? ROW_PX,
  current: () => true,
});

const heightsFor = (
  count: number,
  tall: Record<string, number> = {}
): Record<string, number> =>
  Object.fromEntries(
    Array.from({ length: count }, (_, index) => {
      const key = `r${String(index)}`;

      return [key, tall[key] ?? ROW_PX];
    })
  );

const listOf = (fields: Partial<Model>): Model => ({
  ...init("list"),
  width: 800,
  viewportHeight: VIEWPORT_PX,
  ...fields,
});

const drawnIndices = (model: Model, rows: Rows): ReadonlyArray<number> =>
  layoutOf(model, rows).slots.flatMap((slot) =>
    slot.kind === "row" ? [slot.index] : []
  );

const scrolledTo = (place: Place, byUser: boolean, jumpSeq = 1) =>
  Message.Scrolled({
    scrollTop: 0,
    viewportHeight: VIEWPORT_PX,
    place,
    byUser,
    jumpSeq,
  });

describe("a newly sent message", () => {
  it("is framed 24 px from the top, with end space below it for the reply", () => {
    const following = listOf({ heights: heightsFor(20) });
    const anchored = anchorRow(following, "r19");
    const layout = layoutOf(anchored, rowsOf(20));

    assert.deepStrictEqual(
      anchored.place,
      Place.Anchored({ key: "r19", offset: JUMP_OFFSET_PX })
    );
    assert.strictEqual(JUMP_OFFSET_PX, 24);
    assert.strictEqual(anchored.jumpSeq, following.jumpSeq + 1);
    assert.strictEqual(layout.endSpace, VIEWPORT_PX - 24 - ROW_PX);
    assert.isFalse(layout.following);
    assert.include(drawnIndices(anchored, rowsOf(20)), 19);
    assert.strictEqual(layoutOf(following, rowsOf(20)).endSpace, 0);
  });

  it("is framed the same way when the reader had scrolled up into history", () => {
    const reading = listOf({
      heights: heightsFor(100),
      place: Place.Row({ key: "r10", offset: 0 }),
      scrollTop: 1000,
    });
    const anchored = anchorRow(reading, "r99");

    assert.include(drawnIndices(anchored, rowsOf(100)), 99);
    assert.strictEqual(
      layoutOf(anchored, rowsOf(100)).endSpace,
      VIEWPORT_PX - 24 - ROW_PX
    );
    assert.isTrue(isFollowingEnd(anchored));
  });

  it("gives up end space as the reply grows, and hands over to the end once it outgrows the view", () => {
    const anchored = anchorRow(listOf({ heights: heightsFor(20) }), "r19");
    const replying = { r20: 300 };
    const growing = listOf({
      ...anchored,
      heights: heightsFor(21, replying),
    });

    assert.strictEqual(
      layoutOf(growing, rowsOf(21, replying)).endSpace,
      VIEWPORT_PX - 24 - ROW_PX - 300
    );
    assert.isFalse(layoutOf(growing, rowsOf(21, replying)).following);

    const long = { r20: 900 };
    const outgrown = listOf({ ...anchored, heights: heightsFor(21, long) });
    const handedOver = layoutOf(outgrown, rowsOf(21, long));

    assert.strictEqual(handedOver.endSpace, 0);
    assert.isTrue(handedOver.following);

    const atEnd = update(outgrown, scrolledTo(Place.End(), false));

    assert.deepStrictEqual(atEnd.place, Place.End());
    assert.isTrue(Option.isNone(atEnd.reserve));
  });

  it("keeps its place and end space when the list reports where it was before the turn", () => {
    const anchored = anchorRow(listOf({ heights: heightsFor(20) }), "r19");
    const reported = update(anchored, scrolledTo(Place.End(), false, 0));

    assert.deepStrictEqual(reported.place, anchored.place);
    assert.strictEqual(
      layoutOf(reported, rowsOf(20)).endSpace,
      VIEWPORT_PX - 24 - ROW_PX
    );
  });

  it("keeps its end space while the reader scrolls away, until they return to the end", () => {
    const anchored = anchorRow(listOf({ heights: heightsFor(20) }), "r19");
    const away = update(
      anchored,
      scrolledTo(Place.Row({ key: "r12", offset: -40 }), true)
    );

    assert.isFalse(isFollowingEnd(away));
    assert.strictEqual(
      layoutOf(away, rowsOf(20)).endSpace,
      VIEWPORT_PX - 24 - ROW_PX
    );
    assert.isFalse(layoutOf(away, rowsOf(20)).following);

    const back = update(away, scrolledTo(Place.End(), true));

    assert.strictEqual(layoutOf(back, rowsOf(20)).endSpace, 0);
    assert.strictEqual(layoutOf(scrollToEnd(away), rowsOf(20)).endSpace, 0);
  });
});

describe("a text selection", () => {
  const reading = listOf({ heights: heightsFor(100) });
  const rows = rowsOf(100);

  it("keeps the rows it covers drawn, far beyond the buffer, until it collapses", () => {
    assert.notInclude(drawnIndices(reading, rows), 5);

    const selected = update(reading, Message.Selected({ keys: ["r5"] }));

    assert.include(drawnIndices(selected, rows), 5);

    const collapsed = update(selected, Message.Selected({ keys: [] }));

    assert.notInclude(drawnIndices(collapsed, rows), 5);
  });

  it("keeps every row between its two ends drawn, so a copy holds them all", () => {
    const spanning = update(
      reading,
      Message.Selected({ keys: ["r5", "r6", "r97"] })
    );
    const drawn = drawnIndices(spanning, rows);

    assert.isTrue(
      Array.from({ length: 93 }, (_, offset) => 5 + offset).every((index) =>
        drawn.includes(index)
      )
    );
    assert.notInclude(drawn, 4);
  });

  it("leaves the Model as it was when the same rows stay selected", () => {
    const selected = update(reading, Message.Selected({ keys: ["r5"] }));

    assert.strictEqual(
      update(selected, Message.Selected({ keys: ["r5"] })),
      selected
    );
  });
});

const STARTED = 1_765_000_000_000;

const userItem = (
  entryId: number,
  text: string,
  data: TranscriptItem["data"]
): TranscriptItem => ({
  offset: entryId,
  entryId,
  kind: "cairn.user",
  role: "user",
  from: "user",
  content: [{ role: "user", content: text, timestamp: STARTED + entryId }],
  data,
  truncated: false,
});

const assistantItem = (entryId: number, text: string): TranscriptItem => ({
  offset: entryId,
  entryId,
  kind: "message",
  role: "assistant",
  from: null,
  content: [
    {
      role: "assistant",
      stopReason: "stop",
      timestamp: STARTED + entryId,
      content: [{ type: "text", text }],
    },
  ],
  data: null,
  truncated: false,
});

const ITEMS: ReadonlyArray<TranscriptItem> = [
  userItem(1, "Plan the raised beds", null),
  assistantItem(2, "Three beds along the south fence."),
];

const transcriptOf = (items: ReadonlyArray<TranscriptItem>) =>
  applyEvent(emptyTranscript({ brainId: BRAIN_A, threadId: THREAD }), {
    _tag: "Snapshot",
    window: { entriesOffset: 0, activeEntries: items.length, items },
  });

const props = {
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

const LIST_ID = "transcript-thread-garden";

const openedWith = (record = threadRecord()) =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(ThreadViewNoDeps, props);

    return s
      .loaded("detail", detailOf(record))
      .loaded("goal", NO_GOAL)
      .keepPending("sidebar")
      .loaded("transcript", transcriptOf(ITEMS))
      .expectMount(ObserveList({ id: LIST_ID }));
  });

const WORKING = threadRecord({
  run: {
    activity: "working",
    runId: Option.none(),
    errorClass: Option.none(),
    errorDetail: Option.none(),
    startedAt: Option.none(),
    endedAt: Option.none(),
  },
});

const waterSend = (state: "sending" | "accepted") =>
  ComposerEvents.Outbox({
    requestId: "req-1",
    text: "Water the beds",
    attachments: [],
    steer: false,
    state,
  });

const anchoredOn = (key: string) =>
  Locator.and(
    Locator.attr("data-anchored", "true"),
    Locator.attr("data-place-key", key)
  );

const pill = Locator.attr("aria-label", "Scroll to end");

describe("sending from a thread", () => {
  it.effect(
    "frames the sent message, from history too, and hides the scroll pill",
    () =>
      Effect.gen(function* () {
        const s = yield* openedWith();

        s.mounted(
          ObserveList({ id: LIST_ID }),
          scrolledTo(Place.Row({ key: "entry:1", offset: 0 }), true, 0)
        )
          .expect(pill)
          .toExist()
          .childEmit(ComposerNoDeps, THREAD, waterSend("sending"))
          .expect(anchoredOn("outbox:req-1"))
          .toExist()
          .expect(pill)
          .toBeAbsent()
          .childEmit(ComposerNoDeps, THREAD, waterSend("accepted"))
          .expect(anchoredOn("outbox:req-1"))
          .toExist();
      })
  );

  it.effect(
    "keeps the frame on the thread's own row once it replaces the send",
    () =>
      Effect.gen(function* () {
        const s = yield* openedWith();

        s.childEmit(ComposerNoDeps, THREAD, waterSend("sending"))
          .loaded(
            "transcript",
            transcriptOf([
              ...ITEMS,
              userItem(3, "Water the beds", { requestId: "req-1" }),
            ])
          )
          .expect(anchoredOn("entry:3"))
          .toExist();
      })
  );

  it.effect(
    "keeps the frame on a row matched by its text when it carries no request id",
    () =>
      Effect.gen(function* () {
        const s = yield* openedWith();

        s.childEmit(ComposerNoDeps, THREAD, waterSend("sending"))
          .childEmit(ComposerNoDeps, THREAD, waterSend("accepted"))
          .loaded(
            "transcript",
            transcriptOf([...ITEMS, userItem(3, "Water the beds", null)])
          )
          .expect(anchoredOn("entry:3"))
          .toExist();
      })
  );

  it.effect(
    "keeps the frame and its end space when the working state arrives before the thread's own row",
    () =>
      Effect.gen(function* () {
        const s = yield* openedWith();
        const endSpace = Locator.attr("data-list-end-space", "true");
        const notFollowing = Locator.attr("data-following", "false");

        s.childEmit(ComposerNoDeps, THREAD, waterSend("sending"))
          .childEmit(ComposerNoDeps, THREAD, waterSend("accepted"))
          .loaded("detail", detailOf(WORKING))
          .expect(Locator.and(anchoredOn("outbox:req-1"), notFollowing))
          .toExist()
          .expect(endSpace)
          .toExist()
          .loaded(
            "transcript",
            transcriptOf([
              ...ITEMS,
              userItem(3, "Water the beds", { requestId: "req-1" }),
            ])
          )
          .expect(Locator.and(anchoredOn("entry:3"), notFollowing))
          .toExist()
          .expect(endSpace)
          .toExist();
      })
  );

  it.effect("drops the frame once the send it framed fails", () =>
    Effect.gen(function* () {
      const s = yield* openedWith();

      s.childEmit(ComposerNoDeps, THREAD, waterSend("sending"))
        .expect(anchoredOn("outbox:req-1"))
        .toExist()
        .childEmit(
          ComposerNoDeps,
          THREAD,
          ComposerEvents.Outbox({
            requestId: "req-1",
            text: "Water the beds",
            attachments: [],
            steer: false,
            state: "failed",
          })
        )
        .expect(Locator.attr("data-anchored"))
        .toBeAbsent();
    })
  );

  it.effect("does not frame a send queued behind a working run", () =>
    Effect.gen(function* () {
      const s = yield* openedWith(WORKING);

      s.childEmit(ComposerNoDeps, THREAD, waterSend("sending"))
        .expect(Locator.attr("data-anchored"))
        .toBeAbsent();
    })
  );
});
