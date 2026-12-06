import { AttachmentRef } from "@cairn/protocol/Attachments";
import { AttachmentId } from "@cairn/protocol/Ids";
import { Schema } from "effect";
import { UiSchema } from "effect/ui";

import { LastRead } from "../storage/TabChanges.ts";
import { SendIntent } from "./Model.ts";

const BrowserFile = Schema.instanceOf(File);

export const Message = UiSchema.TaggedEnum({
  PastedFiles: { files: Schema.Array(BrowserFile), pastedAt: Schema.Finite },
  PastedText: { file: BrowserFile, pastedAt: Schema.Finite },
  DroppedFiles: { files: Schema.Array(BrowserFile) },
  PickedFiles: { files: Schema.Array(BrowserFile) },
  ClickedRemove: { localId: Schema.String },
  ClickedRetry: { localId: Schema.String },
  ClickedDismissNotice: {},

  PreparedImage: {
    localId: Schema.String,
    file: BrowserFile,
    previewUrl: Schema.Option(Schema.String),
  },
  ProgressedUpload: { localId: Schema.String, progress: Schema.Finite },
  SucceededUpload: {
    localId: Schema.String,
    ref: AttachmentRef,
    pasteToRequestMs: Schema.Option(Schema.Finite),
  },
  FailedUpload: {
    localId: Schema.String,
    reason: Schema.String,
    retryable: Schema.Boolean,
    pasteToRequestMs: Schema.Option(Schema.Finite),
  },
  CompletedDiscard: {},
  CompletedRevokePreview: {},

  LoadedSaved: {
    drafts: Schema.Record(Schema.String, Schema.Array(AttachmentRef)),
    read: Schema.Option(LastRead),
  },
  CompletedSave: {
    base: Schema.Record(Schema.String, Schema.Array(AttachmentRef)),
    written: Schema.Record(Schema.String, Schema.Array(AttachmentRef)),
    stored: Schema.Option(
      Schema.Record(Schema.String, Schema.Array(AttachmentRef))
    ),
    read: Schema.Option(LastRead),
  },
  ChangedStoredAttachments: {},

  RequestedSend: { draftKey: Schema.String, intent: SendIntent },
  RestoredAttachments: {
    draftKey: Schema.String,
    refs: Schema.Array(AttachmentRef),
  },
  LetGoSend: { draftKey: Schema.String },
  SentDraft: { draftKey: Schema.String },
});

export type Message = typeof Message.Type;

export const Events = UiSchema.TaggedEnum({
  Attached: { draftKey: Schema.String, attachmentId: AttachmentId },
  Detached: { draftKey: Schema.String, attachmentId: AttachmentId },
  ReadyToSend: { draftKey: Schema.String, intent: SendIntent },
});

export type Events = typeof Events.Type;
