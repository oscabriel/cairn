import { threadStatus } from "@cairn/client-logic/ThreadState";
import { Clock, Duration, Effect, Option, Stream } from "effect";
import { Subscription } from "effect/ui";
import type { HtmlKeyboard } from "effect/ui/html";
import { HtmlSubscription } from "effect/ui/html";

import { keyBindings } from "./Keys.ts";
import { Message } from "./Message.ts";
import type { Model } from "./Model.ts";

const clock = (fast: boolean): Stream.Stream<Message> =>
  Stream.tick(Duration.seconds(fast ? 1 : 15)).pipe(
    Stream.drop(1),
    Stream.mapEffect(() =>
      Effect.map(Clock.currentTimeMillis, (nowMs) => Message.Ticked({ nowMs }))
    )
  );

const hasRunningRow = (model: Model): boolean =>
  Option.exists(model.context.shell, (shell) =>
    shell.threads.some((thread) => {
      const status = threadStatus(thread, Option.none());

      return status === "working" || status === "waiting";
    })
  );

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

const ESCAPE_SHORTCUT: HtmlKeyboard.Shortcut<Message> = {
  key: "Escape",
  message: Message.PressedEscape(),
  whileTyping: true,
};

export const shortcutsOf = (
  model: Model
): ReadonlyArray<HtmlKeyboard.Shortcut<Message>> => {
  const rows = [...keyBindings, SCRATCH_SHORTCUT, SCRATCH_SHORTCUT_UPPER];

  if (Option.isSome(model.menu)) {
    rows.push(ESCAPE_SHORTCUT);
  }

  return rows;
};

export const WIDE_QUERY = "(min-width: 64rem)";

export const STOP_ASK_MS = 5000;

const stopAsked = (armed: string | null): Stream.Stream<Message> =>
  armed === null
    ? Stream.empty
    : Stream.fromEffect(
        Effect.as(
          Effect.sleep(Duration.millis(STOP_ASK_MS)),
          Message.LapsedStop({ key: armed })
        )
      );

export type PropsDeps = ReadonlyArray<string | number | boolean | null>;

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
