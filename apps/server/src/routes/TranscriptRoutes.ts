import { Thread } from "@cairn/domain/aggregates/Thread";
import type { ThreadState } from "@cairn/domain/aggregates/Thread";
import type { Actor } from "@cairn/domain/Auth";
import { mayCommandThreadFrom } from "@cairn/domain/CommandAccess";
import { ThreadId } from "@cairn/domain/Ids";
import { RequestId } from "@cairn/domain/Ports";
import { DisplayText } from "@cairn/domain/Types";
import { ThreadIndexView } from "@cairn/domain/views/ThreadIndexView";
import { SlashCommandList } from "@cairn/harness/context/SlashCommands";
import { PiHarness } from "@cairn/harness/pi/PiHarness";
import type { PiHarnessError } from "@cairn/harness/pi/PiHarness";
import {
  imageAt,
  TranscriptWindow,
} from "@cairn/harness/transcript/TranscriptProjection";
import {
  TranscriptEvent,
  TranscriptStream,
} from "@cairn/harness/transcript/TranscriptStream";
import {
  Duration,
  Effect,
  Option,
  Result,
  Schedule,
  Schema,
  Stream,
} from "effect";
import { SecureRandom } from "effect/crypto";
import { HttpServerResponse } from "effect/http";
import { Socket } from "effect/socket";

import { AuthGate } from "../auth/AuthGate.ts";
import { hexOf } from "../auth/Tokens.ts";
import { DomainAccess } from "../model/DomainAccess.ts";
import { actorOf, requestOriginAllowed } from "./Guard.ts";
import {
  forbidden,
  isUpgrade,
  json,
  notFound,
  queryOf,
  readBody,
  refuse,
} from "./Http.ts";
import type { Request, Route, RouteEffect, RouteResult } from "./Http.ts";

export const HISTORY_DEFAULT_LIMIT = 50;

export const HISTORY_MAX_LIMIT = 200;

export const THREAD_ROUTE =
  /^\/api\/threads\/(?<threadId>[^/]+)\/(?<action>history|transcript|messages|commands)$/u;

export const OPENING_RETRY_SPACING = Duration.millis(100);

export const OPENING_RETRY_TIMES = 100;

export type ThreadVerdict = "allowed" | "forbidden" | "missing";

export const IMAGE_ROUTE =
  /^\/api\/threads\/(?<threadId>[^/]+)\/entries\/(?<entryId>\d+)\/images\/(?<index>\d+)$/u;

export const TurnMode = Schema.Literals(["follow_up", "steer"]);

export type TurnMode = typeof TurnMode.Type;

export const MessageRequest = Schema.Struct({
  text: DisplayText.check(Schema.isMinLength(1)),
  requestId: Schema.optionalKey(RequestId),
  mode: Schema.optionalKey(TurnMode),
});

const IMAGE_HEADERS: Readonly<Record<string, string>> = {
  "cache-control": "private, max-age=3600",
  "x-content-type-options": "nosniff",
  "content-security-policy": "sandbox",
};

export const SHOWN_IMAGE_TYPES: ReadonlyArray<string> = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
  "image/avif",
];

export interface ImageReply {
  readonly contentType: string;
  readonly headers: Readonly<Record<string, string>>;
}

export const imageReplyOf = (mimeType: string): ImageReply => {
  const lowered = mimeType.trim().toLowerCase();

  return SHOWN_IMAGE_TYPES.includes(lowered)
    ? { contentType: lowered, headers: IMAGE_HEADERS }
    : {
        contentType: "application/octet-stream",
        headers: { ...IMAGE_HEADERS, "content-disposition": "attachment" },
      };
};

const decodeBase64 = Schema.decodeUnknownOption(Schema.Uint8ArrayFromBase64);

const decodeThreadId = Schema.decodeUnknownOption(ThreadId);

const encodeWindow = Schema.encodeEffect(TranscriptWindow);

const encodeCommands = Schema.encodeSync(SlashCommandList);

const encodeEvent = Schema.encodeEffect(Schema.fromJsonString(TranscriptEvent));

const nonNegativeInt = (text: string): Option.Option<number> => {
  const value = Number(text);

  return Number.isInteger(value) && value >= 0
    ? Option.some(value)
    : Option.none();
};

export const decodePathSegment = (raw: string): Option.Option<string> =>
  Option.liftThrowable(() => decodeURIComponent(raw))();

export const verdictOf = (actor: Actor, state: ThreadState): ThreadVerdict => {
  if (state._tag !== "Thread") {
    return "missing";
  }

  return mayCommandThreadFrom(actor, state.origin) ? "allowed" : "forbidden";
};

