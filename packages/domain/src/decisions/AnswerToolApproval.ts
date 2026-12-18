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
import { AlwaysAllowedToolAdded, Settings } from "../aggregates/Settings.ts";
import {
  liveThread,
  PermissionsChanged,
  Thread,
  ThreadArchivedError,
  ThreadNotFound,
} from "../aggregates/Thread.ts";
import { AuthMiddleware, Forbidden } from "../Auth.ts";
import { commandBrainWide } from "../CommandAccess.ts";
import { ApprovalId, BRAIN_KEY, ThreadId } from "../Ids.ts";
import {
  Decider,
  isReadOnlyMode,
  Note,
  ToolGateDecision,
  toolGateOffers,
  withAllowedTool,
} from "../Types.ts";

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
    events: [ApprovalAnswered, PermissionsChanged, AlwaysAllowedToolAdded],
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
      "Answer a gated tool call once, for the rest of the thread, always, or decline it; allowing it for the thread adds the tool to the thread's permissions in the same commit, and allowing it always also adds it to this brain's standing allows, which every thread the user starts from now on opens with (a subagent, workflow node or judge does not). A thread that became read only while the call waited grants nothing: the answer is recorded as refused for read only, no allow is added, and the call is refused when the answer reaches it, also when the thread was widened again before then. Only this brain's user may allow a tool always. A workflow's approve step asks every time, so it is only allowed once or declined. The decider is the actor who answers.",
  }
) {}

interface AnswerToolApprovalReads {
  readonly approval: Domain.Decision.Read<typeof Approval>;
  readonly thread: Domain.Decision.Read<typeof Thread>;
  readonly settings: Domain.Decision.Read<typeof Settings>;
}

export class AnswerToolApprovalDecision extends Domain.Decision(
  AnswerToolApproval,
  {
    reads: { approval: Approval, thread: Thread, settings: Settings },
    keyOf: (command) => ({
      approval: command.approvalId,
      thread: command.threadId,
      settings: BRAIN_KEY,
    }),
    decide: Effect.fn("AnswerToolApproval.decide")(function* (
      { approval, thread, settings }: AnswerToolApprovalReads,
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

      if (!toolGateOffers(gate.toolName, command.decision)) {
        return yield* new InvalidDecision({
          approvalId: command.approvalId,
          reason: "once_only",
        });
      }

      const refusedReadOnly =
        command.decision !== "decline" &&
        thread.state._tag === "Thread" &&
        isReadOnlyMode(thread.state.permissions.mode);
      const answered = yield* answeredBy(
        command.approvalId,
        pending,
        {
          _tag: "tool_gate",
          decision: command.decision,
          note: command.note,
          refusedReadOnly,
        },
        command.decider
      );

      if (
        command.decision !== "accept_for_thread" &&
        command.decision !== "accept_always"
      ) {
        return [approval.record(answered)];
      }

      const live = liveThread(thread.state, command.threadId);

      if (live._tag !== "Thread") {
        return yield* live;
      }

      if (command.decision === "accept_always") {
        yield* commandBrainWide();
      }

      if (refusedReadOnly) {
        return [approval.record(answered)];
      }

      const permissions = withAllowedTool(live.permissions, gate.toolName);
      const standing =
        command.decision === "accept_always" &&
        !settings.state.alwaysAllowedTools.includes(gate.toolName)
          ? [
              settings.record(
                new AlwaysAllowedToolAdded({ tool: gate.toolName })
              ),
            ]
          : [];

      return [
        approval.record(answered),
        ...standing,
        ...(permissions === live.permissions
          ? []
          : [thread.record(new PermissionsChanged({ permissions }))]),
      ];
    }),
  }
) {}
