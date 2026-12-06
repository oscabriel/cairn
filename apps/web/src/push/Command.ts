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

const PUSH_FAILED = "Push did not work this time.";

const causeText = (cause: Cause.Cause<CallFailure>): string =>
  Option.match(Cause.findErrorOption(cause), {
    onNone: () => PUSH_FAILED,
    onSome: (failure) => failureMessage(failure, PUSH_FAILED),
  });

const register = (client: CairnClient, current: CurrentSubscription) =>
  Effect.gen(function* () {
    yield* client["push.subscribe"](current.subscription);

    if (Option.isSome(current.replaced)) {
      yield* client["push.unsubscribe"]({ endpoint: current.replaced.value });
    }
  });

export const CheckDevice = Command.make("CheckDevice", {}, () =>
  Effect.gen(function* () {
    yield* registerServiceWorker.pipe(Effect.ignore);

    return Message.CheckedDevice({
      support: pushSupport(),
      permission: currentPermission(),
      deviceId: yield* loadDeviceId,
      wanted: yield* loadPushWanted,
    });
  })
);

const failedPush = (cause: Cause.Cause<CallFailure>) =>
  Effect.succeed(
    Message.FailedPush({
      message: causeText(cause),
      permission: currentPermission(),
    })
  );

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

export const ShowBadge = Command.make(
  "ShowBadge",
  { args: { count: Schema.Int } },
  ({ count }) =>
    setAppBadge(count).pipe(Effect.as(Message.ShowedBadge({ count })))
);

export type PushCommands = EnablePush | DisablePush;

export const pushCommandLayers: Layer.Layer<
  PushCommands,
  never,
  CairnConnection
> = Layer.mergeAll(EnablePush.layer, DisablePush.layer);

export const syncSubscription = (vapidKey: string) =>
  Effect.gen(function* () {
    const current = yield* currentSubscription(vapidKey);

    yield* register(yield* CairnConnection.get, current);

    return Message.SyncedSubscription({ subscribed: true });
  }).pipe(Effect.catchCause(failedPush));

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
