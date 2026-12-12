import {
  Approval,
  CancelApproval,
  ExpireApproval,
  RequestApproval,
} from "@cairn/domain/aggregates/Approval";
import type { RequestedApproval } from "@cairn/domain/aggregates/Approval";
import { Thread } from "@cairn/domain/aggregates/Thread";
import { Workflow } from "@cairn/domain/aggregates/Workflow";
import type { ApprovalId } from "@cairn/domain/Ids";
import type { Decider } from "@cairn/domain/Types";
import { AskNodeStep } from "@cairn/harness/codemode/Codemode";
import type {
  AskStamp,
  NodeCall,
  NodeOutcome,
} from "@cairn/harness/codemode/Codemode";
import { DateTime, Duration, Effect, Match, Option, Schema } from "effect";

import { DomainAccess } from "../model/DomainAccess.ts";
import { approvalCommandId } from "./ApprovalRequesterLive.ts";

type RaiseStep = Extract<AskNodeStep, { readonly _tag: "Raise" }>;

const decodeStep = Schema.decodeUnknownOption(AskNodeStep);

const refused = (reason: string): NodeOutcome => ({
  status: "refused",
  value: null,
  reason,
});

const failed = (reason: string): NodeOutcome => ({
  status: "failed",
  value: null,
  reason,
});

const ok = (value: Schema.Json): NodeOutcome => ({
  status: "ok",
  value,
  reason: null,
});

export const askTimeoutCommandId = (approvalId: ApprovalId): string =>
  `workflow-ask-timeout:${approvalId}`;

export const workflowQuestionText = (name: string, question: string): string =>
  `Workflow ${name} asks: ${question}`;

export const deciderWord = (decider: Decider): string =>
  Match.valueTags(decider, {
    User: () => "user",
    ParentThread: () => "parent",
    Peer: () => "peer",
    Mode: () => "mode",
    Envelope: () => "envelope",
    Judge: () => "judge",
    System: () => "brain",
  });

const stampOf = (approval: RequestedApproval): AskStamp => ({
  reason: Option.getOrNull(
    Option.flatMap(approval.answer, (answer) =>
      answer._tag === "question" ? answer.reason : Option.none()
    )
  ),
  decider: Option.getOrNull(Option.map(approval.decider, deciderWord)),
  at: Option.getOrNull(Option.map(approval.settledAt, DateTime.formatIso)),
});

export const makeAskNode = Effect.gen(function* () {
  const access = yield* DomainAccess;

  const raise = Effect.fn("WorkflowAskNode.raise")(
    function* (call: NodeCall, step: RaiseStep) {
      const raised = yield* access.run(
        Effect.gen(function* () {
          const workflows = yield* Workflow;
          const threads = yield* Thread;
          const approvals = yield* Approval;
          const workflow = yield* workflows.get(call.workflowId);

          if (workflow._tag !== "Workflow" || workflow.status !== "running") {
            return Option.none<string>();
          }

          const thread = yield* threads.get(workflow.threadId);

          if (thread._tag !== "Thread") {
            return Option.none<string>();
          }

          yield* approvals
            .send(
              new RequestApproval({
                approvalId: step.approvalId,
                threadId: workflow.threadId,
                parentThreadId: Option.map(
                  thread.lineage,
                  (line) => line.parentThreadId
                ),
                rootThreadId: Option.match(thread.lineage, {
                  onNone: () => workflow.threadId,
                  onSome: (line) => line.rootThreadId,
                }),
                origin: thread.origin,
                route: "user",
                payload: {
                  _tag: "question",
                  question: workflowQuestionText(workflow.name, step.question),
                  options: step.choices,
                  reasonFor: step.reasonFor,
                  questions: Option.none(),
                  blocking: true,
                },
              }),
              { commandId: approvalCommandId(step) }
            )
            .pipe(
              Effect.catchTag("ApprovalExists", () =>
                Effect.logDebug("workflow question already raised")
              )
            );

          yield* Option.match(step.timeoutMinutes, {
            onNone: () => Effect.void,
            onSome: (minutes) =>
              Effect.asVoid(
                approvals.schedule(
                  new ExpireApproval({ approvalId: step.approvalId }),
                  {
                    after: Duration.minutes(minutes),
                    commandId: askTimeoutCommandId(step.approvalId),
                  }
                )
              ),
          });

          return Option.some<string>(workflow.threadId);
        })
      );

      if (Option.isNone(raised)) {
        return refused(
          "ask runs only while its workflow is running, so nothing was asked."
        );
      }

      yield* Effect.logInfo("workflow.question_raised").pipe(
        Effect.annotateLogs({
          workflowId: call.workflowId,
          threadId: raised.value,
          approvalId: step.approvalId,
          timed: Option.isSome(step.timeoutMinutes),
        })
      );

      return ok(null);
    },
    (effect, call) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("could not raise a workflow question", cause).pipe(
            Effect.annotateLogs({ workflowId: call.workflowId }),
            Effect.as(
              failed(
                "Cairn could not put the question to the user, so nothing was asked."
              )
            )
          )
        )
      )
  );

  const read = Effect.fn("WorkflowAskNode.read")(
    function* (approvalId: ApprovalId) {
      const state = yield* access.run(
        Effect.gen(function* () {
          const approvals = yield* Approval;

          return yield* approvals.get(approvalId);
        })
      );

      return state._tag === "Requested" && state.status === "answered"
        ? ok(stampOf(state))
        : refused("The question has no answer yet.");
    },
    (effect, approvalId) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("could not read a workflow question", cause).pipe(
            Effect.annotateLogs({ approvalId }),
            Effect.as(failed("The question's answer could not be read."))
          )
        )
      )
  );

  const withdraw = Effect.fn("WorkflowAskNode.withdraw")(
    function* (call: NodeCall, approvalId: ApprovalId) {
      const pending = yield* access.run(
        Effect.gen(function* () {
          const approvals = yield* Approval;
          const state = yield* approvals.get(approvalId);

          if (state._tag !== "Requested" || state.status !== "pending") {
            return false;
          }

          yield* approvals.send(
            new CancelApproval({ approvalId, reason: "run_stopped" }),
            { commandId: `withdraw:${approvalId}` }
          );

          return true;
        })
      );

      yield* (
        pending
          ? Effect.logInfo("workflow.question_withdrawn")
          : Effect.logDebug("workflow question already settled")
      ).pipe(Effect.annotateLogs({ workflowId: call.workflowId, approvalId }));

      return ok(null);
    },
    (effect, _call, approvalId) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning(
            "could not withdraw a workflow question",
            cause
          ).pipe(
            Effect.annotateLogs({ approvalId }),
            Effect.as(failed("The question could not be withdrawn."))
          )
        )
      )
  );

  return (call: NodeCall): Effect.Effect<NodeOutcome> =>
    Option.match(decodeStep(call.args), {
      onNone: () =>
        Effect.succeed(
          refused("ask takes a question, its choices and a timeout.")
        ),
      onSome: (step) => {
        switch (step._tag) {
          case "Raise": {
            return raise(call, step);
          }
          case "Read": {
            return read(step.approvalId);
          }
          case "Withdraw": {
            return withdraw(call, step.approvalId);
          }
          default: {
            return step satisfies never;
          }
        }
      },
    });
});
