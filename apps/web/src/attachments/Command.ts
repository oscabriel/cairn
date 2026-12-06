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

const sincePaste = (pastedAt: Option.Option<number>) =>
  Effect.sync(() =>
    Option.map(pastedAt, (at) => Math.max(0, performance.now() - at))
  );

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
        ).pipe(Effect.ignore, Effect.as(Message.CompletedDiscard()));
    })
  );
}

export const RevokePreview = Command.make(
  "cairn/attachments/RevokePreview",
  { args: { url: Schema.String } },
  ({ url }) => Effect.as(revokePreview(url), Message.CompletedRevokePreview())
);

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

export type AttachmentsCommands =
  | UploadAttachment
  | DiscardAttachment
  | LoadSaved
  | SaveReady;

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
