import { ApprovalId } from "@cairn/domain/Ids";
import type { ThreadId } from "@cairn/domain/Ids";
import { DisplayText, SecretLabel } from "@cairn/domain/Types";
import type { ThreadRole } from "@cairn/domain/Types";
import type { Context as ChordContext } from "@earendil-works/chord/context";
import type {
  Extension,
  ToolExecutionApi,
  ToolExecutionResult,
  ToolPark,
  ToolRegistration,
} from "@earendil-works/pi-durable";
import { defineExtension } from "@earendil-works/pi-durable";
import {
  Cause,
  Context,
  Effect,
  Exit,
  Layer,
  Option,
  Result,
  Schema,
  SchemaTransformation,
} from "effect";

import { durableRunner } from "../pi/Durable.ts";
import type { DurableRunner } from "../pi/Durable.ts";
import { readThreadBinding } from "../pi/ThreadDoc.ts";
import {
  ApprovalAnswered,
  ApprovalAnsweredSignal,
  approvalIdOf,
  ApprovalRequester,
} from "./ApprovalGate.ts";
import { errorResult } from "./CodingTools.ts";
import {
  toJsonValue,
  toolArgumentsDecoder,
  toolParameters,
} from "./SchemaParams.ts";
import { SecretFilePath, SecretFiles } from "./SecretFiles.ts";

export const SECRET_TOOLS_EXTENSION = "cairn.secret-tools";

export const REQUEST_SECRET_TOOL = "request_secret";

export const SECRET_REQUESTED_MEMO = "cairn.secret.requested";

export const SECRET_DELIVERED_MEMO = "cairn.secret.delivered";

export const SecretOutcome = Schema.Literals([
  "provided",
  "declined",
  "expired",
  "cancelled",
  "missing",
]);

export type SecretOutcome = typeof SecretOutcome.Type;

export const SecretRequestDetails = Schema.Struct({
  approvalId: ApprovalId,
  outcome: SecretOutcome,
});

export type SecretRequestDetails = typeof SecretRequestDetails.Type;

const trimmed = <A>(schema: Schema.Codec<A, string>, description: string) =>
  Schema.String.annotate({ description }).pipe(
    Schema.decodeTo(schema, SchemaTransformation.trim())
  );

export const RequestSecretArgs = Schema.Struct({
  label: trimmed(
    SecretLabel,
    "What you need, as the card's title, such as 'GitHub token' or 'Stripe test key'."
  ),
  reason: trimmed(
    DisplayText.check(Schema.isMinLength(1)),
    "Why you need it and what you will do with it, so the user can decide."
  ),
});

export type RequestSecretArgs = typeof RequestSecretArgs.Type;

export const REQUEST_SECRET_DESCRIPTION =
  "Ask the user for a secret, such as an API key, a token or a password, through a private card only they can answer. Never ask for a secret in your reply or in a question. The value never enters this conversation: when the user gives it, this tool returns the path of a file only the brain's user can read, holding the value and nothing else. Use it from shell commands by reading the file, as in $(cat <path>), and never print, echo, copy, log or commit the value. Cairn deletes the file when this run ends, or after 24 hours. Your run waits until the user answers.";

export const SECRET_PROVIDED_TEXT = (label: string, path: string) =>
  `The user gave the ${label}. It is in ${path}, which holds only the value. Read it where a command needs it, as in $(cat ${path}), and never print, echo, copy, log or commit it. The file is deleted when this run ends.`;

export const SECRET_DECLINED_TEXT =
  "The user declined to give the secret. Do not ask for it in your reply or any other way; say what it blocks and go on without it.";

export const SECRET_EXPIRED_TEXT =
  "No answer came for the secret before the request expired. Do not ask for it in your reply; call request_secret again only if it is still needed.";

export const SECRET_CANCELLED_TEXT =
  "The secret request was cancelled before the user answered it. Call request_secret again only if it is still needed.";

export const SECRET_MISSING_TEXT =
  "The user gave the secret, but the brain no longer holds it: it was already used or it expired. Call request_secret again if it is still needed.";

export const SECRET_UNBOUND_TEXT = `${REQUEST_SECRET_TOOL} works only in a Cairn thread, and this conversation is not bound to one, so nothing was asked.`;

export const SECRET_JUDGE_TEXT = `${REQUEST_SECRET_TOOL} is not available to a judge, so nothing was asked.`;

export const secretUnavailableText = (retryable: boolean): string =>
  retryable
    ? "Cairn could not put the secret request to the user just now. Try once more; never ask for the secret in your reply."
    : "Cairn could not put the secret request to the user, so nothing was asked. Never ask for the secret in your reply; say what it blocks.";

export const secretDeliveryText = (retryable: boolean): string =>
  retryable
    ? "The user gave the secret, but Cairn could not write it to a file just now. Call request_secret again later."
    : "The user gave the secret, but Cairn could not write it to a file. Say what it blocks and go on without it.";

const REFUSED_ROLES: ReadonlySet<ThreadRole> = new Set(["judge"]);

const STOPPED_TEXT = "The tool call was stopped before it finished.";

const encodeDetails = toJsonValue(SecretRequestDetails);

const decodeAnswered = Schema.decodeUnknownOption(ApprovalAnswered);

const decodePath = Schema.decodeUnknownOption(SecretFilePath);

const decodeArgs = toolArgumentsDecoder(REQUEST_SECRET_TOOL, RequestSecretArgs);

const said = (
  text: string,
  approvalId: ApprovalId,
  outcome: SecretOutcome
): ToolExecutionResult => ({
  output: [{ type: "text", text }],
  details: encodeDetails({ approvalId, outcome }),
});

