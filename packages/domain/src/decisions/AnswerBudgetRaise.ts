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
  BudgetUpdated,
  liveThread,
  Thread,
  ThreadArchivedError,
  ThreadNotFound,
} from "../aggregates/Thread.ts";
import { AuthMiddleware, Forbidden } from "../Auth.ts";
import { ApprovalId, ThreadId } from "../Ids.ts";
import { AcceptDecision, Decider, Note, sameBudget } from "../Types.ts";

export class AnswerBudgetRaise extends Domain.Command(
  "AnswerBudgetRaise",
  {
    middleware: [AuthMiddleware],
    input: {
      approvalId: ApprovalId,
      threadId: ThreadId,
      decision: AcceptDecision,
      note: Note,
      decider: Schema.OptionFromOptionalKey(Decider),
    },
    events: [ApprovalAnswered, BudgetUpdated],
    rejects: [
      ApprovalNotFound,
      AlreadySettled,
      InvalidDecision,
      ThreadNotFound,
      ThreadArchivedError,
      Forbidden,
    ],
  },
  {
    description:
      "Answer a budget raise: accepting it sets the thread's budget to the raised one in the same commit, and is refused as stale when the thread's budget has moved since the raise was asked. The decider is the actor who answers.",
  }
) {}

interface AnswerBudgetRaiseReads {
  readonly approval: Domain.Decision.Read<typeof Approval>;
  readonly thread: Domain.Decision.Read<typeof Thread>;
}

export class AnswerBudgetRaiseDecision extends Domain.Decision(
  AnswerBudgetRaise,
  {
    reads: { approval: Approval, thread: Thread },
    keyOf: (command) => ({
      approval: command.approvalId,
      thread: command.threadId,
    }),
    decide: Effect.fn("AnswerBudgetRaise.decide")(function* (
      { approval, thread }: AnswerBudgetRaiseReads,
      command: AnswerBudgetRaise
    ) {
      const pending = pendingApproval(approval.state, command.approvalId);

      if (pending._tag !== "Requested") {
        return yield* pending;
      }

      const raise = pending.payload;

      if (raise._tag !== "budget_raise") {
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
          _tag: "budget_raise",
          decision: command.decision,
          note: command.note,
        },
        command.decider
      );

      if (command.decision === "decline") {
        return [approval.record(answered)];
      }

      const live = liveThread(thread.state, command.threadId);

      if (live._tag !== "Thread") {
        return yield* live;
      }

      return sameBudget(live.budget, raise.from)
        ? [
            approval.record(answered),
            thread.record(new BudgetUpdated({ budget: raise.to })),
          ]
        : yield* new InvalidDecision({
            approvalId: command.approvalId,
            reason: "stale_budget",
          });
    }),
  }
) {}
