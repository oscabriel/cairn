// The thread page's Subscriptions. The stream: `thread.subscribe` for the shown thread, opened while
// the root's client exists and opened again for every new epoch, every new watch number and every
// new thread; each subscription starts with a fresh snapshot. The props: a props change never
// reaches `update`, so a Subscription keyed on the props `inform` reads sends `ChangedProps` once
// per change, and `inform` brings the Model up to them. Its first run, at mount, finds the Model
// `init` already informed, so it changes nothing.

import type { ThreadId } from "@cairn/protocol/Ids";
import { Cause, Effect, Option, Predicate, Stream } from "effect";
import { Subscription } from "effect/ui";

import { CairnConnection } from "../../connection/Connection.ts";
import { causeMessage } from "../../connection/Failure.ts";
import { ThreadPageMessage } from "./Message.ts";
import type { ThreadPageModel } from "./Model.ts";
import type { PageContext } from "./Update.ts";

const describe = (cause: Cause.Cause<unknown>): string =>
  causeMessage(
    cause,
    "The thread stream was interrupted.",
    "The thread stream failed."
  );

const isMissing = (cause: Cause.Cause<unknown>): boolean =>
  Option.exists(Cause.findErrorOption(cause), (failure) =>
    Predicate.isTagged(failure, "NotFound")
  );

/** One subscription to `threadId`'s stream, its Messages stamped with `epoch` and `watch`. */
const threadStream = (
  threadId: ThreadId,
  epoch: number,
  watch: number
): Stream.Stream<ThreadPageMessage, never, CairnConnection> =>
  Stream.unwrap(
    Effect.map(CairnConnection.get, (client) =>
      client["thread.subscribe"]({ threadId }).pipe(
        Stream.map((item) =>
          ThreadPageMessage.ReceivedThreadItem({ epoch, watch, item })
        ),
        Stream.concat(
          Stream.make(
            ThreadPageMessage.EndedThreadStream({
              epoch,
              watch,
              missing: false,
              reason: "The thread stream ended.",
            })
          )
        ),
        Stream.catchCause((cause) =>
          Stream.make(
            ThreadPageMessage.EndedThreadStream({
              epoch,
              watch,
              missing: isMissing(cause),
              reason: describe(cause),
            })
          )
        )
      )
    ).pipe(
      // No client for this epoch yet: the next epoch or watch opens the stream again.
      Effect.catchTag("ConnectionUnavailable", () =>
        Effect.succeed(Stream.empty)
      )
    )
  );

/** The deps of the stream Subscription: the shown thread, the epoch, its client and the watch. */
const streamDeps = (
  model: ThreadPageModel
): ReadonlyArray<Subscription.Dep> => [
  Option.getOrNull(model.threadId),
  model.epoch,
  model.hasClient,
  model.watch,
];

/** The deps of the props Subscription: every prop `inform` reads. */
const propsDeps = (props: PageContext): ReadonlyArray<Subscription.Dep> => [
  Option.getOrNull(props.threadId),
  props.epoch,
  props.hasClient,
  props.launching,
  props.toggleDiffSeq,
];

/** The key of the Subscription that streams the thread `model` shows. */
export const streamSubscriptionKey = (model: ThreadPageModel): string =>
  Subscription.keyOf("thread-page/stream", streamDeps(model));

/** The key of the Subscription that sends `ChangedProps` for `props`. */
export const propsSubscriptionKey = (props: PageContext): string =>
  Subscription.keyOf("thread-page/props", propsDeps(props));

/** The page's Subscriptions: the thread stream, and its props' changes. */
export const subscriptions = (
  model: ThreadPageModel,
  props: PageContext
): ReadonlyArray<
  Subscription.Subscription<ThreadPageMessage, CairnConnection>
> => [
  Subscription.make("thread-page/stream", streamDeps(model), () =>
    Option.match(model.threadId, {
      onNone: () => Stream.empty,
      onSome: (id) =>
        model.hasClient
          ? threadStream(id, model.epoch, model.watch)
          : Stream.empty,
    })
  ),
  Subscription.make("thread-page/props", propsDeps(props), () =>
    Stream.make(ThreadPageMessage.ChangedProps())
  ),
];
