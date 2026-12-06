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
      Effect.catchTag("ConnectionUnavailable", () =>
        Effect.succeed(Stream.empty)
      )
    )
  );

const streamDeps = (
  model: ThreadPageModel
): ReadonlyArray<Subscription.Dep> => [
  Option.getOrNull(model.threadId),
  model.epoch,
  model.hasClient,
  model.watch,
];

const propsDeps = (props: PageContext): ReadonlyArray<Subscription.Dep> => [
  Option.getOrNull(props.threadId),
  props.epoch,
  props.hasClient,
  props.launching,
  props.toggleDiffSeq,
];

export const streamSubscriptionKey = (model: ThreadPageModel): string =>
  Subscription.keyOf("thread-page/stream", streamDeps(model));

export const propsSubscriptionKey = (props: PageContext): string =>
  Subscription.keyOf("thread-page/props", propsDeps(props));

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
