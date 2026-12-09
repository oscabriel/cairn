import { AttachmentId, ThreadId } from "@cairn/domain/Ids";
import { AttachmentName, MimeType, PositiveInt } from "@cairn/domain/Types";
import { AttachmentVariant } from "@cairn/harness/attachments/AttachmentStore";
import {
  Clock,
  Context,
  Effect,
  FileSystem,
  Layer,
  Option,
  Predicate,
  Result,
  Schema,
} from "effect";
import { SecureRandom } from "effect/crypto";
import { Base64Url } from "effect/encoding";

import { sameText, signatureOf } from "./Tokens.ts";

export const SIGNING_KEY_BYTES = 32;

export const AttachmentResource = Schema.TaggedStruct("Attachment", {
  attachmentId: AttachmentId,
  variant: AttachmentVariant,
});

export type AttachmentResource = typeof AttachmentResource.Type;

export const ThreadFileResource = Schema.TaggedStruct("ThreadFile", {
  threadId: ThreadId,
  path: Schema.String.check(Schema.isMaxLength(4096)),
});

export type ThreadFileResource = typeof ThreadFileResource.Type;

export const AssetResource = Schema.Union([
  AttachmentResource,
  ThreadFileResource,
]);

export type AssetResource = typeof AssetResource.Type;

export const UploadClaims = Schema.TaggedStruct("Upload", {
  attachmentId: AttachmentId,
  name: AttachmentName,
  mimeType: MimeType,
  sizeBytes: PositiveInt,
  expiresAt: Schema.Int,
});

export type UploadClaims = typeof UploadClaims.Type;

export const AssetClaims = Schema.TaggedStruct("Asset", {
  resource: AssetResource,
  threadId: Schema.OptionFromNullOr(ThreadId),
  download: Schema.Boolean,
  expiresAt: Schema.Int,
});

export type AssetClaims = typeof AssetClaims.Type;

export const SignedClaims = Schema.Union([UploadClaims, AssetClaims]);

export type SignedClaims = typeof SignedClaims.Type;

const ClaimsJson = Schema.fromJsonString(SignedClaims);

const encodeClaims = Schema.encodeSync(ClaimsJson);

const decodeClaims = Schema.decodeUnknownOption(ClaimsJson);

const textDecoder = new TextDecoder();

export class SignedTokenRefused extends Schema.TaggedError<SignedTokenRefused>()(
  "SignedTokenRefused",
  {
    message: Schema.String,
    reason: Schema.Literals(["invalid", "expired"]),
  }
) {}

export class SigningKeyError extends Schema.TaggedError<SigningKeyError>()(
  "SigningKeyError",
  {
    message: Schema.String,
    cause: Schema.Defect(),
  }
) {}

const invalid = new SignedTokenRefused({
  message:
    "This address is not valid here. Ask the brain for a fresh one and try again.",
  reason: "invalid",
});

const expired = new SignedTokenRefused({
  message:
    "This address has expired. Ask the brain for a fresh one and try again.",
  reason: "expired",
});

export const signWith = (key: Uint8Array, claims: SignedClaims): string => {
  const payload = Base64Url.encode(encodeClaims(claims));

  return `${payload}.${signatureOf(key, payload)}`;
};

export const verifyWith = (
  key: Uint8Array,
  token: string,
  nowMillis: number
): Result.Result<SignedClaims, SignedTokenRefused> => {
  const dot = token.lastIndexOf(".");
  const payload = token.slice(0, Math.max(0, dot));
  const signature = token.slice(dot + 1);

  if (dot <= 0 || !sameText(signature, signatureOf(key, payload))) {
    return Result.fail(invalid);
  }

  const claims = Result.match(Base64Url.decode(payload), {
    onFailure: () => Option.none<SignedClaims>(),
    onSuccess: (bytes) => decodeClaims(textDecoder.decode(bytes)),
  });

  if (Option.isNone(claims)) {
    return Result.fail(invalid);
  }

  return claims.value.expiresAt <= nowMillis
    ? Result.fail(expired)
    : Result.succeed(claims.value);
};

const keyFailure = (keyFile: string, what: string) => (cause: unknown) =>
  new SigningKeyError({
    message: `SignedTokens could not ${what} ${keyFile}. Check that the data directory exists and the brain's user owns it.`,
    cause,
  });

export const loadSigningKey = Effect.fn("SignedTokens.loadSigningKey")(
  function* (keyFile: string) {
    const fs = yield* FileSystem.FileSystem;
    const random = yield* SecureRandom.SecureRandom;
    const fresh = new Uint8Array(yield* random.randomBytes(SIGNING_KEY_BYTES));
    const written = yield* fs
      .writeFile(keyFile, fresh, { flag: "wx", mode: 0o600 })
      .pipe(
        Effect.as(true),
        Effect.catchIf(
          (error) => Predicate.isTagged(error.reason, "AlreadyExists"),
          () => Effect.succeed(false)
        ),
        Effect.mapError(keyFailure(keyFile, "create"))
      );

    if (written) {
      return fresh;
    }

    const stored = yield* fs
      .readFile(keyFile)
      .pipe(Effect.mapError(keyFailure(keyFile, "read")));

    if (stored.length !== SIGNING_KEY_BYTES) {
      return yield* new SigningKeyError({
        message: `SignedTokens found ${keyFile} holding ${String(stored.length)} bytes, not ${String(SIGNING_KEY_BYTES)}. Remove it so the brain makes a new key; outstanding upload and asset addresses stop working.`,
        cause: undefined,
      });
    }

    return stored;
  }
);

export class SignedTokens extends Context.Service<
  SignedTokens,
  {
    sign(claims: SignedClaims): string;
    verify(token: string): Effect.Effect<SignedClaims, SignedTokenRefused>;
  }
>()("cairn/server/auth/SignedTokens") {
  static readonly layerWithKey = (key: Uint8Array) =>
    Layer.succeed(
      SignedTokens,
      SignedTokens.of({
        sign: (claims) => signWith(key, claims),
        verify: (token) =>
          Effect.flatMap(Clock.currentTimeMillis, (now) =>
            Effect.fromResult(verifyWith(key, token, now))
          ),
      })
    );

  static readonly layerAt = (keyFile: string) =>
    Layer.unwrap(
      Effect.map(loadSigningKey(keyFile), (key) =>
        SignedTokens.layerWithKey(key)
      )
    );
}
