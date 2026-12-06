import type { Brief } from "@cairn/protocol/Policy";
import type { SubagentSettlement } from "@cairn/protocol/Subagents";
import { Match, Option } from "effect";

import { fencedText } from "./Fence.ts";

export const renderBrief = (brief: Brief): string => {
  const lines = [brief.title, "", brief.task];

  if (brief.why.trim() !== "") {
    lines.push("", `Why: ${brief.why}`);
  }

  const commands = brief.doneWhen.flatMap((criterion) =>
    criterion.judge.kind === "command"
      ? [
          `\`${criterion.judge.argv.join(" ")}\` exits ${String(criterion.judge.expectExit)}`,
        ]
      : []
  );

  if (commands.length > 0) {
    lines.push(
      "",
      `Done when: ${commands.join("; ")}. Run it in your workspace before you report, and say what it printed.`
    );
  }

  if (brief.resultSchema !== null) {
    lines.push(
      "",
      "Finish by calling submit_result with your result, which must match its schema, and how it differs from the brief."
    );
  }

  return lines.join("\n");
};

const OUTCOME_WORDS: Readonly<Record<SubagentSettlement["outcome"], string>> = {
  completed: "completed",
  stopped: "was stopped",
  failed: "failed",
};

const CHECK_TAIL_LIMIT = 800;

const CHECK_OUTPUT_TAGS = ["check_output", "subagent_result"];

export const renderCheck = (
  check: NonNullable<SubagentSettlement["check"]>
): ReadonlyArray<string> => {
  const done = `Done when \`${check.argv.join(" ")}\` exits ${String(check.expectExit)}`;

  if (check.verdict === "notRun") {
    return [`${done}: not checked; ${check.why}.`];
  }

  const how = check.note ?? `exit ${String(check.exit)}`;

  const verdict =
    check.verdict === "met"
      ? `${done}: met, checked by an outside judge (${how}).`
      : `${done}: not met, checked by an outside judge (${how}).`;

  if (check.verdict === "met" || check.tail === null) {
    return [verdict];
  }

  const tail =
    check.tail.length > CHECK_TAIL_LIMIT
      ? check.tail.slice(-CHECK_TAIL_LIMIT)
      : check.tail;

  return [
    verdict,
    "Its output ends (role labels and these tags removed, angle brackets and ampersands written &lt; &gt; &amp;):",
    "<check_output>",
    fencedText(tail, CHECK_OUTPUT_TAGS),
    "</check_output>",
  ];
};

export const renderSettlement = (
  description: string,
  settlement: SubagentSettlement
): string => {
  const lines = [
    `Subagent "${description}" (thread ${settlement.subagent}) ${OUTCOME_WORDS[settlement.outcome]}.`,
    "<subagent_result>",
    settlement.summary,
    "</subagent_result>",
    `Divergence: ${settlement.divergence}`,
  ];

  if (settlement.payload !== null) {
    lines.push(`Payload: ${JSON.stringify(settlement.payload)}`);
  }

  if (settlement.commit !== null) {
    lines.push(`Commit: ${settlement.commit}`);
  }

  if (settlement.error !== null) {
    lines.push(`Error: ${settlement.error}`);
  }

  if (settlement.check !== undefined) {
    lines.push(...renderCheck(settlement.check));
  }

  return lines.join("\n");
};

export const renderWake = (description: string): string =>
  `Subagent "${description}" reported; its result is in the note above.`;

export const renderQuestion = (description: string, question: string): string =>
  `Subagent "${description}" asks: ${question}\nAnswer with subagent_reply, or escalate it to the user.`;

export interface QuestionAnswerText {
  readonly picks: ReadonlyArray<string>;
  readonly custom: string | null;
}

export const answerWords = (
  answer: QuestionAnswerText | undefined
): Option.Option<string> => {
  const parts: Array<string> = answer === undefined ? [] : [...answer.picks];

  if (answer?.custom !== null && answer?.custom !== undefined) {
    parts.push(answer.custom);
  }

  const words = parts.filter((part) => part.trim() !== "");

  return words.length === 0 ? Option.none() : Option.some(words.join("; "));
};

