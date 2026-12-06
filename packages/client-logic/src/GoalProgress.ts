import type { ThreadId } from "@cairn/protocol/Ids";
import { GoalDocument } from "@cairn/protocol/Policy";
import type {
  ApprovalRecord,
  Criterion,
  CriterionState,
  JudgeRef,
  Verdict,
} from "@cairn/protocol/Policy";
import type { GoalTally, ThreadShell } from "@cairn/protocol/Shell";
import { Match, Option, Schema } from "effect";

import { judgeModelText } from "./BriefGo.ts";
import { subagentDescendants } from "./SubagentRollup.ts";

const decodeGoal = Schema.decodeUnknownOption(GoalDocument);

export const goalOf = (
  document: Schema.Json | undefined
): Option.Option<GoalDocument> =>
  document === undefined ? Option.none() : decodeGoal(document);

export const isGoal = (goal: Option.Option<GoalDocument>): boolean =>
  Option.exists(goal, (found) => found.criteria.length > 0);

export const goalTallyOf = (
  goal: Option.Option<GoalDocument>
): Option.Option<GoalTally> =>
  Option.map(
    Option.filter(goal, (found) => found.criteria.length > 0),
    (found) => ({
      total: found.criteria.length,
      met: found.criteria.filter((criterion) => criterion.state === "met")
        .length,
      failed: found.criteria.filter((criterion) => criterion.state === "failed")
        .length,
    })
  );

export const goalTallyState = (tally: GoalTally): CriterionState => {
  if (tally.failed > 0) {
    return "failed";
  }

  return tally.met === tally.total ? "met" : "open";
};

export const goalTallyText = (tally: GoalTally): string =>
  tally.failed > 0
    ? `${String(tally.met)} of ${String(tally.total)} met, ${String(tally.failed)} not met`
    : `${String(tally.met)} of ${String(tally.total)} met`;

export const goalTallyShort = (tally: GoalTally): string =>
  `${String(tally.met)}/${String(tally.total)} met`;

export type ProgressRow = Pick<
  ThreadShell,
  "id" | "lineage" | "activity" | "activeRunId" | "pendingRuntimeRequest"
>;

export interface GoalProgress {
  readonly criteria: {
    readonly total: number;
    readonly met: number;
    readonly failed: number;
    readonly open: number;
  };
  readonly subagents: {
    readonly working: number;
    readonly asking: number;
  };
  readonly briefsWaiting: number;
  readonly criteriaWaiting: number;
  readonly line: string;
}

const count = (n: number, one: string, many: string): string =>
  `${String(n)} ${n === 1 ? one : many}`;

const isLive = (row: ProgressRow): boolean =>
  Option.isSome(row.activeRunId) ||
  row.activity === "preparing" ||
  row.activity === "running" ||
  row.activity === "waiting";

export const goalProgress = (
  threadId: ThreadId,
  goal: Option.Option<GoalDocument>,
  rows: ReadonlyArray<ProgressRow>,
  records: ReadonlyArray<ApprovalRecord>
): GoalProgress => {
  const criteria = Option.match(goal, {
    onNone: (): ReadonlyArray<Criterion> => [],
    onSome: (found) => found.criteria,
  });

  const met = criteria.filter((criterion) => criterion.state === "met").length;

  const failed = criteria.filter(
    (criterion) => criterion.state === "failed"
  ).length;

  let working = 0;
  let asking = 0;

  for (const child of subagentDescendants(threadId, rows)) {
    if (Option.isSome(child.pendingRuntimeRequest)) {
      asking += 1;
    } else if (isLive(child)) {
      working += 1;
    }
  }

  const pending = records.filter((record) => record.status === "pending");

  const briefsWaiting = pending.filter(
    (record) => record.kind === "brief"
  ).length;

  const criteriaWaiting = pending.filter(
    (record) => record.kind === "criteria"
  ).length;

  const parts = [
    criteria.length === 0
      ? "No criteria yet"
      : `${String(met)} of ${String(criteria.length)} criteria met`,
  ];

  const optional: ReadonlyArray<readonly [number, string]> = [
    [failed, `${String(failed)} not met`],
    [working, `${count(working, "subagent", "subagents")} working`],
    [asking, `${count(asking, "subagent", "subagents")} asking`],
    [
      briefsWaiting,
      `${count(briefsWaiting, "brief", "briefs")} waiting for Go`,
    ],
    [
      criteriaWaiting,
      `${count(criteriaWaiting, "criteria proposal", "criteria proposals")} waiting for you`,
    ],
  ];

  for (const [n, words] of optional) {
    if (n > 0) {
      parts.push(words);
    }
  }

  return {
    criteria: {
      total: criteria.length,
      met,
      failed,
      open: criteria.length - met - failed,
    },
    subagents: { working, asking },
    briefsWaiting,
    criteriaWaiting,
    line: parts.join(", "),
  };
};

