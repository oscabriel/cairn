import type { ShellSnapshot } from "@cairn/protocol/Shell";
import { Cause, Effect, Option, Stream } from "effect";
import { Router, Subscription } from "effect/ui";

import { CairnConnection } from "./connection/Connection.ts";
import { causeMessage } from "./connection/Failure.ts";
import { OUTBOX_STORAGE_KEY } from "./connection/Outbox.ts";
import { hasClient, isBackingOff } from "./connection/Reconnect.ts";
import { streamFromEventFilterMap } from "./dom/Events.ts";
import { Message } from "./Message.ts";
import type { Model } from "./Model.ts";
import { AppRoute } from "./Route.ts";
import { subscribeShell } from "./shell/ShellStore.ts";
import { storageChanges } from "./storage/TabChanges.ts";

export const connectionStream = (
  epoch: number
): Stream.Stream<Message, never, CairnConnection> =>
  Stream.unwrap(
    Effect.gen(function* () {
      const connection = yield* CairnConnection;
      const client = yield* connection.acquire;

      yield* Effect.acquireRelease(connection.set(epoch, client), () =>
        connection.clear(epoch)
      );

      return Stream.concat(
        Stream.make(Message.AcquiredConnection({ epoch })),
        Stream.never
      );
    })
  ).pipe(
    Stream.catchCause((cause) =>
      Cause.hasInterruptsOnly(cause)
        ? Stream.empty
        : Stream.make(
            Message.FailedAcquireConnection({
              epoch,
              reason: causeMessage(
                cause,
                "Opening the connection was interrupted.",
                "The connection could not be opened."
              ),
            })
          )
    )
  );

const describe = (cause: Cause.Cause<unknown>): string =>
  causeMessage(
    cause,
    "The shell stream was interrupted.",
    "The shell stream failed."
  );

export const shellStream = (
  epoch: number,
  shell: Option.Option<ShellSnapshot>
): Stream.Stream<Message, never, CairnConnection> =>
  Stream.unwrap(
    CairnConnection.get.pipe(
      Effect.map((client) =>
        subscribeShell(client, shell).pipe(
          Stream.map((item) => Message.ReceivedShellItem({ epoch, item })),
          Stream.concat(
            Stream.make(
              Message.LostConnection({
                epoch,
                reason: "The shell stream ended.",
              })
            )
          ),
          Stream.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause)
              ? Stream.empty
              : Stream.make(
                  Message.LostConnection({ epoch, reason: describe(cause) })
                )
          )
        )
      ),
      Effect.catchTag("ConnectionUnavailable", () =>
        Effect.succeed(
          Stream.make(
            Message.LostConnection({
              epoch,
              reason: "No connection is open.",
            })
          )
        )
      )
    )
  );

const wakeEvents: Stream.Stream<Message> = Stream.mergeAll(
  [
    streamFromEventFilterMap({
      target: window,
      type: "online",
      filterMapEvent: () => Option.some(Message.WokeUp()),
    }),
    streamFromEventFilterMap({
      target: window,
      type: "pageshow",
      filterMapEvent: () => Option.some(Message.WokeUp()),
    }),
    streamFromEventFilterMap({
      target: document,
      type: "visibilitychange",
      filterMapEvent: () =>
        document.visibilityState === "visible"
          ? Option.some(Message.WokeUp())
          : Option.none(),
    }),
  ],
  { concurrency: "unbounded" }
);

export const subscriptions = (
  model: Model
): ReadonlyArray<
  Subscription.Subscription<Message, CairnConnection | Router.Router>
> => {
  const { epoch } = model.connection;
  const { shell } = model;

  return [
    Router.subscription(AppRoute, model.route, (route) =>
      Message.ChangedRoute({ route })
    ),
    Subscription.make(
      "cairn/root/connection",
      isBackingOff(model.connection) ? null : epoch,
      (current) => (current === null ? Stream.empty : connectionStream(current))
    ),
    Subscription.make(
      "cairn/root/shell",
      [epoch, hasClient(model.connection)],
      ([current, open]) => (open ? shellStream(current, shell) : Stream.empty)
    ),
    Subscription.make("cairn/root/wake", wakeEvents),
    Subscription.make(
      "cairn/root/stored-outbox",
      storageChanges(OUTBOX_STORAGE_KEY, Message.ChangedStoredOutbox())
    ),
  ];
};
