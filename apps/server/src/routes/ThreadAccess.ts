import { Thread } from "@cairn/domain/aggregates/Thread";
import type { ThreadState } from "@cairn/domain/aggregates/Thread";
import type { Actor } from "@cairn/domain/Auth";
import { mayCommandThreadFrom } from "@cairn/domain/CommandAccess";
import type { ThreadId } from "@cairn/domain/Ids";
import { ThreadIndexView } from "@cairn/domain/views/ThreadIndexView";
import { Effect, Option } from "effect";

import type { DomainAccess } from "../model/DomainAccess.ts";
import { forbidden, notFound, refuse } from "./Http.ts";
import type { RouteEffect } from "./Http.ts";

export type ThreadVerdict = "allowed" | "forbidden" | "missing" | "unread";

export const verdictOf = (actor: Actor, state: ThreadState): ThreadVerdict => {
  if (state._tag !== "Thread" || state.deleted) {
    return "missing";
  }

  return mayCommandThreadFrom(actor, state.origin) ? "allowed" : "forbidden";
};

export const settleVerdict = <E1, E2>(
  fromView: Effect.Effect<ThreadVerdict, E1>,
  fromAggregate: Effect.Effect<ThreadVerdict, E2>
): Effect.Effect<ThreadVerdict> =>
  fromView.pipe(
    Effect.orElseSucceed((): ThreadVerdict => "missing"),
    Effect.filterOrElse(
      (verdict) => verdict !== "missing",
      () =>
        fromAggregate.pipe(Effect.orElseSucceed((): ThreadVerdict => "unread"))
    )
  );

export const threadVerdict = (
  access: DomainAccess["Service"],
  actor: Actor,
  threadId: ThreadId
): Effect.Effect<ThreadVerdict> =>
  settleVerdict(
    access.run(
      Effect.gen(function* () {
        const threads = yield* ThreadIndexView;
        const thread = yield* threads.get(Thread.ref(threadId));

        return Option.match(thread, {
          onNone: (): ThreadVerdict => "missing",
          onSome: (state) => verdictOf(actor, state),
        });
      })
    ),
    access.run(
      Effect.gen(function* () {
        const threads = yield* Thread;

        return verdictOf(actor, yield* threads.get(threadId));
      })
    )
  );

export const guardThreadWith =
  (access: DomainAccess["Service"]) =>
  (actor: Actor, threadId: ThreadId, use: () => RouteEffect): RouteEffect =>
    Effect.flatMap(threadVerdict(access, actor, threadId), (verdict) => {
      if (verdict === "missing") {
        return Effect.succeed(notFound());
      }

      if (verdict === "unread") {
        return Effect.succeed(
          refuse(
            503,
            "unavailable",
            "The brain could not read this thread just now. Try again."
          )
        );
      }

      return verdict === "forbidden"
        ? Effect.succeed(
            forbidden("This thread was not sent here by that peer.")
          )
        : use();
    });
