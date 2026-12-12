import type { ThreadId } from "@cairn/domain/Ids";
import type { ProjectRow } from "@cairn/domain/views/ShellSidebarView";
import { Option } from "effect";
import type { Subscription } from "effect/ui";
import { HtmlSubscription } from "effect/ui/html";
import type { Html } from "effect/ui/html";

import { TYPE } from "../../kit/Classes.ts";
import { orderedManaged } from "./ProjectThreads.ts";

export type KeyScope =
  | "app"
  | "palette"
  | "shell"
  | "composer"
  | "panel"
  | "queue"
  | "terminal";

export interface KeyChord {
  readonly mod: boolean;
  readonly shift: boolean;
  readonly code: string;
  readonly keys: ReadonlyArray<string>;
  readonly label: string;
}

export interface ThreadKey {
  readonly id: string;
  readonly chords: ReadonlyArray<KeyChord>;
  readonly label: string;
  readonly scope: KeyScope;
  readonly whileModal: boolean;
}

const modChord = (
  code: string,
  keys: ReadonlyArray<string>,
  label: string,
  shift: boolean
): KeyChord => ({ mod: true, shift, code, keys, label });

const plainChord = (key: string, shift: boolean): KeyChord => ({
  mod: false,
  shift,
  code: key,
  keys: [key],
  label: key,
});

const letter = (upper: string, shift: boolean): KeyChord =>
  modChord(`Key${upper}`, [upper.toLowerCase(), upper], upper, shift);

const DIGITS = ["1", "2", "3", "4", "5", "6", "7", "8", "9"] as const;

export const THREAD_KEYS = [
  {
    id: "previous-thread",
    chords: [modChord("BracketLeft", ["[", "{"], "[", true)],
    label: "Previous thread in the list",
    scope: "shell",
    whileModal: false,
  },
  {
    id: "next-thread",
    chords: [modChord("BracketRight", ["]", "}"], "]", true)],
    label: "Next thread in the list",
    scope: "shell",
    whileModal: false,
  },
  {
    id: "numbered-thread",
    chords: DIGITS.map((digit) =>
      modChord(`Digit${digit}`, [digit], digit, false)
    ),
    label: "Open the thread in that row of the list",
    scope: "shell",
    whileModal: false,
  },
  {
    id: "next-region",
    chords: [plainChord("F6", false)],
    label:
      "Move focus to the next area: thread list, transcript, composer, side panel",
    scope: "shell",
    whileModal: false,
  },
  {
    id: "previous-region",
    chords: [plainChord("F6", true)],
    label: "Move focus to the previous area",
    scope: "shell",
    whileModal: false,
  },
  {
    id: "thread-list",
    chords: [letter("B", false)],
    label: "Show or hide the thread list",
    scope: "shell",
    whileModal: false,
  },
  {
    id: "scratch",
    chords: [letter("J", false)],
    label: "Show or hide the scratch thread",
    scope: "app",
    whileModal: true,
  },
  {
    id: "command-palette",
    chords: [letter("K", false)],
    label: "Search threads and actions",
    scope: "app",
    whileModal: true,
  },
  {
    id: "file-picker",
    chords: [letter("P", false)],
    label: "Go to a file in the thread's folder",
    scope: "palette",
    whileModal: true,
  },
  {
    id: "content-search",
    chords: [letter("F", true)],
    label: "Search the contents of the thread's folder",
    scope: "palette",
    whileModal: true,
  },
  {
    id: "model-picker",
    chords: [letter("M", true)],
    label: "Choose the model",
    scope: "composer",
    whileModal: false,
  },
  {
    id: "thinking",
    chords: [letter("E", true)],
    label: "Choose the thinking level",
    scope: "composer",
    whileModal: false,
  },
  {
    id: "permission-mode",
    chords: [letter("A", true)],
    label: "Choose the permission mode",
    scope: "composer",
    whileModal: false,
  },
  {
    id: "send-queued-now",
    chords: [modChord("Enter", ["Enter"], "Enter", true)],
    label: "Send the oldest queued message now, or resume a held queue",
    scope: "queue",
    whileModal: false,
  },
  {
    id: "toggle-terminal",
    chords: [modChord("Backquote", ["`", "~"], "`", false)],
    label: "Show or hide the thread's terminal",
    scope: "terminal",
    whileModal: false,
  },
  {
    id: "close-panel-tab",
    chords: [letter("W", false)],
    label: "Close the side panel's tab",
    scope: "panel",
    whileModal: false,
  },
  {
    id: "reopen-panel-tab",
    chords: [letter("T", true)],
    label: "Reopen the side panel's last closed tab",
    scope: "panel",
    whileModal: false,
  },
] as const satisfies ReadonlyArray<ThreadKey>;

