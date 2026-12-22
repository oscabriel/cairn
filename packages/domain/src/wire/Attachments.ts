import { Schema } from "effect";

import { AttachmentId, ThreadId } from "../Ids.ts";
import {
  AttachmentName,
  MimeType,
  PositiveInt,
  PreparedAttachment,
} from "../Types.ts";

export const UploadUrlRequest = Schema.Struct({
  name: AttachmentName,
  mimeType: MimeType,
  sizeBytes: PositiveInt,
});

export type UploadUrlRequest = typeof UploadUrlRequest.Type;

export const UploadUrl = Schema.Struct({
  attachmentId: AttachmentId,
  uploadPath: Schema.String,
  expiresAt: Schema.Int,
});

export type UploadUrl = typeof UploadUrl.Type;

export const AttachmentStatus = Schema.Struct({
  attachment: PreparedAttachment,
  state: Schema.Literals(["pending", "claimed"]),
  threadId: Schema.OptionFromNullOr(ThreadId),
});

export type AttachmentStatus = typeof AttachmentStatus.Type;

export const AttachmentVariant = Schema.Literals([
  "original",
  "prepared",
  "text",
]);

export type AttachmentVariant = typeof AttachmentVariant.Type;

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

export const AssetUrlRequest = Schema.Struct({
  resource: AssetResource,
  download: Schema.optionalKey(Schema.Boolean),
});

export type AssetUrlRequest = typeof AssetUrlRequest.Type;

export const AssetUrl = Schema.Struct({
  url: Schema.String,
  expiresAt: Schema.Int,
});

export type AssetUrl = typeof AssetUrl.Type;
