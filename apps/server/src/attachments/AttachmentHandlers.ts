import { AttachmentRejected, Unavailable } from "@cairn/protocol/Errors";
import { CairnRpcs } from "@cairn/protocol/Rpc";
import { Effect, Layer, Option } from "effect";

import { AttachmentStore } from "./AttachmentStore.ts";
import { UploadTokens } from "./UploadTokens.ts";

export const CreateUploadUrlHandler = CairnRpcs.toLayerHandler(
  "attachments.createUploadUrl",
  Effect.gen(function* () {
    const tokens = yield* UploadTokens;

    return (input, { requestId }) =>
      tokens.issue(input).pipe(
        Effect.mapError(
          (refused) =>
            new AttachmentRejected({
              message: refused.message,
              reason: refused.reason,
              requestId: Option.some(String(requestId)),
            })
        )
      );
  })
);

export const DiscardAttachmentHandler = CairnRpcs.toLayerHandler(
  "attachments.discard",
  Effect.gen(function* () {
    const store = yield* AttachmentStore;

    return (input, { requestId }) =>
      store.discard(input.attachmentId).pipe(
        Effect.mapError(
          (failure) =>
            new Unavailable({
              message: failure.message,
              requestId: Option.some(String(requestId)),
            })
        )
      );
  })
);

export const AttachmentHandlers = Layer.mergeAll(
  CreateUploadUrlHandler,
  DiscardAttachmentHandler
);
