import * as Domain from "@alchemy.run/domain";
import { Effect, Option, Order } from "effect";

import { Approval, EscalateApproval } from "../aggregates/Approval.ts";
import type { EscalationReason } from "../aggregates/Approval.ts";
import { RunSettled, Thread } from "../aggregates/Thread.ts";
import type { ApprovalId, ThreadId } from "../Ids.ts";
import { skipBecause } from "../Skip.ts";
import type { RunOutcome } from "../Types.ts";
import { ThreadDetailView } from "../views/ThreadDetailView.ts";
import type { ThreadDetail } from "../views/ThreadDetailView.ts";
import { policyRetry } from "./PolicyRetry.ts";

export class EscalateOpenQuestions extends Domain.Policy(
  "EscalateOpenQuestions",
  { from: Thread, on: [RunSettled] },
  {
    description:
      "When a parent's run settles, pass every question its children still hold for it up to the user, saying why the parent could not answer.",
  }
) {}

export const escalationReasonOf = (outcome: RunOutcome): EscalationReason => {
  switch (outcome) {
    case "completed": {
      return "run_ended";
    }
    case "stopped": {
      return "parent_stopped";
    }
    case "failed": {
      return "parent_failed";
    }
    default: {
      return outcome satisfies never;
    }
  }
};

export const openQuestionsFor = (
  parentThreadId: ThreadId,
  detail: Option.Option<ThreadDetail>
): ReadonlyArray<ApprovalId> =>
  Option.match(detail, {
    onNone: () => [],
    onSome: (view) =>
      view.descendantRequests
        .filter(
          ({ approval }) =>
            approval.kind === "question" &&
            approval.route === "parent" &&
            approval.status === "pending" &&
            Option.isNone(approval.escalation) &&
            Option.exists(
              approval.parentThreadId,
              (id) => id === parentThreadId
            )
        )
        .map((line) => line.approvalId)
        .toSorted(Order.String),
  });

export const EscalateOpenQuestionsLive = EscalateOpenQuestions.toLayer(
  Effect.gen(function* () {
    const approvals = yield* Approval;
    const details = yield* ThreadDetailView;

    return Effect.fn("EscalateOpenQuestions.handle")(function* ({
      source,
      event,
    }) {
      const detail = yield* details.get(source).pipe(Effect.orDie);
      const reason = escalationReasonOf(event.outcome);

      yield* Effect.forEach(
        openQuestionsFor(source.id, detail),
        (approvalId) =>
          approvals.send(new EscalateApproval({ approvalId, reason })).pipe(
            Effect.catchTags({
              ApprovalNotFound: skipBecause("question to escalate is gone"),
              AlreadySettled: skipBecause("question was answered first"),
              AlreadyEscalated: skipBecause("question was escalated first"),
            })
          ),
        { discard: true }
      );
    });
  }),
  { retry: policyRetry }
);
