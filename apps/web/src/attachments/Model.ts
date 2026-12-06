import { AttachmentRef } from "@cairn/protocol/Attachments";
import { Option, Schema } from "effect";
import { UiSchema } from "effect/ui";

import { LastRead } from "../storage/TabChanges.ts";

export const AttachmentStatus = UiSchema.TaggedEnum({
  Preparing: {},
  Queued: {},
  Uploading: { progress: Schema.Finite },
  Ready: { ref: AttachmentRef },
  Failed: { reason: Schema.String, retryable: Schema.Boolean },
});

export type AttachmentStatus = typeof AttachmentStatus.Type;

export const Item = Schema.Struct({
  localId: Schema.String,
  draftKey: Schema.String,
  name: Schema.String,
  mimeType: Schema.String,
  sizeBytes: Schema.Int,
  isImage: Schema.Boolean,
  file: Schema.Option(Schema.instanceOf(File)),
  previewUrl: Schema.Option(Schema.String),
  pastedAt: Schema.Option(Schema.Finite),
  pasteToRequestMs: Schema.Option(Schema.Finite),
  attempts: Schema.Int,
  status: AttachmentStatus,
});

export type Item = typeof Item.Type;

export const SendIntent = Schema.Literals([
  "foreground",
  "alternate",
  "background",
]);

export type SendIntent = typeof SendIntent.Type;

export const Model = Schema.Struct({
  items: Schema.Array(Item),
  nextLocalId: Schema.Int,
  loaded: Schema.Boolean,
  waitingSends: Schema.Record(Schema.String, SendIntent),
  notices: Schema.Record(Schema.String, Schema.String),
  stored: Schema.Record(Schema.String, Schema.Array(AttachmentRef)),
  storedRead: Schema.Option(LastRead),
  refusedRemovals: Schema.Record(Schema.String, Schema.Array(AttachmentRef)),
});

export type Model = typeof Model.Type;

export const AttachmentsContext = Schema.Struct({
  draftKey: Schema.Option(Schema.String),
});

export type AttachmentsContext = typeof AttachmentsContext.Type;

export const initial: Model = {
  items: [],
  nextLocalId: 1,
  loaded: false,
  waitingSends: {},
  notices: {},
  stored: {},
  storedRead: Option.none(),
  refusedRemovals: {},
};
