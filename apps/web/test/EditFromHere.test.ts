import type { ThreadRecord } from "@cairn/domain/aggregates/Thread";
import { AttachmentId, ThreadId } from "@cairn/domain/Ids";
import type { AttachmentRef } from "@cairn/domain/Types";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Option, Predicate } from "effect";
import { Component } from "effect/ui";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import {
  ThreadViewEvents,
  ThreadViewNoDeps,
} from "../src/features/thread/ThreadView.ts";
import { CairnUi } from "../src/queries/CairnUi.ts";
import { CarryDraft, MintId } from "../src/queries/ClientCommands.ts";
import { applyEvent, emptyTranscript } from "../src/queries/TranscriptState.ts";
import type { TranscriptState } from "../src/queries/TranscriptState.ts";
import type { TranscriptItem } from "../src/queries/TranscriptWire.ts";
import { ObserveList } from "../src/timeline/list/Place.ts";
import {
  BRAIN_A,
  brainSettings,
  detailOf,
  NO_GOAL,
  RECEIPT,
  THREAD,
  threadRecord,
  viewOf,
} from "./Fixtures.ts";

const PLAN: AttachmentRef = {
  id: AttachmentId.make("att-plan"),
  name: "beds.txt",
  mimeType: "text/plain",
  sizeBytes: 42,
  kind: "text",
  sha256: "a".repeat(64),
};

const itemOf = (
  offset: number,
  role: TranscriptItem["role"],
  content: string,
  data: TranscriptItem["data"] = null
): TranscriptItem => ({
  offset,
  entryId: offset + 700,
  kind: "message",
  role,
  from: null,
  content,
  data,
  truncated: false,
});

const transcriptOf = (
  entriesOffset: number,
  items: ReadonlyArray<TranscriptItem>
): TranscriptState =>
  applyEvent(emptyTranscript({ brainId: BRAIN_A, threadId: THREAD }), {
    _tag: "Snapshot",
    window: {
      entriesOffset,
      activeEntries: entriesOffset + items.length,
      items,
    },
  });

const conversation = transcriptOf(0, [
  itemOf(0, "user", "Plan the raised beds"),
  itemOf(1, "assistant", "Three beds along the south fence."),
  itemOf(2, "user", "Make them four", {
    typed: "Make them four",
    attachments: [PLAN],
  }),
  itemOf(3, "assistant", "Four beds, one by the shed."),
]);

