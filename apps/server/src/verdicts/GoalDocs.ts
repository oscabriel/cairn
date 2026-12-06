import { GOAL_DOCUMENT, JudgeRef } from "@cairn/protocol/Policy";
import type { Criterion, GoalDocument, Verdict } from "@cairn/protocol/Policy";
import type { DocumentState } from "@cairn/protocol/Thread";
import type { JsonValue } from "@earendil-works/chord/json";
import { defineDoc } from "@earendil-works/pi-durable";
import { Schema } from "effect";

import { migrateGoal } from "../brain/RolesRetired.ts";
import { plainCopy } from "../brain/SubagentDocs.ts";

export type JudgeRefState = DocumentState<typeof JudgeRef>;

export type VerdictState = DocumentState<typeof Verdict>;

export type EvidenceState = VerdictState["evidence"];

export type CriterionStateDoc = DocumentState<typeof Criterion>;

export type GoalState = DocumentState<typeof GoalDocument>;

export const NO_GOAL = (): GoalState => ({
  objective: "",
  criteria: [],
  envelope: null,
  closedAt: null,
  closedBy: null,
});

export const GoalDoc = defineDoc<GoalState>({
  kind: GOAL_DOCUMENT,
  version: 2,
  migrate: migrateGoal,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  initial: NO_GOAL,
  checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 20,
});

export interface JudgeRunItemState {
  [key: string]: JsonValue;
  taskId: number;
  criterionId: string;
  changedAt?: number;
  queuedAt: number;
  settledAt: number | null;
}

export interface JudgeRunsState {
  [key: string]: JsonValue;
  items: { [toolTaskId: string]: JudgeRunItemState };
}

export const JUDGE_RUNS_DOCUMENT = "cairn.judge-runs";

export const JudgeRunsDoc = defineDoc<JudgeRunsState>({
  kind: JUDGE_RUNS_DOCUMENT,
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  initial: () => ({ items: {} }),
  checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 50,
});

const encodeJudge = Schema.encodeSync(JudgeRef);

export const judgeState = (judge: JudgeRef): JudgeRefState =>
  plainCopy(encodeJudge(judge));
