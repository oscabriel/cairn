import { Option, Schema } from "effect";

import { ApprovalId } from "./Ids.ts";
import type { BrainId, ThreadId } from "./Ids.ts";

const APPROVAL_PARAMETER = "approval";

const decodeApprovalId = Schema.decodeOption(ApprovalId);

const decodeComponent = Option.liftThrowable((raw: string) =>
  decodeURIComponent(raw)
);

export const brainPath = (brainId: BrainId): string =>
  `/b/${encodeURIComponent(brainId)}`;

export const threadPath = (brainId: BrainId, threadId: ThreadId): string =>
  `${brainPath(brainId)}/t/${encodeURIComponent(threadId)}`;

export const requestPath = (
  brainId: BrainId,
  threadId: ThreadId,
  approvalId: ApprovalId
): string =>
  `${threadPath(brainId, threadId)}?${APPROVAL_PARAMETER}=${encodeURIComponent(approvalId)}`;

export const requestOfQuery = (query: string): Option.Option<ApprovalId> =>
  Option.fromUndefinedOr(
    query
      .split("&")
      .find((part) => part.startsWith(`${APPROVAL_PARAMETER}=`))
      ?.slice(APPROVAL_PARAMETER.length + 1)
  ).pipe(Option.flatMap(decodeComponent), Option.flatMap(decodeApprovalId));
