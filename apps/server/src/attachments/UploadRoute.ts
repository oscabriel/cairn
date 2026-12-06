import { AttachmentRef } from "@cairn/protocol/Attachments";
import { Effect, Option, Schema } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import { Health } from "../http/Health.ts";
import { problemWith } from "../http/Problem.ts";
import { AttachmentIntake } from "./AttachmentIntake.ts";
import { UPLOAD_ROUTE_PREFIX, UploadTokens } from "./UploadTokens.ts";

export const UPLOAD_PATH = `${UPLOAD_ROUTE_PREFIX}/*`;

const noStore = { "cache-control": "no-store" };

const refJson = HttpServerResponse.schemaJson(
  Schema.toCodecJson(AttachmentRef)
);

const Params = Schema.Struct({ "*": Schema.String });

const problem = (
  status: number,
  code: string,
  message: string,
  reason: Option.Option<string>
) => problemWith(status, code, message, { reason: Option.getOrNull(reason) });

const rejected = (status: number, reason: string, message: string) =>
  problem(status, "attachment_rejected", message, Option.some(reason));

const REJECTED_STATUS = {
  too_large: 413,
  unsupported_type: 415,
  unreadable: 415,
} as const;

const receiveUpload = (
  tokens: UploadTokens["Service"],
  intake: AttachmentIntake["Service"],
  health: Health["Service"]
) =>
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;

    const ready = yield* health.isReady;

    if (!ready) {
      return problem(
        503,
        "unavailable",
        "Cairn is still starting, so the upload was not received. Try it again in a moment.",
        Option.none()
      );
    }

    const params = yield* HttpRouter.schemaPathParams(Params).pipe(
      Effect.option
    );

    if (Option.isNone(params)) {
      return problem(
        404,
        "not_found",
        "There is no upload at this address.",
        Option.none()
      );
    }

    const claims = yield* tokens.verify(params.value["*"]);
    const declared = request.headers["content-length"];

    if (declared !== undefined && Number(declared) !== claims.sizeBytes) {
      return rejected(
        400,
        "size_mismatch",
        `The upload of ${claims.name} is ${declared} bytes, but its URL was signed for ${String(claims.sizeBytes)}. Request a URL with the file's real size.`
      );
    }

    const ref = yield* intake.ingest(claims, request.stream);

    return yield* refJson(ref, { headers: noStore }).pipe(Effect.orDie);
  }).pipe(
    Effect.catchTags({
      UploadTokenRefused: (refused) =>
        Effect.succeed(
          refused.reason === "expired"
            ? rejected(400, "expired", refused.message)
            : problem(404, "not_found", refused.message, Option.none())
        ),
      UploadAlreadyReceived: (received) =>
        Effect.succeed(
          problem(409, "conflict", received.message, Option.none())
        ),
      UploadBodyMismatch: (mismatch) =>
        Effect.succeed(rejected(400, "size_mismatch", mismatch.message)),
      UploadRejected: (refused) =>
        Effect.succeed(
          rejected(
            REJECTED_STATUS[refused.reason],
            refused.reason,
            refused.message
          )
        ),
      IntakeUnavailable: (unavailable) =>
        Effect.succeed(
          problem(503, "unavailable", unavailable.message, Option.none())
        ),
      AttachmentStoreError: (failure) =>
        Effect.logError("attachment upload failed").pipe(
          Effect.annotateLogs({
            event: "attachment.upload_failed",
            operation: failure.operation,
          }),
          Effect.as(problem(500, "internal", failure.message, Option.none()))
        ),
    })
  );

export const UploadRoute = HttpRouter.use((router) =>
  Effect.gen(function* () {
    const tokens = yield* UploadTokens;
    const intake = yield* AttachmentIntake;
    const health = yield* Health;

    yield* router.add(
      "POST",
      UPLOAD_PATH,
      receiveUpload(tokens, intake, health)
    );
  })
);
