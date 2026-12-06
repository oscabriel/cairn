// The root's Subscriptions. The connection is keyed on the epoch, so a new epoch closes the old
// client's socket (its scope) and opens a new one; none runs while backing off, so a failed client
// is let go at once rather than at the next try. The shell stream runs while the epoch's client
// exists and reports the socket lost when it fails or ends; it is the connection's health check.
// The page also wakes the connection when the browser says it is back (online, shown, visible),
// folds in the outbox another tab saved, and follows the Router.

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

/**
 * Opens the client for `epoch` and hands it to the connection for as long as the Subscription
 * runs; its socket closes, and the connection forgets it, when the key moves on.
 */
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

/** The shell from `shell`'s cursor on, over the epoch's client, ending in the loss it reports. */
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

/** The browser says the page is back: online again, shown again, or visible again. */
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

/** The root's Subscriptions for `model`. */
export const subscriptions = (
  model: Model
): ReadonlyArray<
  Subscription.Subscription<Message, CairnConnection | Router.Router>
> => {
  const { epoch } = model.connection;
  // The cursor is read when the stream opens and not watched after: the stream itself moves it,
  // and reopening on every item would lose the live tail.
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
