import { ThreadId } from "@cairn/domain/Ids";
import { Title } from "@cairn/domain/Types";
import type { ShellSidebar } from "@cairn/domain/views/ShellSidebarView";
import { describe, expect, it } from "@effect/vitest";
import { DateTime, Effect, Option } from "effect";
import { Component } from "effect/ui";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Dismissal } from "effect/ui/kit";
import { Locator, Scene } from "effect/ui/testing";

import {
  ComposerEvents,
  ComposerNoDeps,
} from "../src/features/thread/Composer.ts";
import {
  FileChipMenuEvents,
  FileChipMenuNoDeps,
} from "../src/features/thread/FileChipMenu.ts";
import { historyLoadInit } from "../src/features/thread/HistoryAutoLoad.ts";
import {
  PanelRequest,
  PanelTab,
  RequestPanel,
} from "../src/features/thread/PanelRequests.ts";
import {
  FocusInput,
  HighlightFind,
} from "../src/features/thread/ThreadFindBar.ts";
import {
  canRenameThread,
  ClearCopiedLater,
  focusBlocksTyping,
  isFindShortcut,
  keyMessage,
  ThreadViewEvents,
  ThreadViewMessage,
  ThreadViewNoDeps,
} from "../src/features/thread/ThreadView.ts";
import type {
  KeyPayload,
  ThreadViewModel,
  ThreadViewProps,
} from "../src/features/thread/ThreadView.ts";
import { CopyText } from "../src/queries/ClientCommands.ts";
import { applyEvent, emptyTranscript } from "../src/queries/TranscriptState.ts";
import type { TranscriptItem } from "../src/queries/TranscriptWire.ts";
import { init as listInit } from "../src/timeline/list/Model.ts";
import { ObserveList } from "../src/timeline/list/Place.ts";
import {
  BRAIN_A,
  detailOf,
  NO_GOAL,
  PROJECT,
  THREAD,
  threadRecord,
  viewOf,
} from "./Fixtures.ts";

const STARTED = 1_765_000_000_000;

const item = (
  entryId: number,
  role: TranscriptItem["role"],
  content: TranscriptItem["content"]
): TranscriptItem => ({
  offset: entryId,
  entryId,
  kind: role === "user" ? "cairn.user" : "message",
  role,
  from: role === "user" ? "user" : null,
  content,
  data: null,
  truncated: false,
});

const ITEMS: ReadonlyArray<TranscriptItem> = [
  item(1, "user", [
    { role: "user", content: "Plan the raised beds", timestamp: STARTED },
  ]),
  item(2, "assistant", [
    {
      role: "assistant",
      stopReason: "toolUse",
      timestamp: STARTED + 1000,
      content: [
        {
          type: "toolCall",
          id: "call-read",
          name: "read_file",
          arguments: { path: "notes/plot.md" },
        },
        {
          type: "toolCall",
          id: "call-bash",
          name: "bash",
          arguments: { command: "ls beds" },
        },
      ],
    },
  ]),
  item(3, "tool_result", [
    {
      role: "toolResult",
      toolCallId: "call-read",
      toolName: "read_file",
      content: [{ type: "text", text: "south fence, 4m" }],
      isError: false,
    },
  ]),
  item(4, "tool_result", [
    {
      role: "toolResult",
      toolCallId: "call-bash",
      toolName: "bash",
      content: [{ type: "text", text: "beds/north\nbeds/south" }],
      isError: false,
    },
  ]),
  item(5, "assistant", [
    {
      role: "assistant",
      stopReason: "stop",
      timestamp: STARTED + 5000,
      content: [
        { type: "text", text: "Three beds along the **south** fence." },
      ],
    },
  ]),
];

const transcript = applyEvent(
  emptyTranscript({ brainId: BRAIN_A, threadId: THREAD }),
  {
    _tag: "Snapshot",
    window: { entriesOffset: 0, activeEntries: ITEMS.length, items: ITEMS },
  }
);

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

const openedWith = (
  record = threadRecord(),
  shown: Partial<ThreadViewProps> = {}
) =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(ThreadViewNoDeps, { ...props, ...shown });

    return s
      .loaded("detail", detailOf(record))
      .loaded("goal", NO_GOAL)
      .keepPending("sidebar")
      .loaded("transcript", transcript)
      .expectMount(ObserveList({ id: LIST_ID }));
  });

const opened = openedWith();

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

const outboxRow = Locator.attr("data-role", "outbox");

const press = (overrides: Partial<KeyPayload>): KeyPayload => ({
  key: "f",
  ctrl: false,
  meta: false,
  alt: false,
  composing: false,
  editable: false,
  defaultPrevented: false,
  modal: false,
  ...overrides,
});

