import type { ThreadShell } from "@cairn/protocol/Shell";
import type { ChildCheck } from "@cairn/protocol/Subagents";
import type { Entry } from "@cairn/protocol/Thread";
import { Array, DateTime, Option, Schema } from "effect";

import type { SubagentRequest } from "./SubagentRollup.ts";
import type { ThreadStateRow, ThreadStatus } from "./ThreadState.ts";
import { THREAD_LABELS, threadStatus } from "./ThreadState.ts";

export type ChildStepKind =
  | "go"
  | "started"
  | "working"
  | "reported"
  | "checked";

export type ChildStepState = "done" | "now" | "todo" | "failed" | "stopped";

export interface ChildStep {
  readonly kind: ChildStepKind;
  readonly title: string;
  readonly state: ChildStepState;
  readonly meta: Option.Option<string>;
}

export type ChildStepsRow = ThreadStateRow &
  Pick<
    ThreadShell,
    "worktreePath" | "latestRunStartedAt" | "latestRunCompletedAt"
  >;

export interface ChildStepsContext {
  readonly request: Option.Option<SubagentRequest>;
  readonly hasReport: boolean;
  readonly answered: Option.Option<boolean>;
  readonly check: Option.Option<ChildCheck>;
}

export const CheckStepText = {
  checked: "Checked by an outside judge",
  notMet: "Not met by an outside judge",
  notRun: "Not checked by an outside judge",
} as const;

const checkedStep = (
  check: ChildCheck,
  reported: ChildStepState
): ChildStep => {
  const step = {
    kind: "checked",
    title: CheckStepText.checked,
    state: "todo",
    meta: Option.none(),
  } satisfies ChildStep;

  if (reported !== "done") {
    return step;
  }

  if (check.verdict === "running") {
    return { ...step, state: "now" };
  }

  if (check.verdict === "met") {
    return { ...step, state: "done" };
  }

  if (check.verdict === "notMet") {
    return {
      ...step,
      title: CheckStepText.notMet,
      state: "failed",
      meta: Option.some(
        check.note ??
          (check.exit === null ? "No exit code" : `Exit ${String(check.exit)}`)
      ),
    };
  }

  if (check.verdict === "notRun") {
    return { ...step, title: CheckStepText.notRun, state: "stopped" };
  }

  return step;
};

const ModelMessage = Schema.Struct({
  role: Schema.String,
  stopReason: Schema.optionalKey(Schema.String),
});

const decodeModelMessage = Schema.decodeUnknownOption(ModelMessage);

const ANSWER_STOP_REASONS: ReadonlySet<string> = new Set(["stop", "length"]);

export const lastRunAnsweredIn = (
  entries: ReadonlyArray<Entry>
): Option.Option<boolean> =>
  Array.findLast(entries, (entry) =>
    Option.flatMap(
      Option.flatMap(Option.fromUndefinedOr(entry.model), Array.head),
      decodeModelMessage
    ).pipe(
      Option.filter(
        (message) => message.role === "user" || message.role === "assistant"
      ),
      Option.map(
        (message) =>
          message.role === "assistant" &&
          ANSWER_STOP_REASONS.has(message.stopReason ?? "")
      )
    )
  );

const completedLatestRun = (row: ChildStepsRow): boolean =>
  Option.exists(row.latestRunCompletedAt, (completed) =>
    Option.match(row.latestRunStartedAt, {
      onNone: () => true,
      onSome: (started) => !DateTime.isLessThan(completed, started),
    })
  );

const LIVE: ReadonlySet<ThreadStatus> = new Set<ThreadStatus>([
  "approval",
  "go",
  "input",
  "asking-parent",
  "working",
  "waiting",
  "limited",
]);

const holdWordOf = (status: ThreadStatus): Option.Option<string> =>
  status === "ready" || status === "working"
    ? Option.none()
    : Option.some(THREAD_LABELS[status].word);

export const childStepsOf = (
  row: ChildStepsRow,
  context: ChildStepsContext
): ReadonlyArray<ChildStep> => {
  const status = threadStatus(row, context.request);
  const isLive = LIVE.has(status);

  const hasStarted =
    Option.isSome(row.latestRunStartedAt) ||
    (isLive && row.activity !== "preparing" && row.activity !== "idle");

  const hasAnswered =
    context.hasReport ||
    Option.getOrElse(context.answered, () => completedLatestRun(row));

  let working: ChildStepState = "todo";

  if (status === "failed") {
    working = "failed";
  } else if (hasStarted && isLive) {
    working = "now";
  } else if (hasStarted) {
    working = hasAnswered ? "done" : "stopped";
  }

  let started: ChildStepState = "todo";

  if (hasStarted) {
    started = "done";
  } else if (isLive) {
    started = "now";
  }

  const reported: ChildStepState = working === "done" ? "done" : "todo";

  return [
    {
      kind: "go",
      title: "You said go",
      state: "done",
      meta: Option.none(),
    },
    {
      kind: "started",
      title: Option.isSome(row.worktreePath)
        ? "Started, in a worktree"
        : "Started, in the project's checkout",
      state: started,
      meta: Option.none(),
    },
    {
      kind: "working",
      title: "Working on it",
      state: working,
      meta: working === "now" ? holdWordOf(status) : Option.none(),
    },
    {
      kind: "reported",
      title: "Said what it did",
      state: reported,
      meta: Option.none(),
    },
    ...Option.toArray(
      Option.map(context.check, (check) => checkedStep(check, reported))
    ),
  ];
};

export const doneStepCount = (steps: ReadonlyArray<ChildStep>): number =>
  steps.filter((step) => step.state === "done").length;