export type ThreadKeyRow = (typeof THREAD_KEYS)[number];

export type ThreadKeyId = ThreadKeyRow["id"];

export type ScopeKeyId<S extends KeyScope> = Extract<
  ThreadKeyRow,
  { readonly scope: S }
>["id"];

export interface KeyPress {
  readonly id: ThreadKeyId;
  readonly index: number;
}

export type ThreadKeyPayload = HtmlSubscription.GlobalPayload<Html.KeyPayload>;

const chordMatches = (chord: KeyChord, payload: Html.KeyPayload): boolean =>
  (chord.mod
    ? payload.ctrl !== payload.meta
    : !payload.ctrl && !payload.meta) &&
  payload.shift === chord.shift &&
  !payload.alt &&
  (payload.code === ""
    ? chord.keys.includes(payload.key)
    : payload.code === chord.code);

export const pressedKey = (
  scope: KeyScope,
  payload: ThreadKeyPayload
): Option.Option<KeyPress> => {
  if (payload.composing || payload.defaultPrevented || payload.repeat) {
    return Option.none();
  }

  return Option.firstSomeOf(
    THREAD_KEYS.filter(
      (row) => row.scope === scope && (row.whileModal || !payload.modal)
    ).map((row): Option.Option<KeyPress> => {
      const chords: ReadonlyArray<KeyChord> = row.chords;
      const index = chords.findIndex((chord) => chordMatches(chord, payload));

      return index === -1 ? Option.none() : Option.some({ id: row.id, index });
    })
  );
};

export type ScopeHandlers<S extends KeyScope, Msg> = {
  readonly [Id in ScopeKeyId<S>]: (index: number, modal: boolean) => Msg;
};

export const threadKeys = <S extends KeyScope, Msg>(
  scope: S,
  handlers: ScopeHandlers<S, Msg>,
  capture = false
): Subscription.Subscription<Msg> => {
  const table: Readonly<
    Partial<Record<ThreadKeyId, (index: number, modal: boolean) => Msg>>
  > = handlers;

  return HtmlSubscription.onDocument(
    "keydown",
    (payload) =>
      Option.getOrUndefined(
        Option.flatMap(pressedKey(scope, payload), (press) =>
          Option.map(Option.fromNullishOr(table[press.id]), (handler) =>
            handler(press.index, payload.modal)
          )
        )
      ),
    { preventDefault: true, capture }
  );
};

export const isApplePlatform = (userAgent: string): boolean =>
  /Mac|iPhone|iPad|iPod/u.test(userAgent);

const modText = (apple: boolean): string => (apple ? "Cmd" : "Ctrl");

const chordText = (chord: KeyChord, apple: boolean): string =>
  [
    ...(chord.mod ? [modText(apple)] : []),
    ...(chord.shift ? ["Shift"] : []),
    chord.label,
  ].join("+");

export const keyText = (row: ThreadKey, apple: boolean): string => {
  const [first] = row.chords;
  const last = row.chords.at(-1);

  if (first === undefined || last === undefined) {
    return "";
  }

  return first === last
    ? chordText(first, apple)
    : `${chordText(first, apple)} to ${last.label}`;
};

export const keyTextOf = (id: ThreadKeyId, apple: boolean): string =>
  Option.match(Option.fromNullishOr(THREAD_KEYS.find((row) => row.id === id)), {
    onNone: () => "",
    onSome: (row) => keyText(row, apple),
  });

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

export const keyList = <Msg>(h: Html.H<Msg>, apple: boolean) =>
  h.dl
    .attrs({ "data-slot": "key-list", "aria-label": "Keyboard shortcuts" })
    .class("flex flex-col")
    .children(
      THREAD_KEYS.map((row) =>
        h.div
          .key(row.id)
          .class(
            "flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t border-stroke-1 py-2.5 first:border-t-0"
          )
          .children(
            h.dt.class("text-ink-1", TYPE.ui).children(row.label),
            h.dd.children(
              h.kbd
                .class(
                  "rounded-(--radius-small) bg-surface-sunken px-1.5 py-0.5 font-(family-name:--font-code) text-ink-2",
                  TYPE.small
                )
                .children(keyText(row, apple))
            )
          )
      )
    );