const MODEL: ThreadViewModel = {
  list: listInit(LIST_ID),
  confirmingRefresh: false,
  rewinding: Option.none(),
  error: Option.none(),
  nowMs: 0,
  recalled: false,
  pendingPlace: Option.none(),
  expandedTurns: [],
  expandedGroups: [],
  expandedItems: [],
  expandedMessages: [],
  wrapped: [],
  copied: Option.none(),
  lightbox: Option.none(),
  htmlRender: Option.none(),
  findOpen: false,
  findQuery: "",
  findIndex: 0,
  findFocus: 0,
  outbox: [],
  menuOpen: false,
  confirmingArchive: false,
  confirmingDelete: false,
  toolsOpen: false,
  renaming: Option.none(),
  findJump: Option.none(),
  history: historyLoadInit,
  panelShown: "none",
  panelMaximised: false,
  panelOpen: false,
  panelTerminal: false,
  lastVisitMs: Option.none(),
  landed: Option.none(),
  heldOn: Option.none(),
  narrow: Option.none(),
};

const fold = Locator.attr("data-slot", "turn-fold");

const group = Locator.attr("data-slot", "work-group");

const waterSend = (state: "sending" | "accepted") =>
  ComposerEvents.Outbox({
    requestId: "req-1",
    text: "Water the beds",
    attachments: [],
    steer: false,
    state,
  });

const mulchSend = (state: "sending" | "failed") =>
  ComposerEvents.Outbox({
    requestId: "req-2",
    text: "Mulch the paths",
    attachments: [],
    steer: true,
    state,
  });

const keyContext = (
  keyboardScope: "page" | "overlay",
  overlayActive: boolean
) => ({
  model: MODEL,
  props: { ...props, keyboardScope, overlayActive },
  apple: false,
  focused: () => null,
});

const FILE_ITEMS: ReadonlyArray<TranscriptItem> = [
  ITEMS[0] ?? item(1, "user", []),
  item(2, "assistant", [
    {
      role: "assistant",
      stopReason: "stop",
      timestamp: STARTED + 1000,
      content: [
        { type: "text", text: "The bed sizes are in `beds/south.ts:12`." },
      ],
    },
  ]),
];

const fileTranscript = applyEvent(
  emptyTranscript({ brainId: BRAIN_A, threadId: THREAD }),
  {
    _tag: "Snapshot",
    window: {
      entriesOffset: 0,
      activeEntries: FILE_ITEMS.length,
      items: FILE_ITEMS,
    },
  }
);

const openedOnFiles = Effect.gen(function* () {
  const s = yield* HtmlScene.make(ThreadViewNoDeps, {
    ...props,
    projectRoot: Option.some("/home/gardener/garden"),
  });

  return s
    .loaded("detail", detailOf(threadRecord()))
    .loaded("goal", NO_GOAL)
    .keepPending("sidebar")
    .keepPending("checkpoints")
    .loaded("transcript", fileTranscript)
    .expectMount(ObserveList({ id: LIST_ID }));
});

