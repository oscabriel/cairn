import type { RunState } from "@cairn/domain/aggregates/Thread";
import { ProjectId, ThreadId } from "@cairn/domain/Ids";
import { shellSidebarOf } from "@cairn/domain/views/ShellSidebarView";
import type {
  SidebarProject,
  SidebarThread,
} from "@cairn/domain/views/ShellSidebarView";
import { assert, describe, it } from "@effect/vitest";
import { DateTime, Effect, Option, Predicate } from "effect";
import { Component } from "effect/ui";
import { HtmlCommand } from "effect/ui/html";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Dismissal } from "effect/ui/kit";
import { Locator, Scene } from "effect/ui/testing";

import { PutInComposer } from "../src/domain/ComposerInbox.ts";
import { PICKABLE_MODES } from "../src/features/Describe.ts";
import { ModelPickerNoDeps } from "../src/features/models/ModelPicker.ts";
import {
  ProjectThreadsEvents,
  ProjectThreadsNoDeps,
} from "../src/features/shell/ProjectThreads.ts";
import { appCommandsOf } from "../src/features/thread/AppCommands.ts";
import {
  ComposerEvents,
  ComposerNoDeps,
  ComposerTarget,
} from "../src/features/thread/Composer.ts";
import {
  matchingItems,
  mentionsOf,
} from "../src/features/thread/ComposerMenu.ts";
import {
  composerTriggerOf,
  draggedThreadOf,
  threadDragData,
  threadMentionOf,
} from "../src/features/thread/ComposerTrigger.ts";
import { WriteField } from "../src/features/thread/FieldWrite.ts";
import {
  FocusInput,
  HighlightFind,
} from "../src/features/thread/ThreadFindBar.ts";
import { ThreadViewNoDeps } from "../src/features/thread/ThreadView.ts";
import { CairnUi } from "../src/queries/CairnUi.ts";
import { emptyTranscript } from "../src/queries/TranscriptState.ts";
import {
  AT,
  BRAIN_A,
  brainSettings,
  detailOf,
  NO_GOAL,
  PROJECT,
  RECEIPT,
  SONNET,
  THREAD,
  threadRecord,
  viewOf,
  machinesView,
} from "./Fixtures.ts";

const ORCHARD = ProjectId.make("project-orchard");

const SCRATCH = ProjectId.make("project-scratch");

const PLAN = ThreadId.make("thread-plan");

const SEEDLINGS = ThreadId.make("thread-seedlings");

const ORCHARD_THREAD = ThreadId.make("thread-orchard");

const SCRATCH_THREAD = ThreadId.make("thread-scratch");

const message = HtmlLocator.role("textbox", { name: "Message" });

const composer = Locator.attr("data-slot", "composer");

const threadRows = Locator.attr("data-thread");

const projectRows = Locator.attr("data-project");

const selected = Locator.attr("aria-selected", "true");

const idle: RunState = {
  activity: "idle",
  runId: Option.none(),
  errorClass: Option.none(),
  errorDetail: Option.none(),
  startedAt: Option.none(),
  endedAt: Option.none(),
};

const project = (
  projectId: ProjectId,
  title: string,
  root: string,
  projectThreadId: ThreadId,
  isScratch = false
): SidebarProject => ({
  projectId,
  title,
  root,
  isScratch,
  projectThreadId: Option.some(projectThreadId),
  earlierThreadIds: [],
});

const thread = (
  threadId: ThreadId,
  projectId: ProjectId,
  title: string,
  minutes: number,
  parent: Option.Option<ThreadId> = Option.none(),
  run: RunState = idle
): SidebarThread => ({
  threadId,
  projectId,
  lineage: Option.map(parent, (parentThreadId) => ({
    parentThreadId,
    rootThreadId: parentThreadId,
    relation: "subagent" as const,
  })),
  title: Option.some(title),
  model: Option.none(),
  run,
  requestedAt: DateTime.add(AT, { minutes }),
  branch: Option.none(),
  spent: { tokens: 0, listMicros: 0, unpricedTokens: 0 },
});