export const makeTranscriptRoutes = Effect.gen(function* () {
  const gate = yield* AuthGate;
  const access = yield* DomainAccess;
  const pi = yield* PiHarness;
  const transcripts = yield* TranscriptStream;
  const random = yield* SecureRandom.SecureRandom;

  const fromAggregate = (actor: Actor, threadId: ThreadId) =>
    access
      .run(
        Effect.gen(function* () {
          const threads = yield* Thread;

          return verdictOf(actor, yield* threads.get(threadId));
        })
      )
      .pipe(Effect.orElseSucceed((): ThreadVerdict => "missing"));

  const mayRead = (actor: Actor, threadId: ThreadId) =>
    access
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
          () => fromAggregate(actor, threadId)
        )
      );

  const guardThread = (
    actor: Actor,
    threadId: ThreadId,
    use: () => RouteEffect
  ): RouteEffect =>
    Effect.flatMap(mayRead(actor, threadId), (verdict) => {
      if (verdict === "missing") {
        return Effect.succeed(notFound());
      }

      return verdict === "forbidden"
        ? Effect.succeed(
            forbidden("This thread was not sent here by that peer.")
          )
        : use();
    });

  const history = (request: Request, threadId: ThreadId): RouteEffect =>
    Effect.gen(function* () {
      const actor = yield* actorOf(gate, request, "any");

      if (Result.isFailure(actor)) {
        return actor.failure;
      }

      const beforeOffset = Option.flatMap(
        queryOf(request, "beforeOffset"),
        nonNegativeInt
      );
      const limit = Math.min(
        HISTORY_MAX_LIMIT,
        Math.max(
          1,
          Option.getOrElse(
            Option.flatMap(queryOf(request, "limit"), nonNegativeInt),
            () => HISTORY_DEFAULT_LIMIT
          )
        )
      );

      return yield* guardThread(actor.success, threadId, () =>
        Effect.gen(function* () {
          const conversationId = yield* pi.conversationOf(threadId);
          const window = Option.isNone(beforeOffset)
            ? yield* transcripts.window(conversationId)
            : yield* transcripts.history(conversationId, {
                beforeOffset: beforeOffset.value,
                limit,
              });

          return json(yield* encodeWindow(window));
        }).pipe(
          Effect.catchTag("ThreadNotOpen", () =>
            Effect.succeed(
              json({ entriesOffset: 0, activeEntries: 0, items: [] })
            )
          ),
          Effect.catchCause((cause) =>
            Effect.logWarning("could not read a transcript", cause).pipe(
              Effect.as(refuse(500, "transcript_failed"))
            )
          )
        )
      );
    });

  const stream = (request: Request, threadId: ThreadId): RouteEffect =>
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

      return yield* guardThread(actor.value, threadId, () =>
        Effect.gen(function* () {
          const conversationId = yield* pi.conversationOf(threadId).pipe(
            Effect.retry({
              while: (error: PiHarnessError) => error._tag === "ThreadNotOpen",
              schedule: Schedule.spaced(OPENING_RETRY_SPACING),
              times: OPENING_RETRY_TIMES,
            })
          );
          const socket = yield* request.upgrade;

          yield* Effect.scoped(
            Effect.gen(function* () {
              const reader = yield* socket.reader;
              const writer = yield* socket.writer;
              const pump = transcripts.stream(conversationId).pipe(
                Stream.mapEffect((event) => encodeEvent(event)),
                Stream.runForEach((text) => writer.write(text)),
                Effect.andThen(
                  writer.write(new Socket.CloseEvent(1000, "done"))
                )
              );
              const drain = Effect.forever(reader.pull);
              const revoked = gate
                .awaitRevoked(actor.value)
                .pipe(
                  Effect.andThen(
                    writer.write(new Socket.CloseEvent(4401, "revoked"))
                  )
                );

              yield* Effect.raceAll([pump, drain, revoked]);
            })
          ).pipe(
            Effect.catchCause((cause) =>
              Effect.logDebug("a transcript socket closed", cause)
            ),
            Effect.interruptible
          );

          return HttpServerResponse.empty();
        }).pipe(
          Effect.catchTag("ThreadNotOpen", () =>
            Effect.succeed(
              refuse(409, "thread_not_open", "This thread has not started yet.")
            )
          ),
          Effect.catchCause((cause) =>
            Effect.logWarning("could not open a transcript socket", cause).pipe(
              Effect.as(refuse(500, "transcript_failed"))
            )
          )
        )
      );
    });

  const message = (request: Request, threadId: ThreadId): RouteEffect =>
    Effect.gen(function* () {
      const actor = yield* actorOf(gate, request, "any");

      if (Result.isFailure(actor)) {
        return actor.failure;
      }

      const body = yield* readBody(request, MessageRequest);

      if (Option.isNone(body)) {
        return refuse(
          400,
          "bad_request",
          "Send { text } with an optional requestId."
        );
      }

      const requestId =
        body.value.requestId ??
        RequestId.make(`msg-${hexOf(yield* random.randomBytes(12))}`);

      const submit =
        body.value.mode === "steer"
          ? Effect.asVoid(pi.steer(threadId, requestId, body.value.text))
          : Effect.asVoid(
              pi.submitTurn({
                threadId,
                requestId,
                kind: "follow_up",
                text: Option.some(body.value.text),
              })
            );

      return yield* guardThread(actor.success, threadId, () =>
        submit.pipe(
          Effect.retry({
            while: (error: PiHarnessError) => error._tag === "ThreadNotOpen",
            schedule: Schedule.spaced(OPENING_RETRY_SPACING),
            times: OPENING_RETRY_TIMES,
          }),
          Effect.map(() => json({ accepted: true, requestId }, 202)),
          Effect.catchTag("ThreadNotOpen", () =>
            Effect.succeed(
              refuse(409, "thread_not_open", "This thread has not started yet.")
            )
          ),
          Effect.catchCause((cause) =>
            Effect.logWarning("could not submit a message", cause).pipe(
              Effect.as(refuse(500, "submit_failed"))
            )
          )
        )
      );
    });

  const image = (
    request: Request,
    threadId: ThreadId,
    entryId: number,
    index: number
  ): RouteEffect =>
    Effect.gen(function* () {
      const actor = yield* Option.match(queryOf(request, "ticket"), {
        onNone: () => gate.authenticate(request),
        onSome: (ticket) => gate.redeemWsTicket(ticket),
      });

      if (Option.isNone(actor)) {
        return refuse(
          401,
          "unauthenticated",
          "Send a bearer token or a fresh ticket to read this image."
        );
      }

      return yield* guardThread(actor.value, threadId, () =>
        Effect.gen(function* () {
          const conversationId = yield* pi.conversationOf(threadId);
          const entries = yield* pi.activeEntries(conversationId);
          const found = Option.flatMap(
            imageAt(entries, entryId, index),
            (shown) =>
              Option.map(decodeBase64(shown.data), (bytes) => ({
                bytes,
                mimeType: shown.mimeType,
              }))
          );

          return Option.match(found, {
            onNone: notFound,
            onSome: ({ bytes, mimeType }) => {
              const reply = imageReplyOf(mimeType);

              return HttpServerResponse.uint8Array(bytes, {
                status: 200,
                contentType: reply.contentType,
                headers: reply.headers,
              });
            },
          });
        }).pipe(
          Effect.catchTag("ThreadNotOpen", () => Effect.succeed(notFound())),
          Effect.catchCause((cause) =>
            Effect.logWarning("could not read a transcript image", cause).pipe(
              Effect.as(refuse(500, "image_failed"))
            )
          )
        )
      );
    });

  const commands = (request: Request, threadId: ThreadId): RouteEffect =>
    Effect.gen(function* () {
      const actor = yield* actorOf(gate, request, "any");

      if (Result.isFailure(actor)) {
        return actor.failure;
      }

      return yield* guardThread(actor.success, threadId, () =>
        pi.listCommands(threadId).pipe(
          Effect.catchTag("ThreadNotOpen", () => Effect.succeed([])),
          Effect.map((listed) => json(encodeCommands({ commands: listed }))),
          Effect.catchCause((cause) =>
            Effect.logWarning("could not list a thread's commands", cause).pipe(
              Effect.as(refuse(500, "commands_failed"))
            )
          )
        )
      );
    });

  const imageRoute = (request: Request, path: string): RouteResult => {
    const match = IMAGE_ROUTE.exec(path);
    const groups = match?.groups;

    if (groups === undefined || request.method !== "GET") {
      return Option.none();
    }

    const threadId = Option.flatMap(
      Option.flatMap(Option.fromNullishOr(groups.threadId), decodePathSegment),
      decodeThreadId
    );
    const entryId = Option.flatMap(
      Option.fromNullishOr(groups.entryId),
      nonNegativeInt
    );
    const index = Option.flatMap(
      Option.fromNullishOr(groups.index),
      nonNegativeInt
    );

    if (
      Option.isNone(threadId) ||
      Option.isNone(entryId) ||
      Option.isNone(index)
    ) {
      return Option.some(Effect.succeed(notFound()));
    }

    return Option.some(
      image(request, threadId.value, entryId.value, index.value)
    );
  };

  const handle: Route = (request, path) => {
    const imaged = imageRoute(request, path);

    if (Option.isSome(imaged)) {
      return imaged;
    }

    const match = THREAD_ROUTE.exec(path);
    const raw = Option.fromNullishOr(match?.groups?.threadId);
    const decoded = Option.flatMap(raw, decodePathSegment);
    const action = match?.groups?.action;

    if (Option.isSome(raw) && Option.isNone(decoded) && action !== undefined) {
      return Option.some(
        Effect.succeed(
          refuse(
            400,
            "bad_request",
            "The thread id in the path is not valid percent-encoding."
          )
        )
      );
    }

    const threadId = Option.flatMap(decoded, decodeThreadId);

    if (Option.isNone(threadId) || action === undefined) {
      return Option.none();
    }

    if (action === "history" && request.method === "GET") {
      return Option.some(history(request, threadId.value));
    }

    if (action === "commands" && request.method === "GET") {
      return Option.some(commands(request, threadId.value));
    }

    if (action === "transcript" && request.method === "GET") {
      return Option.some(stream(request, threadId.value));
    }

    return action === "messages" && request.method === "POST"
      ? Option.some(message(request, threadId.value))
      : Option.none();
  };

  return handle;
});
