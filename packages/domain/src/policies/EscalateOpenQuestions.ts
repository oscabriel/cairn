import * as Domain from "@alchemy.run/domain";
import { DateTime, Effect, Option, Order } from "effect";

import { Approval, EscalateApproval } from "../aggregates/Approval.ts";
import type { EscalationReason } from "../aggregates/Approval.ts";
import { endsTurn, RunSettled, ThreadArchived } from "../aggregates/Thread.ts";
import type { ThreadState } from "../aggregates/Thread.ts";
import type { ApprovalId, ThreadId } from "../Ids.ts";
import { skipBecause } from "../Skip.ts";
import type { RunOutcome } from "../Types.ts";
import { ThreadDetailView } from "../views/ThreadDetailView.ts";
import type { ThreadDetail } from "../views/ThreadDetailView.ts";
import { ThreadIndexView } from "../views/ThreadIndexView.ts";
import { policyRetry } from "./PolicyRetry.ts";

export class EscalateOpenQuestions extends Domain.Policy(
  "EscalateOpenQuestions",
  { from: ThreadIndexView, on: [RunSettled, ThreadArchived] },
  {
    description:
      "Pass the questions a parent's children still hold for it up to the user, saying why the parent could not answer: every one when the parent stops, fails or is archived, and when a run completes, only those asked before that run started, so a question that arrived as the run ended waits for the run it wakes. A run that hands the thread to a later run in the same commit escalates nothing.",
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

export interface Escalation {
  readonly reason: EscalationReason;
  readonly askedBy: Option.Option<DateTime.Utc>;
}

const settledRunStart = (
  state: ThreadState | null,
  event: RunSettled
): Option.Option<DateTime.Utc> =>
  state !== null &&
  state._tag === "Thread" &&
  Option.contains(state.run.runId, event.runId)
    ? state.run.startedAt
    : Option.none();

export const escalationOf = (
  event: RunSettled | ThreadArchived,
  state: ThreadState | null
): Option.Option<Escalation> => {
  if (event._tag === "ThreadArchived") {
    return Option.some({ reason: "parent_archived", askedBy: Option.none() });
  }

  if (!endsTurn(event)) {
    return Option.none();
  }

  if (event.outcome !== "completed") {
    return Option.some({
      reason: escalationReasonOf(event.outcome),
      askedBy: Option.none(),
    });
  }

  return Option.map(settledRunStart(state, event), (startedAt) => ({
    reason: "run_ended",
    askedBy: Option.some(startedAt),
  }));
};

export const openQuestionsFor = (
  parentThreadId: ThreadId,
  detail: Option.Option<ThreadDetail>,
  askedBy: Option.Option<DateTime.Utc> = Option.none()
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
            ) &&
            Option.match(askedBy, {
              onNone: () => true,
              onSome: (cutoff) =>
                DateTime.isLessThanOrEqualTo(approval.requestedAt, cutoff),
            })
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
      state,
    }) {
      const escalation = escalationOf(event, state);

      if (Option.isNone(escalation)) {
        return;
      }

      const { reason, askedBy } = escalation.value;
      const detail = yield* details.get(source).pipe(Effect.orDie);

      yield* Effect.forEach(
        openQuestionsFor(source.id, detail, askedBy),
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