const SIDEBAR = shellSidebarOf({
  projects: [
    project(PROJECT, "Garden", "/home/garden", THREAD),
    project(ORCHARD, "Orchard", "/home/orchard", ORCHARD_THREAD),
    project(SCRATCH, "Scratch", "/home/scratch", SCRATCH_THREAD, true),
  ],
  threads: [
    thread(THREAD, PROJECT, "Garden talk", 1),
    thread(PLAN, PROJECT, "Garden plan", 2),
    thread(
      SEEDLINGS,
      PROJECT,
      "Garden plan seedlings",
      3,
      Option.some(THREAD),
      { ...idle, activity: "working", startedAt: Option.some(AT) }
    ),
    thread(ORCHARD_THREAD, ORCHARD, "Pruning schedule", 4),
    thread(SCRATCH_THREAD, SCRATCH, "Quick question", 5),
  ],
  requests: [],
  goals: [],
  visits: [],
});

const targetOf = (working: boolean) =>
  ComposerTarget.Thread({
    threadId: THREAD,
    model: Option.some(SONNET),
    permissions: { mode: "auto", allow: [] },
    modes: PICKABLE_MODES,
    working,
    stopRequested: false,
  });

const propsOf = (target: ComposerTarget) =>
  ({
    brainId: BRAIN_A,
    target,
    sendShortcut: "enter",
    followUp: "queue",
    workspaceLabel: "Project checkout",
    placeholder: "Describe the work",
    history: [],
  }) as const;

const key = (name: string) =>
  ({
    key: name,
    code: name,
    shift: false,
    ctrl: false,
    meta: false,
    composing: false,
  }) as const;

const LISTED = {
  commands: [
    {
      kind: "builtin",
      name: "compact",
      description: "Summarize the conversation so far to free its context",
      argumentHint: Option.some("[instructions]"),
    },
    {
      kind: "template",
      name: "water",
      description: "Water the beds",
      argumentHint: Option.none(),
    },
  ],
} as const;

const composerScene = (working = false) =>
  Effect.map(HtmlScene.make(ComposerNoDeps, propsOf(targetOf(working))), (s) =>
    s.loaded("settings", viewOf(brainSettings()))
  );

const pickerRequestCount = (view: Parameters<typeof Scene.children>[0]) =>
  Option.flatMap(
    Option.fromUndefinedOr(Scene.children(view, ModelPickerNoDeps)[0]),
    (child) =>
      Predicate.hasProperty(child.props, "openRequest") &&
      Predicate.hasProperty(child.props.openRequest, "count")
        ? Option.some(child.props.openRequest.count)
        : Option.none()
  );

const labelsFor = (text: string, working: boolean, refreshable: boolean) =>
  Option.match(composerTriggerOf(text, text.length), {
    onNone: () => [],
    onSome: (trigger) =>
      matchingItems(
        appCommandsOf({
          inThread: true,
          picksModel: true,
          working,
          refreshable,
        }),
        LISTED.commands,
        trigger
      ).map((item) => `/${item.command.name}`),
  });

describe("mentions in the composer", () => {
  it("matches threads by the words of their titles and leaves out the open thread and subagents", () => {
    const found = mentionsOf(SIDEBAR, "gar", Option.some(THREAD));
    const orchard = mentionsOf(SIDEBAR, "orch", Option.some(THREAD));

    assert.deepStrictEqual(
      [
        found.threads.map((each) => each.label),
        found.projects.map((each) => each.title),
        orchard.threads.map((each) => [each.label, each.detail]),
        orchard.projects.map((each) => each.root),
        mentionsOf(SIDEBAR, "", Option.some(THREAD)).threads.length,
        mentionsOf(SIDEBAR, "quick", Option.some(THREAD)).projects.length,
        mentionsOf(SIDEBAR, "garden", Option.none()).threads.map(
          (each) => each.threadId
        ),
      ],
      [
        ["Garden plan"],
        ["Garden"],
        [["Orchard", "Project thread"]],
        ["/home/orchard"],
        0,
        0,
        [THREAD, PLAN],
      ]
    );
  });

  it.effect("puts a thread link in for @gar and Enter", () =>
    Effect.gen(function* () {
      const s = yield* composerScene();

      s.type(message, "see @gar")
        .loaded("sidebar", viewOf(SIDEBAR))
        .keepPending("paths")
        .expect(
          HtmlLocator.role("listbox", { name: "Threads, projects and files" })
        )
        .toExist()
        .expect(threadRows)
        .toHaveCount(1)
        .expect(projectRows)
        .toHaveCount(1)
        .expect(selected)
        .toHaveAttribute("data-thread", PLAN)
        .expect(selected)
        .toHaveText("Garden planGarden")
        .fire(message, "keydown", key("Enter"))
        .resolve(HtmlCommand.Focus, { found: true })
        .resolve(WriteField, false)
        .expect(message)
        .toHaveValue("see [Garden plan](cairn-thread://v1/thread-plan) ");
    })
  );

  it.effect("puts a project's folder in after its threads", () =>
    Effect.gen(function* () {
      const s = yield* composerScene();

      s.type(message, "compare @orch")
        .loaded("sidebar", viewOf(SIDEBAR))
        .keepPending("paths")
        .fire(message, "keydown", key("ArrowDown"))
        .resolve(HtmlCommand.ScrollIntoView, { found: true })
        .expect(selected)
        .toHaveAttribute("data-project", ORCHARD)
        .fire(message, "keydown", key("Enter"))
        .resolve(HtmlCommand.Focus, { found: true })
        .resolve(WriteField, false)
        .expect(message)
        .toHaveValue("compare [Orchard](/home/orchard/) ");
    })
  );

  it.effect("asks for no threads for a bare @", () =>
    Effect.gen(function* () {
      const s = yield* composerScene();

      s.type(message, "see @")
        .keepPending("paths")
        .expect(threadRows)
        .toHaveCount(0)
        .expect(Locator.attr("data-slot", "composer-menu-notice"))
        .toHaveText("Searching files…");
    })
  );
});

