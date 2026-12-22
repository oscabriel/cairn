import {
  THREAD_SEARCH_PATH,
  ThreadSearchResult,
} from "@cairn/domain/wire/ThreadSearch";
import { Effect, Option, Result, Schema } from "effect";

import { AuthGate } from "../auth/AuthGate.ts";
import {
  THREAD_SEARCH_DEFAULT_LIMIT,
  THREAD_SEARCH_MAX_LIMIT,
  ThreadSearch,
  ThreadSearchQuery,
} from "../rim/ThreadSearch.ts";
import { actorOf } from "./Guard.ts";
import { json, queryOf, refuse } from "./Http.ts";
import type { Request, Route, RouteEffect } from "./Http.ts";

const decodeQuery = Schema.decodeOption(ThreadSearchQuery);

const encodeResult = Schema.encodeSync(ThreadSearchResult);

const limitOf = (request: Request): number => {
  const asked = Option.getOrElse(
    Option.filter(
      Option.map(queryOf(request, "limit"), Number),
      Number.isInteger
    ),
    () => THREAD_SEARCH_DEFAULT_LIMIT
  );

  return Math.min(THREAD_SEARCH_MAX_LIMIT, Math.max(1, asked));
};

export const makeSearchRoutes = Effect.gen(function* () {
  const gate = yield* AuthGate;
  const threads = yield* ThreadSearch;

  const search = (request: Request): RouteEffect =>
    Effect.gen(function* () {
      const actor = yield* actorOf(gate, request, "any");

      if (Result.isFailure(actor)) {
        return actor.failure;
      }

      const query = decodeQuery(
        Option.getOrElse(queryOf(request, "q"), () => "")
      );

      if (Option.isNone(query)) {
        return refuse(
          400,
          "invalid_query",
          "Thread search needs 2 to 200 characters to look for. Change the search text, then search again."
        );
      }

      return yield* threads
        .search(actor.success, {
          query: query.value,
          limit: limitOf(request),
          project: Option.none(),
        })
        .pipe(
          Effect.map((found) => json(encodeResult(found))),
          Effect.catchTag("ThreadSearchFailed", (failure) =>
            Effect.succeed(refuse(503, "search_unavailable", failure.message))
          )
        );
    });

  const handle: Route = (request, path) =>
    path === THREAD_SEARCH_PATH && request.method === "GET"
      ? Option.some(search(request))
      : Option.none();

  return handle;
});
