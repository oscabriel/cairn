// oxlint-disable-next-line automation/no-ambient-nondeterminism
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import path from "node:path";

import {
  MAX_IMAGE_BYTES,
  UPLOAD_URL_TTL_MILLIS,
  UploadClaims,
} from "@cairn/protocol/Attachments";
import type {
  CreateUploadUrlInput,
  CreateUploadUrlResult,
} from "@cairn/protocol/Attachments";
import { AttachmentId } from "@cairn/protocol/Ids";
import {
  Context,
  DateTime,
  Effect,
  FileSystem,
  Layer,
  Predicate,
  Schema,
} from "effect";

import { ServerConfig } from "../Config.ts";

export const UPLOAD_ROUTE_PREFIX = "/api/attachments/upload";

export const SIGNING_KEY_FILE = "upload-signing.key";

const KEY_BYTES = 32;

export const UploadKeySource = Context.Reference<{
  readonly kind: "file" | "ephemeral";
}>("cairn/server/attachments/UploadTokens/UploadKeySource", {
  defaultValue: () => ({ kind: "ephemeral" }),
});

export const UploadKeyFromFile = Layer.succeed(UploadKeySource, {
  kind: "file",
});

const REFUSED_IMAGE_TYPES: ReadonlySet<string> = new Set([
  "image/heic",
  "image/heif",
  "image/heic-sequence",
  "image/heif-sequence",
]);

export class UploadTokenRefused extends Schema.TaggedError<UploadTokenRefused>()(
  "UploadTokenRefused",
  {
    message: Schema.String,
    reason: Schema.Literals(["malformed", "bad_signature", "expired"]),
  }
) {}

export class UploadRefused extends Schema.TaggedError<UploadRefused>()(
  "UploadRefused",
  {
    message: Schema.String,
    reason: Schema.Literals(["too_large", "unsupported_type"]),
  }
) {}

export class SigningKeyError extends Schema.TaggedError<SigningKeyError>()(
  "SigningKeyError",
  {
    message: Schema.String,
    cause: Schema.Defect(),
  }
) {}

const ClaimsJson = Schema.fromJsonString(Schema.toCodecJson(UploadClaims));

const encodeClaims = Schema.encodeEffect(ClaimsJson);

const decodeClaims = Schema.decodeEffect(ClaimsJson);

const keyFromFile = Effect.fn("UploadTokens.keyFromFile")(function* () {
  const config = yield* ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const file = path.join(config.configDir, SIGNING_KEY_FILE);

  const keyError = (cause: unknown) =>
    new SigningKeyError({
      message: `UploadTokens could not read or create the upload signing key ${file}. Check the config directory's permissions; remove a key that is not ${String(KEY_BYTES)} bytes so a new one is made.`,
      cause,
    });

  const exists = yield* fs.exists(file).pipe(Effect.mapError(keyError));

  if (!exists) {
    yield* fs
      .makeDirectory(config.configDir, { recursive: true, mode: 0o700 })
      .pipe(Effect.mapError(keyError));

    yield* fs
      .writeFile(file, randomBytes(KEY_BYTES), { flag: "wx", mode: 0o600 })
      .pipe(
        Effect.catchIf(
          (error) => Predicate.isTagged(error.reason, "AlreadyExists"),
          // oxlint-disable-next-line automation/no-silent-error-swallow
          () => Effect.void
        ),
        Effect.mapError(keyError)
      );
  }

  const key = yield* fs.readFile(file).pipe(Effect.mapError(keyError));

  if (key.length !== KEY_BYTES) {
    return yield* keyError(`the key is ${String(key.length)} bytes`);
  }

  return key;
});

const sign = (payload: string, key: Uint8Array) =>
  createHmac("sha256", key).update(payload).digest("base64url");

const sameSignature = (left: string, right: string) => {
  const a = Buffer.from(left, "base64url");
  const b = Buffer.from(right, "base64url");

  return a.length === b.length && timingSafeEqual(a, b);
};