describe("app commands in the / menu", () => {
  it("lists them ahead of the brain's commands and ranks the typed word first", () => {
    assert.deepStrictEqual(
      [
        labelsFor("/", false, false),
        labelsFor("/", true, true),
        labelsFor("/comp", false, true),
        labelsFor("/st", true, false),
        labelsFor("tidy /skill", true, true),
      ],
      [
        ["/model", "/find", "/compact", "/water"],
        ["/model", "/find", "/stop", "/refresh", "/compact", "/water"],
        ["/compact"],
        ["/stop"],
        [],
      ]
    );
  });

  it("offers only /model to the hero composer", () => {
    assert.deepStrictEqual(
      appCommandsOf({
        inThread: false,
        picksModel: true,
        working: false,
        refreshable: false,
      }).map((command) => command.name),
      ["model"]
    );
  });

  it.effect("lists /model first and opens the model picker for it", () =>
    Effect.gen(function* () {
      const s = yield* composerScene();
      const before = pickerRequestCount(s.view);

      s.type(message, "/")
        .loaded("commands", LISTED)
        .keepPending("sidebar")
        .expect(selected)
        .toHaveAttribute("data-command", "/model")
        .expect(selected)
        .toHaveAttribute("data-command-kind", "app")
        .fire(message, "keydown", key("Enter"))
        .resolve(WriteField, false)
        .expect(message)
        .toHaveValue("")
        .expect(HtmlLocator.role("listbox", { name: "Commands" }))
        .toBeAbsent();

      assert.deepStrictEqual(
        [before, pickerRequestCount(s.view)],
        [Option.some(0), Option.some(1)]
      );
    })
  );

  it.effect("hands /find and /refresh to the thread view", () =>
    Effect.gen(function* () {
      const s = yield* composerScene();

      s.type(message, "/")
        .loaded("commands", LISTED)
        .loaded("sidebar", viewOf(SIDEBAR))
        .expect(Locator.attr("data-command", "/refresh"))
        .toExist()
        .type(message, "/fi")
        .fire(message, "keydown", key("Enter"))
        .emitted(ComposerEvents.RanCommand({ command: "find" }))
        .resolve(WriteField, false)
        .expect(message)
        .toHaveValue("")
        .type(message, "/refresh")
        .loaded("commands", LISTED)
        .loaded("sidebar", viewOf(SIDEBAR))
        .click(Locator.attr("data-command", "/refresh"))
        .emitted(ComposerEvents.RanCommand({ command: "refresh" }))
        .resolve(WriteField, false);
    })
  );

  it.effect("stops the running turn for /stop", () =>
    Effect.gen(function* () {
      const s = yield* composerScene(true);

      s.type(message, "/stop")
        .loaded("commands", LISTED)
        .keepPending("sidebar")
        .fire(message, "keydown", key("Enter"))
        .expectExact(WriteField, CairnUi.RequestStop);

      const stopped = s.pending[1]?.command.args;

      s.resolve(WriteField, false)
        .resolve(CairnUi.RequestStop, RECEIPT)
        .expect(message)
        .toHaveValue("");

      assert.deepStrictEqual(stopped, {
        input: { threadId: THREAD, subagents: "keep" },
      });
    })
  );
});

