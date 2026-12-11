import { ThreadId } from "@cairn/domain/Ids";
import { Effect, Match, Option, Schema, Stream } from "effect";
import type { Duration } from "effect";
import { HttpServerResponse } from "effect/http";
import { Socket } from "effect/socket";

import { AuthGate } from "../auth/AuthGate.ts";
import { DomainAccess } from "../model/DomainAccess.ts";
import {
  TERMINAL_SOCKET_CLOSE,
  TerminalClientFrame,
  TerminalId,
  TerminalServerFrame,
  TerminalSize,
} from "../terminal/TerminalFrames.ts";
import type { TerminalEnd } from "../terminal/TerminalFrames.ts";
import { TerminalSessions } from "../terminal/TerminalSessions.ts";
import type {
  TerminalAttachment,
  TerminalOpenError,
} from "../terminal/TerminalSessions.ts";
import { requestOriginAllowed } from "./Guard.ts";
import {
  forbidden,
  isDeviceActor,
  isUpgrade,
  notFound,
  queryOf,
  refuse,
} from "./Http.ts";
import type { Request, Response, Route, RouteEffect } from "./Http.ts";
import { guardThreadWith } from "./ThreadAccess.ts";
import { decodePathSegment, HeartbeatInterval } from "./TranscriptRoutes.ts";

export const TERMINAL_ROUTE =
  /^\/api\/threads\/(?<threadId>[^/]+)\/terminals\/(?<terminalId>\d+)$/u;

const decodeThreadId = Schema.decodeOption(ThreadId);

const decodeTerminalId = Schema.decodeOption(TerminalId);

const decodeSize = Schema.decodeOption(TerminalSize);

const decodeClientFrame = Schema.decodeOption(
  Schema.fromJsonString(TerminalClientFrame)
);

const encodeServerFrame = Schema.encodeSync(
  Schema.fromJsonString(TerminalServerFrame)
);

const integerOf = (text: string): Option.Option<number> =>
  /^\d{1,6}$/u.test(text) ? Option.some(Number(text)) : Option.none();

export const requestedSizeOf = (
  request: Request
): Option.Option<TerminalSize> =>
  Option.flatMap(
    Option.all({
      cols: Option.flatMap(queryOf(request, "cols"), integerOf),
      rows: Option.flatMap(queryOf(request, "rows"), integerOf),
    }),
    decodeSize
  );

const OPEN_REFUSALS: Readonly<
  Record<
    TerminalOpenError["reason"],
    { readonly status: number; readonly code: string }
  >
> = {
  ThreadMissing: { status: 404, code: "not_found" },
  ThreadArchived: { status: 409, code: "thread_archived" },
  NoFolder: { status: 409, code: "no_folder" },
  TooManyTerminals: { status: 409, code: "too_many_terminals" },
  ShellFailed: { status: 500, code: "terminal_failed" },
};

export const openRefused = (error: TerminalOpenError): Response => {
  const { status, code } = OPEN_REFUSALS[error.reason];

  return refuse(status, code, error.message);
};

const closeReasonOf = (end: TerminalEnd): string =>
  end._tag === "Exited" ? "exited" : end.reason;

const HEARTBEAT: TerminalServerFrame = { _tag: "Heartbeat" };

