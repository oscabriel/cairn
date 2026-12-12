import type { ThreadId } from "@cairn/domain/Ids";
import type { ProjectRow } from "@cairn/domain/views/ShellSidebarView";
import { Option, Schema } from "effect";
import type { Subscription } from "effect/ui";
import { HtmlSubscription } from "effect/ui/html";
import type { Html } from "effect/ui/html";

import type { KeyOverrides } from "../../domain/ClientSettings.ts";
import { Button, buttonDefaults } from "../../kit/Button.ts";
import { TYPE } from "../../kit/Classes.ts";
import {
  boundRows,
  chordMatches,
  conflictsOf,
  DIGITS,
  isBrowserReserved,
  pageKeyOverrides,
} from "./KeyBindings.ts";
import type {
  BoundRow,
  ChordPress,
  KeyChord,
  KeyShape,
} from "./KeyBindings.ts";
import { orderedManaged } from "./ProjectThreads.ts";

export type KeyScope =
  | "app"
  | "palette"
  | "shell"
  | "composer"
  | "composer-field"
  | "panel"
  | "queue"
  | "terminal";

export interface ThreadKey {
  readonly id: string;
  readonly chords: ReadonlyArray<KeyChord>;
  readonly shape: KeyShape;
  readonly label: string;
  readonly scope: KeyScope;
  readonly whileModal: boolean;
}

const modChord = (
  code: string,
  keys: ReadonlyArray<string>,
  label: string,
  shift: boolean,
  alt = false
): KeyChord => ({ mod: true, alt, shift, code, keys, label });

const plainChord = (key: string, shift: boolean): KeyChord => ({
  mod: false,
  alt: false,
  shift,
  code: key,
  keys: [key],
  label: key,
});

const letter = (upper: string, shift: boolean, alt = false): KeyChord =>
  modChord(`Key${upper}`, [upper.toLowerCase(), upper], upper, shift, alt);

export const THREAD_KEYS = [
  {
    id: "previous-thread",
    chords: [modChord("BracketLeft", ["[", "{"], "[", true)],
    shape: "single",
    label: "Previous thread in the list",
    scope: "shell",
    whileModal: false,
  },
  {
    id: "next-thread",
    chords: [modChord("BracketRight", ["]", "}"], "]", true)],
    shape: "single",
    label: "Next thread in the list",
    scope: "shell",
    whileModal: false,
  },
  {
    id: "numbered-thread",
    chords: DIGITS.map((digit) =>
      modChord(`Digit${digit}`, [digit], digit, false)
    ),
    shape: "digits",
    label: "Open the thread in that row of the list",
    scope: "shell",
    whileModal: false,
  },
  {
    id: "next-region",
    chords: [plainChord("F6", false)],
    shape: "single",
    label:
      "Move focus to the next area: thread list, transcript, composer, side panel",
    scope: "shell",
    whileModal: false,
  },
  {
    id: "previous-region",
    chords: [plainChord("F6", true)],
    shape: "single",
    label: "Move focus to the previous area",
    scope: "shell",
    whileModal: false,
  },
  {
    id: "thread-list",
    chords: [letter("B", false)],
    shape: "single",
    label: "Show or hide the thread list",
    scope: "shell",
    whileModal: false,
  },
  {
    id: "scratch",
    chords: [letter("J", false)],
    shape: "single",
    label: "Show or hide the scratch thread",
    scope: "app",
    whileModal: true,
  },
  {
    id: "command-palette",
    chords: [letter("K", false)],
    shape: "single",
    label: "Search threads and actions",
    scope: "app",
    whileModal: true,
  },
  {
    id: "file-picker",
    chords: [letter("P", false)],
    shape: "single",
    label: "Go to a file in the thread's folder",
    scope: "palette",
    whileModal: true,
  },
  {
    id: "content-search",
    chords: [letter("F", true)],
    shape: "single",
    label: "Search the contents of the thread's folder",
    scope: "palette",
    whileModal: true,
  },
  {
    id: "model-picker",
    chords: [letter("M", true)],
    shape: "single",
    label: "Choose the model",
    scope: "composer",
    whileModal: false,
  },
  {
    id: "thinking",
    chords: [letter("E", true)],
    shape: "single",
    label: "Choose the thinking level",
    scope: "composer",
    whileModal: false,
  },
  {
    id: "permission-mode",
    chords: [letter("A", true)],
    shape: "single",
    label: "Choose the permission mode",
    scope: "composer",
    whileModal: false,
  },
  {
    id: "stash-prompt",
    chords: [letter("S", false)],
    shape: "single",
    label: "Stash the draft, or list the stash when the draft is empty",
    scope: "composer-field",
    whileModal: false,
  },
  {
    id: "dictation",
    chords: [letter("D", true)],
    shape: "single",
    label: "Start or finish dictation",
    scope: "composer",
    whileModal: false,
  },
  {
    id: "send-queued-now",
    chords: [modChord("Enter", ["Enter"], "Enter", true)],
    shape: "single",
    label: "Send the oldest queued message now, or resume a held queue",
    scope: "queue",
    whileModal: false,
  },
  {
    id: "toggle-terminal",
    chords: [modChord("Backquote", ["`", "~"], "`", false)],
    shape: "single",
    label: "Show or hide the thread's terminal",
    scope: "terminal",
    whileModal: false,
  },
  {
    id: "close-panel-tab",
    chords: [letter("W", false)],
    shape: "single",
    label: "Close the side panel's tab",
    scope: "panel",
    whileModal: false,
  },
  {
    id: "reopen-panel-tab",
    chords: [letter("T", true)],
    shape: "single",
    label: "Reopen the side panel's last closed tab",
    scope: "panel",
    whileModal: false,
  },
  {
    id: "toggle-side-panel",
    chords: [letter("B", false, true)],
    shape: "single",
    label: "Show or hide the side panel",
    scope: "panel",
    whileModal: false,
  },
  {
    id: "maximise-side-panel",
    chords: [letter("E", false, true)],
    shape: "single",
    label: "Maximise or restore the side panel",
    scope: "panel",
    whileModal: false,
  },
] as const satisfies ReadonlyArray<ThreadKey>;

