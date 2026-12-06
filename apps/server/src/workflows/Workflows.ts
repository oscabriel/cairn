import { Context, Effect, FileSystem, Layer, Option, Result } from "effect";

import { runnerOf } from "../brain/Durable.ts";
import type { CairnExtension } from "../brain/Extensions.ts";
import { ModelSpecs } from "../models/ModelSpecs.ts";
import { SettingsStore } from "../models/SettingsStore.ts";
import { defaultBudgetAccess } from "../usage/DefaultBudget.ts";
import type { DefaultBudgetAccess } from "../usage/DefaultBudget.ts";
import { Recipes } from "./recipes/Recipes.ts";
import { HOLD_RETRY_MILLIS, NO_BUDGET_PUSH } from "./WorkflowBudget.ts";
import type { BudgetPushSink } from "./WorkflowBudget.ts";
import { WorkflowPlan } from "./WorkflowPlan.ts";
import { NO_PROJECT_RECIPES } from "./WorkflowPlanTool.ts";
import type { PlanAccess } from "./WorkflowPlanTool.ts";
import { WorkflowPushes } from "./WorkflowPushes.ts";
import {
  NO_HOLD,
  NO_WORKFLOW_FAULTS,
  workflowExtension,
} from "./WorkflowTools.ts";
import type { ModelResolver, ResolvedNodeModel } from "./WorkflowTools.ts";

export const planAccess = (
  plan: WorkflowPlan["Service"],
  recipes: Option.Option<Recipes["Service"]>,
  defaults: DefaultBudgetAccess,
  context: Context.Context<never>
): PlanAccess => {
  const run = Effect.runPromiseWith(context);

  return {
    dryRun: async (source, input) =>
      await run(
        plan
          .validate(source, input)
          .pipe(
            Effect.result,
            Effect.map(Result.mapError((error) => error.message))
          )
      ),
    projectRecipe: Option.match(recipes, {
      onNone: () => NO_PROJECT_RECIPES,
      onSome: (found) => async (root: string, name: string) =>
        await run(found.source(root, name)),
    }),
    defaults,
  };
};

export class Workflows extends Context.Service<
  Workflows,
  { readonly extension: CairnExtension }
>()("cairn/server/workflows/Workflows") {
  static readonly layer = Layer.effect(
    Workflows,
    Effect.gen(function* () {
      const specs = yield* ModelSpecs;
      const files = yield* Effect.serviceOption(FileSystem.FileSystem);

      const recipes = yield* Option.match(files, {
        onNone: () => Effect.succeed(Option.none<Recipes["Service"]>()),
        onSome: (fs) =>
          Recipes.make.pipe(
            Effect.provideService(FileSystem.FileSystem, fs),
            Effect.asSome
          ),
      });

      const context = yield* Effect.context();
      const run = Effect.runPromiseWith(context);
      const outbox = yield* Effect.serviceOption(WorkflowPushes);

      const push = Option.match(outbox, {
        onNone: (): BudgetPushSink => NO_BUDGET_PUSH,
        onSome:
          (pushes): BudgetPushSink =>
          async (each) => {
            await run(pushes.send(each));
          },
      });

      const resolveModel: ModelResolver = async (spec) =>
        await run(
          specs.resolve(spec).pipe(
            Effect.map((resolved): ResolvedNodeModel => ({
              spec: resolved.spec,
              provider: resolved.model.provider,
              modelId: resolved.model.modelId,
              thinkingLevel: Option.fromNullOr(resolved.thinkingLevel),
            })),
            Effect.mapError((error) => error.message),
            Effect.result
          )
        );

      return Workflows.of({
        extension: workflowExtension({
          run: runnerOf(context),
          resolveModel,
          plan: planAccess(
            yield* WorkflowPlan,
            recipes,
            defaultBudgetAccess(yield* SettingsStore, context),
            context
          ),
          faults: NO_WORKFLOW_FAULTS,
          hold: NO_HOLD,
          holdRetryMillis: HOLD_RETRY_MILLIS,
          push,
        }),
      });
    })
  ).pipe(Layer.provide(WorkflowPlan.layer));
}