describe("the thread view", () => {
  it.effect("opens find and asks to refresh for the composer's commands", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ThreadViewNoDeps, {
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
      });
      const find = HtmlLocator.role("search");
      const confirm = HtmlLocator.role("group", {
        name: "Refresh this thread?",
      });

      s.loaded("detail", detailOf(threadRecord()))
        .loaded("goal", NO_GOAL)
        .keepPending("sidebar")
        .loaded(
          "transcript",
          emptyTranscript({ brainId: BRAIN_A, threadId: THREAD })
        )
        .expect(find)
        .toBeAbsent()
        .expect(confirm)
        .toBeAbsent()
        .childEmit(
          ComposerNoDeps,
          THREAD,
          ComposerEvents.RanCommand({ command: "refresh" })
        )
        .expect(confirm)
        .toExist()
        .keepPending("settings")
        .childEmit(
          ComposerNoDeps,
          THREAD,
          ComposerEvents.RanCommand({ command: "find" })
        )
        .expectMount(
          HighlightFind({ listId: `transcript-${THREAD}`, query: "" })
        )
        .expectMount(Dismissal.TrackDismissal({ reasons: ["escape-key"] }))
        .expectMount(FocusInput({ focusToken: 1 }))
        .expect(find)
        .toExist();
    })
  );
});

describe("dragging a thread", () => {
  it("carries the thread and reads it back from a drop", () => {
    const data = threadDragData({ threadId: PLAN, label: "Garden plan" });

    assert.deepStrictEqual(
      [
        draggedThreadOf(data),
        draggedThreadOf({ "text/plain": "Garden plan" }),
        data["text/plain"],
      ],
      [
        Option.some({ threadId: PLAN, label: "Garden plan" }),
        Option.none(),
        threadMentionOf(PLAN, "Garden plan"),
      ]
    );
  });

  it.effect("puts the dropped thread's link in at the caret", () =>
    Effect.gen(function* () {
      const s = yield* composerScene();

      s.type(message, "Compare with")
        .drop(composer, {
          data: threadDragData({ threadId: PLAN, label: "Garden [plan]" }),
        })
        .resolve(HtmlCommand.Focus, { found: true })
        .resolve(WriteField, false)
        .expect(message)
        .toHaveValue(
          "Compare with [Garden \\[plan\\]](cairn-thread://v1/thread-plan) "
        );
    })
  );

  it.effect("makes each sidebar row draggable", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ProjectThreadsNoDeps, {
        brainId: BRAIN_A,
        row: SIDEBAR.rows[0] ?? assert.fail("no project row"),
        activeThreadId: Option.none(),
      });

      s.loaded("machines", machinesView());

      s.expect(Locator.attr("data-thread", THREAD))
        .toHaveAttribute("draggable", "true")
        .expect(Locator.attr("data-thread", SEEDLINGS))
        .toHaveAttribute("draggable", "true");
    })
  );

  it.effect("opens the thread a file is dropped on and attaches the file", () =>
    Effect.gen(function* () {
      const file = new File(["north bed"], "beds.md", {
        type: "text/markdown",
      });
      const s = yield* HtmlScene.make(ProjectThreadsNoDeps, {
        brainId: BRAIN_A,
        row: SIDEBAR.rows[0] ?? assert.fail("no project row"),
        activeThreadId: Option.some(THREAD),
      });

      s.loaded("machines", machinesView());

      s.drop(Locator.attr("data-thread", SEEDLINGS), { files: [file] })
        .emitted(ProjectThreadsEvents.OpenedThread({ threadId: SEEDLINGS }))
        .expectExact(PutInComposer);

      const put = s.pending[0]?.command.args;

      s.resolve(PutInComposer, Component.noop);

      assert.deepStrictEqual(put, {
        scope: SEEDLINGS,
        insert: {
          text: "",
          attachments: [],
          files: [file],
          placement: "append",
        },
      });
    })
  );
});
