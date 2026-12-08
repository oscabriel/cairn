import * as Domain from "@alchemy.run/domain";
import { Effect, Option, Schema } from "effect";

import { Thread } from "../aggregates/Thread.ts";
import type { WorkflowNode, WorkflowState } from "../aggregates/Workflow.ts";
import { WorkflowRecord } from "../aggregates/Workflow.ts";
import { AuthMiddleware, Forbidden } from "../Auth.ts";
import { NodeId, WorkflowId } from "../Ids.ts";
import { isNodeStatusFinal, NonNegativeInt, Title } from "../Types.ts";
import { replaceOrAppend } from "./Lines.ts";
import { readBrainWide } from "./ReadAccess.ts";
import { WorkflowIndexView } from "./WorkflowIndexView.ts";

export const PhaseState = Schema.Literals(["pending", "running", "done"]);

export type PhaseState = typeof PhaseState.Type;

export const PhaseStep = Schema.Struct({
  title: Title,
  state: PhaseState,
  nodeIds: Schema.Array(NodeId),
});

export type PhaseStep = typeof PhaseStep.Type;

export const WorkflowStep = Schema.Struct({
  workflowId: WorkflowId,
  workflow: WorkflowRecord,
  phases: Schema.Array(PhaseStep),
  nodeCount: NonNegativeInt,
  liveNodeCount: NonNegativeInt,
  stoppable: Schema.Boolean,
  stoppableNodeIds: Schema.Array(NodeId),
});

export type WorkflowStep = typeof WorkflowStep.Type;

export const WorkflowSteps = Schema.Struct({
  workflows: Schema.Array(WorkflowStep),
});

export type WorkflowSteps = typeof WorkflowSteps.Type;

export const isLiveNode = (node: WorkflowNode): boolean =>
  !isNodeStatusFinal(node.status);

const phaseState = (nodes: ReadonlyArray<WorkflowNode>): PhaseState => {
  if (nodes.length === 0) {
    return "pending";
  }

  return nodes.some(isLiveNode) ? "running" : "done";
};

const phaseStep = (
  title: Title,
  nodes: ReadonlyArray<WorkflowNode>
): PhaseStep => {
  const inPhase = nodes.filter((node) =>
    Option.exists(node.phase, (phase) => phase === title)
  );

  return {
    title,
    state: phaseState(inPhase),
    nodeIds: inPhase.map((node) => node.nodeId),
  };
};

export const workflowStep = (
  workflowId: WorkflowId,
  workflow: WorkflowRecord
): WorkflowStep => {
  const liveNodes = workflow.nodes.filter(isLiveNode);
  const running = workflow.status === "running";

  return {
    workflowId,
    workflow,
    phases: workflow.phases.map((title) => phaseStep(title, workflow.nodes)),
    nodeCount: workflow.nodes.length,
    liveNodeCount: liveNodes.length,
    stoppable: running || workflow.status === "approved",
    stoppableNodeIds: running ? liveNodes.map((node) => node.nodeId) : [],
  };
};

const threadOf = (state: WorkflowState | null) =>
  state !== null && state._tag === "Workflow"
    ? Thread.ref(state.threadId)
    : undefined;

export class WorkflowStepsView extends Domain.View(
  "WorkflowStepsView",
  {
    from: [WorkflowIndexView],
    key: Thread,
    middleware: [AuthMiddleware],
    rejects: [Forbidden],
    state: WorkflowSteps,
    initial: { workflows: [] },
    keyOf: {
      WorkflowIndexView: ({ state }) => threadOf(state),
    },
    evolve: {
      WorkflowIndexView: (steps, _event, { source, state }) =>
        state !== null && state._tag === "Workflow"
          ? {
              workflows: replaceOrAppend(
                steps.workflows,
                (step) => step.workflowId === source.id,
                workflowStep(source.id, state)
              ),
            }
          : steps,
    },
  },
  {
    description:
      "A thread's steps panel: each workflow it proposed, with its status, frozen envelope and call sites, phases, node ledger with spend, totals, and what Stop may target.",
  }
) {}

export const WorkflowStepsViewLive = WorkflowStepsView.toLayer(
  Effect.succeed(() => readBrainWide())
);
