import { Effect, Layer } from "effect";

import type { CairnFeature } from "../brain/Feature.ts";
import { WorkflowsDoc } from "../brain/WorkflowsDoc.ts";
import { ModelSpecs } from "../models/ModelSpecs.ts";
import { Recipes } from "./recipes/Recipes.ts";
import { STOPPER_TASK, workflowBudgetReactor } from "./WorkflowBudget.ts";
import { WorkflowHandlers } from "./WorkflowHandlers.ts";
import { LAUNCH_WATCH_TASK, launchAnswered } from "./WorkflowLaunch.ts";
import { WorkflowPlan } from "./WorkflowPlan.ts";
import { WorkflowBudgetPush, WorkflowPushes } from "./WorkflowPushes.ts";
import { Workflows } from "./Workflows.ts";
import { WorkflowStops } from "./WorkflowStop.ts";
import { AGENT_TOOL, VERIFY_TOOL, WATCH_TASK } from "./WorkflowTools.ts";

export const WorkflowsFeature = {
  name: "workflows",
  extensionSources: [Workflows.useSync((workflows) => workflows.extension)],
  extensionLayer: Workflows.layer.pipe(
    Layer.provide(ModelSpecs.layerNoDeps),
    Layer.provide(WorkflowPushes.layer)
  ),
  documents: [WorkflowsDoc],
  answered: [Effect.succeed(launchAnswered)],
  steer: [],
  holdWakes: [],
  bootRepairs: [],
  closeHooks: [],
  reactors: [workflowBudgetReactor],
  keptWaits: {
    kinds: [WATCH_TASK, STOPPER_TASK, LAUNCH_WATCH_TASK],
    tools: [AGENT_TOOL, VERIFY_TOOL],
  },
  handlers: WorkflowHandlers.layer.pipe(Layer.provide(Recipes.layer)),
  harnessLayer: WorkflowStops.layer,
  appLayer: Layer.mergeAll(WorkflowPlan.layer, WorkflowBudgetPush),
} satisfies CairnFeature;