export type ThreadKeyRow = (typeof THREAD_KEYS)[number];

export type ThreadKeyId = ThreadKeyRow["id"];

export const ThreadKeyName = Schema.Literals(THREAD_KEYS.map((row) => row.id));

export const threadKeyRowOf = (id: ThreadKeyId): Option.Option<ThreadKeyRow> =>
  Option.fromUndefinedOr(THREAD_KEYS.find((row) => row.id === id));

export type ScopeKeyId<S extends KeyScope> = Extract<
  ThreadKeyRow,
  { readonly scope: S }
>["id"];

export interface KeyPress {
  readonly id: ThreadKeyId;
  readonly index: number;
}

export type BoundThreadKey = BoundRow<ThreadKeyRow>;

export type BoundThreadKeys = ReadonlyArray<BoundThreadKey>;

export const boundThreadKeys = (overrides: KeyOverrides): BoundThreadKeys =>
  boundRows<ThreadKeyRow>(THREAD_KEYS, overrides);

export const pageThreadKeys = (): BoundThreadKeys =>
  boundThreadKeys(pageKeyOverrides());

export const KEY_RECORDING_ATTRIBUTE = "data-key-recording";

export const isRecordingKeys = (): boolean =>
  globalThis.document.querySelector(`[${KEY_RECORDING_ATTRIBUTE}]`) !== null;

const pressablePageKeys = (): BoundThreadKeys =>
  isRecordingKeys() ? [] : pageThreadKeys();

export type ThreadKeyPayload = HtmlSubscription.GlobalPayload<Html.KeyPayload>;

export const pressedKeyIn = (
  table: BoundThreadKeys,
  scope: KeyScope,
  payload: ThreadKeyPayload
): Option.Option<KeyPress> => {
  if (payload.composing || payload.defaultPrevented || payload.repeat) {
    return Option.none();
  }

  return Option.firstSomeOf(
    table
      .filter(
        (row) => row.scope === scope && (row.whileModal || !payload.modal)
      )
      .map((row): Option.Option<KeyPress> => {
        const index = row.chords.findIndex((chord) =>
          chordMatches(chord, payload)
        );

        return index === -1
          ? Option.none()
          : Option.some({ id: row.id, index });
      })
  );
};

