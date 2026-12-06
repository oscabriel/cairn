import type { Decider, Envelope, WorkflowLaunch } from "@cairn/protocol/Policy";
import type { Budget } from "@cairn/protocol/Spend";
import type { DocumentState } from "@cairn/protocol/Thread";
import type {
  NodeReceipt,
  NodeRecord,
  NodeState,
  WorkflowState,
} from "@cairn/protocol/Workflows";
import type { JsonValue } from "@earendil-works/chord/json";
import { copyJson } from "@earendil-works/chord/json";
import type { UsageState } from "@earendil-works/pi-durable";
import { defineDoc } from "@earendil-works/pi-durable";
import { Option } from "effect";

import type { ApprovalRecord } from "../brain/CairnDocs.ts";
import type {
  WorkflowItemState,
  WorkflowsState,
} from "../brain/WorkflowsDoc.ts";
import { launchOf } from "../brain/WorkflowsDoc.ts";

export type NodeReceiptState = DocumentState<typeof NodeReceipt>;

export type NodeItemState = DocumentState<typeof NodeRecord>;

export type BudgetState = DocumentState<typeof Budget>;

export interface WorkflowSourceState {
  [key: string]: JsonValue;
  name: string;
  source: string;
}

export interface WorkflowSourcesState {
  [key: string]: JsonValue;
  items: { [workflowId: string]: WorkflowSourceState };
}

export const WorkflowSourcesDoc = defineDoc<WorkflowSourcesState>({
  kind: "cairn.workflow-sources",
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  initial: () => ({ items: {} }),
  checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 20,
});

export interface LaunchRunState {
  [key: string]: JsonValue;
  run: number | null;
}

export interface LaunchRunsState {
  [key: string]: JsonValue;
  items: { [workflowId: string]: LaunchRunState };
}

export const LaunchRunsDoc = defineDoc<LaunchRunsState>({
  kind: "cairn.workflow-launch-runs",
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  initial: () => ({ items: {} }),
  checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 50,
});

export const isLaunchOfRun = (
  runs: Readonly<LaunchRunsState> | undefined,
  workflowId: string,
  run: Option.Option<number>
): boolean => {
  const bound = runs?.items[workflowId];

  return (
    bound !== undefined &&
    (bound.run === null || Option.contains(run, bound.run))
  );
};

export const workflowIdOf = (taskId: number) => `wf-${String(taskId)}`;

export const nodeIdOf = (taskId: number) => `n-${String(taskId)}`;

export const nodeRequestIdOf = (workflowId: string, nodeId: string) =>
  `wf-${workflowId}-${nodeId}`;

export const nudgeRequestIdOf = (requestId: string) => `${requestId}-nudge`;

export const resultRefOf = (codemodeTaskId: number) =>
  `task-${String(codemodeTaskId)}`;

const ENDED: ReadonlySet<NodeState> = new Set<NodeState>([
  "settled",
  "failed",
  "stopped",
  "refused",
]);

export const isNodeEnded = (state: NodeState) => ENDED.has(state);

const WORKFLOW_ENDED: ReadonlySet<WorkflowState> = new Set<WorkflowState>([
  "finished",
  "failed",
  "stopped",
  "declined",
]);

export const isWorkflowEnded = (state: WorkflowState) =>
  WORKFLOW_ENDED.has(state);

export interface ProposeInput {
  readonly launch: WorkflowLaunch;
  readonly approvalId: string;
  readonly sample: Option.Option<number>;
}

export const proposedRecord = (input: ProposeInput): WorkflowItemState => {
  const { launch } = input;

  return {
    id: launch.workflowId,
    name: launch.name,
    description: launch.description,
    phases: launch.phases.map((phase) => ({
      title: phase.title,
      detail: phase.detail,
    })),
    scriptHash: launch.scriptHash,
    scriptRef: launch.scriptRef,
    args: copyJson(launch.args),
    state: "proposed",
    outcome: null,
    approvalId: input.approvalId,
    decidedBy: null,
    decidedAt: null,
    sample: Option.getOrNull(input.sample),
    budget: {
      maxListMicros: launch.envelope.budget.maxListMicros,
      maxTokens: launch.envelope.budget.maxTokens,
      maxTurns: launch.envelope.budget.maxTurns,
      maxMinutes: launch.envelope.budget.maxMinutes,
      planGuard:
        launch.envelope.budget.planGuard === null
          ? null
          : { ...launch.envelope.budget.planGuard },
      warnAt: launch.envelope.budget.warnAt,
    },
    estimate: launch.estimate === null ? null : { ...launch.estimate },
    codemodeTaskId: null,
    startedAt: null,
    endedAt: null,
    result: null,
    nodes: {},
    log: {},
    spent: { tokens: 0, listMicros: 0, unpricedTokens: 0 },
    softAt: null,
    spentAt: null,
  };
};

