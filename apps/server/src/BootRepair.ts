import { Effect } from "effect";

export const RepairOrder = {
  attachmentUploads: 100,
  executorSweep: 200,
  subagentRows: 300,
  subagentTitles: 310,
  spendReconcile: 400,
  budget: 410,
  cancelAbandonedApprovals: 500,
  expireLapsedApprovals: 510,
  crashLimit: 600,
  childWorkspaces: 700,
  scratchFolders: 800,
  resumeLaunches: 900,
  checkpoints: 1000,
  portalReconcile: 1100,
  portalSweep: 1110,
  eventReactors: 1200,
} as const;

export interface BootRepair<R> {
  readonly name: string;
  readonly repair: Effect.Effect<void, never, R>;
}

export interface PlacedRepair<R> extends BootRepair<R> {
  readonly at: number;
}

export const bootRepair = <E, R>(
  name: string,
  repair: Effect.Effect<void, E, R>
): BootRepair<R> => ({
  name,
  repair: repair.pipe(
    Effect.catchCause((cause) =>
      Effect.logError("boot repair failed").pipe(
        Effect.annotateLogs({
          event: "boot_repair_failed",
          repair: name,
          cause: String(cause),
        })
      )
    )
  ),
});

export const placed = <R>(
  at: number,
  repair: BootRepair<R>
): PlacedRepair<R> => ({
  ...repair,
  at,
});