const projectProps = {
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

const FRESH = ThreadId.make("thread-fresh");

const button = (name: string) => HtmlLocator.role("button", { name });

const editButtons = button("Edit from here");

const forkButtons = button("Fork from this response");

const confirmOf = (name: string) => HtmlLocator.role("alertdialog", { name });

const ROWS = Locator.attr("data-slot", "transcript-row");

const rowWith = (text: string) =>
  Locator.make(`the transcript row saying ${text}`, (root) =>
    Locator.all(root, ROWS).filter((row) => Locator.textOf(row).includes(text))
  );

const inRow = (text: string, control: Locator.Locator) =>
  Locator.inside(rowWith(text), control);

const inConfirm = (name: string, control: string) =>
  Locator.inside(confirmOf(name), button(control));

const forkFromOf = (args: unknown): unknown =>
  Predicate.hasProperty(args, "input") &&
  Predicate.hasProperty(args.input, "forkFrom")
    ? args.input.forkFrom
    : undefined;

const openThread = (
  thread: ThreadRecord,
  transcript: TranscriptState,
  isProjectThread = true
) =>
  Effect.map(
    HtmlScene.make(ThreadViewNoDeps, { ...projectProps, isProjectThread }),
    (s) =>
      s
        .loaded("detail", detailOf(thread))
        .loaded("goal", NO_GOAL)
        .keepPending("sidebar")
        .loaded("transcript", transcript)
        .expectMount(TRANSCRIPT_LIST)
  );

describe("edit from here", () => {
  it.effect(
    "asks first, then forks before the message and carries the prompt to the new thread",
    () =>
      Effect.gen(function* () {
        const s = yield* openThread(threadRecord(), conversation);
        const confirm = confirmOf("Edit from here?");

        s.expect(editButtons)
          .toHaveCount(2)
          .click(inRow("Make them four", editButtons))
          .expect(confirm)
          .toExist()
          .expect(confirm)
          .toHaveText(/Files are not rewound/u);

        assert.strictEqual(s.pending.length, 0);

        s.loaded("settings", viewOf(brainSettings()))
          .click(inConfirm("Edit from here?", "Edit from here"))
          .resolve(MintId, "thread-fresh")
          .expectExact(CairnUi.RefreshProjectThread);

        assert.deepStrictEqual(
          forkFromOf(s.pending[0]?.command.args),
          Option.some({ entryId: 701 })
        );

        s.resolve(CairnUi.RefreshProjectThread, RECEIPT).expectExact(
          CarryDraft
        );

        assert.deepStrictEqual(s.pending[0]?.command.args, {
          from: THREAD,
          to: FRESH,
          draft: { text: "Make them four", attachments: [PLAN] },
        });

        s.resolve(CarryDraft, Component.noop).emitted(
          ThreadViewEvents.Replaced({ threadId: FRESH })
        );
      })
  );

  it.effect(
    "starts the first prompt over in a thread with no fork when nothing came before it",
    () =>
      Effect.gen(function* () {
        const s = yield* openThread(threadRecord(), conversation);

        s.click(inRow("Plan the raised beds", editButtons))
          .loaded("settings", viewOf(brainSettings()))
          .click(inConfirm("Edit from here?", "Edit from here"))
          .resolve(MintId, "thread-fresh")
          .expectExact(CairnUi.RefreshProjectThread);

        assert.deepStrictEqual(
          forkFromOf(s.pending[0]?.command.args),
          Option.none()
        );

        s.resolve(CairnUi.RefreshProjectThread, RECEIPT).expectExact(
          CarryDraft
        );

        assert.deepStrictEqual(s.pending[0]?.command.args, {
          from: THREAD,
          to: FRESH,
          draft: { text: "Plan the raised beds", attachments: [] },
        });

        s.resolve(CarryDraft, Component.noop).emitted(
          ThreadViewEvents.Replaced({ threadId: FRESH })
        );
      })
  );

  it.effect(
    "refuses the first loaded message while earlier entries are not loaded",
    () =>
      Effect.gen(function* () {
        const s = yield* openThread(
          threadRecord(),
          transcriptOf(40, [
            itemOf(40, "user", "Plan the raised beds"),
            itemOf(41, "assistant", "Three beds along the south fence."),
          ])
        );

        s.click(editButtons)
          .loaded("settings", viewOf(brainSettings()))
          .click(inConfirm("Edit from here?", "Edit from here"))
          .resolve(MintId, "thread-fresh")
          .expect(HtmlLocator.role("alert"))
          .toHaveText("Load earlier messages, then edit from here again.");

        assert.strictEqual(s.pending.length, 0);
      })
  );

  it.effect("cancels without refreshing", () =>
    Effect.gen(function* () {
      const s = yield* openThread(threadRecord(), conversation);
      const confirm = confirmOf("Edit from here?");

      s.click(inRow("Make them four", editButtons))
        .expect(confirm)
        .toExist()
        .keepPending("settings")
        .click(inConfirm("Edit from here?", "Cancel"))
        .expect(confirm)
        .toBeAbsent();

      assert.strictEqual(s.pending.length, 0);
    })
  );
});

describe("fork from this response", () => {
  it.effect("forks after the reply and leaves the new composer empty", () =>
    Effect.gen(function* () {
      const s = yield* openThread(threadRecord(), conversation);
      const confirm = confirmOf("Fork from this response?");

      s.expect(forkButtons)
        .toHaveCount(2)
        .click(inRow("Three beds along", forkButtons))
        .expect(confirm)
        .toHaveText(/Files are not rewound/u)
        .loaded("settings", viewOf(brainSettings()))
        .click(inConfirm("Fork from this response?", "Fork"))
        .resolve(MintId, "thread-fresh")
        .expectExact(CairnUi.RefreshProjectThread);

      assert.deepStrictEqual(
        forkFromOf(s.pending[0]?.command.args),
        Option.some({ entryId: 701 })
      );

      s.resolve(CairnUi.RefreshProjectThread, RECEIPT).emitted(
        ThreadViewEvents.Replaced({ threadId: FRESH })
      );

      assert.strictEqual(s.pending.length, 0);
    })
  );
});

describe("where going back is offered", () => {
  it.effect("offers neither action on a subagent thread", () =>
    Effect.gen(function* () {
      const s = yield* openThread(
        threadRecord({
          lineage: Option.some({
            parentThreadId: ThreadId.make("thread-parent"),
            rootThreadId: ThreadId.make("thread-parent"),
            relation: "subagent",
          }),
        }),
        conversation,
        false
      );

      s.expect(editButtons)
        .toBeAbsent()
        .expect(forkButtons)
        .toBeAbsent()
        .expect(button("Copy response"))
        .toExist();
    })
  );

  it.effect("offers neither action on an archived project thread", () =>
    Effect.gen(function* () {
      const s = yield* openThread(
        threadRecord({ archived: true }),
        conversation
      );

      s.expect(editButtons)
        .toBeAbsent()
        .expect(forkButtons)
        .toBeAbsent()
        .expect(button("Copy response"))
        .toExist();
    })
  );

  it.effect("holds both actions while a run is working", () =>
    Effect.gen(function* () {
      const s = yield* openThread(
        threadRecord({
          run: {
            activity: "working",
            runId: Option.none(),
            errorClass: Option.none(),
            errorDetail: Option.none(),
            startedAt: Option.none(),
            endedAt: Option.none(),
          },
        }),
        conversation
      );

      s.expect(editButtons)
        .toHaveCount(2)
        .expect(inRow("Make them four", editButtons))
        .toHaveAttribute("disabled");
    })
  );
});
