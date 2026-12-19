import * as Domain from "@alchemy.run/domain";
import { Effect, Option, Order } from "effect";

import { Approval, CancelApproval } from "../aggregates/Approval.ts";
import { StopRequested, Thread } from "../aggregates/Thread.ts";
import type { ThreadState } from "../aggregates/Thread.ts";
import type { ThreadId } from "../Ids.ts";
import {
  BridgeStopPort,
  HandPort,
  PeerDelegationPort,
  PiHarnessPort,
} from "../Ports.ts";
import type { SubagentStopPolicy } from "../Types.ts";
import { isLiveChild, ThreadDetailView } from "../views/ThreadDetailView.ts";
import type { ThreadDetail } from "../views/ThreadDetailView.ts";
import { policyRetry } from "./PolicyRetry.ts";
import { stopThreadsAsSystem } from "./StopThreads.ts";

export class ExecuteStop extends Domain.Policy(
  "ExecuteStop",
  { from: Thread, on: [StopRequested] },
  {
    description:
      "Carry out a stop: abort the conversation, keeping its queued inputs held unless the thread is archived or deleted (an archive, a refresh or a delete drops them), and fire the bridge stop, or ask the peer brain that runs the thread, or the hand, whose run settles as stopped only when the hand has confirmed it; cancel its pending approvals; and stop its live children when the stop asks for that.",
  }
) {}

const pendingApprovals = (detail: Option.Option<ThreadDetail>) =>
  Option.match(detail, {
    onNone: () => [],
    onSome: (view) =>
      view.approvals
        .filter((line) => line.approval.status === "pending")
        .map((line) => line.approvalId),
  });

export const liveChildrenToStop = (
  detail: Option.Option<ThreadDetail>,
  subagents: SubagentStopPolicy
): ReadonlyArray<ThreadId> =>
  subagents === "stop"
    ? Option.match(detail, {
        onNone: () => [],
        onSome: (view) =>
          view.children
            .filter(isLiveChild)
            .map((child) => child.threadId)
            .toSorted(Order.String),
      })
    : [];

export const keepsQueue = (thread: ThreadState): boolean =>
  thread._tag === "Thread" && !thread.archived && !thread.deleted;

export const ExecuteStopLive = ExecuteStop.toLayer(
  Effect.gen(function* () {
    const harness = yield* PiHarnessPort;
    const bridge = yield* BridgeStopPort;
    const peers = yield* PeerDelegationPort;
    const hands = yield* HandPort;
    const approvals = yield* Approval;
    const threads = yield* Thread;
    const details = yield* ThreadDetailView;
    const stopChildren = stopThreadsAsSystem(threads, "ExecuteStop");

    const halt = Effect.fn("ExecuteStop.halt")(function* (
      threadId: ThreadId,
      subagents: SubagentStopPolicy
    ) {
      const thread = yield* threads.get(Thread.ref(threadId));

      if (thread._tag === "Thread" && thread.workspace._tag === "HandFolder") {
        yield* hands.stop(threadId);
        return;
      }

      const placement = yield* peers.placementOf(threadId);

      if (Option.isSome(placement)) {
        yield* peers.stop(placement.value, threadId, subagents);
        return;
      }

      yield* harness.abort(threadId, {
        _tag: "Conversation",
        keepQueue: keepsQueue(thread),
      });
      yield* bridge.fire(threadId);
    });

    return Effect.fn("ExecuteStop.handle")(function* ({ source, event }) {
      yield* halt(source.id, event.subagents).pipe(Effect.orDie);

      const detail = yield* details.get(source).pipe(Effect.orDie);

      yield* Effect.forEach(
        pendingApprovals(detail),
        (approvalId) =>
          approvals.send(
            new CancelApproval({ approvalId, reason: "run_stopped" })
          ),
        { discard: true }
      );

      yield* stopChildren(liveChildrenToStop(detail, event.subagents));
    });
  }),
  { retry: policyRetry }
);
