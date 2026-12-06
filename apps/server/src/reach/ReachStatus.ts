import { Context, Effect, Layer, Option, Predicate, Ref } from "effect";

import type { PorchError } from "./PorchClient.ts";

export const PORCH_WIZARD_STAGE = "ops/wizards/phase-2.sh 2";

export type PorchState = "unknown" | "ready" | "not set up";

const isMissingBinary = (cause: unknown) =>
  Predicate.isTagged(cause, "PlatformError") &&
  Predicate.hasProperty(cause, "reason") &&
  Predicate.isTagged(cause.reason, "NotFound") &&
  Predicate.hasProperty(cause.reason, "method") &&
  cause.reason.method === "spawn";

export const isPorchNotSetUp = (failure: PorchError) =>
  failure.reason === "no-config" ||
  (failure.reason === "unavailable" && isMissingBinary(failure.cause));

export class ReachStatus extends Context.Service<
  ReachStatus,
  {
    readonly porch: Effect.Effect<PorchState>;
    porchNotSetUp(source: string, failure: PorchError): Effect.Effect<void>;
    readonly porchReady: Effect.Effect<void>;
  }
>()("cairn/server/reach/ReachStatus") {
  static readonly layer = Layer.effect(
    ReachStatus,
    Effect.gen(function* () {
      const state = yield* Ref.make<PorchState>("unknown");

      const porchNotSetUp = (source: string, failure: PorchError) =>
        Effect.gen(function* () {
          const before = yield* Ref.getAndSet(state, "not set up");

          if (before === "not set up") {
            return;
          }

          yield* Effect.logInfo(
            `porch is not set up; run ${PORCH_WIZARD_STAGE} to install it`
          ).pipe(
            Effect.annotateLogs({
              event: "reach_porch_not_set_up",
              porch: "not set up",
              source,
              operation: failure.operation,
              reason: failure.reason,
              wizard: PORCH_WIZARD_STAGE,
            })
          );
        });

      const porchReady = Effect.gen(function* () {
        const before = yield* Ref.getAndSet(state, "ready");

        if (before === "not set up") {
          yield* Effect.logInfo("porch is set up").pipe(
            Effect.annotateLogs({ event: "reach_porch_ready", porch: "ready" })
          );
        }
      });

      return ReachStatus.of({
        porch: Ref.get(state),
        porchNotSetUp,
        porchReady,
      });
    })
  );
}

export const unlessPorchNotSetUp = <A, R>(
  status: ReachStatus["Service"],
  source: string,
  call: Effect.Effect<A, PorchError, R>
) =>
  call.pipe(
    Effect.asSome,
    Effect.catchTag("PorchError", (failure) =>
      isPorchNotSetUp(failure)
        ? status
            .porchNotSetUp(source, failure)
            .pipe(Effect.as(Option.none<A>()))
        : Effect.fail(failure)
    )
  );
