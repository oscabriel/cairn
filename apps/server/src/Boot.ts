import { Clock, Duration, Effect, Fiber, Layer } from "effect";

import { Health } from "./http/Health.ts";
import { ShellProjector } from "./shell/ShellProjector.ts";
import type { ReconcileReport } from "./shell/ShellProjector.ts";

export interface BootSteps<Repairs, Resume> {
  readonly repairs: Effect.Effect<void, never, Repairs>;
  readonly resume: Effect.Effect<void, never, Resume>;
}

export interface BootReport {
  readonly repairsMs: number;
  readonly resumeMs: number;
  readonly reconcileMs: number;
  readonly totalMs: number;
  readonly reconcile: ReconcileReport;
}

export const BOOT_SLOW_AFTER = Duration.seconds(30);

const timed = <A, E, R>(step: string, effect: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const started = yield* Clock.currentTimeMillis;

    const watchdog = yield* Effect.logWarning(`boot ${step} is slow`).pipe(
      Effect.annotateLogs({
        event: "boot_slow",
        step,
        afterMs: Duration.toMillis(BOOT_SLOW_AFTER),
      }),
      Effect.delay(BOOT_SLOW_AFTER),
      Effect.forkChild
    );

    const value = yield* effect.pipe(
      Effect.ensuring(Fiber.interrupt(watchdog))
    );

    const ms = (yield* Clock.currentTimeMillis) - started;

    yield* Effect.logInfo(`boot ${step} ${ms}`).pipe(
      Effect.annotateLogs({ event: "boot_step", step, ms })
    );

    return [value, ms] as const;
  });

export const runBoot = Effect.fn("Boot.run")(function* <Repairs, Resume>(
  steps: BootSteps<Repairs, Resume>
) {
  const health = yield* Health;
  const projector = yield* ShellProjector;
  const started = yield* Clock.currentTimeMillis;

  yield* Effect.logInfo("boot").pipe(
    Effect.annotateLogs({ event: "boot_started" })
  );

  const [, repairsMs] = yield* timed("repairs", steps.repairs);
  const [, resumeMs] = yield* timed("resume", steps.resume);

  const [reconcile, reconcileMs] = yield* timed(
    "reconcile",
    projector.reconcile
  );

  yield* health.markReady;

  const totalMs = (yield* Clock.currentTimeMillis) - started;

  yield* Effect.logInfo("ready").pipe(
    Effect.annotateLogs({
      event: "ready",
      ms: totalMs,
      threads: reconcile.threads,
      live: reconcile.live,
      patched: reconcile.patched,
    })
  );

  return { repairsMs, resumeMs, reconcileMs, totalMs, reconcile };
});

export const BootLayer = <Repairs, Resume>(steps: BootSteps<Repairs, Resume>) =>
  Layer.effectDiscard(Effect.asVoid(runBoot(steps)));
