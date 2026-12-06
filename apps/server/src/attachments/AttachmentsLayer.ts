import { Layer } from "effect";

import { AttachmentIntake } from "./AttachmentIntake.ts";
import { AttachmentStore } from "./AttachmentStore.ts";
import { ImagePrepare } from "./ImagePrepare.ts";
import { TextExtract } from "./TextExtract.ts";
import { UploadTokens } from "./UploadTokens.ts";

export const AttachmentsLayer = AttachmentIntake.layerNoDeps.pipe(
  Layer.provideMerge(
    Layer.mergeAll(
      AttachmentStore.layerNoDeps,
      UploadTokens.layerNoDeps,
      ImagePrepare.layer,
      TextExtract.layer
    )
  )
);