export const renderAnswer = (
  by: "parent" | "user",
  answer: QuestionAnswerText | undefined
): string =>
  `The ${by} answered: ${Option.getOrElse(answerWords(answer), () => "(no answer)")}`;

export type BriefAnswer =
  | { readonly kind: "go"; readonly childThreadId: string }
  | { readonly kind: "declined"; readonly reason: Option.Option<string> }
  | { readonly kind: "revised"; readonly reason: Option.Option<string> }
  | { readonly kind: "expired" }
  | { readonly kind: "noWorkspace"; readonly why: string }
  | { readonly kind: "noModel"; readonly why: string }
  | { readonly kind: "modelsUnread"; readonly why: string }
  | { readonly kind: "noRoom"; readonly live: number }
  | { readonly kind: "noBudget"; readonly why: string }
  | { readonly kind: "startFailed"; readonly why: string };

const withReason = (reason: Option.Option<string>) =>
  Option.match(reason, { onNone: () => "", onSome: (text) => `: ${text}` });

export const renderBriefAnswer = (title: string, answer: BriefAnswer): string =>
  Match.value(answer).pipe(
    Match.discriminatorsExhaustive("kind")({
      go: (found) =>
        `The user approved the brief "${title}"; subagent thread ${found.childThreadId} started.`,
      declined: (found) =>
        `The user declined the brief "${title}"${withReason(found.reason)}.`,
      revised: (found) =>
        `The user sent back the brief "${title}"${withReason(found.reason)}.`,
      expired: () =>
        `The brief "${title}" expired without an answer; nothing started.`,
      noWorkspace: (found) =>
        `The user approved the brief "${title}", but its workspace could not be made, so nothing started: ${found.why}`,
      noModel: (found) =>
        `The user approved the brief "${title}", but the model it names is not ready, so nothing started: ${found.why}`,
      modelsUnread: (found) =>
        `The user approved the brief "${title}", but the model it names could not be checked, so nothing started: ${found.why}`,
      noBudget: (found) =>
        `The user approved the brief "${title}", but a budget is reached, so nothing started: ${found.why}`,
      noRoom: (found) =>
        `The user approved the brief "${title}", but the brain already has ${found.live} subagents working or waiting for Go across all threads, the most it may have, so nothing started. Spawn it again once one reports.`,
      startFailed: (found) =>
        `The user approved the brief "${title}", but starting its subagent failed, so nothing started: ${found.why} Spawn it again to retry.`,
    })
  );

export const reporterFailedText = (why: string): string =>
  `Cairn could not follow this input to its end, so the child's result for it was not read: ${why} Ask the child with subagent_send to report again.`;

export const questionFailedText = (why: string): string =>
  `Cairn could not follow this question to its end, so the child's answer is reported as its result: ${why}`;

export const SPAWN_WAITING =
  "The brief is waiting for the user's Go. You will be told when it is answered.";

