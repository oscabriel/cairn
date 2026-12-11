import * as Domain from "@alchemy.run/domain";

import { Workflow, WorkflowState } from "../aggregates/Workflow.ts";

const evolveWorkflow = Workflow.definition.evolve;

export class WorkflowIndexView extends Domain.View(
  "WorkflowIndexView",
  {
    from: [Workflow],
    key: Workflow,
    state: WorkflowState,
    initial: { _tag: "Absent" },
    evolve: {
      WorkflowProposed: (workflow, event, { envelope, source }) =>
        evolveWorkflow.WorkflowProposed(workflow, event, {
          ...envelope,
          id: source.id,
        }),
      WorkflowApproved: (workflow, event, { envelope, source }) =>
        evolveWorkflow.WorkflowApproved(workflow, event, {
          ...envelope,
          id: source.id,
        }),
      WorkflowDeclined: (workflow, event, { envelope, source }) =>
        evolveWorkflow.WorkflowDeclined(workflow, event, {
          ...envelope,
          id: source.id,
        }),
      WorkflowStarted: (workflow, event, { envelope, source }) =>
        evolveWorkflow.WorkflowStarted(workflow, event, {
          ...envelope,
          id: source.id,
        }),
      LaunchCarried: (workflow, event, { envelope, source }) =>
        evolveWorkflow.LaunchCarried(workflow, event, {
          ...envelope,
          id: source.id,
        }),
      PhaseAdded: (workflow, event, { envelope, source }) =>
        evolveWorkflow.PhaseAdded(workflow, event, {
          ...envelope,
          id: source.id,
        }),
      NodeReserved: (workflow, event, { envelope, source }) =>
        evolveWorkflow.NodeReserved(workflow, event, {
          ...envelope,
          id: source.id,
        }),
      NodeSettled: (workflow, event, { envelope, source }) =>
        evolveWorkflow.NodeSettled(workflow, event, {
          ...envelope,
          id: source.id,
        }),
      SpendRecorded: (workflow, event, { envelope, source }) =>
        evolveWorkflow.SpendRecorded(workflow, event, {
          ...envelope,
          id: source.id,
        }),
      BudgetThresholdCrossed: (workflow, event, { envelope, source }) =>
        evolveWorkflow.BudgetThresholdCrossed(workflow, event, {
          ...envelope,
          id: source.id,
        }),
      NodeStopped: (workflow, event, { envelope, source }) =>
        evolveWorkflow.NodeStopped(workflow, event, {
          ...envelope,
          id: source.id,
        }),
      WorkflowFinished: (workflow, event, { envelope, source }) =>
        evolveWorkflow.WorkflowFinished(workflow, event, {
          ...envelope,
          id: source.id,
        }),
      WorkflowStopped: (workflow, event, { envelope, source }) =>
        evolveWorkflow.WorkflowStopped(workflow, event, {
          ...envelope,
          id: source.id,
        }),
    },
  },
  {
    description:
      "One workflow's ledger, folded from its events, for the views and policies that route it to its thread or launch run.",
  }
) {}
