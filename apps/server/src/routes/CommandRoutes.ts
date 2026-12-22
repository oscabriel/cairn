import { ProjectId } from "@cairn/domain/Ids";
import { SlashCommandList } from "@cairn/domain/wire/ThreadRequests";
import { SlashCommands } from "@cairn/harness/context/SlashCommands";
import { Effect, Option, Result, Schema } from "effect";

import { AuthGate } from "../auth/AuthGate.ts";
import { ProjectRoots } from "../ports/ProjectRoots.ts";
import { actorOf } from "./Guard.ts";
import { json, notFound } from "./Http.ts";
import type { Request, Route, RouteEffect } from "./Http.ts";
import { decodePathSegment } from "./TranscriptRoutes.ts";

export const PROJECT_COMMANDS_ROUTE =
  /^\/api\/projects\/(?<projectId>[^/]+)\/commands$/u;

const decodeProjectId = Schema.decodeUnknownOption(ProjectId);

const encodeCommands = Schema.encodeSync(SlashCommandList);

export const makeCommandRoutes = Effect.gen(function* () {
  const gate = yield* AuthGate;
  const roots = yield* ProjectRoots;
  const slash = yield* SlashCommands;

  const list = (request: Request, projectId: ProjectId): RouteEffect =>
    Effect.gen(function* () {
      const actor = yield* actorOf(gate, request, "device");

      if (Result.isFailure(actor)) {
        return actor.failure;
      }

      const root = yield* roots.lookup(projectId);

      if (Option.isNone(root)) {
        return notFound();
      }

      return json(encodeCommands({ commands: yield* slash.list(root) }));
    });

  const handle: Route = (request, path) => {
    const projectId = Option.fromNullishOr(
      PROJECT_COMMANDS_ROUTE.exec(path)?.groups?.projectId
    ).pipe(Option.flatMap(decodePathSegment), Option.flatMap(decodeProjectId));

    return Option.isSome(projectId) && request.method === "GET"
      ? Option.some(list(request, projectId.value))
      : Option.none();
  };

  return handle;
});
