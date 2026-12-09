import {
  Attachment,
  RegisterAttachment,
} from "@cairn/domain/aggregates/Attachment";
import type { AttachmentState } from "@cairn/domain/aggregates/Attachment";
import {
  ASSET_URL_TTL_MILLIS,
  HEIC_MIME_PATTERN,
  HEIC_NAME_PATTERN,
  IMAGE_MIME_TYPES,
  MAX_ATTACHMENT_BYTES,
  UPLOAD_URL_TTL_MILLIS,
} from "@cairn/domain/AttachmentLimits";
import type { Actor } from "@cairn/domain/Auth";
import { AttachmentId, ThreadId } from "@cairn/domain/Ids";
import {
  AttachmentName,
  MimeType,
  PositiveInt,
  PreparedAttachment,
} from "@cairn/domain/Types";
import { AttachmentIntake } from "@cairn/harness/attachments/AttachmentIntake";
import { AttachmentStore } from "@cairn/harness/attachments/AttachmentStore";
import type { AttachmentVariant } from "@cairn/harness/attachments/AttachmentStore";
import { OCTET_STREAM } from "@cairn/harness/attachments/Sniff";
import { Clock, Effect, Option, Result, Schema } from "effect";
import { SecureRandom } from "effect/crypto";
import { Headers, HttpServerResponse } from "effect/http";

import { AuthGate } from "../auth/AuthGate.ts";
import { AssetResource, SignedTokens } from "../auth/SignedTokens.ts";
import type {
  AssetClaims,
  AttachmentResource,
  SignedTokenRefused,
  ThreadFileResource,
} from "../auth/SignedTokens.ts";
import { hexOf } from "../auth/Tokens.ts";
import { DomainAccess } from "../model/DomainAccess.ts";
import { FolderFiles, mimeTypeOfName } from "../workspace/FolderFiles.ts";
import type { ServedFile } from "../workspace/FolderFiles.ts";
import { ThreadFolders } from "../workspace/ThreadFolders.ts";
import { fileRefusal, noFolder } from "./FileRoutes.ts";
import { actorOf } from "./Guard.ts";
import {
  forbidden,
  isDeviceActor,
  json,
  notFound,
  readBody,
  refuse,
  route,
} from "./Http.ts";
import type { Request, Route, RouteEffect } from "./Http.ts";
import { guardThreadWith } from "./ThreadAccess.ts";

export const UPLOAD_URL_PATH = "/api/attachments/upload-url";

export const UPLOAD_PREFIX = "/api/attachments/upload/";

export const ATTACHMENT_PREFIX = "/api/attachments/";

export const ASSET_URL_PATH = "/api/assets/url";

export const ASSET_PREFIX = "/api/assets/";

export const UploadUrlRequest = Schema.Struct({
  name: AttachmentName,
  mimeType: MimeType,
  sizeBytes: PositiveInt,
});

export type UploadUrlRequest = typeof UploadUrlRequest.Type;

export const UploadUrlResponse = Schema.Struct({
  attachmentId: AttachmentId,
  uploadPath: Schema.String,
  expiresAt: Schema.Int,
});

export type UploadUrlResponse = typeof UploadUrlResponse.Type;

export const AttachmentStatus = Schema.Struct({
  attachment: PreparedAttachment,
  state: Schema.Literals(["pending", "claimed"]),
  threadId: Schema.OptionFromNullOr(ThreadId),
});

export type AttachmentStatus = typeof AttachmentStatus.Type;

export const AssetUrlRequest = Schema.Struct({
  resource: AssetResource,
  download: Schema.optionalKey(Schema.Boolean),
});

export type AssetUrlRequest = typeof AssetUrlRequest.Type;

export const AssetUrlResponse = Schema.Struct({
  url: Schema.String,
  expiresAt: Schema.Int,
});

export type AssetUrlResponse = typeof AssetUrlResponse.Type;

export interface AssetReply {
  readonly contentType: string;
  readonly headers: Readonly<Record<string, string>>;
}

const TEXT_PLAIN = "text/plain; charset=utf-8";

const PDF = "application/pdf";

const INLINE_TYPES: ReadonlySet<string> = new Set([...IMAGE_MIME_TYPES, PDF]);

