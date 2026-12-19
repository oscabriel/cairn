import * as Domain from "@alchemy.run/domain";
import { Effect, Option } from "effect";

import {
  Approval,
  ApprovalEscalated,
  ApprovalRequested,
} from "../aggregates/Approval.ts";
import type {
  ApprovalState,
  RequestedApproval,
} from "../aggregates/Approval.ts";
import { endsTurn, RunSettled } from "../aggregates/Thread.ts";
import type { ThreadState } from "../aggregates/Thread.ts";
import { requestIdOf } from "../Ports.ts";
import { ApprovalIndexView } from "../views/ApprovalIndexView.ts";
import { ThreadIndexView } from "../views/ThreadIndexView.ts";
import { policyRetry } from "./PolicyRetry.ts";
import { makePushSender } from "./PushTargets.ts";

export class PushNotifier extends Domain.Policy(
  "PushNotifier",
  {
    from: [ApprovalIndexView, ThreadIndexView],
    on: [ApprovalRequested, ApprovalEscalated, RunSettled],
  },
  {
    description:
      "Tell the user's push devices when a request comes to them, directly or by escalation, and when a top-level thread's work ends (a run that hands the thread to a later one pushes nothing), grouped under the thread's root. A request that settled before its push was sent pushes nothing. A subagent's or workflow node's result reaches its parent, so its run settling pushes nothing.",
  }
) {}

const waitsOnUser = (
  state: ApprovalState | ThreadState
): state is RequestedApproval =>
  state._tag === "Requested" &&
  state.route === "user" &&
  state.status === "pending";

export const PushNotifierLive = PushNotifier.toLayer(
  Effect.gen(function* () {
    const approvals = yield* Approval;
    const sendPush = yield* makePushSender;

    return Effect.fn("PushNotifier.handle")(function* ({
      source,
      event,
      state,
      envelope,
    }) {
      const dedupeKey = requestIdOf(envelope, "push");

      if (source.aggregate === "Thread") {
        if (
          event._tag !== "RunSettled" ||
          !endsTurn(event) ||
          state === null ||
          state._tag !== "Thread" ||
          Option.isSome(state.lineage)
        ) {
          return;
        }

        yield* sendPush(
          source.id,
          {
            _tag: "RunSettled",
            threadId: source.id,
            runId: event.runId,
            outcome: event.outcome,
          },
          dedupeKey
        );
        return;
      }

      if (
        state === null ||
        !waitsOnUser(state) ||
        !waitsOnUser(yield* approvals.get(Approval.ref(source.id)))
      ) {
        return;
      }

      yield* sendPush(
        state.threadId,
        {
          _tag: "ApprovalWaiting",
          approvalId: source.id,
          threadId: state.threadId,
          kind: state.kind,
          fromChild: state.threadId !== state.rootThreadId,
        },
        dedupeKey
      );
    });
  }),
  { retry: policyRetry }
);