describe("the thread experience", () => {
  it.effect("folds a finished turn's work and opens it on request", () =>
    Effect.gen(function* () {
      const s = yield* opened;

      s.expect(fold)
        .toHaveText("Worked for 5s · 1 read · 1 command")
        .expect(group)
        .toBeAbsent()
        .click(fold)
        .expect(group)
        .toExist()
        .expect(Locator.tag("strong"))
        .toHaveText("south");
    })
  );

  it.effect("finds text inside a folded turn and closes on Escape", () =>
    Effect.gen(function* () {
      const s = yield* opened;
      const input = HtmlLocator.role("searchbox", { name: "Find" });

      s.fireDocument("keydown", { key: "f", ctrl: true })
        .expectMount(HighlightFind({ listId: LIST_ID, query: "" }))
        .expectMount(Dismissal.TrackDismissal({ reasons: ["escape-key"] }))
        .expectMount(FocusInput({ focusToken: 1 }))
        .type(input, "plot.md")
        .expectMount(HighlightFind({ listId: LIST_ID, query: "plot.md" }))
        .expect(Locator.and(HtmlLocator.role("status"), Locator.text("1 of 1")))
        .toExist()
        .expect(group)
        .toExist()
        .fireDocument("keydown", { key: "Escape" })
        .expect(input)
        .toBeAbsent();
    })
  );

  it.effect("opens a folded call's output when a match is inside it", () =>
    Effect.gen(function* () {
      const s = yield* opened;
      const input = HtmlLocator.role("searchbox", { name: "Find" });

      s.fireDocument("keydown", { key: "f", ctrl: true })
        .expectMount(HighlightFind({ listId: LIST_ID, query: "" }))
        .expectMount(Dismissal.TrackDismissal({ reasons: ["escape-key"] }))
        .expectMount(FocusInput({ focusToken: 1 }))
        .expect(Locator.attr("data-slot", "tool-inspector"))
        .toBeAbsent()
        .type(input, "beds/north")
        .expect(Locator.attr("data-slot", "tool-inspector"))
        .toExist();
    })
  );

  it.effect("never stops a working thread on Escape", () =>
    Effect.gen(function* () {
      const s = yield* openedWith(WORKING);

      s.fireDocument("keydown", { key: "Escape" }).expectIgnored().expectNone();
    })
  );

  it.effect("shows a send at the end until the thread's own row has it", () =>
    Effect.gen(function* () {
      const s = yield* opened;
      s.childEmit(ComposerNoDeps, THREAD, waterSend("sending"))
        .expect(outboxRow)
        .toHaveText("Water the bedsNot sent yet")
        .childEmit(ComposerNoDeps, THREAD, waterSend("accepted"))
        .expect(outboxRow)
        .toHaveText("Water the bedsSent")
        .loaded(
          "transcript",
          applyEvent(transcript, {
            _tag: "Live",
            delta: { _tag: "TextDelta", text: "" },
          })
        )
        .expect(outboxRow)
        .toExist()
        .loaded(
          "transcript",
          applyEvent(emptyTranscript({ brainId: BRAIN_A, threadId: THREAD }), {
            _tag: "Snapshot",
            window: {
              entriesOffset: 0,
              activeEntries: ITEMS.length + 1,
              items: [
                ...ITEMS,
                item(6, "user", [
                  {
                    role: "user",
                    content: "Water the beds",
                    timestamp: STARTED + 9000,
                  },
                ]),
              ],
            },
          })
        )
        .expect(outboxRow)
        .toBeAbsent();
    })
  );

  it.effect("drops a send the brain refused", () =>
    Effect.gen(function* () {
      const s = yield* opened;
      s.childEmit(ComposerNoDeps, THREAD, mulchSend("sending"))
        .expect(outboxRow)
        .toExist()
        .childEmit(ComposerNoDeps, THREAD, mulchSend("failed"))
        .expect(outboxRow)
        .toBeAbsent();
    })
  );

  it.effect("offers no rename on a project thread", () =>
    Effect.gen(function* () {
      const renamable = Locator.attr("title", "Double-click to rename");
      const project = yield* openedWith(threadRecord(), {
        isProjectThread: true,
      });

      project.expect(renamable).toBeAbsent();

      const other = yield* opened;

      other.expect(renamable).toExist();
    })
  );

  it.effect("copies a message and says so for a moment", () =>
    Effect.gen(function* () {
      const s = yield* opened;

      s.click(HtmlLocator.role("button", { name: "Copy message" }))
        .expectExact(CopyText)
        .resolve(CopyText, true)
        .expect(HtmlLocator.role("button", { name: "Copied" }))
        .toExist()
        .expectExact(ClearCopiedLater.make({ key: "copy:entry:1" }))
        .resolve(
          ClearCopiedLater,
          ThreadViewMessage.ClearedCopy({ key: "copy:entry:1" })
        )
        .expect(HtmlLocator.role("button", { name: "Copied" }))
        .toBeAbsent();
    })
  );

  it.effect("shows message times relative to the clock", () =>
    Effect.gen(function* () {
      const s = yield* opened;

      s.subscription(
        "clock:30000",
        ThreadViewMessage.Ticked({ nowMs: STARTED + 5 * 60_000 })
      )
        .expect(
          Locator.and(
            Locator.attr("data-slot", "message-time"),
            Locator.text("5m ago")
          )
        )
        .toExist();
    })
  );
});

