import { Option, Result } from "effect";

import {
  decodeKeyOverrides,
  KEY_BINDINGS_ATTRIBUTE,
} from "../../domain/ClientSettings.ts";
import type {
  BoundChord,
  KeyBinding,
  KeyOverrides,
} from "../../domain/ClientSettings.ts";

export interface KeyChord {
  readonly mod: boolean;
  readonly alt: boolean;
  readonly shift: boolean;
  readonly code: string;
  readonly keys: ReadonlyArray<string>;
  readonly label: string;
}

export interface ChordPress {
  readonly key: string;
  readonly code: string;
  readonly shift: boolean;
  readonly ctrl: boolean;
  readonly alt: boolean;
  readonly meta: boolean;
}

export type KeyShape = "single" | "digits";

export interface KeyRow {
  readonly id: string;
  readonly chords: ReadonlyArray<KeyChord>;
  readonly shape: KeyShape;
}

export type BoundRow<R extends KeyRow> = Omit<R, "chords"> & {
  readonly chords: ReadonlyArray<KeyChord>;
  readonly defaults: ReadonlyArray<KeyChord>;
  readonly overridden: boolean;
};

interface KeyName {
  readonly label: string;
  readonly keys: ReadonlyArray<string>;
}

export const DIGITS = ["1", "2", "3", "4", "5", "6", "7", "8", "9"] as const;

const NAMED_KEYS: Readonly<Record<string, KeyName>> = {
  BracketLeft: { label: "[", keys: ["[", "{"] },
  BracketRight: { label: "]", keys: ["]", "}"] },
  Backquote: { label: "`", keys: ["`", "~"] },
  Minus: { label: "-", keys: ["-", "_"] },
  Equal: { label: "=", keys: ["=", "+"] },
  Semicolon: { label: ";", keys: [";", ":"] },
  Quote: { label: "'", keys: ["'", '"'] },
  Comma: { label: ",", keys: [",", "<"] },
  Period: { label: ".", keys: [".", ">"] },
  Slash: { label: "/", keys: ["/", "?"] },
  Backslash: { label: "\\", keys: ["\\", "|"] },
  Enter: { label: "Enter", keys: ["Enter"] },
  Space: { label: "Space", keys: [" "] },
  Backspace: { label: "Backspace", keys: ["Backspace"] },
  Delete: { label: "Delete", keys: ["Delete"] },
  ArrowUp: { label: "Up", keys: ["ArrowUp"] },
  ArrowDown: { label: "Down", keys: ["ArrowDown"] },
  ArrowLeft: { label: "Left", keys: ["ArrowLeft"] },
  ArrowRight: { label: "Right", keys: ["ArrowRight"] },
  Home: { label: "Home", keys: ["Home"] },
  End: { label: "End", keys: ["End"] },
  PageUp: { label: "Page Up", keys: ["PageUp"] },
  PageDown: { label: "Page Down", keys: ["PageDown"] },
};

const LETTER_CODE = /^Key(?<letter>[A-Z])$/u;

const DIGIT_CODE = /^Digit(?<digit>[0-9])$/u;

const FUNCTION_CODE = /^F(?:[1-9]|1[0-2])$/u;

export const keyNameOf = (code: string): Option.Option<KeyName> => {
  const letter = LETTER_CODE.exec(code)?.groups?.letter;

  if (letter !== undefined) {
    return Option.some({ label: letter, keys: [letter.toLowerCase(), letter] });
  }

  const digit = DIGIT_CODE.exec(code)?.groups?.digit;

  if (digit !== undefined) {
    return Option.some({ label: digit, keys: [digit] });
  }

  if (FUNCTION_CODE.test(code)) {
    return Option.some({ label: code, keys: [code] });
  }

  return Option.fromUndefinedOr(NAMED_KEYS[code]);
};

export const chordOf = (bound: BoundChord): Option.Option<KeyChord> =>
  Option.map(keyNameOf(bound.code), (name) => ({ ...bound, ...name }));

export const boundChordOf = (chord: KeyChord): BoundChord => ({
  mod: chord.mod,
  alt: chord.alt,
  shift: chord.shift,
  code: chord.code,
});

export const sameChord = (left: KeyChord, right: KeyChord): boolean =>
  left.mod === right.mod &&
  left.alt === right.alt &&
  left.shift === right.shift &&
  left.code === right.code;

const chordsOfBinding = (
  shape: KeyShape,
  binding: KeyBinding
): ReadonlyArray<KeyChord> => {
  if (binding === "unassigned") {
    return [];
  }

  return shape === "digits"
    ? DIGITS.flatMap((digit) =>
        Option.toArray(chordOf({ ...binding, code: `Digit${digit}` }))
      )
    : Option.toArray(chordOf(binding));
};

export const boundRows = <R extends KeyRow>(
  rows: ReadonlyArray<R>,
  overrides: KeyOverrides
): ReadonlyArray<BoundRow<R>> =>
  rows.map((row) =>
    Option.match(Option.fromUndefinedOr(overrides[row.id]), {
      onNone: () => ({
        ...row,
        defaults: row.chords,
        overridden: false,
      }),
      onSome: (binding) => ({
        ...row,
        chords: chordsOfBinding(row.shape, binding),
        defaults: row.chords,
        overridden: true,
      }),
    })
  );

