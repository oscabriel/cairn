import { NOW, shellRow } from "@cairn/client-logic/ShellRowTestKit";
import type { ThreadShell } from "@cairn/protocol/Shell";
import { Option, Predicate } from "effect";
import { HtmlKeyboard } from "effect/ui/html";
import { assert, describe, it } from "vitest";

import { AppRoute, draftHref } from "../Route.ts";
import { drawnRowsOf, keyBindings, keyboardRowsOf } from "./Keys.ts";
import { Events, Message } from "./Message.ts";
import type { ShortcutCommand } from "./Message.ts";
import { MenuTarget } from "./Model.ts";
import type { Model } from "./Model.ts";
import {
  CAIRN,
  DEV,
  MANAGED,
  MYR,
  onProjectThread,
  PROJECT_THREAD,
  SCRATCH_THREAD,
  shellModelOn,
} from "./ShellFixtures.ts";
import { shortcutsOf } from "./Subscription.ts";
import { inform, update } from "./Update.ts";

const managedAt = (index: number): ThreadShell => {
  const found = MANAGED[index];

  if (found === undefined) {
    throw new Error(`no managed fixture ${String(index)}`);
  }

  return found;
};

const asking = managedAt(0);

const running = managedAt(1);

const held = managedAt(3);

const onThread = (thread: Pick<ThreadShell, "id">) =>
  shellModelOn(AppRoute.Thread({ params: { threadId: thread.id } }));

const press = (model: Model, command: ShortcutCommand) =>
  update(model, Message.PressedShortcut({ command }));

const destination = (
  model: Model,
  command: ShortcutCommand
): Option.Option<string> => {
  const { event } = press(model, command);

  return event !== undefined && Predicate.isTagged(event, "RequestedNavigate")
    ? Option.some(event.url)
    : Option.none();
};

const pathOf = (threadId: string) => `/t/${threadId}`;

const chordOf = (row: HtmlKeyboard.Shortcut<Message>): string =>
  [
    row.mod === true ? "Mod" : null,
    row.ctrl === true ? "Control" : null,
    row.meta === true ? "Meta" : null,
    row.alt === true ? "Alt" : null,
    row.shift === true ? "Shift" : null,
    row.key,
  ]
    .filter(Predicate.isNotNull)
    .join("+");

const keydown = (
  key: string,
  modifiers: Partial<Record<"ctrl" | "meta" | "shift" | "alt", boolean>>,
  editable = false
) => ({
  key,
  code: "",
  ctrl: modifiers.ctrl ?? false,
  meta: modifiers.meta ?? false,
  shift: modifiers.shift ?? false,
  alt: modifiers.alt ?? false,
  repeat: false,
  composing: false,
  editable,
  selectionStart: null,
  selectionEnd: null,
  modal: false,
  defaultPrevented: false,
});

describe("the key bindings", () => {
  it("bind only the commands the shell answers", () => {
    const keys = keyBindings.map(chordOf);

    assert.deepStrictEqual(keys, [
      "Mod+n",
      "Mod+N",
      "Mod+Shift+o",
      "Mod+Shift+O",
      "Mod+Shift+{",
      "Mod+Shift+}",
    ]);

    for (const unbound of [
      "Mod+Shift+s",
      "Mod+Shift+p",
      "Mod+z",
      "Mod+b",
      "Mod+d",
      "Mod+k",
      "Mod+Shift+m",
    ]) {
      assert.notInclude(keys, unbound);
    }
  });

  it("are each listed for the settings page, with the scratch key and Escape", () => {
    assert.deepStrictEqual(
      keyboardRowsOf(false).map((row) => [row.title, row.keys]),
      [
        ["New thread", ["Ctrl+N", "Ctrl+Shift+O"]],
        ["Previous thread", ["Ctrl+Shift+["]],
        ["Next thread", ["Ctrl+Shift+]"]],
        ["Scratch thread", ["Ctrl+J"]],
        ["Close", ["Esc"]],
      ]
    );
    assert.deepStrictEqual(keyboardRowsOf(true)[0]?.keys, ["⌘N", "⇧⌘O"]);
  });
});

describe("the shell's keys on the page", () => {
  it("answer each chord as the browser reports it, even while the user types", () => {
    const answer = HtmlKeyboard.shortcuts(shortcutsOf(onProjectThread));

    assert.deepStrictEqual(
      answer(keydown("O", { ctrl: true, shift: true }, true)),
      Message.PressedShortcut({ command: "chat.new" })
    );
    assert.deepStrictEqual(
      answer(keydown("n", { meta: true })),
      Message.PressedShortcut({ command: "chat.new" })
    );
    assert.deepStrictEqual(
      answer(keydown("}", { ctrl: true, shift: true })),
      Message.PressedShortcut({ command: "thread.next" })
    );
    assert.isUndefined(answer(keydown("n", {})));
  });

  it("show or hide the scratch thread on Cmd+J or Ctrl+J, even over a dialog", () => {
    const answer = HtmlKeyboard.shortcuts(shortcutsOf(onProjectThread));

    for (const modifiers of [{ ctrl: true }, { meta: true }]) {
      assert.deepStrictEqual(
        answer({ ...keydown("j", modifiers, true), modal: true }),
        Message.PressedScratchShortcut()
      );
    }
  });

  it("close an open menu on Escape, and leave Escape alone otherwise", () => {
    const withMenu = update(
      onProjectThread,
      Message.ClickedMenu({ target: MenuTarget.Project({ projectId: CAIRN }) })
    ).model;

    assert.deepStrictEqual(
      HtmlKeyboard.shortcuts(shortcutsOf(withMenu))(keydown("Escape", {})),
      Message.PressedEscape()
    );
    assert.isUndefined(
      HtmlKeyboard.shortcuts(shortcutsOf(onProjectThread))(
        keydown("Escape", {})
      )
    );
  });
});

