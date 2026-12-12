import { Approval, RequestApproval } from "@cairn/domain/aggregates/Approval";
import { Thread } from "@cairn/domain/aggregates/Thread";
import type { ApprovalId, ThreadId } from "@cairn/domain/Ids";
import type { ApprovalPayload } from "@cairn/domain/Types";
import { ThreadIndexView } from "@cairn/domain/views/ThreadIndexView";
import {
  ApprovalRequester,
  ApprovalRequestFailed,
} from "@cairn/harness/tools/ApprovalGate";
import type {
  ToolApprovalRequest,
  UserQuestionRequest,
  UserSecretRequest,
} from "@cairn/harness/tools/ApprovalGate";
import { Effect, Layer, Option } from "effect";

import { DomainAccess } from "../model/DomainAccess.ts";

interface UserApproval {
  readonly approvalId: ApprovalId;
  readonly threadId: ThreadId;
  readonly payload: ApprovalPayload;
}

export const approvalCommandId = (request: {
  readonly approvalId: ApprovalId;
}): string => `approval:${request.approvalId}`;

const failed = (approvalId: ApprovalId, retryable: boolean) =>
  new ApprovalRequestFailed({
    approvalId,
    message: retryable
      ? "The approval could not be recorded yet. It is retried."
      : "The approval names a thread this brain does not hold.",
    retryable,
  });

export const ApprovalRequesterLive = Layer.effect(
  ApprovalRequester,
  Effect.gen(function* () {
    const access = yield* DomainAccess;

    const askTheUser = (approval: UserApproval) =>
      access
        .run(
          Effect.gen(function* () {
            const threads = yield* ThreadIndexView;
            const approvals = yield* Approval;
            const thread = yield* threads.get(Thread.ref(approval.threadId));

            if (Option.isNone(thread) || thread.value._tag !== "Thread") {
              return yield* failed(approval.approvalId, false);
            }

            const { lineage, origin } = thread.value;

            yield* approvals
              .send(
                new RequestApproval({
                  approvalId: approval.approvalId,
                  threadId: approval.threadId,
                  parentThreadId: Option.map(
                    lineage,
                    (line) => line.parentThreadId
                  ),
                  rootThreadId: Option.match(lineage, {
                    onNone: () => approval.threadId,
                    onSome: (line) => line.rootThreadId,
                  }),
                  origin,
                  route: "user",
                  payload: approval.payload,
                }),
                { commandId: approvalCommandId(approval) }
              )
              .pipe(
                Effect.catchTag("ApprovalExists", () =>
                  Effect.logDebug("approval already requested")
                )
              );

            return approval.approvalId;
          })
        )
        .pipe(
          Effect.asVoid,
          Effect.catchTags({
            ConsistencyTimeout: () =>
              Effect.fail(failed(approval.approvalId, true)),
            CommandIdReused: () =>
              Effect.fail(failed(approval.approvalId, false)),
            InvalidRoute: () => Effect.fail(failed(approval.approvalId, false)),
          })
        );

    const request = (toolRequest: ToolApprovalRequest) =>
      askTheUser({
        approvalId: toolRequest.approvalId,
        threadId: toolRequest.threadId,
        payload: {
          _tag: "tool_gate",
          toolName: toolRequest.toolName,
          summary: toolRequest.summary,
        },
      });

    const askUser = Effect.fn("ApprovalRequester.askUser")(function* (
      question: UserQuestionRequest
    ) {
      yield* askTheUser({
        approvalId: question.approvalId,
        threadId: question.threadId,
        payload: {
          _tag: "question",
          question: question.question,
          options: question.options,
          reasonFor: [],
          questions: question.questions,
          blocking: question.blocking,
        },
      });
      yield* Effect.logInfo("user.question_raised").pipe(
        Effect.annotateLogs({
          threadId: question.threadId,
          approvalId: question.approvalId,
          route: "user",
          blocking: question.blocking,
        })
      );
    });

    const askSecret = Effect.fn("ApprovalRequester.askSecret")(function* (
      secret: UserSecretRequest
    ) {
      yield* askTheUser({
        approvalId: secret.approvalId,
        threadId: secret.threadId,
        payload: {
          _tag: "secret_request",
          label: secret.label,
          reason: secret.reason,
        },
      });
      yield* Effect.logInfo("user.secret_requested").pipe(
        Effect.annotateLogs({
          event: "secret.requested",
          threadId: secret.threadId,
          approvalId: secret.approvalId,
        })
      );
    });

    return ApprovalRequester.of({ request, askUser, askSecret });
  })
);
