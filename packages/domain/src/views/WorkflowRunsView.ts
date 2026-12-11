import * as Domain from "@alchemy.run/domain";
import { DateTime, Effect, Option, Order, Schema } from "effect";

import type { ApprovalState } from "../aggregates/Approval.ts";
import {
  isWorkflowEnded,
  WorkflowDeclineReason,
  WorkflowStatus,
} from "../aggregates/Workflow.ts";
import type { WorkflowNode, WorkflowRecord } from "../aggregates/Workflow.ts";
import { AuthMiddleware, Forbidden } from "../Auth.ts";
import {
  ApprovalId,
  BRAIN_KEY,
  BrainSingletonKey,
  ThreadId,
  WorkflowId,
} from "../Ids.ts";
import {
  ApprovalKind,
  isNodeStatusFinal,
  NonNegativeInt,
  Title,
} from "../Types.ts";
import { ApprovalIndexView } from "./ApprovalIndexView.ts";
import { replaceOrAppend } from "./Lines.ts";
import { readBrainWide } from "./ReadAccess.ts";
import { WorkflowIndexView } from "./WorkflowIndexView.ts";

export const WORKFLOW_RUNS_KEPT = 200;

export const WorkflowRunFacts = Schema.Struct({
  workflowId: WorkflowId,
  threadId: ThreadId,
  name: Title,
  approvalId: ApprovalId,
  status: WorkflowStatus,
  declineReason: Schema.OptionFromNullOr(WorkflowDeclineReason),
  currentPhase: Schema.OptionFromNullOr(Title),
  nodeCount: NonNegativeInt,
  doneCount: NonNegativeInt,
  failedCount: NonNegativeInt,
  liveCount: NonNegativeInt,
  nodeThreadIds: Schema.Array(ThreadId),
  proposedAt: Schema.DateTimeUtc,
  startedAt: Schema.OptionFromNullOr(Schema.DateTimeUtc),
  endedAt: Schema.OptionFromNullOr(Schema.DateTimeUtc),
});

export type WorkflowRunFacts = typeof WorkflowRunFacts.Type;

export const WorkflowRunLine = Schema.Struct({
  ...WorkflowRunFacts.fields,
  awaitingGo: Schema.Boolean,
  pendingRequests: NonNegativeInt,
  requestKinds: Schema.Array(ApprovalKind),
  needsYou: Schema.Boolean,
});

export type WorkflowRunLine = typeof WorkflowRunLine.Type;

export const RunRequest = Schema.Struct({
  approvalId: ApprovalId,
  threadId: ThreadId,
  kind: ApprovalKind,
});

export type RunRequest = typeof RunRequest.Type;

export const WorkflowRuns = Schema.Struct({
  runs: Schema.Array(WorkflowRunLine),
  requests: Schema.Array(RunRequest),
  needsYouCount: NonNegativeInt,
});

export type WorkflowRuns = typeof WorkflowRuns.Type;

const isFailedNode = (node: WorkflowNode): boolean =>
  node.status === "failed" || node.status === "refused";

const newestPhaseOf = (
  nodes: ReadonlyArray<WorkflowNode>
): Option.Option<Title> =>
  Option.flatMap(
    Option.fromUndefinedOr(nodes.findLast((node) => Option.isSome(node.phase))),
    (node) => node.phase
  );

const currentPhaseOf = (workflow: WorkflowRecord): Option.Option<Title> => {
  if (workflow.status !== "running") {
    return Option.none();
  }

  const live = workflow.nodes.filter((node) => !isNodeStatusFinal(node.status));

  return newestPhaseOf(live).pipe(
    Option.orElse(() => newestPhaseOf(workflow.nodes)),
    Option.orElse(() => Option.fromUndefinedOr(workflow.phases[0]))
  );
};

export const runFactsOf = (
  workflowId: WorkflowId,
  workflow: WorkflowRecord
): WorkflowRunFacts => ({
  workflowId,
  threadId: workflow.threadId,
  name: workflow.name,
  approvalId: workflow.approvalId,
  status: workflow.status,
  declineReason: workflow.declineReason,
  currentPhase: currentPhaseOf(workflow),
  nodeCount: workflow.nodes.length,
  doneCount: workflow.nodes.filter((node) => node.status === "done").length,
  failedCount: workflow.nodes.filter(isFailedNode).length,
  liveCount: workflow.nodes.filter((node) => !isNodeStatusFinal(node.status))
    .length,
  nodeThreadIds: workflow.nodes.flatMap((node) =>
    Option.toArray(node.childThreadId)
  ),
  proposedAt: workflow.proposedAt,
  startedAt: workflow.startedAt,
  endedAt: workflow.endedAt,
});

