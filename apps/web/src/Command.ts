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

export const LoadExternal = Command.make(
  "cairn/root/LoadExternal",
  { args: { href: Schema.String } },
  ({ href }) =>
    Effect.sync(() => {
      location.assign(href);

      return Component.noop;
    })
);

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

export const CheckServerBuild = Command.make(
  "cairn/root/CheckServerBuild",
  {},
  () => Effect.as(checkServerBuild, Component.noop)
);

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

export const OUTBOX_SEND_TIMEOUT = Duration.minutes(16);

export class OutboxSendTimeout extends Schema.TaggedError<OutboxSendTimeout>()(
  "OutboxSendTimeout",
  { message: Schema.String, retryable: Schema.Literal(true) }
) {}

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

class StaleOutboxItem extends Schema.TaggedError<StaleOutboxItem>()(
  "StaleOutboxItem",
  {
    message: Schema.String,
    retryable: Schema.Boolean,
  }
) {}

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

export type RootServiceCommands =
  | NavigateInternal
  | SayHello
  | SendOutboxItem
  | SaveOutbox;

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

export type RootCommand = Exclude<
  Command.Command<Message | Component.Noop, RootServiceCommands>,
  Command.Interrupt
>;
