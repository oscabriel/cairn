import { Layer } from "effect";

import { bootRepair, placed, RepairOrder } from "../BootRepair.ts";
import type { CairnFeature } from "../brain/Feature.ts";
import {
  cancelAbandonedApprovalsAtBoot,
  expireLapsedApprovalsAtBoot,
} from "./ApprovalLedger.ts";
import { askUserSource } from "./AskUserTool.ts";

export const ApprovalsFeature = {
  name: "approvals",
  extensionSources: [askUserSource],
  extensionLayer: Layer.empty,
  documents: [],
  answered: [],
  steer: [],
  holdWakes: [],
  bootRepairs: [
    placed(
      RepairOrder.cancelAbandonedApprovals,
      bootRepair("cancel abandoned approvals", cancelAbandonedApprovalsAtBoot)
    ),
    placed(
      RepairOrder.expireLapsedApprovals,
      bootRepair("expire lapsed approvals", expireLapsedApprovalsAtBoot)
    ),
  ],
  closeHooks: [],
  reactors: [],
  keptWaits: { kinds: [], tools: [] },
  handlers: Layer.empty,
  harnessLayer: Layer.empty,
  appLayer: Layer.empty,
} satisfies CairnFeature;
