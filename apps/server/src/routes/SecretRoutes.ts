import { AnswerApproval, Approval } from "@cairn/domain/aggregates/Approval";
import { asSystem } from "@cairn/domain/AsSystem";
import type { Actor } from "@cairn/domain/Auth";
import { ApprovalId, ThreadId } from "@cairn/domain/Ids";
import {
  SECRET_VALUE_MAX_LENGTH,
  TrimmedNonEmptyString,
} from "@cairn/domain/Types";
import type { Decider } from "@cairn/domain/Types";
import { CredentialVault } from "@cairn/harness/vault/CredentialVault";
import {
  DateTime,
  Effect,
  Option,
  Redacted,
  Result,
  Schema,
  SchemaTransformation,
  Semaphore,
} from "effect";

import { AuthGate } from "../auth/AuthGate.ts";
import { DomainAccess } from "../model/DomainAccess.ts";
import { actorOf } from "./Guard.ts";
import { json, notFound, readBody, refuse } from "./Http.ts";
import type { Request, Response, Route, RouteEffect } from "./Http.ts";
import { guardThreadWith } from "./ThreadAccess.ts";
import { decodePathSegment } from "./TranscriptRoutes.ts";

export const SECRET_ROUTE =
  /^\/api\/threads\/(?<threadId>[^/]+)\/secrets\/(?<approvalId>[^/]+)$/u;

export const SECRET_ACTOR = "secret-request";

export const SecretBody = Schema.Struct({
  value: Schema.String.pipe(
    Schema.decodeTo(
      TrimmedNonEmptyString.check(Schema.isMaxLength(SECRET_VALUE_MAX_LENGTH)),
      SchemaTransformation.trim()
    )
  ),
});

const decodeThreadId = Schema.decodeOption(ThreadId);

const decodeApprovalId = Schema.decodeOption(ApprovalId);

interface Refusal {
  readonly why: string;
  readonly response: Response;
}

type Pending = Result.Result<void, Refusal>;

const deciderOf = (actor: Actor): Decider => ({
  _tag: "User",
  deviceId:
    actor._tag === "Device" ? Option.some(actor.deviceId) : Option.none(),
});

const refusal = (status: number, why: string, message: string): Refusal => ({
  why,
  response: refuse(status, why, message),
});

const alreadyAnswered = (): Refusal =>
  refusal(
    409,
    "already_answered",
    "This secret request is no longer waiting; nothing was stored."
  );

const unknownRequest = (): Refusal =>
  refusal(
    404,
    "not_found",
    "This thread has no secret request with that id; nothing was stored."
  );

const unreadableBody = (): Refusal =>
  refusal(
    400,
    "invalid_secret",
    `Send the secret as {"value": "..."}, at most ${String(SECRET_VALUE_MAX_LENGTH)} characters.`
  );

const refused = (
  threadId: ThreadId,
  approvalId: ApprovalId,
  found: Refusal
): Effect.Effect<Response> =>
  Effect.logInfo("secret refused").pipe(
    Effect.annotateLogs({
      event: "secret.refused",
      approvalId,
      threadId,
      why: found.why,
    }),
    Effect.as(found.response)
  );

