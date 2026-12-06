// The push toggle's Commands and the Effects its Subscriptions run: checking the device (and
// registering `/sw.js`), turning push on from a tap, turning it off, the load's re-check of the
// subscription, presence reports, and the app badge. Each answers with one Message. The two that
// call the brain are `Command.Service`s whose Layers capture the live connection; every call here
// catches every cause itself.

import type { ThreadId } from "@cairn/protocol/Ids";
import { Cause, Effect, Layer, Option, Schema } from "effect";
import { Command } from "effect/ui";

import { CairnConnection, withBoundary } from "../connection/Connection.ts";
import type { CairnClient } from "../connection/Connection.ts";
import type { CallFailure } from "../connection/Failure.ts";
import { failureMessage } from "../connection/Failure.ts";
import { Message } from "./Message.ts";
import {
  currentPermission,
  currentSubscription,
  loadDeviceId,
  loadPushWanted,
  pushSupport,
  registerServiceWorker,
  requestPermission,
  savePushWanted,
  setAppBadge,
  unsubscribeDevice,
} from "./PushDevice.ts";
import type { CurrentSubscription } from "./PushDevice.ts";

/** A failed call: one of the protocol's errors, the transport's, or the browser's. */
const PUSH_FAILED = "Push did not work this time.";

const causeText = (cause: Cause.Cause<CallFailure>): string =>
  Option.match(Cause.findErrorOption(cause), {
    onNone: () => PUSH_FAILED,
    onSome: (failure) => failureMessage(failure, PUSH_FAILED),
  });

/** Tells the server about this device's subscription, and to forget the one it replaced. */
const register = (client: CairnClient, current: CurrentSubscription) =>
  Effect.gen(function* () {
    yield* client["push.subscribe"](current.subscription);

    if (Option.isSome(current.replaced)) {
      yield* client["push.unsubscribe"]({ endpoint: current.replaced.value });
    }
  });

/** Looks at the device: support, permission and its presence id; registers the service worker. */
export const CheckDevice = Command.make("CheckDevice", {}, () =>
  Effect.gen(function* () {
    // A worker that fails to register only costs push; the page works without it.
    yield* registerServiceWorker.pipe(Effect.ignore);

    return Message.CheckedDevice({
      support: pushSupport(),
      permission: currentPermission(),
      deviceId: yield* loadDeviceId,
      wanted: yield* loadPushWanted,
    });
  })
);

/** What a failed turn on or off says, with the browser's permission now. */
const failedPush = (cause: Cause.Cause<CallFailure>) =>
  Effect.succeed(
    Message.FailedPush({
      message: causeText(cause),
      permission: currentPermission(),
    })
  );

/** Asks for the permission, subscribes with the server's key and tells the server. */
export class EnablePush extends Command.Service<EnablePush>()(
  "cairn/push/EnablePush",
  { args: { vapidKey: Schema.String }, success: Message }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const connection = yield* CairnConnection;

      return ({ vapidKey }) =>
        Effect.gen(function* () {
          const permission = yield* requestPermission;

          if (permission !== "granted") {
            return Message.FailedPush({
              message:
                permission === "denied"
                  ? "Notifications are blocked for Cairn. Allow them in this browser's site settings, then try again."
                  : "Notifications were not allowed. Try again and choose Allow.",
              permission,
            });
          }

          const current = yield* currentSubscription(vapidKey);

          yield* register(yield* connection.get, current);
          yield* savePushWanted(true);

          return Message.SucceededEnable();
        }).pipe(Effect.catchCause(failedPush));
    })
  );
}

/** Drops this browser's subscription and tells the server to forget it. */
export class DisablePush extends Command.Service<DisablePush>()(
  "cairn/push/DisablePush",
  { success: Message }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const connection = yield* CairnConnection;

      return () =>
        Effect.gen(function* () {
          yield* savePushWanted(false);

          const endpoint = yield* unsubscribeDevice;

          if (Option.isSome(endpoint)) {
            const client = yield* connection.get;

            yield* client["push.unsubscribe"]({ endpoint: endpoint.value });
          }

          return Message.SucceededDisable();
        }).pipe(Effect.catchCause(failedPush));
    })
  );
}

/** Writes `count` to the app icon's badge. */
export const ShowBadge = Command.make(
  "ShowBadge",
  { args: { count: Schema.Int } },
  ({ count }) =>
    setAppBadge(count).pipe(Effect.as(Message.ShowedBadge({ count })))
);

/** The push Commands that call the brain. */
export type PushCommands = EnablePush | DisablePush;

/** The push Commands' Layers over the live connection. */
export const pushCommandLayers: Layer.Layer<
  PushCommands,
  never,
  CairnConnection
> = Layer.mergeAll(EnablePush.layer, DisablePush.layer);

/**
 * The load's re-check (run by a Subscription): iOS drops subscriptions silently, so with the
 * permission granted the subscription for the server's key is fetched or made again and sent to
 * the server every time the app starts.
 */
export const syncSubscription = (vapidKey: string) =>
  Effect.gen(function* () {
    const current = yield* currentSubscription(vapidKey);

    yield* register(yield* CairnConnection.get, current);

    return Message.SyncedSubscription({ subscribed: true });
  }).pipe(Effect.catchCause(failedPush));

/** One presence report (run by a Subscription); a failure is quiet, the next report follows. */
export const reportPresence = (input: {
  readonly deviceId: string;
  readonly threadId: Option.Option<ThreadId>;
}) =>
  Effect.gen(function* () {
    const client = yield* CairnConnection.get;

    yield* client["presence.report"]({
      deviceId: input.deviceId,
      visible: document.visibilityState === "visible",
      threadId: input.threadId,
    });
  }).pipe(withBoundary, Effect.ignore, Effect.as(Message.ReportedPresence()));
