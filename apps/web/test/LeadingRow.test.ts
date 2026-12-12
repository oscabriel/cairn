import { describe, it } from "@effect/vitest";
import { Effect, Option, Predicate } from "effect";
import { HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import { ThreadViewNoDeps } from "../src/features/thread/ThreadView.ts";
import { LEADING_ROW_SPACE } from "../src/features/thread/TranscriptView.ts";
import { applyEvent, emptyTranscript } from "../src/queries/TranscriptState.ts";
import type { TranscriptState } from "../src/queries/TranscriptState.ts";
import type { TranscriptItem } from "../src/queries/TranscriptWire.ts";
import { ObserveList } from "../src/timeline/list/Place.ts";
import {
  BRAIN_A,
  detailOf,
  NO_GOAL,
  THREAD,
  threadRecord,
} from "./Fixtures.ts";

const itemOf = (
  offset: number,
  role: TranscriptItem["role"],
  content: string
): TranscriptItem => ({
  offset,
  entryId: offset + 700,
  kind: "message",
  role,
  from: null,
  content,
  data: null,
  truncated: false,
});

const transcriptFrom = (entriesOffset: number): TranscriptState =>
  applyEvent(emptyTranscript({ brainId: BRAIN_A, threadId: THREAD }), {
    _tag: "Snapshot",
    window: {
      entriesOffset,
      activeEntries: entriesOffset + 3,
      items: [
        itemOf(entriesOffset, "user", "Plan the raised beds"),
        itemOf(entriesOffset + 1, "assistant", "Three beds along the fence."),
        itemOf(entriesOffset + 2, "user", "Make them four"),
      ],
    },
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
  isProjectThread: true,
  projectRoot: Option.none(),
} as const;

const TRANSCRIPT_LIST = ObserveList({ id: "transcript-thread-garden" });

const classOf = (node: Locator.Node): string => {
  const value = node.attrs?.class;

  return Predicate.isString(value) ? value : "";
};

const rowFrames = Locator.make("the frames around transcript rows", (root) =>
  Locator.elements(root).filter(
    (node) =>
      node.children?.some(
        (child) => child.attrs?.["data-row-tag"] !== undefined
      ) === true
  )
);

const spacedFrames = Locator.make("the row frames with leading space", (root) =>
  Locator.all(root, rowFrames).filter((node) =>
    classOf(node).split(/\s+/u).includes(LEADING_ROW_SPACE)
  )
);

const openThread = (transcript: TranscriptState) =>
  Effect.map(HtmlScene.make(ThreadViewNoDeps, props), (s) =>
    s
      .loaded("detail", detailOf(threadRecord()))
      .loaded("goal", NO_GOAL)
      .keepPending("sidebar")
      .loaded("transcript", transcript)
      .expectMount(TRANSCRIPT_LIST)
  );

describe("the transcript's first row", () => {
  it.effect("stands clear of the thread header, and only that row", () =>
    Effect.gen(function* () {
      const s = yield* openThread(transcriptFrom(0));

      s.expect(rowFrames)
        .toHaveCount(3)
        .expect(spacedFrames)
        .toHaveCount(1)
        .expect(spacedFrames)
        .toHaveText(/Plan the raised beds/u);
    })
  );

  it.effect(
    "takes no extra space under the Load earlier bar while earlier entries are not loaded",
    () =>
      Effect.gen(function* () {
        const s = yield* openThread(transcriptFrom(40));

        s.expect(rowFrames).toHaveCount(3).expect(spacedFrames).toHaveCount(0);
      })
  );
});