export const makeSecretRoutes = Effect.gen(function* () {
  const gate = yield* AuthGate;
  const access = yield* DomainAccess;
  const vault = yield* CredentialVault;
  const lock = yield* Semaphore.make(1);

  const guardThread = guardThreadWith(access);

  const pendingFor = (threadId: ThreadId, approvalId: ApprovalId) =>
    access.run(
      Effect.gen(function* () {
        const approvals = yield* Approval;
        const state = yield* approvals.get(approvalId);

        if (
          state._tag !== "Requested" ||
          state.kind !== "secret_request" ||
          state.threadId !== threadId
        ) {
          return Result.fail(unknownRequest()) satisfies Pending;
        }

        return state.status === "pending"
          ? (Result.void satisfies Pending)
          : (Result.fail(alreadyAnswered()) satisfies Pending);
      })
    );

  const answerProvided = (actor: Actor, approvalId: ApprovalId) =>
    access.run(
      Effect.gen(function* () {
        const approvals = yield* Approval;

        yield* approvals
          .send(
            new AnswerApproval({
              approvalId,
              answer: { _tag: "secret_request", decision: "provided" },
              decider: Option.some(deciderOf(actor)),
            })
          )
          .pipe(asSystem(SECRET_ACTOR));
      })
    );

  const provide = (
    actor: Actor,
    threadId: ThreadId,
    approvalId: ApprovalId,
    value: Redacted.Redacted
  ): RouteEffect => {
    const withdrawn = (found: Refusal) =>
      Effect.andThen(
        vault.removeRequestedSecret(approvalId),
        refused(threadId, approvalId, found)
      );

    return lock.withPermits(1)(
      Effect.gen(function* () {
        const pending = yield* pendingFor(threadId, approvalId);

        if (Result.isFailure(pending)) {
          return yield* refused(threadId, approvalId, pending.failure);
        }

        yield* vault.putRequestedSecret(approvalId, {
          threadId,
          value,
          givenAt: yield* DateTime.now,
        });

        return yield* answerProvided(actor, approvalId).pipe(
          Effect.andThen(
            Effect.logInfo("secret given").pipe(
              Effect.annotateLogs({
                event: "secret.provided",
                approvalId,
                threadId,
              })
            )
          ),
          Effect.as(json({ provided: true })),
          Effect.catchTags({
            AlreadySettled: () => withdrawn(alreadyAnswered()),
            ApprovalNotFound: () => withdrawn(unknownRequest()),
            InvalidDecision: (rejection) =>
              withdrawn(
                refusal(
                  409,
                  rejection.reason,
                  "The brain refused this answer; nothing was stored."
                )
              ),
            Forbidden: () =>
              withdrawn(
                refusal(403, "forbidden", "This thread was not sent here.")
              ),
          })
        );
      }).pipe(
        Effect.catchTags({
          VaultError: (error) =>
            Effect.logWarning("could not store a requested secret").pipe(
              Effect.annotateLogs({
                approvalId,
                threadId,
                operation: error.operation,
                reason: error.reason,
              }),
              Effect.as(
                refuse(
                  500,
                  "secret_store_failed",
                  "The brain could not store the secret; nothing was answered. Try again."
                )
              )
            ),
        })
      )
    );
  };

  const post = (
    request: Request,
    threadId: ThreadId,
    approvalId: ApprovalId
  ): RouteEffect =>
    Effect.gen(function* () {
      const actor = yield* actorOf(gate, request, "device");

      if (Result.isFailure(actor)) {
        return actor.failure;
      }

      return yield* guardThread(actor.success, threadId, () =>
        Effect.gen(function* () {
          const body = yield* readBody(request, SecretBody);

          if (Option.isNone(body)) {
            return yield* refused(threadId, approvalId, unreadableBody());
          }

          return yield* provide(
            actor.success,
            threadId,
            approvalId,
            Redacted.make(body.value.value)
          );
        })
      );
    });

  const handle: Route = (request, path) => {
    const groups = SECRET_ROUTE.exec(path)?.groups;

    if (groups === undefined || request.method !== "POST") {
      return Option.none();
    }

    const threadId = Option.flatMap(
      Option.flatMap(Option.fromNullishOr(groups.threadId), decodePathSegment),
      decodeThreadId
    );
    const approvalId = Option.flatMap(
      Option.flatMap(
        Option.fromNullishOr(groups.approvalId),
        decodePathSegment
      ),
      decodeApprovalId
    );

    if (Option.isNone(threadId) || Option.isNone(approvalId)) {
      return Option.some(Effect.succeed(notFound()));
    }

    return Option.some(post(request, threadId.value, approvalId.value));
  };

  return handle;
});