const BASE64URL = /^[A-Za-z0-9_-]+$/u;

const refusedToken = (reason: UploadTokenRefused["reason"], why: string) =>
  new UploadTokenRefused({
    message: `UploadTokens refused the upload: ${why}. Request a new upload URL and send the file again.`,
    reason,
  });

export class UploadTokens extends Context.Service<
  UploadTokens,
  {
    issue(
      input: CreateUploadUrlInput
    ): Effect.Effect<CreateUploadUrlResult, UploadRefused>;
    verify(token: string): Effect.Effect<UploadClaims, UploadTokenRefused>;
  }
>()("cairn/server/attachments/UploadTokens") {
  static readonly layerNoDeps = Layer.effect(
    UploadTokens,
    Effect.gen(function* () {
      const source = yield* UploadKeySource;

      const key =
        source.kind === "file"
          ? yield* keyFromFile()
          : Uint8Array.from(randomBytes(KEY_BYTES));

      const issue = Effect.fn("UploadTokens.issue")(function* (
        input: CreateUploadUrlInput
      ) {
        const mimeType = input.mimeType.toLowerCase();

        if (REFUSED_IMAGE_TYPES.has(mimeType)) {
          return yield* new UploadRefused({
            message: `UploadTokens refused ${input.name}: HEIC photos cannot be attached. Attach the photo as JPEG or PNG.`,
            reason: "unsupported_type",
          });
        }

        if (
          mimeType.startsWith("image/") &&
          input.sizeBytes > MAX_IMAGE_BYTES
        ) {
          return yield* new UploadRefused({
            message: `UploadTokens refused ${input.name}: images over 10 MiB cannot be attached. Fit the image to 1,568 px on its long edge and attach it again.`,
            reason: "too_large",
          });
        }

        const attachmentId = AttachmentId.make(
          randomBytes(16).toString("base64url")
        );

        const expiresAt = DateTime.add(yield* DateTime.now, {
          milliseconds: UPLOAD_URL_TTL_MILLIS,
        });

        const claims = yield* encodeClaims({
          version: 1,
          kind: "attachment-upload",
          attachmentId,
          name: input.name,
          mimeType: input.mimeType,
          sizeBytes: input.sizeBytes,
          expiresAt,
        }).pipe(Effect.orDie);

        const payload = Buffer.from(claims).toString("base64url");

        yield* Effect.logInfo("attachment upload URL issued").pipe(
          Effect.annotateLogs({
            event: "attachment.url_issued",
            attachmentId,
            mimeType: input.mimeType,
            sizeBytes: input.sizeBytes,
            pasteToRequestMs: input.pasteToRequestMs ?? "none",
          })
        );

        return {
          attachmentId,
          uploadPath: `${UPLOAD_ROUTE_PREFIX}/${payload}.${sign(payload, key)}`,
          expiresAt,
        };
      });

      const verify = Effect.fn("UploadTokens.verify")(function* (
        token: string
      ) {
        const parts = token.split(".");
        const [payload = "", signature = ""] = parts;

        if (
          parts.length !== 2 ||
          !BASE64URL.test(payload) ||
          !BASE64URL.test(signature)
        ) {
          return yield* refusedToken(
            "malformed",
            "the URL is not an upload URL Cairn issued"
          );
        }

        if (!sameSignature(signature, sign(payload, key))) {
          return yield* refusedToken(
            "bad_signature",
            "the URL's signature does not match its claims"
          );
        }

        const claims = yield* decodeClaims(
          Buffer.from(payload, "base64url").toString("utf-8")
        ).pipe(
          Effect.mapError(() =>
            refusedToken("malformed", "the URL's claims do not decode")
          )
        );

        if (
          DateTime.isLessThanOrEqualTo(claims.expiresAt, yield* DateTime.now)
        ) {
          return yield* refusedToken(
            "expired",
            "its URL expired (upload URLs last ten minutes)"
          );
        }

        return claims;
      });

      return UploadTokens.of({ issue, verify });
    })
  );
}