describe("Previous and Next thread", () => {
  it("walk the rows the sidebar draws, top to bottom", () => {
    assert.deepStrictEqual(
      drawnRowsOf(onProjectThread).map((row) => row.threadId),
      [PROJECT_THREAD, asking.id, running.id, held.id]
    );
    assert.deepStrictEqual(
      destination(onProjectThread, "thread.next"),
      Option.some(pathOf(asking.id))
    );
    assert.deepStrictEqual(
      destination(onThread(running), "thread.previous"),
      Option.some(pathOf(asking.id))
    );
    assert.isTrue(
      Option.isNone(destination(onProjectThread, "thread.previous"))
    );
  });

  it("stop at the last row drawn, never reaching a folded row or a thread no list shows", () => {
    assert.isTrue(Option.isNone(destination(onThread(held), "thread.next")));

    const onScratch = shellModelOn(
      AppRoute.Thread({ params: { threadId: SCRATCH_THREAD } })
    );

    assert.isTrue(Option.isNone(destination(onScratch, "thread.next")));
    assert.isTrue(Option.isNone(destination(onScratch, "thread.previous")));
  });

  it("reach the resting rows once their fold is open", () => {
    const opened = update(
      onThread(held),
      Message.ClickedRestingThreads()
    ).model;

    const firstResting = drawnRowsOf(opened).at(4);

    assert.isDefined(firstResting);
    assert.deepStrictEqual(
      destination(opened, "thread.next"),
      Option.some(pathOf(firstResting?.threadId ?? ""))
    );
  });

  it("open an earlier project thread as its row in the open Previous fold does", () => {
    const earlier = shellRow(40, {
      projectId: CAIRN,
      title: "Last week's project thread",
      archivedAt: Option.some(NOW),
    });

    const told = inform(onProjectThread, onProjectThread.context).model;

    const read = update(
      told,
      Message.ReceivedPreviousThreads({
        request: told.previous.request,
        page: { threads: [earlier], next: Option.none() },
        more: false,
      })
    ).model;

    const folded = update(read, Message.ClickedPreviousThreads()).model;

    const onHeld: Model = {
      ...folded,
      context: {
        ...folded.context,
        route: AppRoute.Thread({ params: { threadId: held.id } }),
      },
    };

    const pressed = press(onHeld, "thread.next");

    assert.deepStrictEqual(
      pressed.event,
      Events.RequestedNavigate({ url: pathOf(earlier.id) })
    );
    assert.isTrue(
      Option.exists(
        pressed.model.previous.opened,
        (opened) => opened.id === earlier.id
      )
    );
  });
});

describe("New thread", () => {
  it("opens the project thread of the project the user is in (ADR 0048)", () => {
    assert.deepStrictEqual(
      destination(onThread(asking), "chat.new"),
      Option.some(pathOf(PROJECT_THREAD))
    );
    assert.deepStrictEqual(
      destination(shellModelOn(AppRoute.Settings()), "chat.new"),
      Option.some(pathOf(PROJECT_THREAD))
    );
  });

  it("stays in the project the sidebar shows, never jumping to the hero's default", () => {
    const draftId = asking.id;

    const onMyrDraft = inform(
      shellModelOn(AppRoute.Draft({ params: { draftId } })),
      {
        ...shellModelOn(AppRoute.Draft({ params: { draftId } })).context,
        draftProjectId: Option.some(MYR),
      }
    ).model;

    const onSettings: Model = {
      ...shellModelOn(AppRoute.Settings()),
      selectedProjectId: Option.some(DEV),
    };

    for (const [model, projectId] of [
      [onMyrDraft, MYR],
      [onSettings, DEV],
    ] as const) {
      const pressed = press(model, "chat.new");

      assert.isUndefined(pressed.event);
      assert.deepStrictEqual(
        (pressed.commands ?? []).map(({ name }) => name),
        ["cairn/shell/PrepareProjectDraft"]
      );
      assert.deepStrictEqual(
        update(
          pressed.model,
          Message.PreparedProjectDraft({ projectId, draftId })
        ).event,
        Events.RequestedProjectDraft({ projectId, draftId })
      );
    }
  });

  it("stays put on the project thread itself", () => {
    const pressed = press(onProjectThread, "chat.new");

    assert.isUndefined(pressed.event);
    assert.lengthOf(pressed.commands ?? [], 0);
  });

  it("opens a draft of the project where it has no project thread, and a new draft where there is no project", () => {
    const shell = Option.getOrThrow(onProjectThread.context.shell);

    const withProjects = (projects: typeof shell.projects): Model => ({
      ...onProjectThread,
      context: {
        ...onProjectThread.context,
        shell: Option.some({ ...shell, projects }),
      },
    });

    const without = withProjects(
      shell.projects.map((project) => ({
        ...project,
        projectThreadId: Option.none(),
      }))
    );

    const inProject = press(without, "chat.new");

    assert.deepStrictEqual(
      (inProject.commands ?? []).map(({ name }) => name),
      ["cairn/shell/PrepareProjectDraft"]
    );

    const scratchOnly = withProjects(
      shell.projects.filter((project) => project.kind === "scratch")
    );

    const pressed = press(scratchOnly, "chat.new");

    assert.deepStrictEqual(
      (pressed.commands ?? []).map(({ name }) => name),
      ["cairn/shell/PrepareDraft"]
    );

    const draftId = asking.id;

    assert.deepStrictEqual(
      update(scratchOnly, Message.PreparedDraft({ draftId })).event,
      Events.RequestedNavigate({ url: draftHref(draftId) })
    );
  });
});
