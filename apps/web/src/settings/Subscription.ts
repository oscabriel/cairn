// The settings component's streams: the plan windows from `usage.subscribe` for as long as the
// epoch's client lives (the composer's meter reads them on every page), and the device's light or
// dark preference while the theme follows it. A usage stream that fails or ends stays quiet until
// the next epoch; the meter then keeps its last frame. The settings page's own stream: the root's
// context, so a new epoch, client or project list reaches the page's update.

import { Effect, Queue, Stream } from "effect";
import { Subscription } from "effect/ui";

import { CairnConnection } from "../connection/Connection.ts";
import { Message, OwnerMessage } from "./Message.ts";
import type { OwnerContext, OwnerModel, SettingsContext } from "./Model.ts";

const usageStream: Stream.Stream<OwnerMessage, never, CairnConnection> =
  Stream.unwrap(
    Effect.map(CairnConnection.get, (client) =>
      client["usage.subscribe"]().pipe(
        Stream.map((usage) => OwnerMessage.ReceivedUsage({ usage })),
        Stream.catchCause(() => Stream.empty)
      )
    ).pipe(Effect.orElseSucceed(() => Stream.empty))
  );

// Built when the theme follows the device, so loading this module never touches `matchMedia`.
const colorSchemeChanges: Stream.Stream<OwnerMessage> =
  Stream.callback<OwnerMessage>((queue) => {
    const query = window.matchMedia("(prefers-color-scheme: dark)");

    const listener = () => {
      Queue.offerUnsafe(queue, OwnerMessage.ChangedColorScheme());
    };

    return Effect.acquireRelease(
      Effect.sync(() => {
        query.addEventListener("change", listener);
      }),
      () =>
        Effect.sync(() => {
          query.removeEventListener("change", listener);
        })
    );
  });

/** The settings component's subscriptions: the usage stream and the device's color scheme. */
export const ownerSubscriptions = (
  model: OwnerModel,
  context: OwnerContext
): ReadonlyArray<Subscription.Subscription<OwnerMessage, CairnConnection>> => [
  Subscription.make("settings-usage", [context.epoch, context.hasClient], () =>
    context.hasClient ? usageStream : Stream.empty
  ),
  Subscription.make(
    "settings-color-scheme",
    [model.client.theme === "system"],
    () => (model.client.theme === "system" ? colorSchemeChanges : Stream.empty)
  ),
];

/** The project ids the page's skills select offers, in order, for the context's key. */
const projectKey = (context: SettingsContext): string =>
  context.projects.map((project) => project.id).join(" ");

/** The settings page's subscription: a changed context asks the page's update again. */
export const pageSubscriptions = (
  context: SettingsContext
): ReadonlyArray<Subscription.Subscription<Message>> => [
  Subscription.make(
    "settings-context",
    [context.epoch, context.hasClient, projectKey(context)],
    () => Stream.make(Message.ChangedContext())
  ),
];