export const approveRecord = (
  record: WorkflowItemState,
  decidedBy: DocumentState<typeof Decider>,
  at: number
): boolean => {
  if (record.state !== "proposed") {
    return false;
  }

  record.state = "approved";
  record.decidedBy = decidedBy;
  record.decidedAt = at;

  return true;
};

export const endApprovedRow = (
  row: WorkflowItemState,
  why: "run-stopped" | "superseded",
  at: number
): boolean => {
  if (row.state !== "approved") {
    return false;
  }

  row.state = "declined";
  row.decidedBy = { kind: "system", why };
  row.decidedAt = at;
  row.endedAt = at;

  return true;
};

export const envelopeOf = (record: ApprovalRecord): Option.Option<Envelope> =>
  Option.map(launchOf(record), (launch) => launch.envelope);

export const dispatchedCount = (record: WorkflowItemState): number =>
  Object.values(record.nodes).filter((node) => node.state !== "refused").length;

export const nextIndex = (record: WorkflowItemState): number =>
  Object.keys(record.nodes).length;

export interface UsageTotals {
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
  readonly totalTokens: number;
  readonly costTotal: number;
}

export const usageTotals = (
  usage: Readonly<UsageState> | undefined
): UsageTotals => {
  const sum = {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    costTotal: 0,
  };

  for (const bucket of Object.values(usage?.models ?? {})) {
    sum.input += bucket.input;
    sum.output += bucket.output;
    sum.cacheRead += bucket.cacheRead;
    sum.cacheWrite += bucket.cacheWrite;
    sum.totalTokens += bucket.totalTokens;
    sum.costTotal += bucket.cost.total;
  }

  return sum;
};

export const settledTokens = (record: WorkflowItemState): number =>
  Object.values(record.nodes).reduce(
    (sum, node) => sum + (node.receipt?.totalTokens ?? 0),
    0
  );

export interface LedgerProblem {
  readonly workflowId: string;
  readonly nodeId: string;
  readonly problem: string;
}

const envelopeProblem = (
  workflow: Readonly<WorkflowItemState>,
  brief: ApprovalRecord,
  approvals: Readonly<Record<string, ApprovalRecord>>
): Option.Option<string> => {
  const by = brief.decidedBy;

  if (by?.kind !== "envelope") {
    return Option.none();
  }

  if (by.approvalId !== workflow.approvalId) {
    return Option.some(
      `brief ${brief.id} names envelope ${by.approvalId}, not its launch ${workflow.approvalId}`
    );
  }

  const launch = approvals[by.approvalId];

  return launch?.status === "accepted"
    ? Option.none()
    : Option.some(
        `brief ${brief.id}'s envelope ${by.approvalId} is ${launch?.status ?? "missing"}, not accepted`
      );
};

export const ledgerProblems = (
  workflows: Readonly<WorkflowsState>,
  approvals: Readonly<Record<string, ApprovalRecord>>
): ReadonlyArray<LedgerProblem> =>
  Object.values(workflows.items).flatMap((workflow) =>
    Object.values(workflow.nodes).flatMap((node): Array<LedgerProblem> => {
      if (node.state === "refused" || node.conversationId === null) {
        return [];
      }

      const problem = (text: string): Array<LedgerProblem> => [
        { workflowId: workflow.id, nodeId: node.id, problem: text },
      ];

      if (node.briefId === null) {
        return problem("no briefId");
      }

      const brief = approvals[node.briefId];

      if (brief?.status !== "accepted") {
        return problem(
          `briefId ${node.briefId} is ${brief?.status ?? "missing"}, not accepted`
        );
      }

      return Option.match(envelopeProblem(workflow, brief, approvals), {
        onNone: () => [],
        onSome: problem,
      });
    })
  );
