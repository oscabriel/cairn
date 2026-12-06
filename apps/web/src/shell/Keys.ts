import {
  formatShortcutLabel,
  KEYBINDINGS,
  shiftedShortcutKey,
  shortcutsFor,
} from "@cairn/client-logic/Keybindings";
import type {
  KeybindingCommand,
  KeybindingShortcut,
} from "@cairn/client-logic/Keybindings";
import type { ThreadId } from "@cairn/protocol/Ids";
import type { ThreadShell } from "@cairn/protocol/Shell";
import { Option } from "effect";
import type { HtmlKeyboard } from "effect/ui/html";

import { Message } from "./Message.ts";
import type { Model } from "./Model.ts";
import { sidebarContentOf } from "./View.ts";

export const pressedKeyOf = (shortcut: KeybindingShortcut): string => {
  const key = shiftedShortcutKey(shortcut);

  return shortcut.shiftKey && /^[a-z]$/u.test(key) ? key.toUpperCase() : key;
};

const letterCases = (key: string): ReadonlyArray<string> =>
  /^[a-z]$/iu.test(key) ? [key.toLowerCase(), key.toUpperCase()] : [key];

export const keyBindings: ReadonlyArray<HtmlKeyboard.Shortcut<Message>> =
  KEYBINDINGS.flatMap((binding) =>
    letterCases(pressedKeyOf(binding.shortcut)).map((key) => ({
      key,
      message: Message.PressedShortcut({ command: binding.command }),
      mod: binding.shortcut.modKey,
      ctrl: binding.shortcut.ctrlKey,
      meta: binding.shortcut.metaKey,
      alt: binding.shortcut.altKey,
      shift: binding.shortcut.shiftKey,
      whileTyping: true,
    }))
  );

export interface DrawnRow {
  readonly threadId: ThreadId;
  readonly earlier: Option.Option<ThreadShell>;
}

const toThread = (threadId: ThreadId): DrawnRow => ({
  threadId,
  earlier: Option.none(),
});

export const drawnRowsOf = (model: Model): ReadonlyArray<DrawnRow> => {
  const content = sidebarContentOf(model);
  const { managed } = content;

  return [
    ...Option.toArray(
      Option.map(content.projectThread, (top) => toThread(top.thread.id))
    ),
    ...managed.live.visibleRows.map((row) => toThread(row.thread.id)),
    ...(managed.isRestingOpen ? managed.resting.visibleRows : []).map((row) =>
      toThread(row.thread.id)
    ),
    ...Option.toArray(managed.openResting).map((row) =>
      toThread(row.thread.id)
    ),
    ...Option.match(content.previous, {
      onNone: () => [],
      onSome: (previous) =>
        previous.isOpen
          ? previous.rows.map((row) => ({
              threadId: row.thread.id,
              earlier: Option.some(row.thread),
            }))
          : [],
    }),
  ];
};

export interface KeyboardRow {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly keys: ReadonlyArray<string>;
}

const labelsFor = (
  command: KeybindingCommand,
  isMac: boolean
): ReadonlyArray<string> =>
  shortcutsFor(command).map((shortcut) => formatShortcutLabel(shortcut, isMac));

export const keyboardRowsOf = (isMac: boolean): ReadonlyArray<KeyboardRow> => [
  {
    id: "new-thread",
    title: "New thread",
    description:
      "Opens the project thread of the project you are in, or a new thread where it has none.",
    keys: labelsFor("chat.new", isMac),
  },
  {
    id: "previous-thread",
    title: "Previous thread",
    description: "Opens the row above the open thread in the sidebar.",
    keys: labelsFor("thread.previous", isMac),
  },
  {
    id: "next-thread",
    title: "Next thread",
    description: "Opens the row below the open thread in the sidebar.",
    keys: labelsFor("thread.next", isMac),
  },
  {
    id: "scratch",
    title: "Scratch thread",
    description: "Shows or hides the scratch thread, even while you type.",
    keys: [isMac ? "⌘J" : "Ctrl+J"],
  },
  {
    id: "close",
    title: "Close",
    description:
      "Closes the open dialog, menu, add-project picker, panel sheet or scratch thread.",
    keys: ["Esc"],
  },
];
