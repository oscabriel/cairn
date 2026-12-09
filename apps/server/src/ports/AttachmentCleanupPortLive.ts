import { AttachmentCleanupPort } from "@cairn/domain/Ports";
import { AttachmentStore } from "@cairn/harness/attachments/AttachmentStore";
import { Layer } from "effect";

export const AttachmentCleanupPortLive = Layer.effect(
  AttachmentCleanupPort,
  AttachmentStore.useSync((store) =>
    AttachmentCleanupPort.of({
      remove: (attachmentId) => store.remove(attachmentId),
    })
  )
);
