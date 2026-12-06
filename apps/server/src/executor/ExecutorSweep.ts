import { Context, Duration, Effect, Layer, Option, Schedule } from "effect";

import { Brain } from "../brain/Brain.ts";
import { unfinishedExecutorRequests } from "./ExecutorExtension.ts";
import type { UnfinishedRequest } from "./ExecutorExtension.ts";
import { ExecutorLink } from "./ExecutorLink.ts";
import { declineOutcome } from "./ExecutorReply.ts";

const SWEEP_WAIT = Duration.seconds(5);

const EXECUTOR_APPROVAL_WINDOW = Duration.minutes(10);

export interface SweepReport {
  readonly found: number;
  readonly declined: number;
  readonly deferred: number;
}

export class ExecutorSweep extends Context.Service<
  ExecutorSweep,
  {
    readonly sweep: Effect.Effect<SweepReport>;
    declineEach(
      requests: ReadonlyArray<UnfinishedRequest>
    ): Effect.Effect<SweepReport>;
  }
>()("cairn/server/executor/ExecutorSweep") {
  static readonly layerNoDeps = Layer.effect(
    ExecutorSweep,
    Effect.gen(function* () {
      const link = yield* ExecutorLink;
      const brain = yield* Effect.serviceOption(Brain);
      const layerScope = yield* Effect.scope;

      yield* Effect.logInfo("Executor sweep mode").pipe(
        Effect.annotateLogs({
          event: "executor_sweep_mode",
          mode: Option.isSome(brain) ? "brain" : "none",
        })
      );

      const decline = (request: UnfinishedRequest) =>
        link
          .call("resume", {
            requestId: request.requestId,
            response: { action: "decline" },
          })
          .pipe(
            Effect.map((reply) => declineOutcome(reply.structured)),
            Effect.tap((outcome) =>
              Effect.logInfo("Executor request declined at boot").pipe(
                Effect.annotateLogs({
                  event: "executor_sweep_declined",
                  requestId: request.requestId,
                  approvalId: request.approvalId,
                  outcome,
                })
              )
            ),
            Effect.as(true),
            Effect.orElseSucceed(() => false)
          );

      const retryLater = (request: UnfinishedRequest) =>
        decline(request).pipe(
          Effect.filterOrFail((done) => done),
          Effect.retry(
            Schedule.min([
              Schedule.exponential(Duration.seconds(5)),
              Schedule.spaced(Duration.minutes(1)),
            ]).pipe(Schedule.upTo({ duration: EXECUTOR_APPROVAL_WINDOW }))
          ),
          Effect.ignore
        );

      const declineEach = Effect.fn("ExecutorSweep.declineEach")(function* (
        found: ReadonlyArray<UnfinishedRequest>
      ): Effect.fn.Return<SweepReport> {
        if (found.length === 0) {
          return { found: 0, declined: 0, deferred: 0 };
        }

        yield* Effect.logWarning(
          "Executor requests left by a restart are being declined"
        ).pipe(
          Effect.annotateLogs({
            event: "executor_sweep",
            count: found.length,
          })
        );

        const results = yield* Effect.forEach(
          found,
          (request) =>
            decline(request).pipe(
              Effect.timeoutOption(SWEEP_WAIT),
              Effect.map((done) => ({
                request,
                done: Option.getOrElse(done, () => false),
              }))
            ),
          { concurrency: "unbounded" }
        );

        const deferred = results.filter((result) => !result.done);

        for (const { request } of deferred) {
          yield* retryLater(request).pipe(Effect.forkIn(layerScope));
        }

        return {
          found: found.length,
          declined: found.length - deferred.length,
          deferred: deferred.length,
        };
      });

      const unfinished = Option.match(brain, {
        onNone: () => Effect.succeed<ReadonlyArray<UnfinishedRequest>>([]),
        onSome: (service) =>
          unfinishedExecutorRequests.pipe(
            Effect.provideService(Brain, service),
            Effect.tapError((failure) =>
              Effect.logWarning(
                "the Executor sweep could not read approvals"
              ).pipe(
                Effect.annotateLogs({
                  event: "executor_sweep_failed",
                  cause: failure.message,
                })
              )
            ),
            Effect.orElseSucceed((): ReadonlyArray<UnfinishedRequest> => [])
          ),
      });

      const sweep = Effect.flatMap(unfinished, declineEach).pipe(
        Effect.withSpan("ExecutorSweep.sweep")
      );

      return ExecutorSweep.of({ sweep, declineEach });
    })
  );
}

export const sweepUnfinishedExecutorRequests = ExecutorSweep.use(
  (sweeper) => sweeper.sweep
);
