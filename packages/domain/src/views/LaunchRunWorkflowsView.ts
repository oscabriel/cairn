import * as Domain from "@alchemy.run/domain";
import { Schema } from "effect";

import type { WorkflowState } from "../aggregates/Workflow.ts";
import { WorkflowStatus } from "../aggregates/Workflow.ts";
import { ApprovalId, WorkflowId } from "../Ids.ts";
import type { RunId, ThreadId } from "../Ids.ts";
import { TrimmedNonEmptyString } from "../Types.ts";
import { replaceOrAppend } from "./Lines.ts";
import { WorkflowIndexView } from "./WorkflowIndexView.ts";

export const LaunchRunKey = TrimmedNonEmptyString.pipe(
  Schema.brand("LaunchRunKey")
);

export type LaunchRunKey = typeof LaunchRunKey.Type;

export const launchRunKey = (threadId: ThreadId, runId: RunId): LaunchRunKey =>
  LaunchRunKey.make(`${threadId}:${runId}`);

export const LaunchRunWorkflow = Schema.Struct({
  workflowId: WorkflowId,
  approvalId: ApprovalId,
  status: WorkflowStatus,
});

export type LaunchRunWorkflow = typeof LaunchRunWorkflow.Type;

export const LaunchRunWorkflows = Schema.Struct({
  workflows: Schema.Array(LaunchRunWorkflow),
});

export type LaunchRunWorkflows = typeof LaunchRunWorkflows.Type;

export const isUnstarted = (workflow: LaunchRunWorkflow): boolean =>
  workflow.status === "proposed" || workflow.status === "approved";

const launchRunOf = (state: WorkflowState | null) =>
  state !== null && state._tag === "Workflow"
    ? launchRunKey(state.threadId, state.launchRunId)
    : undefined;

export class LaunchRunWorkflowsView extends Domain.View(
  "LaunchRunWorkflowsView",
  {
    from: [WorkflowIndexView],
    key: LaunchRunKey,
    state: LaunchRunWorkflows,
    initial: { workflows: [] },
    keyOf: {
      WorkflowIndexView: ({ state }) => launchRunOf(state),
    },
    evolve: {
      WorkflowIndexView: (view, _event, { source, state }) =>
        state !== null && state._tag === "Workflow"
          ? {
              workflows: replaceOrAppend(
                view.workflows,
                (workflow) => workflow.workflowId === source.id,
                {
                  workflowId: source.id,
                  approvalId: state.approvalId,
                  status: state.status,
                }
              ),
            }
          : view,
    },
  },
  {
    description:
      "The workflows each run proposed, by its thread and run id, so a run that settles can decline the ones it never started.",
  }
) {}
