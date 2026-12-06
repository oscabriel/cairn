import { Layer } from "effect";

import { bootRepair, placed, RepairOrder } from "../BootRepair.ts";
import type { CairnFeature } from "../brain/Feature.ts";
import { ExecutorExtension } from "./ExecutorExtension.ts";
import { ExecutorHandlers } from "./ExecutorHandlers.ts";
import { sweepUnfinishedExecutorRequests } from "./ExecutorSweep.ts";

export const ExecutorFeature = {
  name: "executor",
  extensionSources: [
    ExecutorExtension.useSync((executor) => executor.extension),
  ],
  extensionLayer: ExecutorExtension.layer,
  documents: [],
  answered: [],
  steer: [],
  holdWakes: [],
  bootRepairs: [
    placed(
      RepairOrder.executorSweep,
      bootRepair("executor-sweep", sweepUnfinishedExecutorRequests)
    ),
  ],
  closeHooks: [],
  reactors: [],
  keptWaits: { kinds: [], tools: [] },
  handlers: ExecutorHandlers,
  harnessLayer: Layer.empty,
  appLayer: Layer.empty,
} satisfies CairnFeature;
