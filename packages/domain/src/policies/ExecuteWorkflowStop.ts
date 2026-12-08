import * as Domain from "@alchemy.run/domain";
import { Effect, Option } from "effect";

import { Approval, CancelApproval } from "../aggregates/Approval.ts";
import { Thread } from "../aggregates/Thread.ts";
import {
  NodeStopped,
  Workflow,
  WorkflowStopped,
} from "../aggregates/Workflow.ts";
import type { WorkflowState } from "../aggregates/Workflow.ts";
import type { NodeId, ThreadId } from "../Ids.ts";
import { PiHarnessPort } from "../Ports.ts";
import { policyRetry } from "./PolicyRetry.ts";
import { stopThreadsAsSystem } from "./StopThreads.ts";
import { liveNodeChildren } from "./WorkflowBudgetGuard.ts";

export class ExecuteWorkflowStop extends Domain.Policy(
  "ExecuteWorkflowStop",
  { from: Workflow, on: [NodeStopped, WorkflowStopped] },
  {
    description:
      "Carry out a workflow stop: a stopped node stops its child thread; a stopped workflow aborts its script if it began, cancels its launch approval if it still waits, and stops every live node's child.",
  }
) {}

export const nodeChild = (
  workflow: WorkflowState,
  nodeId: NodeId
): ReadonlyArray<ThreadId> =>
  workflow._tag === "Workflow"
    ? workflow.nodes
        .filter((node) => node.nodeId === nodeId)
        .flatMap((node) => Option.toArray(node.childThreadId))
    : [];

export const ExecuteWorkflowStopLive = ExecuteWorkflowStop.toLayer(
  Effect.gen(function* () {
    const harness = yield* PiHarnessPort;
    const approvals = yield* Approval;
    const threads = yield* Thread;
    const workflows = yield* Workflow;
    const stopChildren = stopThreadsAsSystem(threads, "ExecuteWorkflowStop");

    return Effect.fn("ExecuteWorkflowStop.handle")(function* ({
      source,
      event,
    }) {
      const workflow = yield* workflows.get(source);

      if (event._tag === "NodeStopped") {
        yield* stopChildren(nodeChild(workflow, event.nodeId));

        return;
      }

      if (event.started) {
        yield* harness
          .abort(event.threadId, {
            _tag: "WorkflowScript",
            workflowId: source.id,
          })
          .pipe(Effect.orDie);
      }

      yield* approvals.send(
        new CancelApproval({
          approvalId: event.approvalId,
          reason: "run_stopped",
        })
      );
      yield* stopChildren(liveNodeChildren(Option.some(workflow)));
    });
  }),
  { retry: policyRetry }
);
