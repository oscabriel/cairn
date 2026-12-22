import { ThreadId } from "@cairn/domain/Ids";
import { BackgroundCommandStopped } from "@cairn/domain/wire/ThreadRequests";
import { PiHarness } from "@cairn/harness/pi/PiHarness";
import { piTaskId } from "@cairn/harness/pi/PiIds";
import type { BackgroundStopOutcome } from "@cairn/harness/tools/BackgroundCommands";
import { Effect, Option, Result, Schema } from "effect";

import { AuthGate } from "../auth/AuthGate.ts";
import { DomainAccess } from "../model/DomainAccess.ts";
import { actorOf } from "./Guard.ts";
import { json, notFound, refuse } from "./Http.ts";
import type { Request, Response, Route, RouteEffect } from "./Http.ts";
import { guardThreadWith } from "./ThreadAccess.ts";

export const BACKGROUND_STOP_ROUTE =
  /^\/api\/threads\/(?<threadId>[^/]+)\/background\/(?<commandId>\d+)\/stop$/u;

const decodeThreadId = Schema.decodeUnknownOption(ThreadId);

const encodeStopped = Schema.encodeSync(BackgroundCommandStopped);

const decodedSegment = (raw: string): Option.Option<string> =>
  Option.liftThrowable(() => decodeURIComponent(raw))();

const NO_SUCH_COMMAND = refuse(
  404,
  "not_found",
  "This thread has no background command with that id. Reload the work panel to see its commands."
);

export const stopReplyOf = (outcome: BackgroundStopOutcome): Response => {
  if (outcome === "not_found") {
    return NO_SUCH_COMMAND;
  }

  return outcome === "ended"
    ? refuse(
        409,
        "command_ended",
        "This background command had already ended, so nothing was stopped."
      )
    : json(encodeStopped({ outcome: "stopped" }));
};

export const makeBackgroundRoutes = Effect.gen(function* () {
  const gate = yield* AuthGate;
  const access = yield* DomainAccess;
  const pi = yield* PiHarness;

  const guardThread = guardThreadWith(access);

  const stop = (
    request: Request,
    threadId: ThreadId,
    commandId: number
  ): RouteEffect =>
    Effect.gen(function* () {
      const actor = yield* actorOf(gate, request, "device");

      if (Result.isFailure(actor)) {
        return actor.failure;
      }

      const taskId = piTaskId(commandId);

      if (Option.isNone(taskId)) {
        return NO_SUCH_COMMAND;
      }

      return yield* guardThread(actor.success, threadId, () =>
        pi.stopBackgroundCommand(threadId, taskId.value).pipe(
          Effect.map(stopReplyOf),
          Effect.catchTag("ThreadNotOpen", () =>
            Effect.succeed(NO_SUCH_COMMAND)
          ),
          Effect.catchCause((cause) =>
            Effect.logWarning(
              "could not stop a thread's background command",
              cause
            ).pipe(Effect.as(refuse(500, "background_stop_failed")))
          )
        )
      );
    });

  const handle: Route = (request, path) => {
    const groups = BACKGROUND_STOP_ROUTE.exec(path)?.groups;

    if (groups === undefined || request.method !== "POST") {
      return Option.none();
    }

    const threadId = Option.flatMap(
      Option.flatMap(Option.fromNullishOr(groups.threadId), decodedSegment),
      decodeThreadId
    );

    if (Option.isNone(threadId)) {
      return Option.some(Effect.succeed(notFound()));
    }

    return Option.some(stop(request, threadId.value, Number(groups.commandId)));
  };

  return handle;
});
