import { Approval, RequestApproval } from "@cairn/domain/aggregates/Approval";
import { Thread } from "@cairn/domain/aggregates/Thread";
import { ThreadIndexView } from "@cairn/domain/views/ThreadIndexView";
import {
  ApprovalRequester,
  ApprovalRequestFailed,
} from "@cairn/harness/tools/ApprovalGate";
import type { ToolApprovalRequest } from "@cairn/harness/tools/ApprovalGate";
import { Effect, Layer, Option } from "effect";

import { DomainAccess } from "../model/DomainAccess.ts";

export const approvalCommandId = (request: ToolApprovalRequest): string =>
  `approval:${request.approvalId}`;

const failed = (request: ToolApprovalRequest, retryable: boolean) =>
  new ApprovalRequestFailed({
    approvalId: request.approvalId,
    message: retryable
      ? "The approval could not be recorded yet. It is retried."
      : "The approval names a thread this brain does not hold.",
    retryable,
  });

export const ApprovalRequesterLive = Layer.effect(
  ApprovalRequester,
  Effect.gen(function* () {
    const access = yield* DomainAccess;

    const request = (toolRequest: ToolApprovalRequest) =>
      access
        .run(
          Effect.gen(function* () {
            const threads = yield* ThreadIndexView;
            const approvals = yield* Approval;
            const thread = yield* threads.get(Thread.ref(toolRequest.threadId));

            if (Option.isNone(thread) || thread.value._tag !== "Thread") {
              return yield* failed(toolRequest, false);
            }

            const { lineage, origin } = thread.value;

            yield* approvals
              .send(
                new RequestApproval({
                  approvalId: toolRequest.approvalId,
                  threadId: toolRequest.threadId,
                  parentThreadId: Option.map(
                    lineage,
                    (line) => line.parentThreadId
                  ),
                  rootThreadId: Option.match(lineage, {
                    onNone: () => toolRequest.threadId,
                    onSome: (line) => line.rootThreadId,
                  }),
                  origin,
                  route: Option.isSome(lineage) ? "parent" : "user",
                  payload: {
                    _tag: "tool_gate",
                    toolName: toolRequest.toolName,
                    summary: toolRequest.summary,
                  },
                }),
                { commandId: approvalCommandId(toolRequest) }
              )
              .pipe(
                Effect.catchTag("ApprovalExists", () =>
                  Effect.logDebug("approval already requested")
                )
              );

            return toolRequest.approvalId;
          })
        )
        .pipe(
          Effect.asVoid,
          Effect.catchTags({
            ConsistencyTimeout: () => Effect.fail(failed(toolRequest, true)),
            CommandIdReused: () => Effect.fail(failed(toolRequest, false)),
            InvalidRoute: () => Effect.fail(failed(toolRequest, false)),
          })
        );

    return ApprovalRequester.of({ request });
  })
);
