// The root's Commands: navigation, the backoff timer, `session.hello`, and the outbox's send and
// save. The calls to the brain, the device's storage and the Router are `Command.Service`s whose
// Layers capture the live connection, the key-value store or the Router (`rootCommandLayers`), so
// the root requires only these Commands and a test fakes each one; every call to the brain goes
// through `withBoundary` (T19). The timers, the build check and leaving the app need nothing beyond
// the runtime (`Command.make`). Each answers with one Message, or none.

import { Clock, Duration, Effect, Layer, Option, Random, Schema } from "effect";
import { KeyValueStore } from "effect/persistence";
import { Command, Component, Router } from "effect/ui";

import { CairnConnection, withBoundary } from "./connection/Connection.ts";
import type { CairnClient } from "./connection/Connection.ts";
import {
  failureMessageOrTag,
  isRetryable,
  isTransport,
} from "./connection/Failure.ts";
import {
  OutboxItem,
  outboxKey,
  outlivedResendWindow,
  saveOutboxTo,
} from "./connection/Outbox.ts";
import { backoffDelayMs } from "./connection/Reconnect.ts";
import { checkServerBuild, reloadIfStale } from "./load/StaleBuild.ts";
import { Message } from "./Message.ts";
import { LastRead } from "./storage/TabChanges.ts";

/** Moves to a path inside the app without a reload. */
export class NavigateInternal extends Command.Service<NavigateInternal>()(
  "cairn/root/NavigateInternal",
  { args: { url: Schema.String } }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const router = yield* Router.Router;

      return ({ url }) => Effect.as(router.navigate(url), Component.noop);
    })
  );
}

/** Leaves the app for another page. */
export const LoadExternal = Command.make(
  "cairn/root/LoadExternal",
  { args: { href: Schema.String } },
  ({ href }) =>
    Effect.sync(() => {
      location.assign(href);

      return Component.noop;
    })
);

/** Reads the platform once at start: whether the keys read as an Apple platform's. */
export const DetectPlatform = Command.make(
  "cairn/root/DetectPlatform",
  {},
  () =>
    Effect.sync(() =>
      Message.DetectedPlatform({
        isMac: /mac|iphone|ipad|ipod/iu.test(globalThis.navigator.platform),
      })
    )
);

/** Waits out the backoff before attempt `attempt`, with jitter drawn here, not in update. */
export const WaitForBackoff = Command.make(
  "cairn/root/WaitForBackoff",
  { args: { epoch: Schema.Int, attempt: Schema.Int } },
  ({ attempt, epoch }) =>
    Effect.gen(function* () {
      const random = yield* Random.next;

      yield* Effect.sleep(Duration.millis(backoffDelayMs(attempt, random)));

      return Message.ElapsedBackoff({ epoch, attempt });
    })
);

/** Asks the server over HTTP which build it serves, and reloads the page for a new one. */
export const CheckServerBuild = Command.make(
  "cairn/root/CheckServerBuild",
  {},
  () => Effect.as(checkServerBuild, Component.noop)
);

/** Waits before sending the outbox's head again after a retryable failure, with jitter drawn here. */
export const WaitToResend = Command.make(
  "cairn/root/WaitToResend",
  { args: { epoch: Schema.Int, key: Schema.String, attempt: Schema.Int } },
  ({ attempt, epoch, key }) =>
    Effect.gen(function* () {
      const random = yield* Random.next;

      yield* Effect.sleep(Duration.millis(backoffDelayMs(attempt, random)));

      return Message.ElapsedResend({ epoch, key });
    })
);

/**
 * How long one outbox send may go unanswered before it counts as a retryable failure. Above the
 * brain's own longest wait (a send follows a launch for up to 15 minutes, its `LaunchFollowLimit`),
 * so a slow answer is not cut short; the items are idempotent by key, so a resend is harmless.
 */
export const OUTBOX_SEND_TIMEOUT = Duration.minutes(16);

/** An outbox send the brain did not answer within `OUTBOX_SEND_TIMEOUT`; safe to send again. */
export class OutboxSendTimeout extends Schema.TaggedError<OutboxSendTimeout>()(
  "OutboxSendTimeout",
  { message: Schema.String, retryable: Schema.Literal(true) }
) {}

/** `send`, failing with a retryable `OutboxSendTimeout` once it has waited the timeout. */
export const answeredInTime = <A, E, R>(
  send: Effect.Effect<A, E, R>
): Effect.Effect<A, E | OutboxSendTimeout, R> =>
  send.pipe(
    Effect.timeoutOrElse({
      duration: OUTBOX_SEND_TIMEOUT,
      orElse: () =>
        Effect.fail(
          new OutboxSendTimeout({
            message: "The brain did not answer in time. Sending again.",
            retryable: true,
          })
        ),
    })
  );

