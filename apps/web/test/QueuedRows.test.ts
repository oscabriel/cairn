import type { ThreadRecord } from "@cairn/domain/aggregates/Thread";
import { describe, it } from "@effect/vitest";
import { Effect, Option } from "effect";
import { HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import {
  ComposerEvents,
  ComposerNoDeps,
} from "../src/features/thread/Composer.ts";
import {
  ThreadViewMessage,
  ThreadViewNoDeps,
} from "../src/features/thread/ThreadView.ts";
import { applyEvent, emptyTranscript } from "../src/queries/TranscriptState.ts";
import type { TranscriptState } from "../src/queries/TranscriptState.ts";
import type {
  QueuedRow,
  TranscriptItem,
} from "../src/queries/TranscriptWire.ts";
import { ObserveList } from "../src/timeline/list/Place.ts";
import {
  BRAIN_A,
  detailOf,
  NO_GOAL,
  THREAD,
  threadRecord,
} from "./Fixtures.ts";

const STARTED = 1_765_000_000_000;

const LIST_ID = "transcript-thread-garden";

const WATER = "Water the beds";

const MULCH = "Mulch the paths";

const props = {
  brainId: BRAIN_A,
  threadId: THREAD,
  sendShortcut: "enter",
  followUp: "queue",
  timestampFormat: "relative",
  panel: "none",
  keyboardScope: "page",
  overlayActive: false,
  isProjectThread: false,
  projectRoot: Option.none(),
} as const;

const withActivity = (activity: ThreadRecord["run"]["activity"]) =>
  threadRecord({
    run: {
      activity,
      runId: Option.none(),
      errorClass: Option.none(),
      errorDetail: Option.none(),
      startedAt: Option.none(),
      endedAt: Option.none(),
    },
  });

const userItem = (
  entryId: number,
  text: string,
  requestId: Option.Option<string>
): TranscriptItem => ({
  offset: entryId,
  entryId,
  kind: "cairn.user",
  role: "user",
  from: "user",
  content: [{ role: "user", content: text, timestamp: STARTED + entryId }],
  data: Option.match(requestId, {
    onNone: () => ({ from: "user" }),
    onSome: (id) => ({ from: "user", requestId: id }),
  }),
  truncated: false,
});

const answerItem = (entryId: number, text: string): TranscriptItem => ({
  offset: entryId,
  entryId,
  kind: "pi.assistant",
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

const OPENING: ReadonlyArray<TranscriptItem> = [
  userItem(1, "Plan the raised beds", Option.none()),
  answerItem(2, "Three beds along the south fence."),
];

const transcriptOf = (items: ReadonlyArray<TranscriptItem>): TranscriptState =>
  applyEvent(emptyTranscript({ brainId: BRAIN_A, threadId: THREAD }), {
    _tag: "Snapshot",
    window: { entriesOffset: 0, activeEntries: items.length, items },
  });

const queued = (
  state: TranscriptState,
  items: ReadonlyArray<QueuedRow>,
  held = false
): TranscriptState => applyEvent(state, { _tag: "Queue", items, held });

const fromUser = (
  submissionId: number,
  requestId: string,
  text: string
): QueuedRow => ({
  submissionId,
  requestId: Option.some(requestId),
  mode: "followUp",
  from: "user",
  text,
  attachments: [],
});

const fromBrain = (submissionId: number, text: string): QueuedRow => ({
  submissionId,
  requestId: Option.none(),
  mode: "followUp",
  from: "brain",
  text,
  attachments: [],
});

const send = (requestId: string, text: string, state: "sending" | "accepted") =>
  ComposerEvents.Outbox({
    requestId,
    text,
    attachments: [],
    steer: false,
    state,
  });

const openedOn = (record: ThreadRecord, transcript: TranscriptState) =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(ThreadViewNoDeps, props);

    return s
      .loaded("detail", detailOf(record))
      .loaded("goal", NO_GOAL)
      .keepPending("sidebar")
      .loaded("transcript", transcript)
      .expectMount(ObserveList({ id: LIST_ID }));
  });

const queuePanel = Locator.attr("data-slot", "queue-panel");

const queuedRow = Locator.attr("data-slot", "queued-row");

const queueList = Locator.attr("data-slot", "queue-list");

const outboxRow = Locator.attr("data-role", "outbox");

const drawn = (text: string) => Locator.text(text, { exact: true });

describe("queued rows", () => {
  it.effect(
    "draws a message sent as a run finishes once, when the brain places it before it acknowledges the send",
    () =>
      Effect.gen(function* () {
        const s = yield* openedOn(
          withActivity("working"),
          transcriptOf(OPENING)
        );

        s.childEmit(ComposerNoDeps, THREAD, send("msg-late", WATER, "sending"))
          .loaded(
            "transcript",
            transcriptOf([
              ...OPENING,
              userItem(3, WATER, Option.some("msg-late")),
            ])
          )
          .subscription(
            "clock:1000",
            ThreadViewMessage.Ticked({ nowMs: STARTED + 10_000 })
          )
          .childEmit(
            ComposerNoDeps,
            THREAD,
            send("msg-late", WATER, "accepted")
          )
          .expect(drawn(WATER))
          .toHaveCount(1)
          .expect(outboxRow)
          .toBeAbsent()
          .expect(queuedRow)
          .toBeAbsent();
      })
  );

  it.effect(
    "lists the brain's queue above the composer on a client that never sent it",
    () =>
      Effect.gen(function* () {
        const s = yield* openedOn(
          withActivity("working"),
          queued(transcriptOf(OPENING), [
            fromUser(4, "msg-other-tab", WATER),
            fromBrain(5, MULCH),
          ])
        );

        s.expect(queuePanel)
          .toExist()
          .expect(queuedRow)
          .toHaveCount(2)
          .expect(queueList)
          .toHaveText(`${WATER}QueuedBrain input${MULCH}Queued`)
          .expect(outboxRow)
          .toBeAbsent();
      })
  );

  it.effect(
    "draws the sending tab's queued message once, from its send until the transcript has it",
    () =>
      Effect.gen(function* () {
        const opening = transcriptOf(OPENING);
        const listed = queued(opening, [fromUser(4, "msg-water", WATER)]);
        const placed = transcriptOf([
          ...OPENING,
          userItem(3, WATER, Option.some("msg-water")),
        ]);
        const s = yield* openedOn(withActivity("working"), opening);

        s.childEmit(ComposerNoDeps, THREAD, send("msg-water", WATER, "sending"))
          .expect(queuedRow)
          .toHaveText(`${WATER}Not sent yet`)
          .expect(drawn(WATER))
          .toHaveCount(1)
          .loaded("transcript", listed)
          .expect(queuedRow)
          .toHaveText(`${WATER}Queued`)
          .expect(drawn(WATER))
          .toHaveCount(1)
          .childEmit(
            ComposerNoDeps,
            THREAD,
            send("msg-water", WATER, "accepted")
          )
          .expect(drawn(WATER))
          .toHaveCount(1)
          .loaded(
            "transcript",
            queued(placed, [fromUser(4, "msg-water", WATER)])
          )
          .expect(drawn(WATER))
          .toHaveCount(1)
          .expect(queuedRow)
          .toBeAbsent()
          .loaded("transcript", placed)
          .expect(drawn(WATER))
          .toHaveCount(1)
          .expect(outboxRow)
          .toBeAbsent()
          .expect(queuePanel)
          .toBeAbsent();
      })
  );

  it.effect("marks a queue a Stop kept as held after Stop", () =>
    Effect.gen(function* () {
      const s = yield* openedOn(
        withActivity("stopped"),
        queued(
          transcriptOf(OPENING),
          [fromUser(4, "msg-water", WATER), fromUser(6, "msg-mulch", MULCH)],
          true
        )
      );

      s.expect(Locator.attr("data-slot", "queue-heading"))
        .toHaveText("Held after Stop2")
        .expect(queuedRow)
        .toHaveCount(2);
    })
  );

  it.effect("marks a queue a failed run kept as held after a failed run", () =>
    Effect.gen(function* () {
      const s = yield* openedOn(
        withActivity("failed"),
        queued(transcriptOf(OPENING), [fromUser(4, "msg-water", WATER)], true)
      );

      s.expect(Locator.attr("data-slot", "queue-heading"))
        .toHaveText("Held after a failed run1")
        .expect(Locator.attr("aria-label", "Held after a failed run"))
        .toExist()
        .expect(Locator.text("Held after Stop", { exact: true }))
        .toBeAbsent();
    })
  );
});
