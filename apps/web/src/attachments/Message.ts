// The attachment tray's Messages and the events it hands the composer. Files arrive from the
// composer's paste Mount, the guarded document paste listener, a drop on the composer or the Attach
// button's file input; results come from the tray's Commands and the upload progress stream. The
// composer sends the rest: a send to wait for, a refused turn's attachments to put back, a send let
// go, and a sent turn to forget.

import { AttachmentRef } from "@cairn/protocol/Attachments";
import { AttachmentId } from "@cairn/protocol/Ids";
import { Schema } from "effect";
import { UiSchema } from "effect/ui";

import { LastRead } from "../storage/TabChanges.ts";
import { SendIntent } from "./Model.ts";

/** A file the browser handed over: kept as is, never encoded. */
const BrowserFile = Schema.instanceOf(File);

/** Everything the tray reacts to. */
export const Message = UiSchema.TaggedEnum({
  /** A paste the composer claimed for its files; `pastedAt` is the event's `timeStamp`. */
  PastedFiles: { files: Schema.Array(BrowserFile), pastedAt: Schema.Finite },
  /** A long text paste folded into a text file (32 KiB or more, without mod+shift+V). */
  PastedText: { file: BrowserFile, pastedAt: Schema.Finite },
  DroppedFiles: { files: Schema.Array(BrowserFile) },
  PickedFiles: { files: Schema.Array(BrowserFile) },
  ClickedRemove: { localId: Schema.String },
  ClickedRetry: { localId: Schema.String },
  ClickedDismissNotice: {},

  /** An image fitted for upload, with an object URL of it for the thumbnail. */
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

  /** The ready attachments saved on this device, by draft key, read at `read` (none when refused). */
  LoadedSaved: {
    drafts: Schema.Record(Schema.String, Schema.Array(AttachmentRef)),
    read: Schema.Option(LastRead),
  },
  /**
   * The ready attachments were written as `written`, over `base` (the changes since it are what the
   * save wrote); `stored` is what storage held afterwards, with other tabs' attachments, read at
   * `read`, or none when storage refused.
   */
  CompletedSave: {
    base: Schema.Record(Schema.String, Schema.Array(AttachmentRef)),
    written: Schema.Record(Schema.String, Schema.Array(AttachmentRef)),
    stored: Schema.Option(
      Schema.Record(Schema.String, Schema.Array(AttachmentRef))
    ),
    read: Schema.Option(LastRead),
  },
  /** Another tab wrote the saved attachments. */
  ChangedStoredAttachments: {},

  /** The composer's send of `draftKey`, to fire once its uploads answer (`requestSend`). */
  RequestedSend: { draftKey: Schema.String, intent: SendIntent },
  /** A turn the brain refused: its attachments go back into `draftKey`, ready (`restore`). */
  RestoredAttachments: {
    draftKey: Schema.String,
    refs: Schema.Array(AttachmentRef),
  },
  /** `draftKey`'s waiting send was let go when the user moved away (`noteNotSent`). */
  LetGoSend: { draftKey: Schema.String },
  /** `draftKey`'s turn was sent: the brain claimed its attachments (`clearSent`). */
  SentDraft: { draftKey: Schema.String },
});

export type Message = typeof Message.Type;

/** What the tray asks the composer to do. */
export const Events = UiSchema.TaggedEnum({
  /** An upload is ready: the draft at `draftKey` now carries `attachmentId`. */
  Attached: { draftKey: Schema.String, attachmentId: AttachmentId },
  /** A ready attachment was removed from the draft at `draftKey`. */
  Detached: { draftKey: Schema.String, attachmentId: AttachmentId },
  /** The draft's last upload answered: send it now, the way the user asked. */
  ReadyToSend: { draftKey: Schema.String, intent: SendIntent },
});

export type Events = typeof Events.Type;