const attempt = async <A>(
  runner: DurableRunner,
  effect: Effect.Effect<Result.Result<A, string>>,
  context: ChordContext
): Promise<Result.Result<A, string>> =>
  Exit.match(await runner.exit(effect, context), {
    onSuccess: (result) => result,
    onFailure: (cause) =>
      Result.fail(
        Cause.hasInterruptsOnly(cause) ? STOPPED_TEXT : Cause.pretty(cause)
      ),
  });

type Answer = "provided" | "declined" | "expired" | "cancelled";

const answerOf = async (
  api: ToolExecutionApi,
  approvalId: ApprovalId,
  context: ChordContext
): Promise<Option.Option<Answer>> => {
  const signal = await api.readSignal(
    ApprovalAnsweredSignal,
    approvalId,
    context
  );

  if (signal === undefined) {
    return Option.none();
  }

  if (signal.kind === "expired") {
    return Option.some("expired");
  }

  return Option.some(
    Option.match(decodeAnswered(signal.value), {
      onNone: (): Answer => "cancelled",
      onSome: ({ decision }): Answer => {
        if (decision === "answer") {
          return "provided";
        }

        if (decision === "decline") {
          return "declined";
        }

        return decision === "expired" ? "expired" : "cancelled";
      },
    })
  );
};

const parkOn = (approvalId: ApprovalId): ToolPark => ({
  kind: "sleep",
  signals: [ApprovalAnsweredSignal.key(approvalId)],
});

const deliveredText = async (
  files: SecretFiles["Service"],
  runner: DurableRunner,
  api: ToolExecutionApi,
  approvalId: ApprovalId,
  threadId: ThreadId,
  label: string,
  context: ChordContext
): Promise<ToolExecutionResult> => {
  const known = decodePath(
    await api.memo<string>(SECRET_DELIVERED_MEMO, context)
  );

  if (Option.isSome(known)) {
    return said(
      SECRET_PROVIDED_TEXT(label, known.value),
      approvalId,
      "provided"
    );
  }

  const delivered = await attempt(
    runner,
    files.deliver(approvalId, threadId).pipe(
      Effect.map((path) => Result.succeed(path)),
      Effect.catchTags({
        SecretDeliveryFailed: (error) =>
          Effect.succeed(Result.fail(secretDeliveryText(error.retryable))),
      })
    ),
    context
  );

  if (Result.isFailure(delivered)) {
    return errorResult(delivered.failure);
  }

  if (Option.isNone(delivered.success)) {
    return said(SECRET_MISSING_TEXT, approvalId, "missing");
  }

  await api.memo(SECRET_DELIVERED_MEMO, delivered.success.value, context);

  return said(
    SECRET_PROVIDED_TEXT(label, delivered.success.value),
    approvalId,
    "provided"
  );
};

const SETTLED_TEXT: Readonly<Record<Exclude<Answer, "provided">, string>> = {
  declined: SECRET_DECLINED_TEXT,
  expired: SECRET_EXPIRED_TEXT,
  cancelled: SECRET_CANCELLED_TEXT,
};

export class SecretTools extends Context.Service<
  SecretTools,
  { readonly extension: Extension }
>()("cairn/harness/tools/SecretTools") {
  static readonly layerNoDeps = Layer.effect(
    SecretTools,
    Effect.gen(function* () {
      const requester = yield* ApprovalRequester;
      const files = yield* SecretFiles;
      const runner = yield* durableRunner;

      const requestSecret: ToolRegistration = {
        name: REQUEST_SECRET_TOOL,
        description: REQUEST_SECRET_DESCRIPTION,
        parameters: toolParameters(RequestSecretArgs),
        replay: "safe",
        execute: async (args: unknown, api, context) => {
          const binding = await readThreadBinding(
            api,
            api.conversationId,
            context
          );

          if (Option.isNone(binding.threadId)) {
            return errorResult(SECRET_UNBOUND_TEXT);
          }

          if (Option.exists(binding.role, (role) => REFUSED_ROLES.has(role))) {
            return errorResult(SECRET_JUDGE_TEXT);
          }

          const decoded = decodeArgs(args);

          if (Result.isFailure(decoded)) {
            return errorResult(decoded.failure.message);
          }

          const threadId = binding.threadId.value;
          const approvalId = approvalIdOf(api.taskId);
          const answer = await answerOf(api, approvalId, context);

          if (Option.isSome(answer)) {
            return answer.value === "provided"
              ? await deliveredText(
                  files,
                  runner,
                  api,
                  approvalId,
                  threadId,
                  decoded.success.label,
                  context
                )
              : said(SETTLED_TEXT[answer.value], approvalId, answer.value);
          }

          const requested = await api.memo<string>(
            SECRET_REQUESTED_MEMO,
            context
          );

          if (requested === undefined) {
            const posted = await attempt(
              runner,
              requester
                .askSecret({
                  approvalId,
                  threadId,
                  label: decoded.success.label,
                  reason: decoded.success.reason,
                })
                .pipe(
                  Effect.as(Result.succeed(approvalId)),
                  Effect.catchTags({
                    ApprovalRequestFailed: (error) =>
                      Effect.succeed(
                        Result.fail(secretUnavailableText(error.retryable))
                      ),
                  })
                ),
              context
            );

            if (Result.isFailure(posted)) {
              return errorResult(posted.failure);
            }

            await api.memo(SECRET_REQUESTED_MEMO, posted.success, context);
          }

          return parkOn(approvalId);
        },
      };

      return SecretTools.of({
        extension: defineExtension({
          name: SECRET_TOOLS_EXTENSION,
          tools: [requestSecret],
        }),
      });
    })
  );
}
