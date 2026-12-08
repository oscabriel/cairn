import * as Domain from "@alchemy.run/domain";
import { Effect, Schema } from "effect";

import {
  AlreadySettled,
  Approval,
  ApprovalAnswered,
  answeredBy,
  ApprovalNotFound,
  InvalidDecision,
  pendingApproval,
} from "../aggregates/Approval.ts";
import {
  Goal,
  GoalBound,
  goalBound,
  InvalidCriteria,
} from "../aggregates/Goal.ts";
import { AuthMiddleware, Forbidden } from "../Auth.ts";
import { ApprovalId, ThreadId } from "../Ids.ts";
import { AcceptDecision, Decider, Note } from "../Types.ts";

export class AnswerGoalCriteria extends Domain.Command(
  "AnswerGoalCriteria",
  {
    middleware: [AuthMiddleware],
    input: {
      approvalId: ApprovalId,
      threadId: ThreadId,
      decision: AcceptDecision,
      note: Note,
      decider: Schema.OptionFromOptionalKey(Decider),
    },
    events: [ApprovalAnswered, GoalBound],
    rejects: [
      ApprovalNotFound,
      AlreadySettled,
      InvalidDecision,
      InvalidCriteria,
      Forbidden,
    ],
  },
  {
    description:
      "Answer a proposed goal: accepting it binds its objective and criteria to the thread's goal in the same commit. The decider is the actor who answers.",
  }
) {}

interface AnswerGoalCriteriaReads {
  readonly approval: Domain.Decision.Read<typeof Approval>;
  readonly goal: Domain.Decision.Read<typeof Goal>;
}

export class AnswerGoalCriteriaDecision extends Domain.Decision(
  AnswerGoalCriteria,
  {
    reads: { approval: Approval, goal: Goal },
    keyOf: (command) => ({
      approval: command.approvalId,
      goal: command.threadId,
    }),
    decide: Effect.fn("AnswerGoalCriteria.decide")(function* (
      { approval, goal }: AnswerGoalCriteriaReads,
      command: AnswerGoalCriteria
    ) {
      const pending = pendingApproval(approval.state, command.approvalId);

      if (pending._tag !== "Requested") {
        return yield* pending;
      }

      const proposal = pending.payload;

      if (proposal._tag !== "goal_criteria") {
        return yield* new InvalidDecision({
          approvalId: command.approvalId,
          reason: "kind_mismatch",
        });
      }

      if (pending.threadId !== command.threadId) {
        return yield* new InvalidDecision({
          approvalId: command.approvalId,
          reason: "thread_mismatch",
        });
      }

      const answered = yield* answeredBy(
        command.approvalId,
        pending,
        {
          _tag: "goal_criteria",
          decision: command.decision,
          note: command.note,
        },
        command.decider
      );

      if (command.decision === "decline") {
        return [approval.record(answered)];
      }

      const bound = goalBound(
        pending.origin,
        proposal.objective,
        proposal.criteria
      );

      return bound._tag === "GoalBound"
        ? [approval.record(answered), goal.record(bound)]
        : yield* bound;
    }),
  }
) {}
