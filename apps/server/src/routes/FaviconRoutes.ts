import { ProjectId } from "@cairn/domain/Ids";
import { Effect, FileSystem, Option, Schema } from "effect";
import { HttpServerResponse } from "effect/http";

import { AuthGate } from "../auth/AuthGate.ts";
import { ProjectRoots } from "../ports/ProjectRoots.ts";
import { FolderFiles } from "../workspace/FolderFiles.ts";
import { findProjectFavicon } from "../workspace/ProjectFavicon.ts";
import { forbidden, isDeviceActor, notFound, queryOf, refuse } from "./Http.ts";
import type { Request, Route, RouteEffect } from "./Http.ts";
import { decodePathSegment } from "./TranscriptRoutes.ts";

export const PROJECT_FAVICON_ROUTE =
  /^\/api\/projects\/(?<projectId>[^/]+)\/favicon$/u;

export const FAVICON_HEADERS: Readonly<Record<string, string>> = {
  "cache-control": "private, max-age=600",
  "x-content-type-options": "nosniff",
  "content-security-policy": "sandbox",
};

const decodeProjectId = Schema.decodeUnknownOption(ProjectId);

export const makeFaviconRoutes = Effect.gen(function* () {
  const gate = yield* AuthGate;
  const roots = yield* ProjectRoots;
  const fs = yield* FileSystem.FileSystem;
  const files = yield* FolderFiles;

  const favicon = (request: Request, projectId: ProjectId): RouteEffect =>
    Effect.gen(function* () {
      const actor = yield* Option.match(queryOf(request, "ticket"), {
        onNone: () => gate.authenticate(request),
        onSome: (ticket) => gate.redeemWsTicket(ticket),
      });

      if (Option.isNone(actor)) {
        return refuse(
          401,
          "unauthenticated",
          "Send a bearer token or a fresh ticket to read this favicon."
        );
      }

      if (!isDeviceActor(actor.value)) {
        return forbidden("A peer brain may not read a project's favicon.");
      }

      const root = yield* roots.lookup(projectId);

      if (Option.isNone(root)) {
        return notFound();
      }

      const found = yield* findProjectFavicon(root.value).pipe(
        Effect.provideService(FileSystem.FileSystem, fs),
        Effect.provideService(FolderFiles, files)
      );

      return Option.match(found, {
        onNone: notFound,
        onSome: (icon) =>
          HttpServerResponse.uint8Array(icon.bytes, {
            status: 200,
            contentType: icon.mimeType,
            headers: FAVICON_HEADERS,
          }),
      });
    });

  const handle: Route = (request, path) => {
    const projectId = Option.fromNullishOr(
      PROJECT_FAVICON_ROUTE.exec(path)?.groups?.projectId
    ).pipe(Option.flatMap(decodePathSegment), Option.flatMap(decodeProjectId));

    return Option.isSome(projectId) && request.method === "GET"
      ? Option.some(favicon(request, projectId.value))
      : Option.none();
  };

  return handle;
});
