import * as Domain from "@alchemy.run/domain";
import { Effect, Option, Order } from "effect";

import { Approval, CancelApproval } from "../aggregates/Approval.ts";
import { RunSettled, Thread } from "../aggregates/Thread.ts";
import {
  CarryLaunch,
  DeclineWorkflow,
  Workflow,
} from "../aggregates/Workflow.ts";
import type { RunId } from "../Ids.ts";
import { skipBecause } from "../Skip.ts";
import {
  isUnstarted,
  launchRunKey,
  LaunchRunWorkflowsView,
} from "../views/LaunchRunWorkflowsView.ts";
import type {
  LaunchRunWorkflow,
  LaunchRunWorkflows,
} from "../views/LaunchRunWorkflowsView.ts";
import { policyRetry } from "./PolicyRetry.ts";

export class LaunchRunWatcher extends Domain.Policy(
  "LaunchRunWatcher",
  { from: Thread, on: [RunSettled] },
  {
    description:
      "When a run settles and a later run continues it, carry each workflow it proposed or had approved but never began on to that run. When a run settles and ends the turn, cancel the launch approval still waiting on each workflow it proposed, then decline every workflow it proposed or had approved but never began, so a retry after a crash between the two still finds the workflow unstarted.",
  }
) {}

export const unstartedWorkflows = (
  launched: Option.Option<LaunchRunWorkflows>
): ReadonlyArray<LaunchRunWorkflow> =>
  Option.match(launched, {
    onNone: () => [],
    onSome: (view) =>
      view.workflows
        .filter(isUnstarted)
        .toSorted((left, right) =>
          Order.String(left.workflowId, right.workflowId)
        ),
  });

export const LaunchRunWatcherLive = LaunchRunWatcher.toLayer(
  Effect.gen(function* () {
    const workflows = yield* Workflow;
    const approvals = yield* Approval;
    const launched = yield* LaunchRunWorkflowsView;

    const decline = Effect.fn("LaunchRunWatcher.decline")(function* (
      workflow: LaunchRunWorkflow
    ) {
      if (workflow.status === "proposed") {
        yield* approvals.send(
          new CancelApproval({
            approvalId: workflow.approvalId,
            reason: "run_stopped",
          })
        );
      }

      yield* workflows
        .send(
          new DeclineWorkflow({
            workflowId: workflow.workflowId,
            reason: "run_stopped",
          })
        )
        .pipe(
          Effect.catchTags({
            WorkflowNotFound: skipBecause("workflow to decline is gone"),
            InvalidWorkflowTransition: skipBecause("workflow moved on first"),
          })
        );
    });

    const carry = Effect.fn("LaunchRunWatcher.carry")(function* (
      workflow: LaunchRunWorkflow,
      from: RunId,
      to: RunId
    ) {
      yield* workflows
        .send(new CarryLaunch({ workflowId: workflow.workflowId, from, to }))
        .pipe(
          Effect.catchTag(
            "WorkflowNotFound",
            skipBecause("workflow to carry is gone")
          )
        );
    });

    return Effect.fn("LaunchRunWatcher.handle")(function* ({ source, event }) {
      const view = yield* launched
        .get(launchRunKey(source.id, event.runId))
        .pipe(Effect.orDie);
      const unstarted = unstartedWorkflows(view);

      yield* Option.match(event.continuedBy, {
        onSome: (successor) =>
          Effect.forEach(
            unstarted,
            (workflow) => carry(workflow, event.runId, successor),
            { discard: true }
          ),
        onNone: () => Effect.forEach(unstarted, decline, { discard: true }),
      });
    });
  }),
  { retry: policyRetry }
);
