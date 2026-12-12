import { Option, Predicate } from "effect";

export const KEYBOARD_CODES = [
  "Unidentified",
  "Backquote",
  "Backslash",
  "BracketLeft",
  "BracketRight",
  "Comma",
  "Digit0",
  "Digit1",
  "Digit2",
  "Digit3",
  "Digit4",
  "Digit5",
  "Digit6",
  "Digit7",
  "Digit8",
  "Digit9",
  "Equal",
  "IntlBackslash",
  "IntlRo",
  "IntlYen",
  "KeyA",
  "KeyB",
  "KeyC",
  "KeyD",
  "KeyE",
  "KeyF",
  "KeyG",
  "KeyH",
  "KeyI",
  "KeyJ",
  "KeyK",
  "KeyL",
  "KeyM",
  "KeyN",
  "KeyO",
  "KeyP",
  "KeyQ",
  "KeyR",
  "KeyS",
  "KeyT",
  "KeyU",
  "KeyV",
  "KeyW",
  "KeyX",
  "KeyY",
  "KeyZ",
  "Minus",
  "Period",
  "Quote",
  "Semicolon",
  "Slash",
  "AltLeft",
  "AltRight",
  "Backspace",
  "CapsLock",
  "ContextMenu",
  "ControlLeft",
  "ControlRight",
  "Enter",
  "MetaLeft",
  "MetaRight",
  "ShiftLeft",
  "ShiftRight",
  "Space",
  "Tab",
  "Convert",
  "KanaMode",
  "NonConvert",
  "Delete",
  "End",
  "Help",
  "Home",
  "Insert",
  "PageDown",
  "PageUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "ArrowUp",
  "NumLock",
  "Numpad0",
  "Numpad1",
  "Numpad2",
  "Numpad3",
  "Numpad4",
  "Numpad5",
  "Numpad6",
  "Numpad7",
  "Numpad8",
  "Numpad9",
  "NumpadAdd",
  "NumpadBackspace",
  "NumpadClear",
  "NumpadClearEntry",
  "NumpadComma",
  "NumpadDecimal",
  "NumpadDivide",
  "NumpadEnter",
  "NumpadEqual",
  "NumpadMemoryAdd",
  "NumpadMemoryClear",
  "NumpadMemoryRecall",
  "NumpadMemoryStore",
  "NumpadMemorySubtract",
  "NumpadMultiply",
  "NumpadParenLeft",
  "NumpadParenRight",
  "NumpadSubtract",
  "NumpadSeparator",
  "NumpadArrowUp",
  "NumpadArrowDown",
  "NumpadArrowRight",
  "NumpadArrowLeft",
  "NumpadBegin",
  "NumpadHome",
  "NumpadEnd",
  "NumpadInsert",
  "NumpadDelete",
  "NumpadPageUp",
  "NumpadPageDown",
  "Escape",
  "F1",
  "F2",
  "F3",
  "F4",
  "F5",
  "F6",
  "F7",
  "F8",
  "F9",
  "F10",
  "F11",
  "F12",
  "F13",
  "F14",
  "F15",
  "F16",
  "F17",
  "F18",
  "F19",
  "F20",
  "F21",
  "F22",
  "F23",
  "F24",
  "F25",
  "Fn",
  "FnLock",
  "PrintScreen",
  "ScrollLock",
  "Pause",
  "BrowserBack",
  "BrowserFavorites",
  "BrowserForward",
  "BrowserHome",
  "BrowserRefresh",
  "BrowserSearch",
  "BrowserStop",
  "Eject",
  "LaunchApp1",
  "LaunchApp2",
  "LaunchMail",
  "MediaPlayPause",
  "MediaSelect",
  "MediaStop",
  "MediaTrackNext",
  "MediaTrackPrevious",
  "Power",
  "Sleep",
  "AudioVolumeDown",
  "AudioVolumeMute",
  "AudioVolumeUp",
  "WakeUp",
  "Copy",
  "Cut",
  "Paste",
] as const;

const KEY_BY_CODE: ReadonlyMap<string, number> = new Map(
  KEYBOARD_CODES.map((code, index) => [code, index])
);

export const ghosttyKeyOfCode = (code: string): number =>
  KEY_BY_CODE.get(code) ?? 0;

const NUMPAD_NAVIGATION: ReadonlyMap<string, number> = new Map(
  (
    [
      ["ArrowDown", "NumpadArrowDown"],
      ["ArrowLeft", "NumpadArrowLeft"],
      ["ArrowRight", "NumpadArrowRight"],
      ["ArrowUp", "NumpadArrowUp"],
      ["Clear", "NumpadBegin"],
      ["Delete", "NumpadDelete"],
      ["End", "NumpadEnd"],
      ["Home", "NumpadHome"],
      ["Insert", "NumpadInsert"],
      ["PageDown", "NumpadPageDown"],
      ["PageUp", "NumpadPageUp"],
    ] as const
  ).map(([key, code]) => [key, ghosttyKeyOfCode(code)])
);

