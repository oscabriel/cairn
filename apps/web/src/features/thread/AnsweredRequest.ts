import type {
  CancelReason,
  RequestedApproval,
} from "@cairn/domain/aggregates/Approval";
import type {
  ApprovalAnswer,
  ApprovalKind,
  Decider,
} from "@cairn/domain/Types";
import { HAND_EDIT_TOOL } from "@cairn/domain/Types";
import { Match, Option } from "effect";

import type { StatusMark } from "../../kit/Icons.ts";
import { budgetText, modeWord } from "../Describe.ts";
import { handAskOf } from "./HandAsk.ts";
import type { HandAsk } from "./HandAsk.ts";

export type AnsweredOutcome = "accepted" | "declined" | "lapsed";

export const ANSWERED_MARK: Readonly<Record<AnsweredOutcome, StatusMark>> = {
  accepted: "done",
  declined: "failed",
  lapsed: "idle",
};

export interface AnsweredSummary {
  readonly kind: string;
  readonly subject: string;
  readonly brief: boolean;
  readonly answer: string;
  readonly note: Option.Option<string>;
  readonly by: Option.Option<string>;
  readonly outcome: AnsweredOutcome;
}

const KIND_WORD: Readonly<Record<ApprovalKind, string>> = {
  tool_gate: "Tool",
  subagent_brief: "Subagent brief",
  question: "Question",
  workflow_launch: "Workflow launch",
  budget_raise: "Budget raise",
  goal_criteria: "Goal",
  secret_request: "Secret",
};

const CANCEL_WORD: Readonly<Record<CancelReason, string>> = {
  run_stopped: "Cancelled when the run stopped",
  thread_archived: "Cancelled when the thread was archived",
  superseded: "Cancelled for a newer request",
  boot: "Cancelled when the brain restarted",
};

const subjectOf = (approval: RequestedApproval): string =>
  Match.valueTags(approval.payload, {
    tool_gate: (shown) => shown.summary,
    subagent_brief: (shown) => shown.title,
    question: (shown) => shown.question,
    workflow_launch: (shown) =>
      shown.nodeCount === 1
        ? "A workflow of 1 node"
        : `A workflow of ${String(shown.nodeCount)} nodes`,
    budget_raise: (shown) => `To ${budgetText(shown.to)}`,
    goal_criteria: (shown) => shown.objective,
    secret_request: (shown) => shown.label,
  });

const handSubject = ({ facts, tool, work }: HandAsk): string =>
  (tool === HAND_EDIT_TOOL ? [facts] : [facts, work])
    .map((text) => text.trim())
    .filter((text) => text !== "")
    .join("\n");

const askedOf = (
  approval: RequestedApproval
): Pick<AnsweredSummary, "brief" | "kind" | "subject"> =>
  Option.match(handAskOf(approval, Option.none()), {
    onNone: () => ({
      kind: KIND_WORD[approval.kind],
      subject: subjectOf(approval),
      brief: false,
    }),
    onSome: (ask) => ({
      kind: ask.tool === HAND_EDIT_TOOL ? "File changes" : "Command",
      subject: handSubject(ask),
      brief: true,
    }),
  });

interface AnswerWords {
  readonly text: string;
  readonly outcome: AnsweredOutcome;
}

const declined: AnswerWords = { text: "Declined", outcome: "declined" };

const accepted = (text: string): AnswerWords => ({
  text,
  outcome: "accepted",
});

const readOnlyRefusal: AnswerWords = {
  text: "Refused because the thread was read only",
  outcome: "declined",
};

const answerWords = (answer: ApprovalAnswer): AnswerWords =>
  Match.valueTags(answer, {
    tool_gate: ({ decision, refusedReadOnly }) =>
      refusedReadOnly
        ? readOnlyRefusal
        : Match.value(decision).pipe(
            Match.when("accept_once", () => accepted("Allowed once")),
            Match.when("accept_for_thread", () =>
              accepted("Allowed for this thread")
            ),
            Match.when("accept_always", () => accepted("Always allowed")),
            Match.when("decline", () => declined),
            Match.exhaustive
          ),
    subagent_brief: ({ decision }) =>
      Match.value(decision).pipe(
        Match.when("go", () => accepted("Go")),
        Match.when("send_back", () => accepted("Sent back")),
        Match.when("decline", () => declined),
        Match.exhaustive
      ),
    question: ({ decision, text }) =>
      decision === "answer" ? accepted(text) : declined,
    workflow_launch: ({ decision }) =>
      Match.value(decision).pipe(
        Match.when("go", () => accepted("Go")),
        Match.when("run_on_one", () => accepted("Run on 1 first")),
        Match.when("send_back", () => accepted("Sent back")),
        Match.when("decline", () => declined),
        Match.exhaustive
      ),
    budget_raise: ({ decision }) =>
      decision === "accept" ? accepted("Raised") : declined,
    goal_criteria: ({ decision }) =>
      decision === "accept" ? accepted("Accepted") : declined,
    secret_request: ({ decision }) =>
      decision === "provided" ? accepted("Secret provided") : declined,
  });

const noteOf = (answer: ApprovalAnswer): Option.Option<string> => {
  if (answer._tag === "question") {
    return answer.reason;
  }

  return answer._tag === "secret_request" ? Option.none() : answer.note;
};

export const deciderWords = (decider: Decider): string =>
  Match.valueTags(decider, {
    User: () => "you",
    ParentThread: () => "its parent",
    Peer: () => "a peer brain",
    Mode: ({ mode }) => `the ${modeWord(mode)} mode`,
    Envelope: () => "the workflow's approval",
    Judge: () => "a judge",
    System: () => "the brain",
  });

const settledWords = (
  approval: RequestedApproval
): Pick<AnsweredSummary, "answer" | "note" | "outcome"> => {
  if (approval.status === "expired") {
    return { answer: "Expired", note: Option.none(), outcome: "lapsed" };
  }

  return Option.match(approval.answer, {
    onNone: () => ({
      answer: Option.match(approval.cancelReason, {
        onNone: () => "Cancelled",
        onSome: (reason) => CANCEL_WORD[reason],
      }),
      note: Option.none(),
      outcome: "lapsed" as const,
    }),
    onSome: (answer) => {
      const words = answerWords(answer);

      return {
        answer: words.text,
        note: noteOf(answer),
        outcome: words.outcome,
      };
    },
  });
};

export const answeredSummaryOf = (
  approval: RequestedApproval
): AnsweredSummary => ({
  ...askedOf(approval),
  ...settledWords(approval),
  by: Option.map(
    Option.filter(approval.decider, () => approval.status === "answered"),
    deciderWords
  ),
});

export const answeredSearchText = (summary: AnsweredSummary): string =>
  [
    summary.kind,
    summary.subject,
    summary.answer,
    Option.getOrElse(summary.note, () => ""),
  ].join("\n");
