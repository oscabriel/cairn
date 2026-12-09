import type { RequestedApproval } from "@cairn/domain/aggregates/Approval";
import type { CriterionRecord } from "@cairn/domain/aggregates/Goal";
import type { ThreadRecord } from "@cairn/domain/aggregates/Thread";
import {
  ApprovalId,
  BrainId,
  CriterionId,
  ProjectId,
  ThreadId,
} from "@cairn/domain/Ids";
import type { ApprovalPayload, Budget, Judge } from "@cairn/domain/Types";
import type { GoalPanel } from "@cairn/domain/views/GoalPanelView";
import type {
  ApprovalLine,
  ThreadDetail,
} from "@cairn/domain/views/ThreadDetailView";
import type { WorkflowSteps } from "@cairn/domain/views/WorkflowStepsView";
import { DateTime, Option } from "effect";

export const AT = DateTime.makeUnsafe("2026-12-01T10:00:00Z");

export const BRAIN_A = BrainId.make("brain-attic");

export const BRAIN_B = BrainId.make("brain-cellar");

export const PROJECT = ProjectId.make("project-garden");

export const THREAD = ThreadId.make("thread-garden");

export const viewOf = <A>(state: A) => ({
  state: Option.some(state),
  cursor: 1,
});

export const NO_BUDGET: Budget = {
  maxListMicros: Option.some(5_000_000),
  maxTokens: Option.none(),
  warnPercent: 80,
};

export const threadRecord = (
  fields: Partial<ThreadRecord> = {}
): ThreadRecord => ({
  _tag: "Thread",
  projectId: PROJECT,
  lineage: Option.none(),
  title: Option.some("Garden planner"),
  model: Option.none(),
  workspace: {
    _tag: "ProjectCheckout",
    branch: Option.none(),
    path: Option.none(),
  },
  origin: Option.none(),
  modeCeiling: "full-access",
  permissions: { mode: "approval-required", allow: [] },
  budget: NO_BUDGET,
  spent: { tokens: 1200, listMicros: 30_000, unpricedTokens: 0 },
  run: {
    activity: "idle",
    runId: Option.none(),
    errorClass: Option.none(),
    startedAt: Option.none(),
    endedAt: Option.none(),
  },
  launched: true,
  stopRequested: false,
  wakeHeld: false,
  archived: false,
  requestedAt: AT,
  ...fields,
});

export const approvalOf = (
  payload: ApprovalPayload,
  fields: Partial<RequestedApproval> = {}
): RequestedApproval => ({
  _tag: "Requested",
  threadId: THREAD,
  parentThreadId: Option.none(),
  rootThreadId: THREAD,
  origin: Option.none(),
  route: "user",
  kind: payload._tag,
  payload,
  status: "pending",
  answer: Option.none(),
  decider: Option.none(),
  escalation: Option.none(),
  cancelReason: Option.none(),
  requestedAt: AT,
  settledAt: Option.none(),
  ...fields,
});

export const approvalLine = (
  id: string,
  approval: RequestedApproval
): ApprovalLine => ({ approvalId: ApprovalId.make(id), approval });

export const detailOf = (
  thread: ThreadRecord,
  fields: Partial<Omit<ThreadDetail, "thread">> = {}
) =>
  viewOf<ThreadDetail>({
    thread,
    approvals: [],
    children: [],
    descendantRequests: [],
    ...fields,
  });

export const criterion = (
  id: string,
  text: string,
  judge: Judge,
  state: CriterionRecord["state"] = "pending"
): CriterionRecord => ({
  spec: { id: CriterionId.make(id), text, judge },
  state,
  verdict: Option.none(),
  changedAt: AT,
});

export const goalOf = (criteria: ReadonlyArray<CriterionRecord>) =>
  viewOf<GoalPanel>({
    goal: {
      _tag: "Bound",
      origin: Option.none(),
      objective: "Ship the garden planner",
      criteria,
      judgeRuns: [],
      boundAt: AT,
    },
    tally: {
      met: criteria.filter((shown) => shown.state === "met").length,
      notMet: criteria.filter((shown) => shown.state === "not_met").length,
      total: criteria.length,
    },
  });

export const NO_GOAL = viewOf<GoalPanel>({
  goal: { _tag: "Unbound" },
  tally: { met: 0, notMet: 0, total: 0 },
});

export const NO_STEPS = viewOf<WorkflowSteps>({ workflows: [] });

export const RECEIPT = {
  commandId: "command-1",
  reply: undefined,
  receipt: { stream: "thread-garden", version: 2 },
  commits: [],
};

export const NOT_ANSWERED = {
  _tag: "Unknown",
  commandId: "command-1",
} as const;
