import { describe, expect, it } from "@effect/vitest";
import { Effect, Option } from "effect";
import { HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import { contextReadingOf } from "../src/features/thread/ContextMeter.ts";
import { ThreadViewNoDeps } from "../src/features/thread/ThreadView.ts";
import { applyEvent, emptyTranscript } from "../src/queries/TranscriptState.ts";
import type {
  ContextUsage,
  TranscriptState,
} from "../src/queries/TranscriptState.ts";
import type { TranscriptWindow } from "../src/queries/TranscriptWire.ts";
import { ObserveList } from "../src/timeline/list/Place.ts";
import {
  BRAIN_A,
  detailOf,
  NO_GOAL,
  THREAD,
  threadRecord,
} from "./Fixtures.ts";

const usage = (
  usedTokens: number,
  windowTokens: Option.Option<number> = Option.some(200_000),
  compactAt: Option.Option<number> = Option.some(150_848)
): Option.Option<ContextUsage> =>
  Option.some({ usedTokens, windowTokens, compactAt });

const percentAt = (usedTokens: number) =>
  Option.map(contextReadingOf(usage(usedTokens)), ({ percent }) => percent);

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

const ASKED: TranscriptWindow = {
  entriesOffset: 0,
  activeEntries: 1,
  items: [
    {
      offset: 0,
      entryId: 1,
      kind: "cairn.user",
      role: "user",
      from: "user",
      content: [{ role: "user", content: "How full is it?", timestamp: 0 }],
      data: null,
      truncated: false,
    },
  ],
};

const snapshotted = applyEvent(
  emptyTranscript({ brainId: BRAIN_A, threadId: THREAD }),
  { _tag: "Snapshot", window: ASKED }
);

const measured = (
  usedTokens: number,
  windowTokens: number | null
): TranscriptState =>
  applyEvent(snapshotted, {
    _tag: "Live",
    delta: { _tag: "Context", usedTokens, windowTokens, compactAt: 150_848 },
  });

const header = (transcript: TranscriptState) =>
  Effect.map(HtmlScene.make(ThreadViewNoDeps, props), (scene) =>
    scene
      .loaded("detail", detailOf(threadRecord()))
      .loaded("goal", NO_GOAL)
      .keepPending("sidebar")
      .loaded("transcript", transcript)
      .expectMount(ObserveList({ id: `transcript-${THREAD}` }))
  );

const meter = Locator.attr("data-slot", "context-meter");

describe("the context meter", () => {
  it("reads the share of the window the last response used", () => {
    const reading = contextReadingOf(usage(82_000));

    expect(
      Option.map(reading, ({ percent, label }) => [percent, label])
    ).toStrictEqual(Option.some([41, "41% of 200k"]));
    expect(Option.map(reading, ({ title }) => title)).toStrictEqual(
      Option.some(
        "Context window: 82,000 of 200,000 tokens used after the last response. Compacts automatically at 150,848."
      )
    );
    expect(
      Option.map(
        contextReadingOf(usage(82_000, Option.some(200_000), Option.none())),
        ({ title }) => title
      )
    ).toStrictEqual(
      Option.some(
        "Context window: 82,000 of 200,000 tokens used after the last response."
      )
    );
  });

  it("reads a whole percentage exactly, rounding only a fraction down", () => {
    expect(percentAt(58_000)).toStrictEqual(Option.some(29));
    expect(percentAt(114_000)).toStrictEqual(Option.some(57));
    expect(percentAt(116_000)).toStrictEqual(Option.some(58));
    expect(percentAt(57_999)).toStrictEqual(Option.some(28));
    expect(percentAt(179_999)).toStrictEqual(Option.some(89));
  });

  it("warns at 80% and again at 90%", () => {
    const toneAt = (usedTokens: number) =>
      Option.map(contextReadingOf(usage(usedTokens)), ({ tone }) => tone);

    expect(toneAt(158_000)).toStrictEqual(Option.some("calm"));
    expect(toneAt(160_000)).toStrictEqual(Option.some("warning"));
    expect(toneAt(179_000)).toStrictEqual(Option.some("warning"));
    expect(toneAt(180_000)).toStrictEqual(Option.some("critical"));
    expect(
      Option.map(contextReadingOf(usage(260_000)), ({ percent }) => percent)
    ).toStrictEqual(Option.some(100));
  });

  it("reads nothing while the usage or the window is unknown", () => {
    expect(contextReadingOf(Option.none())).toStrictEqual(Option.none());
    expect(contextReadingOf(usage(82_000, Option.none()))).toStrictEqual(
      Option.none()
    );
  });

  it.effect(
    "sits in the thread header with the exact numbers in its title",
    () =>
      Effect.gen(function* () {
        const s = yield* header(measured(182_000, 200_000));

        s.expect(meter)
          .toHaveAttributes({
            "data-tone": "critical",
            "aria-valuenow": "91",
            title:
              "Context window: 182,000 of 200,000 tokens used after the last response. Compacts automatically at 150,848.",
          })
          .expect(meter)
          .toHaveText(/^91%\s*91% of 200k$/u);
      })
  );

  it.effect(
    "stays hidden until a response is measured against a known window",
    () =>
      Effect.gen(function* () {
        const unmeasured = yield* header(snapshotted);

        unmeasured.expect(meter).toBeAbsent();

        const windowless = yield* header(measured(82_000, null));

        windowless.expect(meter).toBeAbsent();

        const reset = yield* header(
          applyEvent(measured(82_000, 200_000), {
            _tag: "Snapshot",
            window: ASKED,
          })
        );

        reset.expect(meter).toBeAbsent();
      })
  );
});