const isOnRun = (run: WorkflowRunFacts, request: RunRequest): boolean =>
  request.threadId === run.threadId ||
  run.nodeThreadIds.includes(request.threadId);

const isOtherLaunch = (run: WorkflowRunFacts, request: RunRequest): boolean =>
  request.kind === "workflow_launch" && request.approvalId !== run.approvalId;

const requestsOfRun = (
  run: WorkflowRunFacts,
  requests: ReadonlyArray<RunRequest>
): ReadonlyArray<RunRequest> =>
  isWorkflowEnded(run.status)
    ? []
    : requests.filter(
        (request) => isOnRun(run, request) && !isOtherLaunch(run, request)
      );

const runLineOf = (
  run: WorkflowRunFacts,
  requests: ReadonlyArray<RunRequest>
): WorkflowRunLine => {
  const waiting = requestsOfRun(run, requests);
  const awaitingGo = run.status === "proposed";

  return {
    workflowId: run.workflowId,
    threadId: run.threadId,
    name: run.name,
    approvalId: run.approvalId,
    status: run.status,
    declineReason: run.declineReason,
    currentPhase: run.currentPhase,
    nodeCount: run.nodeCount,
    doneCount: run.doneCount,
    failedCount: run.failedCount,
    liveCount: run.liveCount,
    nodeThreadIds: run.nodeThreadIds,
    proposedAt: run.proposedAt,
    startedAt: run.startedAt,
    endedAt: run.endedAt,
    awaitingGo,
    pendingRequests: waiting.length,
    requestKinds: [...new Set(waiting.map((request) => request.kind))],
    needsYou: awaitingGo || waiting.length > 0,
  };
};

const newestFirst = Order.mapInput(
  Order.flip(DateTime.Order),
  (run: WorkflowRunFacts) => run.proposedAt
);

export const workflowRunsOf = (
  runs: ReadonlyArray<WorkflowRunFacts>,
  requests: ReadonlyArray<RunRequest>
): WorkflowRuns => {
  const lines = runs
    .toSorted(newestFirst)
    .slice(0, WORKFLOW_RUNS_KEPT)
    .map((run) => runLineOf(run, requests));

  return {
    runs: lines,
    requests,
    needsYouCount: lines.filter((line) => line.needsYou).length,
  };
};

const withRun = (view: WorkflowRuns, facts: WorkflowRunFacts): WorkflowRuns =>
  workflowRunsOf(
    replaceOrAppend<WorkflowRunFacts>(
      view.runs,
      (run) => run.workflowId === facts.workflowId,
      facts
    ),
    view.requests
  );

const userRequestOf = (
  approvalId: ApprovalId,
  approval: ApprovalState
): Option.Option<RunRequest> =>
  approval._tag === "Requested" &&
  approval.status === "pending" &&
  approval.route === "user"
    ? Option.some({
        approvalId,
        threadId: approval.threadId,
        kind: approval.kind,
      })
    : Option.none();

const withRequest = (
  view: WorkflowRuns,
  approvalId: ApprovalId,
  approval: ApprovalState
): WorkflowRuns =>
  workflowRunsOf(
    view.runs,
    Option.match(userRequestOf(approvalId, approval), {
      onNone: () =>
        view.requests.filter((request) => request.approvalId !== approvalId),
      onSome: (request) =>
        replaceOrAppend(
          view.requests,
          (shown) => shown.approvalId === approvalId,
          request
        ),
    })
  );

export class WorkflowRunsView extends Domain.View(
  "WorkflowRunsView",
  {
    from: [WorkflowIndexView, ApprovalIndexView],
    key: BrainSingletonKey,
    middleware: [AuthMiddleware],
    rejects: [Forbidden],
    state: WorkflowRuns,
    initial: workflowRunsOf([], []),
    keyOf: {
      WorkflowIndexView: () => BRAIN_KEY,
      ApprovalIndexView: () => BRAIN_KEY,
    },
    evolve: {
      WorkflowIndexView: (view, _event, { source, state }) =>
        state !== null && state._tag === "Workflow"
          ? withRun(view, runFactsOf(source.id, state))
          : view,
      ApprovalIndexView: (view, _event, { source, state }) =>
        state === null ? view : withRequest(view, source.id, state),
    },
  },
  {
    description:
      "This brain's workflow runs across its threads, newest first and the newest 200 kept: each one's name, launching thread, status, current phase, done, failed and live node counts, start and end, and whether it needs the user (waiting on its own launch card, or a request other than another run's launch card waiting on its launching thread or one of its nodes), with the count of runs that need the user.",
  }
) {}

export const WorkflowRunsViewLive = WorkflowRunsView.toLayer(
  Effect.succeed(() => readBrainWide())
);
