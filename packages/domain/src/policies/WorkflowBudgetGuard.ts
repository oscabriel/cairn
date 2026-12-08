import * as Domain from "@alchemy.run/domain";
import { Effect, Option, Order } from "effect";

import { Thread } from "../aggregates/Thread.ts";
import { BudgetThresholdCrossed, Workflow } from "../aggregates/Workflow.ts";
import type { WorkflowState } from "../aggregates/Workflow.ts";
import type { ThreadId } from "../Ids.ts";
import { PiHarnessPort, requestIdOf } from "../Ports.ts";
import { WorkflowIndexView } from "../views/WorkflowIndexView.ts";
import { isLiveNode } from "../views/WorkflowStepsView.ts";
import { policyRetry } from "./PolicyRetry.ts";
import { makePushSender } from "./PushTargets.ts";
import { stopThreadsAsSystem } from "./StopThreads.ts";

export class WorkflowBudgetGuard extends Domain.Policy(
  "WorkflowBudgetGuard",
  { from: Workflow, on: [BudgetThresholdCrossed] },
  {
    description:
      "Act on a workflow's budget lines: past the soft line, tell the user's devices and leave the thread a passive notice; past the hard line, first abort the workflow script and stop its live node children, then tell the devices.",
  }
) {}

export const liveNodeChildren = (
  workflow: Option.Option<WorkflowState>
): ReadonlyArray<ThreadId> =>
  Option.match(workflow, {
    onNone: () => [],
    onSome: (state) =>
      state._tag === "Workflow"
        ? state.nodes
            .filter(isLiveNode)
            .flatMap((node) => Option.toArray(node.childThreadId))
            .toSorted(Order.String)
        : [],
  });

export const WorkflowBudgetGuardLive = WorkflowBudgetGuard.toLayer(
  Effect.gen(function* () {
    const harness = yield* PiHarnessPort;
    const threads = yield* Thread;
    const workflows = yield* WorkflowIndexView;
    const sendPush = yield* makePushSender;
    const stopChildren = stopThreadsAsSystem(threads, "WorkflowBudgetGuard");

    return Effect.fn("WorkflowBudgetGuard.handle")(function* ({
      source,
      event,
      envelope,
    }) {
      const push = sendPush(
        event.threadId,
        {
          _tag: "BudgetLineCrossed",
          workflowId: source.id,
          threadId: event.threadId,
          line: event.line,
        },
        requestIdOf(envelope, "budget-push")
      );

      if (event.line === "soft") {
        yield* push;
        yield* harness
          .deliverNote({
            threadId: event.threadId,
            requestId: requestIdOf(envelope, "budget-notice"),
            note: {
              _tag: "BudgetNotice",
              workflowId: source.id,
              line: event.line,
              budget: event.budget,
              spent: event.spent,
            },
            wake: false,
          })
          .pipe(Effect.orDie);
        return;
      }

      yield* harness
        .abort(event.threadId, {
          _tag: "WorkflowScript",
          workflowId: source.id,
        })
        .pipe(Effect.orDie);

      const workflow = yield* workflows.get(source).pipe(Effect.orDie);

      yield* stopChildren(liveNodeChildren(workflow));
      yield* push;
    });
  }),
  { retry: policyRetry }
);
