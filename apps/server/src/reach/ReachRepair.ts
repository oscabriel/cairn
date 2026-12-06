import { Effect } from "effect";

import type { BootRepair } from "../BootRepair.ts";
import { bootRepair } from "../BootRepair.ts";
import { shutdownHook } from "../Shutdown.ts";
import { Portals } from "./Portals.ts";

export const portalReconcile = bootRepair(
  "portal reconcile",
  Portals.use((portals) => portals.reconcile).pipe(Effect.asVoid)
);

export const startPortalSweep: BootRepair<Portals> = {
  name: "start portal sweep",
  repair: Portals.use((portals) => portals.startSweeper),
};

export const stopPortalSweep = shutdownHook(
  "stop portal sweep",
  Portals.use((portals) => portals.stopSweeper)
);
