import * as Domain from "@alchemy.run/domain";
import { Effect } from "effect";

import { Attachment, AttachmentDiscarded } from "../aggregates/Attachment.ts";
import { AttachmentCleanupPort } from "../Ports.ts";
import { policyRetry } from "./PolicyRetry.ts";

export class DeleteDiscardedAttachment extends Domain.Policy(
  "DeleteDiscardedAttachment",
  { from: Attachment, on: [AttachmentDiscarded] },
  {
    description:
      "Remove a discarded attachment's files from the data directory: its original bytes and whatever the brain prepared from them.",
  }
) {}

export const DeleteDiscardedAttachmentLive = DeleteDiscardedAttachment.toLayer(
  Effect.gen(function* () {
    const cleanup = yield* AttachmentCleanupPort;

    return Effect.fn("DeleteDiscardedAttachment.handle")(function* ({
      source,
    }) {
      yield* cleanup.remove(source.id);
    });
  }),
  { retry: policyRetry }
);