describe("thread keys", () => {
  const record = Option.some(threadRecord());

  it("reads Find as Cmd+F on Apple and Ctrl+F elsewhere", () => {
    expect(isFindShortcut(press({ meta: true }), true)).toBeTruthy();
    expect(isFindShortcut(press({ ctrl: true }), true)).toBeFalsy();
    expect(isFindShortcut(press({ ctrl: true }), false)).toBeTruthy();
    expect(isFindShortcut(press({ meta: true }), false)).toBeFalsy();
    expect(
      isFindShortcut(press({ ctrl: true, meta: true }), false)
    ).toBeFalsy();
  });

  it("leaves the keyboard to the overlay while it shows", () => {
    const find = press({ ctrl: true });

    expect(keyMessage(keyContext("page", true))(find)).toBeUndefined();
    expect(keyMessage(keyContext("page", false))(find)?._tag).toBe(
      "OpenedFind"
    );
    expect(keyMessage(keyContext("overlay", true))(find)?._tag).toBe(
      "OpenedFind"
    );
    expect(
      keyMessage(keyContext("overlay", true))(press({ key: "w" }))?._tag
    ).toBe("TypedToFocus");
    expect(
      keyMessage(keyContext("page", false))(press({ key: "Escape" }))
    ).toBeUndefined();
  });

  it("types into the composer only from a quiet focus", () => {
    const button = document.createElement("button");
    const dialog = document.createElement("div");
    const inside = document.createElement("span");

    dialog.setAttribute("role", "dialog");
    dialog.append(inside);

    expect(focusBlocksTyping(null, THREAD)).toBeFalsy();
    expect(focusBlocksTyping(button, THREAD)).toBeTruthy();
    expect(focusBlocksTyping(inside, THREAD)).toBeTruthy();
    expect(
      keyMessage({
        model: MODEL,
        props,
        apple: false,
        focused: () => button,
      })(press({ key: "w" }))
    ).toBeUndefined();
  });

  it("renames only a thread that is neither a project thread nor archived", () => {
    expect(canRenameThread(props, record)).toBeTruthy();
    expect(
      canRenameThread({ ...props, isProjectThread: true }, record)
    ).toBeFalsy();
    expect(
      canRenameThread(props, Option.some(threadRecord({ archived: true })))
    ).toBeFalsy();
  });

  it.effect("asks the side panel to open a file a reply names", () =>
    Effect.gen(function* () {
      const s = yield* openedOnFiles;
      const [chip] = Scene.children(s.view, FileChipMenuNoDeps);

      s.childEmit(
        FileChipMenuNoDeps,
        chip?.key ?? "",
        FileChipMenuEvents.Opened({
          target: {
            path: "beds/south.ts",
            line: Option.some(12),
            column: Option.none(),
          },
        })
      ).expectExact(RequestPanel);

      expect(s.pending[0]?.command.args).toStrictEqual({
        threadId: THREAD,
        request: PanelRequest.Open({
          tab: PanelTab.File({
            target: {
              path: "beds/south.ts",
              line: Option.some(12),
              column: Option.none(),
            },
            owner: Option.none(),
          }),
        }),
      });

      s.resolve(RequestPanel, Component.noop);
    })
  );
});

const NORTH_BED = ThreadId.make("thread-north-bed");

const LINK_ITEMS: ReadonlyArray<TranscriptItem> = [
  ITEMS[0] ?? item(1, "user", []),
  item(2, "assistant", [
    {
      role: "assistant",
      stopReason: "stop",
      timestamp: STARTED + 1000,
      content: [
        {
          type: "text",
          text: `The plan is in [the bed thread](cairn-thread://v1/${NORTH_BED}).`,
        },
      ],
    },
  ]),
];

const linkTranscript = applyEvent(
  emptyTranscript({ brainId: BRAIN_A, threadId: THREAD }),
  {
    _tag: "Snapshot",
    window: {
      entriesOffset: 0,
      activeEntries: LINK_ITEMS.length,
      items: LINK_ITEMS,
    },
  }
);

const LINK_SIDEBAR = viewOf<ShellSidebar>({
  projects: [
    {
      projectId: PROJECT,
      title: Title.make("Garden"),
      root: "/home/gardener/garden",
      isScratch: false,
      projectThreadId: Option.none(),
      earlierThreadIds: [],
    },
  ],
  threads: [
    {
      threadId: NORTH_BED,
      projectId: PROJECT,
      lineage: Option.none(),
      title: Option.some(Title.make("Water the north bed")),
      model: Option.none(),
      run: {
        activity: "idle",
        runId: Option.none(),
        errorClass: Option.none(),
        errorDetail: Option.none(),
        startedAt: Option.none(),
        endedAt: Option.none(),
      },
      requestedAt: DateTime.makeUnsafe(STARTED),
      branch: Option.none(),
      spent: { tokens: 0, listMicros: 0, unpricedTokens: 0 },
    },
  ],
  requests: [],
  goals: [],
  visits: [],
  rows: [],
  needsYouCount: 0,
});

describe("thread links in a reply", () => {
  it.effect("names the linked thread from the sidebar and opens it", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ThreadViewNoDeps, props);

      s.loaded("detail", detailOf(threadRecord()))
        .loaded("goal", NO_GOAL)
        .loaded("sidebar", LINK_SIDEBAR)
        .loaded("transcript", linkTranscript)
        .expectMount(ObserveList({ id: LIST_ID }))
        .expect(Locator.attr("data-slot", "thread-link"))
        .toHaveText("Water the north bed")
        .expect(Locator.attr("data-slot", "thread-link"))
        .toHaveAttribute("title", "Garden")
        .click(
          HtmlLocator.role("button", {
            name: "Open thread Water the north bed",
          })
        )
        .emitted(ThreadViewEvents.OpenedThread({ threadId: NORTH_BED }));
    })
  );
});
