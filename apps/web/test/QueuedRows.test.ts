import type { ThreadRecord } from "@cairn/domain/aggregates/Thread";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Option, Predicate, Schema } from "effect";
import { HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import {
  ComposerEvents,
  ComposerNoDeps,
} from "../src/features/thread/Composer.ts";
import {
  QueuePanelEvents,
  QueuePanelNoDeps,
  QueuePanelProps,
} from "../src/features/thread/QueuePanel.ts";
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
  toolVisibility: "showAll",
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

const threadView = Locator.attr("data-slot", "thread-view");

const nodesUnder = (node: Locator.Node): ReadonlyArray<Locator.Node> => [
  node,
  ...(node.children ?? []).flatMap(nodesUnder),
];

const isPanelProps = Schema.is(QueuePanelProps);

const panelOf = (s: {
  readonly get: (locator: Locator.Locator) => Locator.Node;
}) =>
  nodesUnder(s.get(threadView)).flatMap((node) =>
    Predicate.hasProperty(node, "component") &&
    node.component === QueuePanelNoDeps &&
    Predicate.hasProperty(node, "props") &&
    isPanelProps(node.props)
      ? [
          {
            held: node.props.held,
            phase: node.props.phase,
            rows: node.props.rows.map((row) => [row.from, row.text, row.label]),
          },
        ]
      : []
  );

const rowsOf = (s: Parameters<typeof panelOf>[0]) =>
  panelOf(s).flatMap((panel) => panel.rows);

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
          .toBeAbsent();

        assert.deepStrictEqual(rowsOf(s), []);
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

        s.expect(outboxRow).toBeAbsent();

        assert.deepStrictEqual(panelOf(s), [
          {
            held: false,
            phase: "working",
            rows: [
              ["user", WATER, "Queued"],
              ["brain", MULCH, "Queued"],
            ],
          },
        ]);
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

        const drawnOnce = () => ({
          transcript: s.all(drawn(WATER)).length,
          queue: rowsOf(s),
        });
        const stages: Array<ReturnType<typeof drawnOnce>> = [];

        s.childEmit(
          ComposerNoDeps,
          THREAD,
          send("msg-water", WATER, "sending")
        );
        stages.push(drawnOnce());
        s.loaded("transcript", listed);
        stages.push(drawnOnce());
        s.childEmit(
          ComposerNoDeps,
          THREAD,
          send("msg-water", WATER, "accepted")
        );
        stages.push(drawnOnce());
        s.loaded(
          "transcript",
          queued(placed, [fromUser(4, "msg-water", WATER)])
        );
        stages.push(drawnOnce());
        s.loaded("transcript", placed).expect(outboxRow).toBeAbsent();
        stages.push(drawnOnce());

        assert.deepStrictEqual(stages, [
          { transcript: 0, queue: [["user", WATER, "Not sent yet"]] },
          { transcript: 0, queue: [["user", WATER, "Queued"]] },
          { transcript: 0, queue: [["user", WATER, "Queued"]] },
          { transcript: 1, queue: [] },
          { transcript: 1, queue: [] },
        ]);
      })
  );

  it.effect(
    "forgets a queued message the panel removed, so it does not come back as not sent yet",
    () =>
      Effect.gen(function* () {
        const opening = transcriptOf(OPENING);
        const s = yield* openedOn(withActivity("working"), opening);

        s.childEmit(ComposerNoDeps, THREAD, send("msg-water", WATER, "sending"))
          .loaded(
            "transcript",
            queued(opening, [fromUser(4, "msg-water", WATER)])
          )
          .childEmit(
            ComposerNoDeps,
            THREAD,
            send("msg-water", WATER, "accepted")
          )
          .childEmit(
            QueuePanelNoDeps,
            THREAD,
            QueuePanelEvents.Withdrew({ requestIds: ["msg-water"] })
          )
          .loaded("transcript", opening);

        const working = rowsOf(s);

        s.loaded("detail", detailOf(withActivity("idle")));

        assert.deepStrictEqual(
          { working, idle: rowsOf(s), drawn: s.all(drawn(WATER)).length },
          { working: [], idle: [], drawn: 0 }
        );
      })
  );

  it.effect(
    "forgets a queued message another device removed, once a later entry shows the run did not place it",
    () =>
      Effect.gen(function* () {
        const opening = transcriptOf(OPENING);
        const listed = queued(opening, [fromUser(4, "msg-water", WATER)]);
        const removed = queued(listed, []);
        const answered = applyEvent(removed, {
          _tag: "Appended",
          item: answerItem(3, "Watered the north bed."),
        });
        const s = yield* openedOn(withActivity("working"), opening);

        s.childEmit(ComposerNoDeps, THREAD, send("msg-water", WATER, "sending"))
          .loaded("transcript", listed)
          .childEmit(
            ComposerNoDeps,
            THREAD,
            send("msg-water", WATER, "accepted")
          )
          .loaded("transcript", removed);

        const bridged = rowsOf(s);

        s.loaded("transcript", answered);

        const working = rowsOf(s);

        s.loaded("detail", detailOf(withActivity("idle")));

        assert.deepStrictEqual(
          {
            bridged,
            working,
            idle: rowsOf(s),
            drawn: s.all(drawn(WATER)).length,
          },
          {
            bridged: [["user", WATER, "Queued"]],
            working: [],
            idle: [],
            drawn: 0,
          }
        );
      })
  );

  it.effect(
    "forgets a held message another device removed, without drawing it as sent",
    () =>
      Effect.gen(function* () {
        const held = queued(
          transcriptOf(OPENING),
          [fromUser(4, "msg-water", WATER), fromUser(5, "msg-mulch", MULCH)],
          true
        );
        const s = yield* openedOn(
          withActivity("working"),
          transcriptOf(OPENING)
        );

        s.childEmit(ComposerNoDeps, THREAD, send("msg-water", WATER, "sending"))
          .childEmit(
            ComposerNoDeps,
            THREAD,
            send("msg-water", WATER, "accepted")
          )
          .loaded("detail", detailOf(withActivity("stopped")))
          .loaded("transcript", held)
          .loaded("transcript", queued(held, [], false))
          .expect(outboxRow)
          .toBeAbsent();

        assert.deepStrictEqual(
          { rows: rowsOf(s), drawn: s.all(drawn(WATER)).length },
          { rows: [], drawn: 0 }
        );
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

      assert.deepStrictEqual(panelOf(s), [
        {
          held: true,
          phase: "stopped",
          rows: [
            ["user", WATER, "Queued"],
            ["user", MULCH, "Queued"],
          ],
        },
      ]);
    })
  );

  it.effect("marks a queue a failed run kept as held after a failed run", () =>
    Effect.gen(function* () {
      const s = yield* openedOn(
        withActivity("failed"),
        queued(transcriptOf(OPENING), [fromUser(4, "msg-water", WATER)], true)
      );

      assert.deepStrictEqual(panelOf(s), [
        {
          held: true,
          phase: "failed",
          rows: [["user", WATER, "Queued"]],
        },
      ]);
    })
  );
});