export type KeyFacts = Pick<
  KeyboardEvent,
  "altKey" | "code" | "ctrlKey" | "key" | "metaKey" | "shiftKey"
>;

export const ghosttyKeyOfEvent = (
  event: Pick<KeyboardEvent, "code" | "key">
): number => {
  const named = event.code.startsWith("Numpad")
    ? (NUMPAD_NAVIGATION.get(event.key) ?? 0)
    : ghosttyKeyOfCode(event.key);

  return named === 0 ? ghosttyKeyOfCode(event.code) : named;
};

const ONE_CODE_POINT = /^.$/su;

export const isOneCharacter = (text: string): boolean =>
  ONE_CODE_POINT.test(text);

export const MODS = {
  shift: 1,
  ctrl: 2,
  alt: 4,
  meta: 8,
  capsLock: 16,
  numLock: 32,
} as const;

export const consumedMods = (event: KeyFacts, apple: boolean): number => {
  if (event.ctrlKey || event.metaKey || !isOneCharacter(event.key)) {
    return 0;
  }

  if (event.altKey && !apple) {
    return 0;
  }

  return (event.shiftKey ? MODS.shift : 0) + (event.altKey ? MODS.alt : 0);
};

export const US_SHIFTED_TO_UNSHIFTED: ReadonlyMap<string, string> = new Map([
  ["!", "1"],
  ["@", "2"],
  ["#", "3"],
  ["$", "4"],
  ["%", "5"],
  ["^", "6"],
  ["&", "7"],
  ["*", "8"],
  ["(", "9"],
  [")", "0"],
  ["~", "`"],
  ["_", "-"],
  ["+", "="],
  ["{", "["],
  ["}", "]"],
  ["|", "\\"],
  [":", ";"],
  ['"', "'"],
  ["<", ","],
  [">", "."],
  ["?", "/"],
]);

export interface KeyboardLayout {
  get(code: string): string | undefined;
}

const codepointOf = (text: string): number => text.codePointAt(0) ?? 0;

export const unshiftedCodepoint = (
  event: Pick<KeyboardEvent, "code" | "key" | "shiftKey">,
  layout: Option.Option<KeyboardLayout>
): number => {
  if (!isOneCharacter(event.key)) {
    return 0;
  }

  const printed = Option.flatMap(layout, (map) =>
    Option.fromUndefinedOr(map.get(event.code))
  );

  if (Option.isSome(printed) && isOneCharacter(printed.value)) {
    return codepointOf(printed.value);
  }

  if (/^[A-Z]$/u.test(event.key)) {
    return codepointOf(event.key.toLowerCase());
  }

  if (!event.shiftKey) {
    return codepointOf(event.key);
  }

  const unshifted = US_SHIFTED_TO_UNSHIFTED.get(event.key);

  if (unshifted !== undefined) {
    return codepointOf(unshifted);
  }

  const lower = event.key.toLowerCase();

  return lower !== event.key && isOneCharacter(lower) ? codepointOf(lower) : 0;
};

export const keyNamesOf = (event: KeyFacts): ReadonlySet<string> => {
  const names = new Set([event.key.toLowerCase()]);
  const typesCharacter = event.key.length === 1 || event.key === "Dead";
  const letter = typesCharacter
    ? /^Key(?<letter>[A-Z])$/u.exec(event.code)?.groups?.letter
    : undefined;

  if (letter !== undefined) {
    names.add(letter.toLowerCase());
  }

  return names;
};

interface LayoutSource {
  getLayoutMap(): Promise<KeyboardLayout>;
  addEventListener?(type: string, listener: () => void): void;
  removeEventListener?(type: string, listener: () => void): void;
}

const isLayoutSource = (value: unknown): value is LayoutSource =>
  Predicate.hasProperty(value, "getLayoutMap") &&
  Predicate.isFunction(value.getLayoutMap);

let currentLayout: Option.Option<KeyboardLayout> = Option.none();

export const keyboardLayout = (): Option.Option<KeyboardLayout> =>
  currentLayout;

export const trackKeyboardLayout = (
  keyboard: unknown,
  focusTarget: EventTarget
): (() => void) => {
  if (!isLayoutSource(keyboard)) {
    return () => {};
  }

  let revision = 0;

  const refresh = async (clear: boolean): Promise<void> => {
    revision += 1;

    const request = revision;

    if (clear) {
      currentLayout = Option.none();
    }

    const layout = await keyboard.getLayoutMap().catch(() => currentLayout);

    if (request === revision) {
      currentLayout = Option.isOption(layout) ? layout : Option.some(layout);
    }
  };

  const onLayoutChange = () => {
    void refresh(true);
  };
  const onFocus = () => {
    void refresh(false);
  };

  void refresh(true);
  keyboard.addEventListener?.("layoutchange", onLayoutChange);
  focusTarget.addEventListener("focus", onFocus);

  return () => {
    revision += 1;
    currentLayout = Option.none();
    keyboard.removeEventListener?.("layoutchange", onLayoutChange);
    focusTarget.removeEventListener("focus", onFocus);
  };
};
