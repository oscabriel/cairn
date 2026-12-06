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

const projectKey = (context: SettingsContext): string =>
  context.projects.map((project) => project.id).join(" ");

export const pageSubscriptions = (
  context: SettingsContext
): ReadonlyArray<Subscription.Subscription<Message>> => [
  Subscription.make(
    "settings-context",
    [context.epoch, context.hasClient, projectKey(context)],
    () => Stream.make(Message.ChangedContext())
  ),
];
