import { CriteriaPayload } from "@cairn/protocol/Policy";
import type { CriterionProposal } from "@cairn/protocol/Policy";
import type { ConversationId, Tx } from "@earendil-works/pi-durable";
import { Data, Option, Schema } from "effect";

import type { ApprovalRecord } from "../brain/CairnDocs.ts";
import { GoalDoc, judgeState } from "./GoalDocs.ts";
import type {
  CriterionStateDoc,
  GoalState,
  JudgeRefState,
  VerdictState,
} from "./GoalDocs.ts";

export const MAX_CRITERIA = 32;

export const criterionKey = (text: string, judge: JudgeRefState): string =>
  JSON.stringify([text.trim(), judge]);

export type BindMode = "replace" | "append";

export interface BindInput {
  readonly objective: Option.Option<string>;
  readonly criteria: ReadonlyArray<CriterionProposal>;
  readonly mode: BindMode;
}

export type BindOutcome = Data.TaggedEnum<{
  Bound: {
    readonly kept: ReadonlyArray<string>;
    readonly added: ReadonlyArray<string>;
    readonly removed: ReadonlyArray<string>;
  };
  TooMany: { readonly total: number };
}>;

export const BindOutcome = Data.taggedEnum<BindOutcome>();

const nextId = (taken: ReadonlySet<string>): (() => string) => {
  let counter = 0;

  for (const id of taken) {
    const match = /^c(?<n>\d+)$/u.exec(id);
    const n = Number(match?.groups?.n ?? "0");

    counter = Math.max(counter, n);
  }

  return () => {
    counter += 1;

    return `c${String(counter)}`;
  };
};

export const applyBind = (
  goal: GoalState,
  input: BindInput,
  now: number
): BindOutcome => {
  const existing = new Map(
    goal.criteria.map(
      (criterion) =>
        [criterionKey(criterion.text, criterion.judge), criterion] as const
    )
  );

  const mint = nextId(new Set(goal.criteria.map((criterion) => criterion.id)));

  const next: Array<CriterionStateDoc> =
    input.mode === "append" ? [...goal.criteria] : [];

  const seen = new Set<string>();
  const kept: Array<string> = [];
  const added: Array<string> = [];

  for (const proposal of input.criteria) {
    const judge = judgeState(proposal.judge);
    const text = proposal.text.trim();
    const key = criterionKey(text, judge);

    if (seen.has(key)) {
      continue;
    }

    seen.add(key);

    const found = existing.get(key);

    if (found !== undefined) {
      if (input.mode === "replace") {
        next.push(found);
      }

      kept.push(found.id);
      continue;
    }

    const id = mint();

    next.push({
      id,
      text,
      judge,
      state: "open",
      verdict: null,
      tries: 0,
      changedAt: now,
    });
    added.push(id);
  }

  if (next.length > MAX_CRITERIA) {
    return BindOutcome.TooMany({ total: next.length });
  }

  const staying = new Set(next.map((criterion) => criterion.id));

  const removed = goal.criteria
    .map((criterion) => criterion.id)
    .filter((id) => !staying.has(id));

  goal.criteria = next;

  if (Option.isSome(input.objective)) {
    goal.objective = input.objective.value.trim();
  }

  if (added.length > 0 || removed.length > 0) {
    goal.closedAt = null;
    goal.closedBy = null;
  }

  return BindOutcome.Bound({ kept, added, removed });
};

export const bindCriteria = async (
  tx: Tx,
  conversationId: ConversationId,
  input: BindInput,
  now: number
): Promise<BindOutcome> =>
  applyBind(await tx.doc(GoalDoc, conversationId), input, now);

const decodeCriteria = Schema.decodeUnknownOption(CriteriaPayload);

export const criteriaAnswered = async (
  tx: Tx,
  conversationId: ConversationId,
  record: ApprovalRecord
): Promise<void> => {
  if (record.kind !== "criteria" || record.status !== "accepted") {
    return;
  }

  const payload = decodeCriteria(record.payload);

  if (Option.isNone(payload)) {
    return;
  }

  await bindCriteria(
    tx,
    conversationId,
    {
      objective: Option.none(),
      criteria: payload.value.criteria,
      mode: "append",
    },
    record.answeredAt ?? record.askedAt
  );
};

export interface VerdictInput {
  readonly criterionId: string;
  readonly changedAt: number;
  readonly verdict: VerdictState;
}

export type VerdictOutcome = "recorded" | "duplicate" | "stale";

const isSameCriterion = (
  criterion: CriterionStateDoc,
  input: VerdictInput
): boolean =>
  criterion.changedAt === input.changedAt &&
  JSON.stringify(criterion.judge) === JSON.stringify(input.verdict.judge);

export const applyVerdict = (
  goal: GoalState,
  input: VerdictInput
): VerdictOutcome => {
  const criterion = goal.criteria.find((item) => item.id === input.criterionId);

  if (criterion === undefined || !isSameCriterion(criterion, input)) {
    return "stale";
  }

  if (criterion.verdict?.runId === input.verdict.runId) {
    return "duplicate";
  }

  criterion.verdict = input.verdict;
  criterion.state = input.verdict.ok ? "met" : "failed";
  criterion.tries += 1;

  return "recorded";
};

export const recordVerdict = async (
  tx: Tx,
  conversationId: ConversationId,
  input: VerdictInput
): Promise<VerdictOutcome> =>
  applyVerdict(await tx.doc(GoalDoc, conversationId), input);

export interface UserMark {
  readonly criterionId: string;
  readonly ok: boolean;
  readonly note: Option.Option<string>;
  readonly at: number;
}

export type MarkOutcome = VerdictOutcome | "not_found" | "not_user_judge";

export const applyMark = (goal: GoalState, mark: UserMark): MarkOutcome => {
  const criterion = goal.criteria.find((item) => item.id === mark.criterionId);

  if (criterion === undefined) {
    return "not_found";
  }

  if (criterion.judge.kind !== "user") {
    return "not_user_judge";
  }

  return applyVerdict(goal, {
    criterionId: criterion.id,
    changedAt: criterion.changedAt,
    verdict: {
      at: mark.at,
      ok: mark.ok,
      judge: { kind: "user" },
      evidence: {
        exit: null,
        tail: null,
        sha: null,
        model: null,
        note: Option.getOrNull(mark.note),
      },
      runId: `mark-${String(mark.at)}`,
    },
  });
};

export const markByUser = async (
  tx: Tx,
  conversationId: ConversationId,
  mark: UserMark
): Promise<MarkOutcome> =>
  applyMark(await tx.doc(GoalDoc, conversationId), mark);