const ASSET_HEADERS: Readonly<Record<string, string>> = {
  "cache-control": "private, max-age=3600",
  "x-content-type-options": "nosniff",
  "cross-origin-resource-policy": "same-origin",
  "referrer-policy": "no-referrer",
};

const SANDBOX = "default-src 'none'; style-src 'unsafe-inline'; sandbox";

export const HTML_SANDBOX = "sandbox allow-scripts allow-forms";

export const HTML_RENDER_TYPE = "text/html; charset=utf-8";

export const HTML_RENDER_POLICY = [
  HTML_SANDBOX,
  "default-src 'none'",
  "script-src 'unsafe-inline' 'unsafe-eval' https:",
  "style-src 'unsafe-inline' https:",
  "img-src data: blob: https:",
  "font-src data: https:",
  "connect-src https:",
  "media-src data: blob: https:",
  "frame-src https:",
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");

const dispositionOf = (inline: boolean, filename: string): string =>
  `${inline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(filename)}`;

const encodePrepared = Schema.encodeSync(PreparedAttachment);

const encodeStatus = Schema.encodeSync(AttachmentStatus);

const encodeUploadUrl = Schema.encodeSync(UploadUrlResponse);

const encodeAssetUrl = Schema.encodeSync(AssetUrlResponse);

const decodeAttachmentId = Schema.decodeUnknownOption(AttachmentId);

const contentTypeOf = (
  attachment: PreparedAttachment,
  variant: AttachmentVariant
): string => {
  const { ref, preparation } = attachment;

  if (variant === "text" || (variant === "original" && ref.kind === "text")) {
    return TEXT_PLAIN;
  }

  const claimed =
    variant === "prepared"
      ? Option.getOrElse(preparation.preparedMimeType, () => ref.mimeType)
      : ref.mimeType;

  return INLINE_TYPES.has(claimed) ? claimed : OCTET_STREAM;
};

export const assetReplyOf = (
  attachment: PreparedAttachment,
  variant: AttachmentVariant,
  download: boolean
): AssetReply => {
  if (!download && variant === "original" && attachment.ref.kind === "html") {
    return {
      contentType: HTML_RENDER_TYPE,
      headers: {
        ...ASSET_HEADERS,
        "content-security-policy": HTML_RENDER_POLICY,
        "content-disposition": dispositionOf(true, attachment.ref.name),
      },
    };
  }

  const contentType = contentTypeOf(attachment, variant);
  const inline = !download && contentType !== OCTET_STREAM;
  const filename =
    variant === "text" ? `${attachment.ref.name}.txt` : attachment.ref.name;

  return {
    contentType,
    headers: {
      ...ASSET_HEADERS,
      ...(contentType === PDF ? {} : { "content-security-policy": SANDBOX }),
      "content-disposition": dispositionOf(inline, filename),
    },
  };
};

const policyOf = (file: ServedFile): Readonly<Record<string, string>> => {
  if (file.kind === "pdf") {
    return {};
  }

  return {
    "content-security-policy": file.kind === "html" ? HTML_SANDBOX : SANDBOX,
  };
};

export const threadFileReplyOf = (
  file: ServedFile,
  download: boolean
): AssetReply => ({
  contentType: download ? OCTET_STREAM : file.mimeType,
  headers: {
    ...ASSET_HEADERS,
    "cache-control": "no-store",
    ...(download ? { "content-security-policy": SANDBOX } : policyOf(file)),
    "content-disposition": dispositionOf(!download, file.name),
  },
});

export const isHeicClaim = (request: UploadUrlRequest): boolean =>
  HEIC_MIME_PATTERN.test(request.mimeType) ||
  HEIC_NAME_PATTERN.test(request.name);

export const isUploadPath = (path: string): boolean =>
  path.startsWith(UPLOAD_PREFIX);

const tail = (path: string, prefix: string): Option.Option<string> => {
  const rest = path.slice(prefix.length);

  return path.startsWith(prefix) && rest.length > 0 && !rest.includes("/")
    ? Option.some(rest)
    : Option.none();
};

const prefixed =
  (
    method: string,
    prefix: string,
    handle: (request: Request, rest: string) => RouteEffect
  ): Route =>
  (request, path) =>
    request.method === method
      ? Option.map(tail(path, prefix), (rest) => handle(request, rest))
      : Option.none();

const tokenRefused = (refused: SignedTokenRefused) =>
  refused.reason === "expired"
    ? refuse(400, "expired", refused.message)
    : refuse(404, "not_found", refused.message);

const ATTACHMENT_GONE = "This attachment is gone. Attach the file again.";

const presentOf = (
  state: AttachmentState
): Option.Option<{
  readonly attachment: PreparedAttachment;
  readonly threadId: Option.Option<ThreadId>;
}> => {
  if (state._tag === "Pending") {
    return Option.some({
      attachment: { ref: state.ref, preparation: state.preparation },
      threadId: Option.none(),
    });
  }

  return state._tag === "Claimed"
    ? Option.some({
        attachment: { ref: state.ref, preparation: state.preparation },
        threadId: Option.some(state.threadId),
      })
    : Option.none();
};

export const makeAttachmentRoutes = Effect.gen(function* () {
  const gate = yield* AuthGate;
  const access = yield* DomainAccess;
  const intake = yield* AttachmentIntake;
  const store = yield* AttachmentStore;
  const tokens = yield* SignedTokens;
  const random = yield* SecureRandom.SecureRandom;
  const files = yield* FolderFiles;
  const folders = yield* ThreadFolders;
  const guardThread = guardThreadWith(access);

  const stateOf = (attachmentId: AttachmentId) =>
    access.run(
      Effect.gen(function* () {
        const attachments = yield* Attachment;

        return yield* attachments.get(attachmentId);
      })
    );

  const visibleTo = (
    actor: Actor,
    found: Option.Option<{
      readonly attachment: PreparedAttachment;
      readonly threadId: Option.Option<ThreadId>;
    }>,
    use: (
      attachment: PreparedAttachment,
      threadId: Option.Option<ThreadId>
    ) => RouteEffect
  ): RouteEffect => {
    if (Option.isNone(found)) {
      return Effect.succeed(refuse(404, "not_found", ATTACHMENT_GONE));
    }

    const { attachment, threadId } = found.value;

    if (Option.isSome(threadId)) {
      return guardThread(actor, threadId.value, () =>
        use(attachment, threadId)
      );
    }

    return isDeviceActor(actor)
      ? use(attachment, threadId)
      : Effect.succeed(forbidden("A peer brain may not read this attachment."));
  };

  const uploadUrl = (request: Request): RouteEffect =>
    Effect.gen(function* () {
      const actor = yield* actorOf(gate, request, "device");

      if (Result.isFailure(actor)) {
        return actor.failure;
      }

      const body = yield* readBody(request, UploadUrlRequest);

      if (Option.isNone(body)) {
        return refuse(
          400,
          "bad_request",
          "Send { name, mimeType, sizeBytes } for one file."
        );
      }

      if (body.value.sizeBytes > MAX_ATTACHMENT_BYTES) {
        return refuse(
          413,
          "too_large",
          `${body.value.name} is larger than 50 MiB, the most one attachment may be.`
        );
      }

      if (isHeicClaim(body.value)) {
        return refuse(
          415,
          "unsupported_type",
          `${body.value.name} is a HEIC photo, which Cairn does not take. Convert it to JPEG or PNG and attach it again.`
        );
      }

      const attachmentId = AttachmentId.make(
        `att-${hexOf(yield* random.randomBytes(12))}`
      );
      const expiresAt =
        (yield* Clock.currentTimeMillis) + UPLOAD_URL_TTL_MILLIS;
      const token = tokens.sign({
        _tag: "Upload",
        attachmentId,
        name: body.value.name,
        mimeType: body.value.mimeType,
        sizeBytes: body.value.sizeBytes,
        expiresAt,
      });

      return json(
        encodeUploadUrl({
          attachmentId,
          uploadPath: `${UPLOAD_PREFIX}${token}`,
          expiresAt,
        })
      );
    });

  const register = (prepared: PreparedAttachment) =>
    access.run(
      Effect.gen(function* () {
        const attachments = yield* Attachment;

        yield* attachments.send(
          new RegisterAttachment({
            ref: prepared.ref,
            preparation: prepared.preparation,
            claim: Option.none(),
          })
        );
      })
    );

  const upload = (request: Request, token: string): RouteEffect =>
    Effect.gen(function* () {
      const verified = yield* Effect.result(tokens.verify(token));

      if (Result.isFailure(verified)) {
        return tokenRefused(verified.failure);
      }

      const claims = verified.success;

      if (claims._tag !== "Upload") {
        return refuse(404, "not_found", "This is not an upload address.");
      }

      const declared = Headers.get(request.headers, "content-length");

      if (
        Option.isSome(declared) &&
        Number(declared.value) !== claims.sizeBytes
      ) {
        return refuse(
          400,
          "size_mismatch",
          `The body is ${declared.value} bytes, but this address takes exactly ${String(claims.sizeBytes)}.`
        );
      }

      return yield* intake
        .ingest(
          {
            attachmentId: claims.attachmentId,
            name: claims.name,
            mimeType: claims.mimeType,
            sizeBytes: claims.sizeBytes,
          },
          request.stream
        )
        .pipe(
          Effect.tap((prepared) =>
            register(prepared).pipe(
              Effect.tapCause(() => store.remove(prepared.ref.id))
            )
          ),
          Effect.map((prepared) => json(encodePrepared(prepared))),
          Effect.catchTags({
            UploadBodyMismatch: (failure) =>
              Effect.succeed(refuse(400, "size_mismatch", failure.message)),
            UploadAlreadyReceived: (failure) =>
              Effect.succeed(refuse(409, "already_received", failure.message)),
            UploadRejected: (failure) =>
              Effect.succeed(refuse(415, failure.reason, failure.message)),
            IntakeUnavailable: (failure) =>
              Effect.succeed(refuse(503, "unavailable", failure.message)),
            AttachmentAlreadyExists: () =>
              Effect.succeed(
                refuse(
                  409,
                  "already_received",
                  "This attachment was already uploaded."
                )
              ),
          }),
          Effect.catchCause((cause) =>
            Effect.logWarning("could not take an upload", cause).pipe(
              Effect.as(
                refuse(
                  500,
                  "upload_failed",
                  "The brain could not store this file. Attach it again."
                )
              )
            )
          )
        );
    });

  const status = (request: Request, rawId: string): RouteEffect =>
    Effect.gen(function* () {
      const actor = yield* actorOf(gate, request, "any");

      if (Result.isFailure(actor)) {
        return actor.failure;
      }

      const attachmentId = decodeAttachmentId(rawId);

      if (Option.isNone(attachmentId)) {
        return notFound();
      }

      const state = yield* stateOf(attachmentId.value);

      return yield* visibleTo(
        actor.success,
        presentOf(state),
        (attachment, threadId) =>
          Effect.succeed(
            json(
              encodeStatus({
                attachment,
                state: Option.isSome(threadId) ? "claimed" : "pending",
                threadId,
              })
            )
          )
      );
    });

  const assetUrl = (request: Request): RouteEffect =>
    Effect.gen(function* () {
      const actor = yield* actorOf(gate, request, "any");

      if (Result.isFailure(actor)) {
        return actor.failure;
      }

      const body = yield* readBody(request, AssetUrlRequest);

      if (Option.isNone(body)) {
        return refuse(
          400,
          "bad_request",
          'Send { resource } with an optional download: { _tag: "Attachment", attachmentId, variant } or { _tag: "ThreadFile", threadId, path }.'
        );
      }

      const { resource } = body.value;
      const download = body.value.download ?? false;

      return yield* resource._tag === "Attachment"
        ? mintAttachment(actor.success, resource, download)
        : mintThreadFile(actor.success, resource, download);
    });

  const signedUrl = (
    resource: AssetResource,
    threadId: Option.Option<ThreadId>,
    download: boolean
  ) =>
    Effect.map(Clock.currentTimeMillis, (now) => {
      const expiresAt = now + ASSET_URL_TTL_MILLIS;
      const token = tokens.sign({
        _tag: "Asset",
        resource,
        threadId,
        download,
        expiresAt,
      });

      return json(
        encodeAssetUrl({ url: `${ASSET_PREFIX}${token}`, expiresAt })
      );
    });

  const mintAttachment = (
    actor: Actor,
    resource: AttachmentResource,
    download: boolean
  ): RouteEffect =>
    Effect.gen(function* () {
      const state = yield* stateOf(resource.attachmentId);

      return yield* visibleTo(actor, presentOf(state), (_, threadId) =>
        Effect.gen(function* () {
          const stored = yield* store
            .has(resource.attachmentId, resource.variant)
            .pipe(Effect.orElseSucceed(() => false));

          if (!stored) {
            return refuse(
              404,
              "not_found",
              `This attachment has no ${resource.variant} copy.`
            );
          }

          return yield* signedUrl(resource, threadId, download);
        })
      );
    });

  const mintThreadFile = (
    actor: Actor,
    resource: ThreadFileResource,
    download: boolean
  ): RouteEffect =>
    guardThread(actor, resource.threadId, () =>
      Effect.gen(function* () {
        const folder = yield* folders.folderOf(resource.threadId);

        if (Option.isNone(folder)) {
          return noFolder();
        }

        const confined = yield* Effect.result(
          files.confine(folder.value, resource.path)
        );

        if (Result.isFailure(confined)) {
          return fileRefusal(confined.failure);
        }

        if (Option.isNone(mimeTypeOfName(confined.success.real))) {
          return refuse(
            415,
            "not_servable",
            `${resource.path} is not an image, a PDF or an HTML page, so the brain does not serve it.`
          );
        }

        return yield* signedUrl(
          {
            _tag: "ThreadFile",
            threadId: resource.threadId,
            path: confined.success.relative,
          },
          Option.some(resource.threadId),
          download
        );
      })
    );

  const serveThreadFile = (
    claims: AssetClaims,
    resource: ThreadFileResource
  ): RouteEffect =>
    Effect.gen(function* () {
      const folder = yield* folders.folderOf(resource.threadId);

      if (Option.isNone(folder)) {
        return refuse(404, "not_found", "This thread has no folder now.");
      }

      return yield* files.serve(folder.value, resource.path).pipe(
        Effect.map((served) => {
          const reply = threadFileReplyOf(served, claims.download);

          return HttpServerResponse.uint8Array(served.bytes, {
            status: 200,
            contentType: reply.contentType,
            headers: reply.headers,
          });
        }),
        Effect.catchTag("FolderFileRefused", (failure) =>
          Effect.succeed(fileRefusal(failure))
        )
      );
    });

  const serveAttachment = (
    claims: AssetClaims,
    resource: AttachmentResource
  ): RouteEffect =>
    Effect.gen(function* () {
      const found = presentOf(yield* stateOf(resource.attachmentId));

      if (
        Option.isNone(found) ||
        (Option.isSome(claims.threadId) &&
          !Option.contains(found.value.threadId, claims.threadId.value))
      ) {
        return refuse(404, "not_found", ATTACHMENT_GONE);
      }

      const reply = assetReplyOf(
        found.value.attachment,
        resource.variant,
        claims.download
      );

      return yield* HttpServerResponse.file(
        store.pathOf(resource.attachmentId, resource.variant),
        { status: 200, contentType: reply.contentType, headers: reply.headers }
      ).pipe(
        Effect.catchCause(() =>
          Effect.succeed(refuse(404, "not_found", ATTACHMENT_GONE))
        )
      );
    });

  const asset = (_: Request, token: string): RouteEffect =>
    Effect.gen(function* () {
      const verified = yield* Effect.result(tokens.verify(token));

      if (Result.isFailure(verified)) {
        return tokenRefused(verified.failure);
      }

      const claims = verified.success;

      if (claims._tag !== "Asset") {
        return refuse(404, "not_found", "This is not an asset address.");
      }

      return claims.resource._tag === "Attachment"
        ? yield* serveAttachment(claims, claims.resource)
        : yield* serveThreadFile(claims, claims.resource);
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("could not serve an asset", cause).pipe(
          Effect.as(refuse(500, "asset_failed"))
        )
      )
    );

  return [
    route("POST", UPLOAD_URL_PATH, uploadUrl),
    prefixed("POST", UPLOAD_PREFIX, upload),
    prefixed("GET", ATTACHMENT_PREFIX, status),
    route("POST", ASSET_URL_PATH, assetUrl),
    prefixed("GET", ASSET_PREFIX, asset),
  ] satisfies ReadonlyArray<Route>;
});