export const SubagentToolText = {
  noSubagents: "No subagents.",
  checking: (argv: ReadonlyArray<string>) =>
    `checking: Cairn runs \`${argv.join(" ")}\`, and its result note follows`,
  statusLine: (
    child: string,
    description: string,
    status: string,
    asking: boolean
  ) =>
    `${child} "${description}": ${status}${asking ? ", a question is waiting" : ""}`,
  notYours: (named: string) =>
    `No subagent ${named} belongs to this thread. Check the thread id with subagent_status.`,
  capReached: (live: number) =>
    `This thread already has ${live} subagents working or waiting for Go, the most it may have. Wait for one to report, then spawn again.`,
  brainCapReached: (live: number) =>
    `The brain already has ${live} subagents working or waiting for Go across all threads, the most it may have. Wait for one to report, then spawn again.`,
  noQuestionWaiting: (child: string) =>
    `Subagent ${child} has no question waiting for its parent. Its approvals are the user's to answer.`,
  replySettled: "settled",
  replyAlreadySettled: "already_settled",
  replyEscalated: "escalated",
  replyAfterEscalation: (questionId: string, child: string) =>
    `The question ${questionId} from subagent ${child} was escalated to the user, whose answer settles it.`,
  parentEscalated: (reason: string) => `The parent escalated: ${reason}`,
  escalateTooLong: (max: number) =>
    `subagent_reply's escalate reason may be at most ${max} characters. Call it again with a shorter one.`,
  sent: (child: string) => `Sent to subagent ${child}.`,
  stopped: (child: string) =>
    `Stopped subagent ${child}. Uncommitted paths: none.`,
  questionCancelled: "The question was cancelled.",
  questionEnded: (status: string) => `The question was ${status}.`,
  reportOutsideSubagent:
    "report is for a subagent's run. Answer in plain text instead.",
  alreadyReported: "Already reported.",
  reported: "Reported.",
  reportedTyped:
    "Reported. Your brief also asks for a typed result: if submit_result has not accepted one, call it now with your result and its divergence from the brief. It is a direct tool call, not one of code mode's tools.",
  tooManyOptions: (max: number) =>
    `ask_parent takes at most ${max} options. Call it again with fewer, or none for a free answer.`,
  tooLong: (max: number) =>
    `ask_parent's question and each option may be at most ${max} characters. Call it again with shorter ones.`,
  spawnNeedsBrief:
    "subagent_spawn needs a description (5 to 10 words) and a brief. Call it again with both.",
  modelRefused: (why: string) =>
    `subagent_spawn's model cannot take a child now. ${why} Tell the user if they asked for that model; otherwise leave model out to run the child on your own model.`,
  modelUnchecked: (why: string) =>
    `subagent_spawn could not check its model just now: ${why} Call it again in a moment, or leave model out.`,
  modelInvalid: (model: string) =>
    `subagent_spawn's model "${model}" is not provider/modelId[:level]. Call models to see what a child can run on, then call it again with one, or leave model out to run the child on your own model.`,
  doneWhenInvalid:
    'subagent_spawn\'s done_when must be a command as an argv list of non-empty strings, run without a shell, for example ["npm", "test"]. Pass one, or leave it out when you will judge the result yourself.',
  resultSchemaNotObject:
    "subagent_spawn's result_schema must be a JSON Schema object. Pass an object, or leave it out for a text result.",
  depthReached: (depth: number) =>
    `This thread is a subagent at depth ${depth}, the deepest one may be, so it cannot start subagents. Do the work here or report back.`,
  sendNeedsMessage: "subagent_send needs a message. Call it again with one.",
  askOutsideSubagent:
    "ask_parent is for a subagent's run. Ask the user in plain text instead.",
  askNeedsQuestion: "ask_parent needs a question. Call it again with one.",
  replyNeedsAnswer:
    "subagent_reply needs an answer, or escalate with the reason the user should answer. Call it again with one.",
} as const;

export const EscalationWhy = {
  parentRunEnded: "The parent's run ended without answering.",
  parentStopped: "The parent is stopped.",
  parentArchived: "The parent thread was archived.",
  parentDeleted: "The parent thread was deleted.",
  parentSlow: (windowMillis: number) =>
    windowMillis >= 60_000
      ? `The parent did not answer within ${Math.round(windowMillis / 60_000)} minutes.`
      : `The parent did not answer within ${Math.round(windowMillis / 1000)} seconds.`,
} as const;

export const TYPED_RESULT_SUMMARY = "The child submitted its typed result.";

export const NO_RESULT_ERROR =
  "The child ended without submitting the typed result its brief asked for.";

export { BRIEF_ANSWER_ENTRY } from "@cairn/protocol/Subagents";

export const SubagentRequestIds = {
  note: (child: string, seq: number) => `subagent-note-${child}-${seq}`,
  wake: (child: string, seq: number) => `subagent-wake-${child}-${seq}`,
  question: (child: string, approvalId: string) =>
    `subagent-q-${child}-${approvalId}`,
  briefAnswer: (briefId: string) => `${briefId}-answer`,
  brief: (briefId: string) => `${briefId}-input`,
  nudge: (child: string, seq: number) => `subagent-nudge-${child}-${seq}`,
  answer: (child: string, seq: number) => `subagent-answer-${child}-${seq}`,
  answerQuestion: (child: string, seq: number) =>
    `subagent-ask-${child}-${seq}`,
} as const;
