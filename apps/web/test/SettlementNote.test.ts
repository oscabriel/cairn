import { describe, it } from "@effect/vitest";
import { Effect, Option } from "effect";
import { HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import { ThreadViewNoDeps } from "../src/features/thread/ThreadView.ts";
import { applyEvent, emptyTranscript } from "../src/queries/TranscriptState.ts";
import type { TranscriptItem } from "../src/queries/TranscriptWire.ts";
import { ObserveList } from "../src/timeline/list/Place.ts";
import {
  BRAIN_A,
  detailOf,
  NO_GOAL,
  THREAD,
  threadRecord,
} from "./Fixtures.ts";

const STARTED = 1_766_000_000_000;

const settledOnHand: TranscriptItem = {
  offset: 0,
  entryId: 1,
  kind: "message",
  role: "note",
  from: null,
  content: [{ role: "user", content: "x", timestamp: STARTED }],
  data: {
    _tag: "Settlement",
    childThreadId: "thread-beds",
    runId: "hand-run-1",
    outcome: "completed",
    errorClass: null,
    check: null,
    title: "Measure the beds",
    workspace: { _tag: "HandFolder", hand: "mac", folder: "/Users/me/beds" },
    handTitle: "Potting\u200Bshed\tMac",
    handEnding: "confirmed",
    summary: null,
    errorDetail: null,
    wakesPaused: false,
  },
  truncated: false,
};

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

describe("a subagent's settlement note", () => {
  it.effect("names a machine it has no place for by its shown title", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ThreadViewNoDeps, props);

      s.loaded("detail", detailOf(threadRecord()))
        .loaded("goal", NO_GOAL)
        .keepPending("sidebar")
        .loaded(
          "transcript",
          applyEvent(emptyTranscript({ brainId: BRAIN_A, threadId: THREAD }), {
            _tag: "Snapshot",
            window: {
              entriesOffset: 0,
              activeEntries: 1,
              items: [settledOnHand],
            },
          })
        )
        .expectMount(ObserveList({ id: "transcript-thread-garden" }))
        .expect(Locator.attr("data-slot", "subagent-note-head"))
        .toHaveText(/Measure the beds\s*on Potting shed Mac\s*finished/u);
    })
  );
});
