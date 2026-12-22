import { ThreadId } from "@cairn/domain/Ids";
import { ThreadToolsListing } from "@cairn/domain/wire/ThreadRequests";
import { PiHarness } from "@cairn/harness/pi/PiHarness";
import { Effect, Option, Result, Schema } from "effect";

import { AuthGate } from "../auth/AuthGate.ts";
import { DomainAccess } from "../model/DomainAccess.ts";
import { PeerPlacements } from "../ports/PeerDelegationPortLive.ts";
import { actorOf } from "./Guard.ts";
import { json, notFound, refuse } from "./Http.ts";
import type { Request, Route, RouteEffect } from "./Http.ts";
import { guardThreadWith } from "./ThreadAccess.ts";

export const THREAD_TOOLS_ROUTE =
  /^\/api\/threads\/(?<threadId>[^/]+)\/tools$/u;

const encodeListing = Schema.encodeSync(ThreadToolsListing);

const decodeThreadId = Schema.decodeUnknownOption(ThreadId);

const decodedSegment = (raw: string): Option.Option<string> =>
  Option.liftThrowable(() => decodeURIComponent(raw))();

export const makeThreadToolsRoutes = Effect.gen(function* () {
  const gate = yield* AuthGate;
  const access = yield* DomainAccess;
  const pi = yield* PiHarness;
  const placements = yield* PeerPlacements;

  const guardThread = guardThreadWith(access);

  const list = (request: Request, threadId: ThreadId): RouteEffect =>
    Effect.gen(function* () {
      const actor = yield* actorOf(gate, request, "any");

      if (Result.isFailure(actor)) {
        return actor.failure;
      }

      return yield* guardThread(actor.success, threadId, () =>
        Effect.gen(function* () {
          if (Option.isSome(yield* placements.placementOf(threadId))) {
            return json(encodeListing({ skills: [], runsOnPeer: true }));
          }

          const skills = yield* pi
            .skillsOf(threadId)
            .pipe(Effect.catchTag("ThreadNotOpen", () => Effect.succeed([])));

          return json(encodeListing({ skills, runsOnPeer: false }));
        }).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("could not list a thread's tools", cause).pipe(
              Effect.as(refuse(500, "tools_failed"))
            )
          )
        )
      );
    });

  const handle: Route = (request, path) => {
    const groups = THREAD_TOOLS_ROUTE.exec(path)?.groups;

    if (groups === undefined || request.method !== "GET") {
      return Option.none();
    }

    const threadId = Option.flatMap(
      Option.flatMap(Option.fromNullishOr(groups.threadId), decodedSegment),
      decodeThreadId
    );

    if (Option.isNone(threadId)) {
      return Option.some(Effect.succeed(notFound()));
    }

    return Option.some(list(request, threadId.value));
  };

  return handle;
});
