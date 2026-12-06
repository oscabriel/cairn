// The tray's Commands: fit an image in the browser, upload one item (a fresh signed URL, then the
// bytes), take back an upload the user removed, release a thumbnail's object URL, and read and
// write the ready attachments saved on this device. The two that reach the brain and the two that
// reach storage are `Command.Service`s whose Layers capture the live connection or the store, so
// the attachments component requires only these Commands (`attachmentsCommandLayers`).

import { AttachmentId } from "@cairn/protocol/Ids";
import { Effect, Layer, Option, Schema } from "effect";
import { KeyValueStore } from "effect/persistence";
import { Command } from "effect/ui";

import { CairnConnection, withBoundary } from "../connection/Connection.ts";
import { LastRead } from "../storage/TabChanges.ts";
import { createPreview, fitImage, revokePreview } from "./FitImage.ts";
import { Message } from "./Message.ts";
import { loadSavedFrom, SavedAttachments, saveSavedTo } from "./Saved.ts";
import { rpcFailure, sendBytes } from "./UploadQueue.ts";

const BrowserFile = Schema.instanceOf(File);

/** Fits an image to the long edge for upload and makes its thumbnail URL. */
export const PrepareImage = Command.make(
  "cairn/attachments/PrepareImage",
  {
    args: {
      localId: Schema.String,
      file: BrowserFile,
      mimeType: Schema.String,
    },
  },
  ({ file, localId, mimeType }) =>
    Effect.gen(function* () {
      const fitted = yield* fitImage(file, mimeType);
      const previewUrl = yield* createPreview(fitted);

      return Message.PreparedImage({ localId, file: fitted, previewUrl });
    })
);

/** Milliseconds since `pastedAt` on the page's performance clock, the clock `event.timeStamp` uses. */
const sincePaste = (pastedAt: Option.Option<number>) =>
  Effect.sync(() =>
    Option.map(pastedAt, (at) => Math.max(0, performance.now() - at))
  );

/**
 * Uploads one item: asks the brain for a signed one-shot URL, then sends the bytes to it. Grouped
 * by the item, so removing it interrupts that upload alone (`Command.interrupt(UploadAttachment,
 * { localId })`).
 */
export class UploadAttachment extends Command.Service<UploadAttachment>()(
  "cairn/attachments/UploadAttachment",
  {
    args: {
      localId: Schema.String,
      file: BrowserFile,
      name: Schema.String,
      mimeType: Schema.String,
      pastedAt: Schema.Option(Schema.Finite),
    },
    success: Message,
    group: ["localId"],
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const connection = yield* CairnConnection;

      return ({ file, localId, mimeType, name, pastedAt }) =>
        Effect.gen(function* () {
          const pasteToRequestMs = yield* sincePaste(pastedAt);

          const url = yield* withBoundary(
            Effect.gen(function* () {
              const client = yield* connection.get;

              return yield* client["attachments.createUploadUrl"](
                Option.match(pasteToRequestMs, {
                  onNone: () => ({ name, mimeType, sizeBytes: file.size }),
                  onSome: (ms) => ({
                    name,
                    mimeType,
                    sizeBytes: file.size,
                    pasteToRequestMs: Math.round(ms),
                  }),
                })
              );
            })
          ).pipe(Effect.mapError(rpcFailure));

          const ref = yield* sendBytes({
            localId,
            uploadPath: url.uploadPath,
            file,
            mimeType,
          });

          return Message.SucceededUpload({ localId, ref, pasteToRequestMs });
        }).pipe(
          Effect.catchTag("UploadFailed", (failure) =>
            Effect.succeed(
              Message.FailedUpload({
                localId,
                reason: failure.message,
                retryable: failure.retryable,
                pasteToRequestMs: Option.none(),
              })
            )
          )
        );
    })
  );
}

/** Tells the brain a stored upload will not be sent, so it can drop it before the daily sweep. */
export class DiscardAttachment extends Command.Service<DiscardAttachment>()(
  "cairn/attachments/DiscardAttachment",
  { args: { attachmentId: AttachmentId }, success: Message }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const connection = yield* CairnConnection;

      return ({ attachmentId }) =>
        withBoundary(
          Effect.gen(function* () {
            const client = yield* connection.get;

            yield* client["attachments.discard"]({ attachmentId });
          })
        ).pipe(
          // A discard that does not land costs nothing: unclaimed uploads are swept after 24 hours.
          Effect.ignore,
          Effect.as(Message.CompletedDiscard())
        );
    })
  );
}

/** Releases a thumbnail's object URL. */
export const RevokePreview = Command.make(
  "cairn/attachments/RevokePreview",
  { args: { url: Schema.String } },
  ({ url }) => Effect.as(revokePreview(url), Message.CompletedRevokePreview())
);

/** Reads the ready attachments saved on this device. */
export class LoadSaved extends Command.Service<LoadSaved>()(
  "cairn/attachments/LoadSaved",
  { success: Message }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const store = yield* KeyValueStore.KeyValueStore;

      return () =>
        loadSavedFrom(store).pipe(
          Effect.map(({ read, value }) =>
            Message.LoadedSaved({ drafts: value, read })
          )
        );
    })
  );
}

/**
 * Writes the ready attachments this tab added or removed since `base`, the saved attachments as it
 * last asked for them to be written (or read them, when it asked for no save since); it last read
 * storage at `read`.
 */
export class SaveReady extends Command.Service<SaveReady>()(
  "cairn/attachments/SaveReady",
  {
    args: {
      base: SavedAttachments,
      read: Schema.Option(LastRead),
      drafts: SavedAttachments,
    },
    success: Message,
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const store = yield* KeyValueStore.KeyValueStore;

      return ({ base, drafts, read }) =>
        saveSavedTo(store, base, read, drafts).pipe(
          Effect.map((synced) =>
            Message.CompletedSave({
              base,
              written: drafts,
              stored: Option.map(synced, ({ value }) => value),
              read: Option.map(synced, (answer) => answer.read),
            })
          )
        );
    })
  );
}

/** Every attachments Command that needs a service. */
export type AttachmentsCommands =
  | UploadAttachment
  | DiscardAttachment
  | LoadSaved
  | SaveReady;

/** The attachments' Command Layers over the live connection and this device's store. */
export const attachmentsCommandLayers: Layer.Layer<
  AttachmentsCommands,
  never,
  CairnConnection | KeyValueStore.KeyValueStore
> = Layer.mergeAll(
  UploadAttachment.layer,
  DiscardAttachment.layer,
  LoadSaved.layer,
  SaveReady.layer
);
