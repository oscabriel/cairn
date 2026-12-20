import {
  Attachment,
  ClaimAttachment,
  isUnclaimedExpired,
} from "@cairn/domain/aggregates/Attachment";
import type { AttachmentState } from "@cairn/domain/aggregates/Attachment";
import { Hand } from "@cairn/domain/aggregates/Hand";
import { Project } from "@cairn/domain/aggregates/Project";
import { canRetryLaunch, Thread } from "@cairn/domain/aggregates/Thread";
import type { ThreadState } from "@cairn/domain/aggregates/Thread";
import { MAX_ATTACHMENTS_PER_MESSAGE } from "@cairn/domain/AttachmentLimits";
import { machineText } from "@cairn/domain/HandStatus";
import { AttachmentId, ThreadId } from "@cairn/domain/Ids";
import { RequestId } from "@cairn/domain/Ports";
import { StartSubagent } from "@cairn/domain/sagas/StartSubagent";
import { MESSAGE_TEXT_MAX_LENGTH } from "@cairn/domain/Types";
import type { HandFolder, PreparedAttachment } from "@cairn/domain/Types";
import {
  compactRequestOf,
  SlashCommandList,
} from "@cairn/harness/context/SlashCommands";
import { PiHarness } from "@cairn/harness/pi/PiHarness";
import type {
  PiHarnessError,
  SubmittedTurn,
} from "@cairn/harness/pi/PiHarness";
import {
  imageAt,
  TranscriptWindow,
} from "@cairn/harness/transcript/TranscriptProjection";
import {
  FIND_MATCH_LIMIT,
  searchTranscript,
  ThreadFindResult,
} from "@cairn/harness/transcript/TranscriptSearch";
import { TranscriptSource } from "@cairn/harness/transcript/TranscriptSource";
import {
  TranscriptEvent,
  TranscriptStream,
} from "@cairn/harness/transcript/TranscriptStream";
import type { ResumePoint } from "@cairn/harness/transcript/TranscriptStream";
import {
  Context,
  DateTime,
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
import { Hands } from "../hand/Hands.ts";
import { DomainAccess } from "../model/DomainAccess.ts";
import { makeBackgroundRoutes } from "./BackgroundRoutes.ts";
import { actorOf, requestOriginAllowed } from "./Guard.ts";
import {
  forbidden,
  isDeviceActor,
  isUpgrade,
  json,
  notFound,
  queryOf,
  readBody,
  refuse,
} from "./Http.ts";
import type {
  Request,
  Response,
  Route,
  RouteEffect,
  RouteResult,
} from "./Http.ts";
import { makeQueueRoutes } from "./QueueRoutes.ts";
import { guardThreadWith } from "./ThreadAccess.ts";
import { makeThreadToolsRoutes } from "./ThreadToolsRoutes.ts";

export const HISTORY_DEFAULT_LIMIT = 50;

export const HISTORY_MAX_LIMIT = 200;

export const THREAD_ROUTE =
  /^\/api\/threads\/(?<threadId>[^/]+)\/(?<action>history|find|transcript|messages|commands)$/u;

export const OPENING_RETRY_SPACING = Duration.millis(100);

export const OPENING_RETRY_TIMES = 100;

export const MODEL_CHANGE_RETRY_TIMES = 10;

export const HeartbeatInterval = Context.Reference<Duration.Duration>(
  "cairn/server/routes/TranscriptRoutes/HeartbeatInterval",
  { defaultValue: () => Duration.seconds(15) }
);

const HEARTBEAT: TranscriptEvent = { _tag: "Heartbeat" };

export const IMAGE_ROUTE =
  /^\/api\/threads\/(?<threadId>[^/]+)\/entries\/(?<entryId>\d+)\/images\/(?<index>\d+)$/u;

export const TurnMode = Schema.Literals(["follow_up", "steer"]);

export type TurnMode = typeof TurnMode.Type;

export const MessageRequest = Schema.Struct({
  text: Schema.String.pipe(Schema.withDecodingDefaultKey(Effect.succeed(""))),
  attachments: Schema.optionalKey(
    Schema.Array(AttachmentId).check(
      Schema.isMaxLength(MAX_ATTACHMENTS_PER_MESSAGE)
    )
  ),
  requestId: Schema.optionalKey(RequestId),
  mode: Schema.optionalKey(TurnMode),
  continue: Schema.optionalKey(Schema.Literal(true)),
});

export type MessageRequest = typeof MessageRequest.Type;

const characterCount = (count: number): string => count.toLocaleString("en-US");

export const messageTooLong = (length: number): Response =>
  refuse(
    400,
    "message_too_long",
    `This message has ${characterCount(length)} characters, over the ${characterCount(MESSAGE_TEXT_MAX_LENGTH)} a message may hold, so nothing was sent. Shorten it, or attach the long text as a file.`
  );

export const UnavailableAttachment = Schema.Struct({
  attachmentId: AttachmentId,
  reason: Schema.Literals(["missing", "claimed_elsewhere"]),
});

export type UnavailableAttachment = typeof UnavailableAttachment.Type;

const claimableBy =
  (holders: ReadonlySet<ThreadId>, now: DateTime.Utc) =>
  (
    attachmentId: AttachmentId,
    state: AttachmentState
  ): Option.Option<UnavailableAttachment> => {
    if (state._tag === "Claimed") {
      return holders.has(state.threadId)
        ? Option.none()
        : Option.some({ attachmentId, reason: "claimed_elsewhere" });
    }

    return state._tag === "Pending" && !isUnclaimedExpired(state, now)
      ? Option.none()
      : Option.some({ attachmentId, reason: "missing" });
  };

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

const encodeUnavailable = Schema.encodeSync(UnavailableAttachment);

const decodeThreadId = Schema.decodeUnknownOption(ThreadId);

const encodeWindow = Schema.encodeEffect(TranscriptWindow);

const encodeCommands = Schema.encodeSync(SlashCommandList);

const encodeFound = Schema.encodeSync(ThreadFindResult);

const encodeEvent = Schema.encodeEffect(Schema.fromJsonString(TranscriptEvent));

const nonNegativeInt = (text: string): Option.Option<number> => {
  const value = Number(text);

  return Number.isInteger(value) && value >= 0
    ? Option.some(value)
    : Option.none();
};

export const resumePointOf = (request: Request): Option.Option<ResumePoint> =>
  Option.all({
    afterEntryId: Option.flatMap(
      queryOf(request, "afterEntryId"),
      nonNegativeInt
    ),
    afterOffset: Option.flatMap(
      queryOf(request, "afterOffset"),
      nonNegativeInt
    ),
  });

export const decodePathSegment = (raw: string): Option.Option<string> =>
  Option.liftThrowable(() => decodeURIComponent(raw))();

type Claimed = Result.Result<ReadonlyArray<PreparedAttachment>, Response>;

const claimedOk = (attachments: ReadonlyArray<PreparedAttachment>): Claimed =>
  Result.succeed(attachments);

const claimedRefused = (response: Response): Claimed => Result.fail(response);

const answeredSubmit = (
  submit: Effect.Effect<Response, PiHarnessError>
): RouteEffect =>
  submit.pipe(
    Effect.retry({
      while: (error: PiHarnessError) => error._tag === "NoModelConfigured",
      schedule: Schedule.spaced(OPENING_RETRY_SPACING),
      times: MODEL_CHANGE_RETRY_TIMES,
    }),
    Effect.retry({
      while: (error: PiHarnessError) => error._tag === "ThreadNotOpen",
      schedule: Schedule.spaced(OPENING_RETRY_SPACING),
      times: OPENING_RETRY_TIMES,
    }),
    Effect.catchTags({
      ThreadNotOpen: () =>
        Effect.succeed(
          refuse(409, "thread_not_open", "This thread has not started yet.")
        ),
      NoModelConfigured: () =>
        Effect.succeed(
          refuse(
            409,
            "no_model_configured",
            "This thread has no model to run on, so nothing was sent. Choose a model for it, then send again."
          )
        ),
    }),
    Effect.catchCause((cause) =>
      Effect.logWarning("could not submit a message", cause).pipe(
        Effect.as(refuse(500, "submit_failed"))
      )
    )
  );

const acceptedTurn = (requestId: RequestId): Response =>
  json({ accepted: true, requestId }, 202);

const submitted = (
  submit: Effect.Effect<void, PiHarnessError>,
  requestId: RequestId
): RouteEffect => answeredSubmit(Effect.as(submit, acceptedTurn(requestId)));

export const launchRefusalOf = (state: ThreadState): Option.Option<Response> =>
  state._tag === "Thread" && !state.launched && state.run.activity === "failed"
    ? Option.some(
        refuse(
          409,
          "launch_failed",
          canRetryLaunch(state)
            ? "This thread could not start, so nothing was sent. Try its launch again, then send."
            : "This thread could not start, so nothing was sent. Launch a new thread instead."
        )
      )
    : Option.none();

export const continueRefusalOf = (
  state: ThreadState,
  holdsQueue: boolean
): Option.Option<Response> => {
  if (state._tag !== "Thread") {
    return Option.some(notFound());
  }

  if (state.archived) {
    return Option.some(
      refuse(
        409,
        "thread_archived",
        "This thread is archived, so it is read only and cannot continue. Unarchive it, then continue."
      )
    );
  }

  if (state.run.activity === "working" || state.run.activity === "preparing") {
    return Option.some(
      refuse(
        409,
        "thread_busy",
        "This thread is working, so there is nothing to continue. Wait for its run to end, then continue."
      )
    );
  }

  return state.run.activity === "failed" || holdsQueue
    ? Option.none()
    : Option.some(
        refuse(
          409,
          "nothing_to_continue",
          "This thread's last run did not fail and it holds no queue, so there is nothing to continue. Send a message instead."
        )
      );
};

const continued = (
  submit: Effect.Effect<SubmittedTurn, PiHarnessError>,
  requestId: RequestId
): RouteEffect =>
  answeredSubmit(
    Effect.map(submit, ({ submissionId }) =>
      Option.isSome(submissionId)
        ? acceptedTurn(requestId)
        : refuse(
            409,
            "thread_busy",
            "This thread is working, so there is nothing to continue. Wait for its run to end, then continue."
          )
    )
  );

type ThreadOnHand = Extract<ThreadState, { readonly _tag: "Thread" }> & {
  readonly workspace: HandFolder;
};

const onHand = (state: ThreadState): state is ThreadOnHand =>
  state._tag === "Thread" && state.workspace._tag === "HandFolder";

export const makeTranscriptRoutes = Effect.gen(function* () {
  const gate = yield* AuthGate;
  const access = yield* DomainAccess;
  const pi = yield* PiHarness;
  const transcripts = yield* TranscriptStream;
  const source = yield* TranscriptSource;
  const random = yield* SecureRandom.SecureRandom;
  const heartbeatEvery = yield* HeartbeatInterval;
  const queueRoutes = yield* makeQueueRoutes;
  const backgroundRoutes = yield* makeBackgroundRoutes;
  const toolsRoutes = yield* makeThreadToolsRoutes;

  const guardThread = guardThreadWith(access);
  const hands = yield* Hands;

  const readThread = (threadId: ThreadId) =>
    access.run(
      Effect.gen(function* () {
        const threads = yield* Thread;

        return yield* threads.get(threadId);
      })
    );

  const isAheadOfBrief = Effect.fn("TranscriptRoutes.isAheadOfBrief")(
    function* (threadId: ThreadId) {
      const { runs } = yield* hands.threadOf(threadId);

      if (runs.length > 0) {
        return false;
      }

      const launch = yield* access.run(
        Effect.gen(function* () {
          const starts = yield* StartSubagent;

          return yield* starts.get(threadId).status;
        })
      );

      return launch._tag === "NotStarted" || launch._tag === "Running";
    }
  );

  const holdsQueue = (threadId: ThreadId) =>
    pi.listQueued(threadId).pipe(
      Effect.map((rows) => rows.length > 0),
      Effect.catchTag("ThreadNotOpen", () => Effect.succeed(false))
    );

  const admittedContinue = (threadId: ThreadId, requestId: RequestId) =>
    pi
      .admittedContinue(threadId, requestId)
      .pipe(Effect.catchTag("ThreadNotOpen", () => Effect.succeed(false)));

  const launchFailure = Effect.fn("TranscriptRoutes.launchFailure")(function* (
    threadId: ThreadId
  ) {
    for (;;) {
      yield* Effect.sleep(OPENING_RETRY_SPACING);

      const refusal = launchRefusalOf(yield* readThread(threadId));

      if (Option.isSome(refusal)) {
        return refusal.value;
      }
    }
  });

  const unlessLaunchFails = (
    threadId: ThreadId,
    answer: RouteEffect
  ): RouteEffect => Effect.race(answer, launchFailure(threadId));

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
      const through = Option.flatMap(
        queryOf(request, "through"),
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
                through,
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

  const find = (request: Request, threadId: ThreadId): RouteEffect =>
    Effect.gen(function* () {
      const actor = yield* actorOf(gate, request, "any");

      if (Result.isFailure(actor)) {
        return actor.failure;
      }

      const query = Option.getOrElse(queryOf(request, "q"), () => "");
      const limit = Math.min(
        FIND_MATCH_LIMIT,
        Math.max(
          1,
          Option.getOrElse(
            Option.flatMap(queryOf(request, "limit"), nonNegativeInt),
            () => FIND_MATCH_LIMIT
          )
        )
      );

      return yield* guardThread(actor.success, threadId, () =>
        Effect.gen(function* () {
          const conversationId = yield* pi.conversationOf(threadId);
          const entries = yield* source.activeEntries(conversationId);

          return json(encodeFound(searchTranscript(entries, query, limit)));
        }).pipe(
          Effect.catchTag("ThreadNotOpen", () =>
            Effect.succeed(json({ total: 0, matches: [], truncated: false }))
          ),
          Effect.catchCause((cause) =>
            Effect.logWarning("could not search a transcript", cause).pipe(
              Effect.as(refuse(500, "find_failed"))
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
              const beats = Stream.tick(heartbeatEvery).pipe(
                Stream.drop(1),
                Stream.as(HEARTBEAT)
              );
              const pump = Stream.merge(
                transcripts.resume(conversationId, resumePointOf(request)),
                beats,
                { haltStrategy: "left" }
              ).pipe(
                Stream.mapEffect((event) => encodeEvent(event)),
                Stream.runForEach((text) => writer.write(text)),
                Effect.andThen(
                  writer.write(new Socket.CloseEvent(1000, "done"))
                )
              );
              const answer = Effect.flatMap(encodeEvent(HEARTBEAT), (text) =>
                writer.write(text)
              );
              const drain = Effect.forever(Effect.andThen(reader.pull, answer));
              const revoked = gate
                .awaitRevoked(actor.value)
                .pipe(
                  Effect.andThen(
                    writer.write(new Socket.CloseEvent(4401, "revoked"))
                  )
                );

              yield* Effect.raceAllFirst([pump, drain, revoked]);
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

  const holdersFor = Effect.fnUntraced(function* (
    threadId: ThreadId,
    claimers: ReadonlyArray<ThreadId>
  ) {
    const threads = yield* Thread;
    const projects = yield* Project;
    const sender = yield* threads.get(threadId);
    const holders = new Set([threadId]);

    if (sender._tag !== "Thread") {
      return holders;
    }

    const project = yield* projects.get(sender.projectId);

    if (
      project._tag !== "Active" ||
      !Option.contains(project.projectThreadId, threadId)
    ) {
      return holders;
    }

    for (const claimer of new Set(claimers)) {
      const earlier = yield* threads.get(claimer);

      if (
        earlier._tag === "Thread" &&
        earlier.projectId === sender.projectId &&
        Option.isNone(earlier.lineage)
      ) {
        holders.add(claimer);
      }
    }

    return holders;
  });

  const claimAll = Effect.fnUntraced(function* (
    threadId: ThreadId,
    requestId: RequestId,
    attachmentIds: ReadonlyArray<AttachmentId>
  ) {
    if (attachmentIds.length === 0) {
      return claimedOk([]);
    }

    return yield* access.run(
      Effect.gen(function* () {
        const attachments = yield* Attachment;
        const states = yield* Effect.forEach(attachmentIds, (attachmentId) =>
          attachments.get(attachmentId)
        );
        const check = claimableBy(
          yield* holdersFor(
            threadId,
            states.flatMap((state) =>
              state._tag === "Claimed" ? [state.threadId] : []
            )
          ),
          yield* DateTime.now
        );
        const unavailable = attachmentIds.flatMap((attachmentId, index) =>
          Option.toArray(
            Option.flatMap(Option.fromUndefinedOr(states[index]), (state) =>
              check(attachmentId, state)
            )
          )
        );

        if (unavailable.length > 0) {
          return claimedRefused(
            json(
              {
                code: "attachment_unavailable",
                message:
                  "Some attachments are gone or belong to another thread. Remove them and attach the files again.",
                attachments: unavailable.map((entry) =>
                  encodeUnavailable(entry)
                ),
              },
              409
            )
          );
        }

        const claimed: Array<PreparedAttachment> = [];

        for (const [index, attachmentId] of attachmentIds.entries()) {
          if (states[index]?._tag !== "Claimed") {
            yield* attachments.send(
              new ClaimAttachment({ attachmentId, threadId, requestId })
            );
          }

          const state = yield* attachments.get(attachmentId);

          if (state._tag === "Claimed") {
            claimed.push({ ref: state.ref, preparation: state.preparation });
          }
        }

        return claimedOk(claimed);
      })
    );
  });

  const machineOf = ({ workspace: { hand } }: ThreadOnHand) =>
    access.run(
      Effect.gen(function* () {
        const machines = yield* Hand;
        const machine = yield* machines.get(hand);

        return machineText(
          hand,
          machine._tag === "Absent" ? Option.none() : Option.some(machine.title)
        );
      })
    );

  const messageToHand = (
    threadId: ThreadId,
    state: ThreadOnHand,
    body: MessageRequest,
    requestId: RequestId,
    machine: string
  ): RouteEffect => {
    if (state.archived) {
      return Effect.succeed(
        refuse(
          409,
          "thread_archived",
          "This thread is archived, so it takes no message. Unarchive it, then send."
        )
      );
    }

    if (body.continue === true) {
      return Effect.succeed(
        refuse(
          409,
          "on_a_hand",
          `This thread's agent runs on ${machine}, and Cairn does not start its last turn again by itself. Send a message that says what to do next.`
        )
      );
    }

    if ((body.attachments ?? []).length > 0) {
      return Effect.succeed(
        refuse(
          409,
          "on_a_hand",
          `This thread's agent runs on ${machine}, which takes no attachments. Put the files there and name them in the message.`
        )
      );
    }

    if (Option.isSome(compactRequestOf(body.text))) {
      return Effect.succeed(
        refuse(
          409,
          "on_a_hand",
          `This thread's agent runs on ${machine} and keeps its own conversation there, so Cairn cannot compact it.`
        )
      );
    }

    return isAheadOfBrief(threadId).pipe(
      Effect.flatMap((ahead) =>
        ahead
          ? Effect.succeed(
              refuse(
                409,
                "thread_not_open",
                "This thread has not started on its brief yet. Send again once it has."
              )
            )
          : hands
              .send({ threadId, requestId, text: body.text, from: "user" })
              .pipe(
                Effect.map((admission) => {
                  switch (admission.outcome) {
                    case "admitted":
                    case "known": {
                      return acceptedTurn(requestId);
                    }
                    case "busy": {
                      return refuse(
                        409,
                        "thread_busy",
                        `This thread's agent on ${machine} takes a message only between runs. Wait for its run to end, or stop it first.`
                      );
                    }
                    case "read_only": {
                      return refuse(
                        409,
                        "read_only",
                        `This thread is read only, which is not supported on ${machine} yet. Choose a wider mode to send it a message.`
                      );
                    }
                    case "removed": {
                      return refuse(
                        409,
                        "hand_removed",
                        `This thread's agent runs on ${machine}, which was removed from this brain, so nothing was sent. Register that machine again under the same name, then send.`
                      );
                    }
                    default: {
                      return admission satisfies never;
                    }
                  }
                })
              )
      ),
      Effect.catchTag("ThreadNotOpen", () =>
        Effect.succeed(
          refuse(409, "thread_not_open", "This thread has not started yet.")
        )
      ),
      Effect.catchCause((cause) =>
        Effect.logWarning("could not send a message to a hand", cause).pipe(
          Effect.as(refuse(500, "submit_failed"))
        )
      )
    );
  };

  const message = (request: Request, threadId: ThreadId): RouteEffect =>
    Effect.gen(function* () {
      const actor = yield* actorOf(gate, request, "any");

      if (Result.isFailure(actor)) {
        return actor.failure;
      }

      const body = yield* readBody(request, MessageRequest);
      const attachmentIds = Option.match(body, {
        onNone: () => [],
        onSome: (found) => found.attachments ?? [],
      });

      if (
        Option.isSome(body) &&
        body.value.text.length > MESSAGE_TEXT_MAX_LENGTH
      ) {
        return messageTooLong(body.value.text.length);
      }

      if (Option.isSome(body) && body.value.continue === true) {
        if (
          body.value.text.length > 0 ||
          attachmentIds.length > 0 ||
          body.value.mode === "steer"
        ) {
          return refuse(
            400,
            "bad_request",
            "Send { continue: true } with empty text, no attachments and no steer mode, with an optional requestId."
          );
        }

        const requestId =
          body.value.requestId ??
          RequestId.make(`msg-${hexOf(yield* random.randomBytes(12))}`);

        return yield* guardThread(actor.success, threadId, () =>
          Effect.gen(function* () {
            if (
              body.value.requestId !== undefined &&
              (yield* admittedContinue(threadId, requestId))
            ) {
              return acceptedTurn(requestId);
            }

            const state = yield* readThread(threadId);

            if (onHand(state)) {
              return yield* messageToHand(
                threadId,
                state,
                body.value,
                requestId,
                yield* machineOf(state)
              );
            }

            const held = yield* holdsQueue(threadId);
            const refusal = Option.orElse(launchRefusalOf(state), () =>
              continueRefusalOf(state, held)
            );

            if (Option.isSome(refusal)) {
              return refusal.value;
            }

            return yield* unlessLaunchFails(
              threadId,
              continued(
                pi.submitTurn({
                  threadId,
                  requestId,
                  kind: "follow_up",
                  inputKind: "user",
                  text: Option.none(),
                  attachments: [],
                }),
                requestId
              )
            );
          }).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning(
                "could not read a thread to continue",
                cause
              ).pipe(Effect.as(refuse(500, "submit_failed")))
            )
          )
        );
      }

      if (
        Option.isNone(body) ||
        (body.value.text.length === 0 && attachmentIds.length === 0)
      ) {
        return refuse(
          400,
          "bad_request",
          "Send { text } or { attachments }, with an optional requestId and mode, or { continue: true } to continue the thread's last turn."
        );
      }

      if (new Set(attachmentIds).size !== attachmentIds.length) {
        return refuse(
          400,
          "bad_request",
          "Name each attachment once in a message."
        );
      }

      if (attachmentIds.length > 0 && !isDeviceActor(actor.success)) {
        return forbidden("A peer brain may not send attachments.");
      }

      const { text, mode } = body.value;
      const requestId =
        body.value.requestId ??
        RequestId.make(`msg-${hexOf(yield* random.randomBytes(12))}`);

      const compaction =
        attachmentIds.length === 0 ? compactRequestOf(text) : Option.none();

      const submit = (attachments: ReadonlyArray<PreparedAttachment>) => {
        if (Option.isSome(compaction)) {
          return Effect.asVoid(
            pi.requestCompaction(threadId, compaction.value, requestId)
          );
        }

        return mode === "steer"
          ? Effect.asVoid(pi.steer({ threadId, requestId, text, attachments }))
          : Effect.asVoid(
              pi.submitTurn({
                threadId,
                requestId,
                kind: "follow_up",
                inputKind: "user",
                text: text.length === 0 ? Option.none() : Option.some(text),
                attachments,
              })
            );
      };

      return yield* guardThread(actor.success, threadId, () =>
        Effect.gen(function* () {
          const state = yield* readThread(threadId);
          const refusal = launchRefusalOf(state);

          if (Option.isSome(refusal)) {
            return refusal.value;
          }

          if (onHand(state)) {
            return yield* messageToHand(
              threadId,
              state,
              body.value,
              requestId,
              yield* machineOf(state)
            );
          }

          const claimed = yield* claimAll(threadId, requestId, attachmentIds);

          return Result.isFailure(claimed)
            ? claimed.failure
            : yield* unlessLaunchFails(
                threadId,
                submitted(submit(claimed.success), requestId)
              );
        }).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("could not claim attachments", cause).pipe(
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

  const reads: ReadonlyMap<
    string,
    (request: Request, threadId: ThreadId) => RouteEffect
  > = new Map([
    ["history", history],
    ["find", find],
    ["commands", commands],
    ["transcript", stream],
  ]);

  const handle: Route = (request, path) => {
    const imaged = Option.orElse(
      Option.orElse(
        Option.orElse(imageRoute(request, path), () =>
          queueRoutes(request, path)
        ),
        () => backgroundRoutes(request, path)
      ),
      () => toolsRoutes(request, path)
    );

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

    const read = request.method === "GET" ? reads.get(action) : undefined;

    if (read !== undefined) {
      return Option.some(read(request, threadId.value));
    }

    return action === "messages" && request.method === "POST"
      ? Option.some(message(request, threadId.value))
      : Option.none();
  };

  return handle;
});
