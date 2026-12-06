// The push toggle's streams: the load's re-check of the subscription (once the socket and the key
// are there), presence reports (at once, every 15 seconds and on every visibility change, for as
// long as the epoch's client lives), and the service worker's requests to open a path.

import type { ThreadId } from "@cairn/protocol/Ids";
import { Duration, Option, Schema, Stream } from "effect";
import { Subscription } from "effect/ui";

import type { CairnConnection } from "../connection/Connection.ts";
import { streamFromEventFilterMap } from "../dom/Events.ts";
import { reportPresence, syncSubscription } from "./Command.ts";
import { Message } from "./Message.ts";
import type { Model, PushContext } from "./Model.ts";
import { canPush } from "./Update.ts";

/** How often a page says what it shows while nothing changes. */
export const PRESENCE_INTERVAL = Duration.seconds(15);

/** What the service worker posts when a notification is tapped (`apps/web/public/sw.js`). */
const OpenRequest = Schema.Struct({
  type: Schema.Literal("open"),
  url: Schema.String,
});

const decodeOpenRequest = Schema.decodeUnknownOption(OpenRequest);

/** `url` when it is a same-origin path; anything else opens nothing. */
export const sameOriginPath = (url: string): Option.Option<string> =>
  url.startsWith("/") && !url.startsWith("//")
    ? Option.some(url)
    : Option.none();

const openRequests: Stream.Stream<Message> = Stream.suspend(() =>
  "serviceWorker" in navigator
    ? streamFromEventFilterMap({
        target: navigator.serviceWorker,
        type: "message",
        filterMapEvent: (event) =>
          decodeOpenRequest(event.data).pipe(
            Option.flatMap(({ url }) => sameOriginPath(url)),
            Option.map((path) => Message.ReceivedOpenRequest({ path }))
          ),
      })
    : Stream.empty
);

const visibilityChanges = Stream.suspend(() =>
  streamFromEventFilterMap({
    target: document,
    type: "visibilitychange",
    filterMapEvent: () => Option.some("visibility" as const),
  })
);

const presenceReports = (
  deviceId: string,
  threadId: Option.Option<ThreadId>
): Stream.Stream<Message, never, CairnConnection> =>
  Stream.merge(Stream.tick(PRESENCE_INTERVAL), visibilityChanges).pipe(
    Stream.mapEffect(() => reportPresence({ deviceId, threadId }))
  );

/**
 * The push toggle's subscriptions, each keyed on what it depends on: the load's re-check (once due,
 * with the socket and the key), presence reports for the epoch's client and the thread on screen,
 * the badge count the root last said, and the service worker's open requests.
 */
export const subscriptions = (
  model: Model,
  context: PushContext
): ReadonlyArray<Subscription.Subscription<Message, CairnConnection>> => {
  const vapidKey = Option.getOrNull(context.vapidKey);
  const due = canPush(model) && !model.synced;
  const deviceId = Option.getOrNull(model.deviceId);
  const threadId = Option.getOrNull(context.threadId);

  return [
    Subscription.make(
      "push-sync",
      [context.hasClient, vapidKey, due],
      ([hasClient, key, isDue]) =>
        key !== null && hasClient && isDue
          ? Stream.fromEffect(syncSubscription(key))
          : Stream.empty
    ),
    Subscription.make(
      "push-presence",
      [context.epoch, context.hasClient, deviceId, threadId],
      ([, hasClient, id]) =>
        id !== null && hasClient
          ? presenceReports(id, context.threadId)
          : Stream.empty
    ),
    Subscription.make("push-badge", [context.badge], () =>
      Stream.make(Message.ChangedBadge())
    ),
    Subscription.make("push-open-requests", openRequests),
  ];
};