export const pressedKey = (
  scope: KeyScope,
  payload: ThreadKeyPayload
): Option.Option<KeyPress> => pressedKeyIn(pressablePageKeys(), scope, payload);

export const isKeyPressed = (id: ThreadKeyId, press: ChordPress): boolean =>
  pressablePageKeys().some(
    (row) =>
      row.id === id && row.chords.some((chord) => chordMatches(chord, press))
  );

export type ScopeHandlers<S extends KeyScope, Msg> = {
  readonly [Id in ScopeKeyId<S>]: (index: number, modal: boolean) => Msg;
};

const listenKeys = <S extends KeyScope, Msg>(
  tableOf: () => BoundThreadKeys,
  scope: S,
  handlers: ScopeHandlers<S, Msg>,
  capture: boolean
): Subscription.Subscription<Msg> => {
  const table: Readonly<
    Partial<Record<ThreadKeyId, (index: number, modal: boolean) => Msg>>
  > = handlers;

  return HtmlSubscription.onDocument(
    "keydown",
    (payload) =>
      Option.getOrUndefined(
        Option.flatMap(
          pressedKeyIn(isRecordingKeys() ? [] : tableOf(), scope, payload),
          (press) =>
            Option.map(Option.fromNullishOr(table[press.id]), (handler) =>
              handler(press.index, payload.modal)
            )
        )
      ),
    { preventDefault: true, capture }
  );
};

export const threadKeys = <S extends KeyScope, Msg>(
  scope: S,
  handlers: ScopeHandlers<S, Msg>,
  capture = false
): Subscription.Subscription<Msg> =>
  listenKeys(pageThreadKeys, scope, handlers, capture);

export const boundKeys = <S extends KeyScope, Msg>(
  overrides: KeyOverrides,
  scope: S,
  handlers: ScopeHandlers<S, Msg>
): Subscription.Subscription<Msg> => {
  const table = boundThreadKeys(overrides);

  return listenKeys(() => table, scope, handlers, false);
};

export const isApplePlatform = (userAgent: string): boolean =>
  /Mac|iPhone|iPad|iPod/u.test(userAgent);

const modText = (apple: boolean): string => (apple ? "Cmd" : "Ctrl");

const altText = (apple: boolean): string => (apple ? "Option" : "Alt");

const chordText = (chord: KeyChord, apple: boolean): string =>
  [
    ...(chord.mod ? [modText(apple)] : []),
    ...(chord.alt ? [altText(apple)] : []),
    ...(chord.shift ? ["Shift"] : []),
    chord.label,
  ].join("+");

export const keyText = (
  row: { readonly chords: ReadonlyArray<KeyChord> },
  apple: boolean
): Option.Option<string> => {
  const [first] = row.chords;
  const last = row.chords.at(-1);

  if (first === undefined || last === undefined) {
    return Option.none();
  }

  return Option.some(
    first === last
      ? chordText(first, apple)
      : `${chordText(first, apple)} to ${last.label}`
  );
};

export const keyTextIn = (
  table: BoundThreadKeys,
  id: ThreadKeyId,
  apple: boolean
): Option.Option<string> =>
  Option.flatMap(
    Option.fromNullishOr(table.find((row) => row.id === id)),
    (row) => keyText(row, apple)
  );

export const keyTextOf = (
  id: ThreadKeyId,
  apple: boolean
): Option.Option<string> => keyTextIn(pageThreadKeys(), id, apple);

export const threadWalkOf = (row: ProjectRow): ReadonlyArray<ThreadId> => {
  const { awake } = orderedManaged(row.managed);

  return [
    ...Option.toArray(
      Option.map(row.projectThread, (thread) => thread.threadId)
    ),
    ...awake.map((thread) => thread.threadId),
  ];
};

export const steppedThreadOf = (
  walk: ReadonlyArray<ThreadId>,
  current: Option.Option<ThreadId>,
  step: number
): Option.Option<ThreadId> => {
  if (walk.length === 0) {
    return Option.none();
  }

  const before = step > 0 ? -1 : walk.length;
  const at = Option.match(current, {
    onNone: () => -1,
    onSome: (threadId) => walk.indexOf(threadId),
  });
  const from = at === -1 ? before : at;

  return Option.fromNullishOr(
    walk[(((from + step) % walk.length) + walk.length) % walk.length]
  );
};

