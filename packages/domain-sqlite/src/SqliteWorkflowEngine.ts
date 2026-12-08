import { SqliteClient } from "@effect/sql-sqlite-node";
import { CurrentActivity, makeCurrentActivity } from "alchemy/WorkflowEncoding";
import { Duration, Effect, Layer } from "effect";
import { ClusterWorkflowEngine, SingleRunner } from "effect/cluster";
import { Digest } from "effect/crypto";
import { WorkflowEngine } from "effect/workflow";

type Engine = WorkflowEngine.WorkflowEngine["Service"];
const sagaEngine = (engine: Engine): Engine => {
  const steps: Engine = {
    ...engine,
    activityExecute: (activity, attempt) =>
      Effect.gen(function* () {
        const instance = yield* WorkflowEngine.WorkflowInstance;
        return yield* engine
          .activityExecute(activity, attempt)
          .pipe(
            Effect.provideService(
              CurrentActivity,
              makeCurrentActivity(
                instance.workflow._tag,
                instance.executionId,
                activity.name
              )
            )
          );
      }),
  };
  return {
    ...engine,
    register: (workflow, execute) =>
      engine.register(workflow, (payload, executionId) =>
        execute(payload, executionId).pipe(
          Effect.provideService(WorkflowEngine.WorkflowEngine, steps)
        )
      ),
  };
};

export const layerWorkflowEngine = (workflowsPath: string) =>
  Layer.effect(
    WorkflowEngine.WorkflowEngine,
    Effect.gen(function* () {
      return sagaEngine(yield* WorkflowEngine.WorkflowEngine);
    })
  ).pipe(
    Layer.provide(ClusterWorkflowEngine.layer),
    Layer.provide(
      SingleRunner.layer({
        runnerStorage: "memory",
        shardingConfig: {
          shardsPerGroup: 1,
          entityMessagePollInterval: Duration.seconds(1),
        },
      })
    ),
    Layer.provide([
      SqliteClient.layer({ filename: workflowsPath }),
      Digest.layerWebCrypto,
    ]),
    Layer.orDie
  );
