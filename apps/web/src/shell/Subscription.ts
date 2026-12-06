// The shell's Subscriptions: the clock its ages and visits read (every second while a row
// is working or waiting, else every 15 seconds), the keyboard (the key binding table, `Keys.ts`;
// Cmd+J and Ctrl+J, which show or hide the scratch thread on any platform, even while typing and
// while a dialog is open (the user, 2026-10-29); and Escape, which closes an open menu, while each
// overlay is a dialog that takes its own, `ui/Sheet.ts`). A work panel row's "Stop?" lets go after
// a pause, since a tap in WebKit never blurs it (U-3). The window's width at `lg` says whether the
// work and goal panels are columns or sheets. One more follows the root's props: a props change
// dispatches nothing, so a change to what the shell is told sends `ChangedProps`, and the shell
// catches up (`Update.ts`'s `catchUp`).

import { threadStatus } from "@cairn/client-logic/ThreadState";
import { Clock, Duration, Effect, Option, Stream } from "effect";
import { Subscription } from "effect/ui";
import type { HtmlKeyboard } from "effect/ui/html";
import { HtmlSubscription } from "effect/ui/html";

import { keyBindings } from "./Keys.ts";
import { Message } from "./Message.ts";
import type { Model } from "./Model.ts";

// `Stream.tick` emits at once; the first tick is dropped because the stream restarts whenever a
// row starts or stops running, and a streaming thread does that several times a second.
const clock = (fast: boolean): Stream.Stream<Message> =>
  Stream.tick(Duration.seconds(fast ? 1 : 15)).pipe(
    Stream.drop(1),
    Stream.mapEffect(() =>
      Effect.map(Clock.currentTimeMillis, (nowMs) => Message.Ticked({ nowMs }))
    )
  );

/** True while a row of the shell is working or waiting: its age then counts seconds. */
const hasRunningRow = (model: Model): boolean =>
  Option.exists(model.context.shell, (shell) =>
    shell.threads.some((thread) => {
      const status = threadStatus(thread, Option.none());

      return status === "working" || status === "waiting";
    })
  );

/** The scratch thread's shortcut: Command or Control with J, whatever the platform or CapsLock. */
export const SCRATCH_SHORTCUT: HtmlKeyboard.Shortcut<Message> = {
  key: "j",
  message: Message.PressedScratchShortcut(),
  mod: true,
  whileTyping: true,
  whileModal: true,
};

const SCRATCH_SHORTCUT_UPPER: HtmlKeyboard.Shortcut<Message> = {
  ...SCRATCH_SHORTCUT,
  key: "J",
};

/** Escape, while a menu is open: it closes the menu. */
const ESCAPE_SHORTCUT: HtmlKeyboard.Shortcut<Message> = {
  key: "Escape",
  message: Message.PressedEscape(),
  whileTyping: true,
};

/** Every key the shell answers now: the binding table, the scratch shortcut, and Escape. */
export const shortcutsOf = (
  model: Model
): ReadonlyArray<HtmlKeyboard.Shortcut<Message>> => {
  const rows = [...keyBindings, SCRATCH_SHORTCUT, SCRATCH_SHORTCUT_UPPER];

  if (Option.isSome(model.menu)) {
    rows.push(ESCAPE_SHORTCUT);
  }

  return rows;
};

/** Tailwind's `lg`: from here the work and goal panels are columns beside the chat. */
export const WIDE_QUERY = "(min-width: 64rem)";

/** How long a row's "Stop?" waits for its second press before it lets go. */
export const STOP_ASK_MS = 5000;

/** The pause after a row's first press: a new question, or none, starts it again. */
const stopAsked = (armed: string | null): Stream.Stream<Message> =>
  armed === null
    ? Stream.empty
    : Stream.fromEffect(
        Effect.as(
          Effect.sleep(Duration.millis(STOP_ASK_MS)),
          Message.LapsedStop({ key: armed })
        )
      );

/** What the shell is told, reduced to the values that say it moved. */
export type PropsDeps = ReadonlyArray<string | number | boolean | null>;

/** The shell's subscriptions, given its model and its props' deps. */
export const subscriptions = (
  model: Model,
  propsDeps: PropsDeps
): ReadonlyArray<Subscription.Subscription<Message>> => [
  Subscription.make("shell-props", [...propsDeps], () =>
    Stream.make(Message.ChangedProps())
  ),
  Subscription.make("shell-clock", hasRunningRow(model), clock),
  HtmlSubscription.shortcuts(shortcutsOf(model)),
  HtmlSubscription.onMediaQuery(WIDE_QUERY, (isWide) =>
    Message.ChangedWidth({ isWide })
  ),
  Subscription.make(
    "shell-stop-asked",
    Option.getOrNull(model.work.armedStop),
    stopAsked
  ),
];