const serve = Effect.fnUntraced(function* (
  socket: Socket.Socket,
  attachment: TerminalAttachment,
  revoked: Effect.Effect<void>,
  heartbeatEvery: Duration.Duration
) {
  const pull = yield* Socket.readerString(socket);
  const writer = yield* socket.writer;
  const send = (frame: TerminalServerFrame) =>
    writer.write(encodeServerFrame(frame));
  const answer = (frame: TerminalClientFrame) =>
    Match.valueTags(frame, {
      Input: (input) => attachment.write(input.data),
      Resize: (resize) =>
        attachment.resize({ cols: resize.cols, rows: resize.rows }),
      Ack: (ack) => attachment.acknowledge(ack.chars),
      Ping: () => send(HEARTBEAT),
    });

  yield* send({
    _tag: "Attached",
    terminalId: attachment.terminalId,
    cols: attachment.size.cols,
    rows: attachment.size.rows,
    scrollback: attachment.scrollback,
  });

  const pump = Effect.gen(function* () {
    yield* Stream.runForEach(attachment.output, (data) =>
      send({ _tag: "Output", data })
    );

    const end = yield* attachment.end;

    if (Option.isNone(end)) {
      yield* writer.write(
        new Socket.CloseEvent(TERMINAL_SOCKET_CLOSE.lagging, "lagging")
      );
    } else {
      yield* send(end.value);
      yield* writer.write(
        new Socket.CloseEvent(
          TERMINAL_SOCKET_CLOSE.ended,
          closeReasonOf(end.value)
        )
      );
    }
  });
  const drain = Effect.forever(
    Effect.flatMap(pull, (texts) =>
      Effect.forEach(
        texts,
        (text) =>
          Option.match(decodeClientFrame(text), {
            onNone: () => Effect.void,
            onSome: answer,
          }),
        { discard: true }
      )
    )
  );
  const cut = revoked.pipe(
    Effect.andThen(
      writer.write(
        new Socket.CloseEvent(TERMINAL_SOCKET_CLOSE.revoked, "revoked")
      )
    )
  );

  const beats = Effect.forever(Effect.delay(send(HEARTBEAT), heartbeatEvery));

  yield* Effect.raceAllFirst([pump, drain, cut, beats]);
}, Effect.scoped);

export const makeTerminalRoutes = Effect.gen(function* () {
  const gate = yield* AuthGate;
  const access = yield* DomainAccess;
  const sessions = yield* TerminalSessions;
  const heartbeatEvery = yield* HeartbeatInterval;

  const guardThread = guardThreadWith(access);

  const open = (
    request: Request,
    threadId: ThreadId,
    terminalId: TerminalId
  ): RouteEffect =>
    Effect.gen(function* () {
      if (!isUpgrade(request)) {
        return refuse(
          426,
          "upgrade_required",
          "Open this path as a WebSocket."
        );
      }

      if (!requestOriginAllowed(gate, request)) {
        return refuse(
          403,
          "origin_refused",
          "This origin may not open a socket here."
        );
      }

      const actor = yield* Option.match(queryOf(request, "ticket"), {
        onNone: () => gate.authenticate(request),
        onSome: (ticket) => gate.redeemWsTicket(ticket),
      });

      if (Option.isNone(actor)) {
        return refuse(
          401,
          "ticket_refused",
          "Ask /api/auth/ws-ticket for a fresh ticket."
        );
      }

      const size = requestedSizeOf(request);

      return yield* guardThread(actor.value, threadId, () =>
        isDeviceActor(actor.value)
          ? Effect.scoped(
              Effect.gen(function* () {
                const attachment = yield* sessions.attach(
                  threadId,
                  terminalId,
                  size
                );
                const socket = yield* request.upgrade;

                yield* serve(
                  socket,
                  attachment,
                  gate.awaitRevoked(actor.value),
                  heartbeatEvery
                ).pipe(
                  Effect.catchCause((cause) =>
                    Effect.logDebug("a terminal socket closed", cause).pipe(
                      Effect.annotateLogs({ threadId, terminalId })
                    )
                  ),
                  Effect.interruptible
                );

                return HttpServerResponse.empty();
              })
            ).pipe(
              Effect.catchTag("TerminalOpenError", (error) =>
                Effect.succeed(openRefused(error))
              ),
              Effect.catchCause((cause) =>
                Effect.logWarning(
                  "could not open a terminal socket",
                  cause
                ).pipe(
                  Effect.annotateLogs({ threadId, terminalId }),
                  Effect.as(refuse(500, "terminal_failed"))
                )
              )
            )
          : Effect.succeed(forbidden("A peer brain may not open a terminal."))
      );
    });

  const handle: Route = (request, path) => {
    const match = TERMINAL_ROUTE.exec(path);
    const groups = match?.groups;

    if (groups === undefined || request.method !== "GET") {
      return Option.none();
    }

    const threadId = Option.flatMap(
      Option.flatMap(Option.fromNullishOr(groups.threadId), decodePathSegment),
      decodeThreadId
    );
    const terminalId = Option.flatMap(
      Option.flatMap(Option.fromNullishOr(groups.terminalId), integerOf),
      decodeTerminalId
    );

    if (Option.isNone(threadId) || Option.isNone(terminalId)) {
      return Option.some(Effect.succeed(notFound()));
    }

    return Option.some(open(request, threadId.value, terminalId.value));
  };

  return handle;
});