/** Asks the brain who it is; a failure means this epoch's socket is not usable. */
export class SayHello extends Command.Service<SayHello>()(
  "cairn/root/SayHello",
  { args: { epoch: Schema.Int }, success: Message }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const connection = yield* CairnConnection;

      return ({ epoch }) =>
        withBoundary(
          Effect.flatMap(connection.get, (client) => client["session.hello"]())
        ).pipe(
          Effect.tap((hello) => reloadIfStale(hello.build)),
          Effect.match({
            onSuccess: (hello) => Message.SucceededHello({ epoch, hello }),
            onFailure: (failure) =>
              Message.LostConnection({
                epoch,
                reason: failureMessageOrTag(failure),
              }),
          })
        );
    })
  );
}

const sendItem = (client: CairnClient, item: OutboxItem) =>
  OutboxItem.match(item, {
    Send: ({ input }) => Effect.asVoid(client["thread.send"](input)),
    Dispatch: ({ command }) => Effect.asVoid(client["shell.dispatch"](command)),
    Launch: ({ input }) => Effect.asVoid(client["thread.launch"](input)),
  });

/** A shell command that outlived its resend window; it is dropped unsent. */
class StaleOutboxItem extends Schema.TaggedError<StaleOutboxItem>()(
  "StaleOutboxItem",
  {
    message: Schema.String,
    retryable: Schema.Boolean,
  }
) {}

/**
 * Sends one outbox item over the current epoch's client; a shell command past its resend window
 * fails unsent and not retryable, so the outbox drops it.
 */
export class SendOutboxItem extends Command.Service<SendOutboxItem>()(
  "cairn/root/SendOutboxItem",
  { args: { epoch: Schema.Int, item: OutboxItem }, success: Message }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const connection = yield* CairnConnection;

      return ({ epoch, item }) =>
        Effect.gen(function* () {
          if (outlivedResendWindow(item, yield* Clock.currentTimeMillis)) {
            return yield* new StaleOutboxItem({
              message:
                "A change made over a week ago was never confirmed, so it was not sent again. Check the thread and redo it if it is still wanted.",
              retryable: false,
            });
          }

          return yield* withBoundary(
            Effect.flatMap(connection.get, (client) => sendItem(client, item))
          );
        }).pipe(
          answeredInTime,
          Effect.match({
            onSuccess: () =>
              Message.AcknowledgedOutboxItem({ epoch, key: outboxKey(item) }),
            onFailure: (failure) =>
              Message.FailedOutboxItem({
                epoch,
                key: outboxKey(item),
                retryable: isRetryable(failure),
                transport: isTransport(failure),
                message: failureMessageOrTag(failure),
              }),
          })
        );
    })
  );
}

/**
 * Saves to localStorage what this tab changed in the outbox since `base`, as it last read or wrote
 * it (it last read storage at `read`).
 */
export class SaveOutbox extends Command.Service<SaveOutbox>()(
  "cairn/root/SaveOutbox",
  {
    args: {
      base: Schema.Array(OutboxItem),
      read: Schema.Option(LastRead),
      outbox: Schema.Array(OutboxItem),
    },
    success: Message,
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const store = yield* KeyValueStore.KeyValueStore;

      return ({ base, outbox, read }) =>
        Effect.map(saveOutboxTo(store, base, read, outbox), (synced) =>
          Message.CompletedSaveOutbox({
            written: outbox,
            stored: Option.map(synced, ({ value }) => value),
            read: Option.map(synced, (answer) => answer.read),
          })
        );
    })
  );
}

/** The root's Commands that reach a service. */
export type RootServiceCommands =
  | NavigateInternal
  | SayHello
  | SendOutboxItem
  | SaveOutbox;

/** The root's Command Layers over the live connection, this device's store and the Router. */
export const rootCommandLayers: Layer.Layer<
  RootServiceCommands,
  never,
  CairnConnection | KeyValueStore.KeyValueStore | Router.Router
> = Layer.mergeAll(
  NavigateInternal.layer,
  SayHello.layer,
  SendOutboxItem.layer,
  SaveOutbox.layer
);

/** Any Command the root's update issues. */
export type RootCommand = Exclude<
  Command.Command<Message | Component.Noop, RootServiceCommands>,
  Command.Interrupt
>;
