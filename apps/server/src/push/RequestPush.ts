import { pendingRequests } from "@cairn/client-logic/PendingRequests";
import type { ApprovalRecord } from "@cairn/protocol/Policy";
import type { ThreadShell } from "@cairn/protocol/Shell";
import { Duration, Option } from "effect";

export const requestKey = (approvalId: string): string => `req:${approvalId}`;

export const lateKey = (approvalId: string): string => `req:${approvalId}:late`;

export const remindKey = (approvalId: string): string =>
  `req:${approvalId}:remind`;

export const requestTag = (threadId: string): string => `ask:${threadId}`;

export const requestsToPush = (
  records: ReadonlyArray<ApprovalRecord>
): ReadonlyArray<ApprovalRecord> =>
  pendingRequests(records)
    .map((request) => request.record)
    .filter(
      (record) => record.mirrorOf !== null || record.escalatedAt === null
    );

export const newestRequest = (
  records: ReadonlyArray<ApprovalRecord>
): Option.Option<ApprovalRecord> =>
  Option.fromUndefinedOr(
    records.toSorted(
      (a, b) => b.askedAt - a.askedAt || b.id.localeCompare(a.id)
    )[0]
  );

export const requestLine = (record: ApprovalRecord): string => {
  const { payload } = record;

  if (payload?.type === "brief") {
    return `Go? ${payload.title}`;
  }

  if (payload?.type === "workflow") {
    return `Go? ${payload.name}`;
  }

  if (payload?.type === "questions") {
    const [first] = payload.questions;
    const more = payload.questions.length - 1;

    return `${first.header}: ${first.question}${more > 0 ? ` (and ${String(more)} more)` : ""}`;
  }

  if (payload?.type === "criteria") {
    const more = payload.criteria.length - 1;

    return `Approve criteria: ${payload.criteria[0].text}${more > 0 ? ` (and ${String(more)} more)` : ""}`;
  }

  if (record.kind === "sign-in") {
    return record.summary;
  }

  return `Approve ${record.summary}`;
};

export interface RequestPush {
  readonly thread: ThreadShell;
  readonly request: ApprovalRecord;
  readonly count: number;
  readonly asker: Option.Option<string>;
  readonly reminder: boolean;
}

export const requestBody = (
  push: Pick<RequestPush, "request" | "count" | "asker" | "reminder">
): string => {
  const line = requestLine(push.request);

  const asked = Option.match(push.asker, {
    onNone: () => line,
    onSome: (child) => `${child} asks: ${line}`,
  });

  const counted =
    push.count > 1 ? `${String(push.count)} things need you. ${asked}` : asked;

  return push.reminder ? `Still waiting. ${counted}` : counted;
};

export interface Claim {
  readonly outcome: "sent" | "suppressed";
  readonly at: number;
}

export interface RequestClaims {
  readonly first: Option.Option<Claim>;
  readonly late: Option.Option<Claim>;
  readonly remind: boolean;
}

export interface FollowUpTimings {
  readonly lateAfter: Duration.Duration;
  readonly remindAfter: Duration.Duration;
}

export type FollowUp = "late" | "remind";

export const followUpDue = (
  request: Pick<ApprovalRecord, "askedAt">,
  claims: RequestClaims,
  now: number,
  timings: FollowUpTimings
): Option.Option<FollowUp> => {
  if (claims.remind) {
    return Option.none();
  }

  const sent = [claims.first, claims.late].flatMap((claim) =>
    Option.isSome(claim) && claim.value.outcome === "sent"
      ? [claim.value.at]
      : []
  );

  if (sent.length > 0) {
    return now - Math.max(...sent) >= Duration.toMillis(timings.remindAfter)
      ? Option.some("remind")
      : Option.none();
  }

  if (Option.isSome(claims.late)) {
    return Option.none();
  }

  return now - request.askedAt >= Duration.toMillis(timings.lateAfter)
    ? Option.some("late")
    : Option.none();
};