export const criterionStateLabel = (
  state: CriterionState
): { readonly glyph: string; readonly word: string } =>
  Match.value(state).pipe(
    Match.when("met", () => ({ glyph: "✓", word: "Met" })),
    Match.when("failed", () => ({ glyph: "✗", word: "Not met" })),
    Match.when("open", () => ({ glyph: "○", word: "Open" })),
    Match.exhaustive
  );

const ALWAYS_PASSES: ReadonlySet<string> = new Set([
  "true",
  ":",
  "/bin/true",
  "/usr/bin/true",
]);

const shellScript = (argv: ReadonlyArray<string>): Option.Option<string> => {
  const [program, flag, script] = argv;
  const shell = (program ?? "").split("/").at(-1) ?? "";

  return ["sh", "bash", "zsh", "dash"].includes(shell) &&
    flag === "-c" &&
    script !== undefined
    ? Option.some(script.trim())
    : Option.none();
};

export const judgeWarning = (judge: JudgeRef): Option.Option<string> => {
  if (judge.kind !== "command" || judge.expectExit !== 0) {
    return Option.none();
  }

  const script = Option.getOrElse(shellScript(judge.argv), () =>
    judge.argv.join(" ")
  );

  const first = script.split(/\s+/u)[0] ?? "";

  return ALWAYS_PASSES.has(script) ||
    /^exit\s+0$/u.test(script) ||
    first === "echo" ||
    ALWAYS_PASSES.has(first)
    ? Option.some("This command always succeeds, so it decides nothing.")
    : Option.none();
};

export const judgeChip = (judge: JudgeRef): string =>
  Match.value(judge).pipe(
    Match.discriminatorsExhaustive("kind")({
      command: (found) =>
        `Command: ${found.argv.join(" ")}${found.expectExit === 0 ? "" : ` (exit ${String(found.expectExit)})`}`,
      user: () => "You",
      model: (found) => `Model: ${judgeModelText(found.spec)}`,
      verification: (found) => `Verification: ${found.recipe}`,
    })
  );

export const evidenceLines = (verdict: Verdict): ReadonlyArray<string> => {
  const { evidence } = verdict;

  return [
    `${verdict.ok ? "Passed" : "Did not pass"} (${verdict.runId})`,
    ...Option.toArray(
      Option.map(
        Option.fromNullOr(evidence.exit),
        (exit) => `Exit ${String(exit)}`
      )
    ),
    ...Option.toArray(
      Option.map(
        Option.fromNullOr(evidence.sha),
        (sha) => `At ${sha.slice(0, 12)}`
      )
    ),
    ...Option.toArray(
      Option.map(
        Option.fromNullOr(evidence.model),
        (model) => `Judged by ${model}`
      )
    ),
    ...Option.toArray(Option.fromNullOr(evidence.note)),
    ...Option.toArray(Option.fromNullOr(evidence.tail)),
  ];
};
