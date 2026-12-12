import { Thread } from "@cairn/domain/aggregates/Thread";
import type { ThreadState } from "@cairn/domain/aggregates/Thread";
import type { Actor } from "@cairn/domain/Auth";
import { mayCommandThreadFrom } from "@cairn/domain/CommandAccess";
import type { ThreadId } from "@cairn/domain/Ids";
import { ThreadIndexView } from "@cairn/domain/views/ThreadIndexView";
import { Effect, Option } from "effect";

import type { DomainAccess } from "../model/DomainAccess.ts";
import { forbidden, notFound } from "./Http.ts";
import type { RouteEffect } from "./Http.ts";

export type ThreadVerdict = "allowed" | "forbidden" | "missing";

export const verdictOf = (actor: Actor, state: ThreadState): ThreadVerdict => {
  if (state._tag !== "Thread" || state.deleted) {
    return "missing";
  }

  return mayCommandThreadFrom(actor, state.origin) ? "allowed" : "forbidden";
};

export const threadVerdict = (
  access: DomainAccess["Service"],
  actor: Actor,
  threadId: ThreadId
): Effect.Effect<ThreadVerdict> => {
  const fromAggregate = access
    .run(
      Effect.gen(function* () {
        const threads = yield* Thread;

        return verdictOf(actor, yield* threads.get(threadId));
      })
    )
    .pipe(Effect.orElseSucceed((): ThreadVerdict => "missing"));

  return access
    .run(
      Effect.gen(function* () {
        const threads = yield* ThreadIndexView;
        const thread = yield* threads.get(Thread.ref(threadId));

        return Option.match(thread, {
          onNone: (): ThreadVerdict => "missing",
          onSome: (state) => verdictOf(actor, state),
        });
      })
    )
    .pipe(
      Effect.orElseSucceed((): ThreadVerdict => "missing"),
      Effect.filterOrElse(
        (verdict) => verdict !== "missing",
        () => fromAggregate
      )
    );
};

export const guardThreadWith =
  (access: DomainAccess["Service"]) =>
  (actor: Actor, threadId: ThreadId, use: () => RouteEffect): RouteEffect =>
    Effect.flatMap(threadVerdict(access, actor, threadId), (verdict) => {
      if (verdict === "missing") {
        return Effect.succeed(notFound());
      }

      return verdict === "forbidden"
        ? Effect.succeed(
            forbidden("This thread was not sent here by that peer.")
          )
        : use();
    });
