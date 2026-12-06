import { Stream } from "effect";
import { Subscription } from "effect/ui";

import { storageChanges } from "../storage/TabChanges.ts";
import { Message } from "./Message.ts";
import { documentPastes } from "./Paste.ts";
import { SAVED_ATTACHMENTS_KEY } from "./Saved.ts";
import { uploadProgress } from "./UploadQueue.ts";

export const subscriptions: ReadonlyArray<Subscription.Subscription<Message>> =
  [
    Subscription.make(
      "attachments-upload-progress",
      Stream.map(uploadProgress, ({ localId, progress }) =>
        Message.ProgressedUpload({ localId, progress })
      )
    ),
    Subscription.make("attachments-document-paste", documentPastes),
    Subscription.make(
      "attachments-stored",
      Stream.suspend(() =>
        storageChanges(
          SAVED_ATTACHMENTS_KEY,
          Message.ChangedStoredAttachments()
        )
      )
    ),
  ];
