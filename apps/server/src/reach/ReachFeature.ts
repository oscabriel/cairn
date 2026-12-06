import { Layer } from "effect";

import { placed, RepairOrder } from "../BootRepair.ts";
import { ExtensionOrder } from "../brain/Extensions.ts";
import type { CairnFeature } from "../brain/Feature.ts";
import { PortalHandlers } from "./PortalHandlers.ts";
import { ReachTools } from "./ReachExtension.ts";
import { ReachHandlers } from "./ReachHandlers.ts";
import {
  portalReconcile,
  startPortalSweep,
  stopPortalSweep,
} from "./ReachRepair.ts";

export const ReachFeature = {
  name: "reach",
  extensionSources: [ReachTools.useSync((reach) => reach.extension)],
  extensionLayer: ReachTools.layerAt(ExtensionOrder.reach),
  documents: [],
  answered: [],
  steer: [],
  holdWakes: [],
  bootRepairs: [
    placed(RepairOrder.portalReconcile, portalReconcile),
    placed(RepairOrder.portalSweep, startPortalSweep),
  ],
  closeHooks: [stopPortalSweep],
  reactors: [],
  keptWaits: { kinds: [], tools: [] },
  handlers: Layer.mergeAll(PortalHandlers, ReachHandlers),
  harnessLayer: Layer.empty,
  appLayer: Layer.empty,
} satisfies CairnFeature;
