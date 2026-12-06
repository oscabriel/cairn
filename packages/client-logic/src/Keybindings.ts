import { Array, Option } from "effect";

import { onlyIf } from "./OnlyIf.ts";

export type KeybindingCommand = "chat.new" | "thread.previous" | "thread.next";

export interface KeybindingShortcut {
  readonly key: string;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly shiftKey: boolean;
  readonly altKey: boolean;
  readonly modKey: boolean;
}

export interface Keybinding {
  readonly command: KeybindingCommand;
  readonly shortcut: KeybindingShortcut;
}

const normalizeKeyToken = (token: string): string => {
  if (token === "space") {
    return " ";
  }

  return token === "esc" ? "escape" : token;
};

export const parseKeybindingShortcut = (
  value: string
): Option.Option<KeybindingShortcut> => {
  const tokens = value
    .toLowerCase()
    .split("+")
    .map((token) => token.trim());

  let trailingEmpty = 0;

  while (tokens.at(-1) === "") {
    trailingEmpty += 1;
    tokens.pop();
  }

  if (trailingEmpty > 0) {
    tokens.push("+");
  }

  if (tokens.length === 0 || tokens.some((token) => token.length === 0)) {
    return Option.none();
  }

  let key = Option.none<string>();

  const shortcut = {
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    modKey: false,
  };

  for (const token of tokens) {
    if (token === "cmd" || token === "meta") {
      shortcut.metaKey = true;
    } else if (token === "ctrl" || token === "control") {
      shortcut.ctrlKey = true;
    } else if (token === "shift") {
      shortcut.shiftKey = true;
    } else if (token === "alt" || token === "option") {
      shortcut.altKey = true;
    } else if (token === "mod") {
      shortcut.modKey = true;
    } else if (Option.isSome(key)) {
      return Option.none();
    } else {
      key = Option.some(normalizeKeyToken(token));
    }
  }

  return Option.map(key, (named) => ({ key: named, ...shortcut }));
};

const DEFAULT_KEYS: ReadonlyArray<readonly [string, KeybindingCommand]> = [
  ["mod+n", "chat.new"],
  ["mod+shift+o", "chat.new"],
  ["mod+shift+[", "thread.previous"],
  ["mod+shift+]", "thread.next"],
];

export const KEYBINDINGS: ReadonlyArray<Keybinding> = Array.getSomes(
  DEFAULT_KEYS.map(([key, command]) =>
    Option.map(parseKeybindingShortcut(key), (shortcut) => ({
      command,
      shortcut,
    }))
  )
);

export const shortcutsFor = (
  command: KeybindingCommand
): ReadonlyArray<KeybindingShortcut> =>
  KEYBINDINGS.flatMap((binding) =>
    binding.command === command ? [binding.shortcut] : []
  );

const NAMED_KEY_LABELS = new Map([
  [" ", "Space"],
  ["escape", "Esc"],
  ["arrowup", "Up"],
  ["arrowdown", "Down"],
  ["arrowleft", "Left"],
  ["arrowright", "Right"],
]);

const formatShortcutKeyLabel = (key: string): string => {
  const named = NAMED_KEY_LABELS.get(key);

  if (named !== undefined) {
    return named;
  }

  return key.length === 1
    ? key.toUpperCase()
    : key.slice(0, 1).toUpperCase() + key.slice(1);
};

export const formatShortcutLabel = (
  shortcut: KeybindingShortcut,
  isMac: boolean
): string => {
  const keyLabel = formatShortcutKeyLabel(shortcut.key);
  const showMeta = shortcut.metaKey || (shortcut.modKey && isMac);
  const showCtrl = shortcut.ctrlKey || (shortcut.modKey && !isMac);

  if (isMac) {
    return `${showCtrl ? "⌃" : ""}${shortcut.altKey ? "⌥" : ""}${shortcut.shiftKey ? "⇧" : ""}${showMeta ? "⌘" : ""}${keyLabel}`;
  }

  return [
    ...onlyIf(showCtrl, "Ctrl"),
    ...onlyIf(shortcut.altKey, "Alt"),
    ...onlyIf(shortcut.shiftKey, "Shift"),
    ...onlyIf(showMeta, "Meta"),
    keyLabel,
  ].join("+");
};

const US_SHIFTED_PUNCTUATION = new Map([
  ["1", "!"],
  ["2", "@"],
  ["3", "#"],
  ["4", "$"],
  ["5", "%"],
  ["6", "^"],
  ["7", "&"],
  ["8", "*"],
  ["9", "("],
  ["0", ")"],
  ["`", "~"],
  ["-", "_"],
  ["=", "+"],
  ["[", "{"],
  ["]", "}"],
  ["\\", "|"],
  [";", ":"],
  ["'", '"'],
  [",", "<"],
  [".", ">"],
  ["/", "?"],
]);

export const shiftedShortcutKey = (shortcut: KeybindingShortcut): string =>
  shortcut.shiftKey
    ? (US_SHIFTED_PUNCTUATION.get(shortcut.key) ?? shortcut.key)
    : shortcut.key;
