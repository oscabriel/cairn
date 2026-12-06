import type {
  ApprovalRecord,
  Brief,
  BudgetRaisePayload,
  CriterionProposal,
  JudgeRef,
  ProgramPayload,
} from "@cairn/protocol/Policy";
import type { Budget } from "@cairn/protocol/Spend";
import { Match, Option } from "effect";

import { briefSpec, judgeModelText, namedSpecText } from "./BriefGo.ts";
import { tokensShort } from "./Meters.ts";
import { RequestBody } from "./PendingRequests.ts";
import { runtimeModePresentation } from "./RuntimeMode.ts";

export type CardLine = readonly [label: string, value: string];

export const requestKindWord = (body: RequestBody): string =>
  RequestBody.$match(body, {
    Approval: () => "Approval",
    Question: () => "Question",
    Brief: ({ payload }) =>
      payload.type === "workflow" ? "Workflow" : "Brief",
    Criteria: () => "Criteria",
  });

export const requestTitle = (
  record: Pick<ApprovalRecord, "tool">,
  body: RequestBody
): string =>
  RequestBody.$match(body, {
    Approval: ({ payload }) =>
      Option.match(payload, {
        onNone: () => `Allow ${record.tool}?`,
        onSome: (found) =>
          found.type === "budget-raise"
            ? "Raise the budget?"
            : "Run this program?",
      }),
    Question: ({ questions }) =>
      questions.length === 1
        ? (questions[0]?.header ?? "Question")
        : `${questions.length} questions`,
    Brief: ({ payload }) =>
      payload.type === "workflow" ? payload.name : payload.title,
    Criteria: () => "Bind these criteria?",
  });

export const dollarsText = (micros: number): string =>
  `$${(micros / 1_000_000).toFixed(2)}`;

const grouped = (count: number): string =>
  count.toLocaleString("en-US", { maximumFractionDigits: 0 });

export const budgetText = (budget: Budget): string => {
  const parts: Array<string> = [];

  if (budget.maxListMicros !== null) {
    parts.push(`${dollarsText(budget.maxListMicros)} at API list price`);
  }

  if (budget.maxTokens !== null) {
    parts.push(`${grouped(budget.maxTokens)} tokens`);
  }

  return parts.length === 0 ? "No limit" : parts.join(", ");
};

export const judgeText = (judge: JudgeRef): string =>
  Match.value(judge).pipe(
    Match.discriminatorsExhaustive("kind")({
      command: (found) =>
        `the command \`${found.argv.join(" ")}\` exits ${found.expectExit}`,
      user: () => "you",
      model: (found) => `a model (${judgeModelText(found.spec)})`,
      verification: (found) => `the ${found.recipe} recipe`,
    })
  );

export const criterionText = (criterion: CriterionProposal): string =>
  `${criterion.text} (judged by ${judgeText(criterion.judge)})`;

export const BriefJudgeText = {
  doneWhenLabel: "Done when",
  judgedByLabel: "Judged by",
  command: (argv: ReadonlyArray<string>, expectExit: number) =>
    `\`${argv.join(" ")}\` exits ${String(expectExit)}`,
  commandJudge:
    "An outside judge: Cairn runs the command in the child's workspace when its run completes",
  notRunInMode: (mode: string, accepts: string) =>
    `No outside judge in ${mode} mode, where a command asks first; ${accepts}`,
  noOutsideJudge: (accepts: string) => `No outside judge; ${accepts}`,
  parentAccepts: "the parent accepts the result",
} as const;

const acceptsClause = (text: string): string => {
  const trimmed = text.trim().replace(/\.$/u, "");

  return `${trimmed.slice(0, 1).toLowerCase()}${trimmed.slice(1)}`;
};

const judgedLines = (brief: Brief): ReadonlyArray<CardLine> => {
  const commands = brief.doneWhen.flatMap((criterion) =>
    criterion.judge.kind === "command"
      ? [
          BriefJudgeText.command(
            criterion.judge.argv,
            criterion.judge.expectExit
          ),
        ]
      : []
  );

  const accepts = brief.doneWhen.find(
    (criterion) => criterion.judge.kind !== "command"
  );

  const acceptedBy =
    accepts === undefined
      ? BriefJudgeText.parentAccepts
      : acceptsClause(accepts.text);

  if (commands.length === 0) {
    return [
      [BriefJudgeText.judgedByLabel, BriefJudgeText.noOutsideJudge(acceptedBy)],
    ];
  }

  const judge =
    brief.mode === "full-access"
      ? BriefJudgeText.commandJudge
      : BriefJudgeText.notRunInMode(
          runtimeModePresentation[brief.mode].label,
          acceptedBy
        );

  return [
    [BriefJudgeText.doneWhenLabel, commands.join("; ")],
    [BriefJudgeText.judgedByLabel, judge],
  ];
};

const whoText = (brief: Brief): string =>
  Option.match(briefSpec(brief), {
    onNone: () => "The parent's model",
    onSome: namedSpecText,
  });

const whereText = (brief: Brief): string => {
  const place =
    brief.workspace === "worktree"
      ? `A worktree from ${brief.base ?? "the parent's HEAD"}`
      : "The parent's checkout";

  return brief.writes.length === 0
    ? place
    : `${place}; writes ${brief.writes.join(", ")}`;
};

export const briefLines = (brief: Brief): ReadonlyArray<CardLine> => {
  const lines: Array<CardLine> = [
    ["Do", brief.task],
    ["Why", brief.why],
  ];

  if (brief.avoid.length > 0) {
    lines.push(["Avoid", brief.avoid.join("; ")]);
  }

  lines.push(
    ...judgedLines(brief),
    ["Where", whereText(brief)],
    ["Who", `${whoText(brief)}, ${runtimeModePresentation[brief.mode].label}`],
    ["Budget", budgetText(brief.budget)]
  );

  return lines;
};

const isWorkflowScope = (scope: string): boolean => scope.startsWith("wf-");

const spentText = (
  spent: NonNullable<BudgetRaisePayload["spent"]>,
  line: Budget
): string => {
  const parts: Array<string> = [];

  if (line.maxListMicros !== null) {
    parts.push(
      `${dollarsText(spent.listMicros)} of ${dollarsText(line.maxListMicros)} at API list price`
    );
  }

  if (line.maxTokens !== null) {
    parts.push(
      `${tokensShort(spent.tokens)} of ${tokensShort(line.maxTokens)} tokens`
    );
  }

  return parts.length === 0
    ? `${dollarsText(spent.listMicros)} at API list price; ${tokensShort(spent.tokens)} tokens`
    : parts.join("; ");
};

export const budgetRaiseLines = (
  raise: BudgetRaisePayload
): ReadonlyArray<CardLine> => [
  [
    "Scope",
    raise.title ??
      (isWorkflowScope(raise.scope)
        ? "A workflow of this thread"
        : "This thread"),
  ],
  [
    "Spent",
    raise.spent === undefined
      ? "Not recorded on this raise"
      : spentText(raise.spent, raise.from),
  ],
  ["Raise to", budgetText(raise.to)],
];

export const approvalDetail = (
  summary: string,
  payload: Option.Option<BudgetRaisePayload | ProgramPayload>
): Option.Option<string> =>
  Option.match(payload, {
    onNone: () => Option.some(summary),
    onSome: (found) =>
      found.type === "program" ? Option.some(found.code) : Option.none(),
  });