export interface KeyListEditor<Msg> {
  readonly recording: Option.Option<ThreadKeyId>;
  readonly problem: Option.Option<string>;
  readonly onRecord: (id: ThreadKeyId) => Msg;
  readonly onCancel: Msg;
  readonly onUnassign: (id: ThreadKeyId) => Msg;
  readonly onReset: (id: ThreadKeyId) => Msg;
}

export const RECORDING_TEXT = "Press the new keys";

export const UNASSIGNED_TEXT = "Unassigned";

export const RESERVED_TEXT =
  "A browser may keep these keys for its own tabs and windows.";

export const conflictText = (labels: ReadonlyArray<string>): string =>
  `Same keys as: ${labels.join("; ")}.`;

const keyButton = <Msg>(
  h: Html.H<Msg>,
  text: string,
  name: string,
  message: Msg
) =>
  Button(
    h,
    {
      ...buttonDefaults<Msg>(),
      size: "small",
      variant: "ghost",
      label: Option.some(name),
      onPress: Option.some(message),
    },
    [text]
  );

const shownKeyText = (
  row: BoundThreadKey,
  apple: boolean,
  recording: boolean
): string => {
  if (recording) {
    return RECORDING_TEXT;
  }

  return Option.getOrElse(keyText(row, apple), () => UNASSIGNED_TEXT);
};

const keyNote = <Msg>(h: Html.H<Msg>, slot: string, text: string) =>
  h.p.attr("data-slot", slot).class("text-ink-3", TYPE.small).children(text);

export const keyList = <Msg>(
  h: Html.H<Msg>,
  apple: boolean,
  table: BoundThreadKeys,
  editor: KeyListEditor<Msg>
) =>
  h.dl
    .attrs({ "data-slot": "key-list", "aria-label": "Keyboard shortcuts" })
    .class("flex flex-col")
    .children(
      table.map((row) => {
        const recording = Option.contains(editor.recording, row.id);
        const conflicts = conflictsOf<ThreadKeyRow>(table, row.id).map(
          (other) => other.label
        );
        const reserved = row.chords.some(isBrowserReserved);

        return h.div
          .key(row.id)
          .attrs({
            "data-key-id": row.id,
            "data-overridden": row.overridden ? "true" : "false",
            [KEY_RECORDING_ATTRIBUTE]: recording ? "true" : undefined,
          })
          .class(
            "flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t border-stroke-1 py-2.5 first:border-t-0"
          )
          .children(
            h.div
              .class("flex min-w-0 flex-col gap-0.5")
              .children(
                h.dt.class("text-ink-1", TYPE.ui).children(row.label),
                conflicts.length > 0 &&
                  keyNote(h, "key-conflict", conflictText(conflicts)),
                reserved && keyNote(h, "key-reserved", RESERVED_TEXT),
                recording &&
                  Option.isSome(editor.problem) &&
                  h.p
                    .attrs({ "data-slot": "key-problem", role: "alert" })
                    .class("text-tone-failed", TYPE.small)
                    .children(editor.problem.value)
              ),
            h.dd.class("flex flex-wrap items-center gap-1.5").children(
              h.kbd
                .attr("aria-live", recording ? "polite" : "off")
                .class(
                  "rounded-(--radius-small) bg-surface-sunken px-1.5 py-0.5 font-(family-name:--font-code) text-ink-2",
                  TYPE.small
                )
                .children(shownKeyText(row, apple, recording)),
              recording
                ? keyButton(
                    h,
                    "Cancel",
                    `Stop recording keys for ${row.label}`,
                    editor.onCancel
                  )
                : keyButton(
                    h,
                    "Record",
                    `Record new keys for ${row.label}`,
                    editor.onRecord(row.id)
                  ),
              !recording &&
                row.chords.length > 0 &&
                keyButton(
                  h,
                  "Unassign",
                  `Unassign the keys for ${row.label}`,
                  editor.onUnassign(row.id)
                ),
              !recording &&
                row.overridden &&
                keyButton(
                  h,
                  "Reset",
                  `Reset the keys for ${row.label}`,
                  editor.onReset(row.id)
                )
            )
          );
      })
    );
