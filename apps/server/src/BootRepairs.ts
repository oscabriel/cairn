import { Effect } from "effect";

import { bootRepair, placed, RepairOrder } from "./BootRepair.ts";
import type { PlacedRepair } from "./BootRepair.ts";
import { endCrashLoopedTasks } from "./brain/CrashLimit.ts";
import type { KeptWaits } from "./brain/CrashLimit.ts";
import { startEventReactors } from "./brain/EventReactors.ts";
import type { CairnFeature, Registered } from "./brain/Feature.ts";
import { FEATURES } from "./Features.ts";
import type { Feature } from "./Features.ts";
import { CheckpointCapture } from "./git/CheckpointCapture.ts";
import { repairScratchFoldersAtBoot } from "./projects/ScratchProject.ts";
import { ThreadLaunch } from "./threads/ThreadLaunch.ts";

export const keptWaitsOf = (
  features: ReadonlyArray<CairnFeature>
): KeptWaits => ({
  kinds: new Set(features.flatMap((feature) => feature.keptWaits.kinds)),
  tools: new Set(features.flatMap((feature) => feature.keptWaits.tools)),
});

export const KEPT_WAITS: KeptWaits = keptWaitsOf(FEATURES);

const brainRepairs = (keptWaits: KeptWaits) => [
  placed(
    RepairOrder.crashLimit,
    bootRepair("crash limit", endCrashLoopedTasks(keptWaits))
  ),
  placed(
    RepairOrder.scratchFolders,
    bootRepair("scratch folder repair", repairScratchFoldersAtBoot)
  ),
  placed(
    RepairOrder.resumeLaunches,
    bootRepair(
      "resume interrupted launches",
      ThreadLaunch.use((launcher) => launcher.resumePending)
    )
  ),
  placed(
    RepairOrder.checkpoints,
    bootRepair(
      "checkpoint repair",
      CheckpointCapture.use((capture) => capture.repair)
    )
  ),
  placed(RepairOrder.eventReactors, startEventReactors),
];

type RepairServices =
  | (ReturnType<typeof brainRepairs>[number] extends PlacedRepair<infer R>
      ? R
      : never)
  | (Registered<Feature, "bootRepairs"> extends PlacedRepair<infer R>
      ? R
      : never);

export const bootRepairsOf = (
  features: ReadonlyArray<Feature>
): ReadonlyArray<PlacedRepair<RepairServices>> =>
  [
    ...brainRepairs(keptWaitsOf(features)),
    ...features.flatMap(
      (feature): ReadonlyArray<Registered<Feature, "bootRepairs">> =>
        feature.bootRepairs
    ),
  ].toSorted((a, b) => a.at - b.at);

export const bootRepairs = bootRepairsOf(FEATURES);

export const runBootRepairs = Effect.forEach(
  bootRepairs,
  (entry) =>
    entry.repair.pipe(
      Effect.tap(() =>
        Effect.logInfo("boot repair done").pipe(
          Effect.annotateLogs({ event: "boot_repair", repair: entry.name })
        )
      )
    ),
  { discard: true }
);
