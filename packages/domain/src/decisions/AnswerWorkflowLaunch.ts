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
  approvedEvent,
  InvalidWorkflowTransition,
  presentWorkflow,
  Workflow,
  WorkflowApproved,
  WorkflowDeclined,
  WorkflowNotFound,
} from "../aggregates/Workflow.ts";
import { AuthMiddleware, Forbidden } from "../Auth.ts";
import { ApprovalId, WorkflowId } from "../Ids.ts";
import { Budget, Decider, LaunchDecision, Note } from "../Types.ts";

export class AnswerWorkflowLaunch extends Domain.Command(
  "AnswerWorkflowLaunch",
  {
    middleware: [AuthMiddleware],
    input: {
      approvalId: ApprovalId,
      workflowId: WorkflowId,
      decision: LaunchDecision,
      note: Note,
      budget: Schema.OptionFromNullOr(Budget),
      decider: Schema.OptionFromOptionalKey(Decider),
    },
    events: [ApprovalAnswered, WorkflowApproved, WorkflowDeclined],
    rejects: [
      ApprovalNotFound,
      AlreadySettled,
      InvalidDecision,
      WorkflowNotFound,
      InvalidWorkflowTransition,
      Forbidden,
    ],
  },
  {
    description:
      "Answer a workflow's launch approval: Go or Run on 1 first approves the workflow with any budget change, Send back or Decline declines it, in one commit. The decider is the actor who answers.",
  }
) {}

interface AnswerWorkflowLaunchReads {
  readonly approval: Domain.Decision.Read<typeof Approval>;
  readonly workflow: Domain.Decision.Read<typeof Workflow>;
}

export class AnswerWorkflowLaunchDecision extends Domain.Decision(
  AnswerWorkflowLaunch,
  {
    reads: { approval: Approval, workflow: Workflow },
    keyOf: (command) => ({
      approval: command.approvalId,
      workflow: command.workflowId,
    }),
    decide: Effect.fn("AnswerWorkflowLaunch.decide")(function* (
      { approval, workflow }: AnswerWorkflowLaunchReads,
      command: AnswerWorkflowLaunch
    ) {
      const pending = pendingApproval(approval.state, command.approvalId);

      if (pending._tag !== "Requested") {
        return yield* pending;
      }

      const launch = pending.payload;

      if (launch._tag !== "workflow_launch") {
        return yield* new InvalidDecision({
          approvalId: command.approvalId,
          reason: "kind_mismatch",
        });
      }

      if (launch.workflowId !== command.workflowId) {
        return yield* new InvalidDecision({
          approvalId: command.approvalId,
          reason: "workflow_mismatch",
        });
      }

      const answered = yield* answeredBy(
        command.approvalId,
        pending,
        {
          _tag: "workflow_launch",
          decision: command.decision,
          note: command.note,
          budget: command.budget,
        },
        command.decider
      );

      const present = presentWorkflow(workflow.state, command.workflowId);

      if (present._tag !== "Workflow") {
        return yield* present;
      }

      if (
        present.threadId !== pending.threadId ||
        present.envelope.scriptHash !== launch.scriptHash
      ) {
        return yield* new InvalidDecision({
          approvalId: command.approvalId,
          reason: "workflow_mismatch",
        });
      }

      const approves =
        command.decision === "go" || command.decision === "run_on_one";

      if (present.status !== "proposed") {
        return yield* new InvalidWorkflowTransition({
          workflowId: command.workflowId,
          status: present.status,
          transition: approves ? "approve" : "decline",
        });
      }

      return [
        approval.record(answered),
        workflow.record(
          approves
            ? approvedEvent(
                present,
                command.budget,
                command.decision === "run_on_one",
                answered.decider
              )
            : new WorkflowDeclined({
                reason:
                  command.decision === "send_back"
                    ? "sent_back"
                    : "user_declined",
              })
        ),
      ];
    }),
  }
) {}