export const chordMatches = (chord: KeyChord, press: ChordPress): boolean =>
  (chord.mod ? press.ctrl !== press.meta : !press.ctrl && !press.meta) &&
  press.shift === chord.shift &&
  press.alt === chord.alt &&
  (press.code === ""
    ? chord.keys.includes(press.key)
    : press.code === chord.code);

export const conflictsOf = <R extends KeyRow>(
  rows: ReadonlyArray<BoundRow<R>>,
  id: R["id"]
): ReadonlyArray<BoundRow<R>> => {
  const own = rows.find((row) => row.id === id)?.chords ?? [];

  return rows.filter(
    (row) =>
      row.id !== id &&
      row.chords.some((chord) => own.some((mine) => sameChord(chord, mine)))
  );
};

const RESERVED_PLAIN = ["KeyN", "KeyT", "KeyW", "Tab"];

const RESERVED_SHIFTED = ["KeyN", "KeyT", "KeyW", "Tab"];

export const isBrowserReserved = (chord: KeyChord): boolean =>
  chord.mod &&
  !chord.alt &&
  (chord.shift ? RESERVED_SHIFTED : RESERVED_PLAIN).includes(chord.code);

export const withBinding = (
  overrides: KeyOverrides,
  id: string,
  binding: KeyBinding
): KeyOverrides => ({ ...overrides, [id]: binding });

export const withoutBinding = (
  overrides: KeyOverrides,
  id: string
): KeyOverrides =>
  Object.fromEntries(Object.entries(overrides).filter(([key]) => key !== id));

const MODIFIER_CODES = new Set([
  "ShiftLeft",
  "ShiftRight",
  "ControlLeft",
  "ControlRight",
  "AltLeft",
  "AltRight",
  "MetaLeft",
  "MetaRight",
  "OSLeft",
  "OSRight",
  "CapsLock",
]);

const MODIFIER_KEYS = new Set([
  "Shift",
  "Control",
  "Alt",
  "Meta",
  "OS",
  "AltGraph",
]);

export const isBareEscape = (press: ChordPress): boolean =>
  press.key === "Escape" &&
  !press.shift &&
  !press.ctrl &&
  !press.alt &&
  !press.meta;

export const UNKNOWN_KEY_TEXT = "That key cannot be used for a shortcut.";

export const DIGIT_KEY_TEXT =
  "Press a number key with the modifiers to use for rows 1 to 9.";

export const PLAIN_KEY_TEXT =
  "Hold Ctrl, Cmd or Alt with that key, so it still types in a text field.";

export const BOTH_MODS_TEXT = "Hold Ctrl or Cmd, not both.";

export const recordedChord = (
  shape: KeyShape,
  press: ChordPress
): Option.Option<Result.Result<BoundChord, string>> => {
  if (MODIFIER_CODES.has(press.code) || MODIFIER_KEYS.has(press.key)) {
    return Option.none();
  }

  if (press.ctrl && press.meta) {
    return Option.some(Result.fail(BOTH_MODS_TEXT));
  }

  const bound: BoundChord = {
    mod: press.ctrl || press.meta,
    alt: press.alt,
    shift: press.shift,
    code: press.code,
  };

  if (Option.isNone(keyNameOf(press.code))) {
    return Option.some(Result.fail(UNKNOWN_KEY_TEXT));
  }

  if (shape === "digits" && !/^Digit[1-9]$/u.test(press.code)) {
    return Option.some(Result.fail(DIGIT_KEY_TEXT));
  }

  if (!bound.mod && !bound.alt && !FUNCTION_CODE.test(press.code)) {
    return Option.some(Result.fail(PLAIN_KEY_TEXT));
  }

  return Option.some(Result.succeed(bound));
};

export const pageKeyOverrides = (): KeyOverrides =>
  Option.getOrElse(
    Option.flatMap(
      Option.fromNullOr(
        globalThis.document.documentElement.getAttribute(KEY_BINDINGS_ATTRIBUTE)
      ),
      decodeKeyOverrides
    ),
    () => ({})
  );

const sameMods = (left: BoundChord, right: BoundChord): boolean =>
  left.mod === right.mod &&
  left.alt === right.alt &&
  left.shift === right.shift;

const isDefaultBinding = (row: KeyRow, bound: BoundChord): boolean => {
  const [first] = row.chords;

  if (first === undefined) {
    return false;
  }

  return row.shape === "digits"
    ? sameMods(boundChordOf(first), bound)
    : row.chords.length === 1 &&
        sameMods(boundChordOf(first), bound) &&
        first.code === bound.code;
};

export const recordedOverrides = (
  overrides: KeyOverrides,
  row: KeyRow,
  bound: BoundChord
): KeyOverrides =>
  isDefaultBinding(row, bound)
    ? withoutBinding(overrides, row.id)
    : withBinding(overrides, row.id, bound);
