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
  liveThread,
  PermissionsChanged,
  Thread,
  ThreadArchivedError,
  ThreadNotFound,
} from "../aggregates/Thread.ts";
import { AuthMiddleware, Forbidden } from "../Auth.ts";
import { ApprovalId, ThreadId } from "../Ids.ts";
import { Decider, Note, ToolGateDecision, withAllowedTool } from "../Types.ts";

export class AnswerToolApproval extends Domain.Command(
  "AnswerToolApproval",
  {
    middleware: [AuthMiddleware],
    input: {
      approvalId: ApprovalId,
      threadId: ThreadId,
      decision: ToolGateDecision,
      note: Note,
      decider: Schema.OptionFromOptionalKey(Decider),
    },
    events: [ApprovalAnswered, PermissionsChanged],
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
      "Answer a gated tool call once, for the rest of the thread, or decline it; allowing it for the thread adds the tool to the thread's permissions in the same commit. The decider is the actor who answers.",
  }
) {}

interface AnswerToolApprovalReads {
  readonly approval: Domain.Decision.Read<typeof Approval>;
  readonly thread: Domain.Decision.Read<typeof Thread>;
}

export class AnswerToolApprovalDecision extends Domain.Decision(
  AnswerToolApproval,
  {
    reads: { approval: Approval, thread: Thread },
    keyOf: (command) => ({
      approval: command.approvalId,
      thread: command.threadId,
    }),
    decide: Effect.fn("AnswerToolApproval.decide")(function* (
      { approval, thread }: AnswerToolApprovalReads,
      command: AnswerToolApproval
    ) {
      const pending = pendingApproval(approval.state, command.approvalId);

      if (pending._tag !== "Requested") {
        return yield* pending;
      }

      const gate = pending.payload;

      if (gate._tag !== "tool_gate") {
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
        { _tag: "tool_gate", decision: command.decision, note: command.note },
        command.decider
      );

      if (command.decision !== "accept_for_thread") {
        return [approval.record(answered)];
      }

      const live = liveThread(thread.state, command.threadId);

      if (live._tag !== "Thread") {
        return yield* live;
      }

      const permissions = withAllowedTool(live.permissions, gate.toolName);

      return permissions === live.permissions
        ? [approval.record(answered)]
        : [
            approval.record(answered),
            thread.record(new PermissionsChanged({ permissions })),
          ];
    }),
  }
) {}
