import { Layer } from "effect";

import { placed, RepairOrder } from "../BootRepair.ts";
import type { CairnFeature } from "../brain/Feature.ts";
import { AttachmentHandlers } from "./AttachmentHandlers.ts";
import { sweepAttachmentUploads } from "./AttachmentStore.ts";
import { ProviderRequestLog } from "./ProviderRequestExtension.ts";

export const AttachmentsFeature = {
  name: "attachments",
  extensionSources: [ProviderRequestLog.useSync((log) => log.extension)],
  extensionLayer: ProviderRequestLog.layer,
  documents: [],
  answered: [],
  steer: [],
  holdWakes: [],
  bootRepairs: [placed(RepairOrder.attachmentUploads, sweepAttachmentUploads)],
  closeHooks: [],
  reactors: [],
  keptWaits: { kinds: [], tools: [] },
  handlers: AttachmentHandlers,
  harnessLayer: Layer.empty,
  appLayer: Layer.empty,
} satisfies CairnFeature;
