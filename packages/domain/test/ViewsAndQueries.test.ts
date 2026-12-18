import { Story } from "@alchemy.run/domain/Story";
import { describe, expect, it } from "@effect/vitest";
import { DateTime, Option } from "effect";

import {
  Approval,
  ApprovalAnswered,
  ApprovalCancelled,
  ApprovalEscalated,
} from "../src/aggregates/Approval.ts";
import {
  Device,
  DevicePaired,
  DeviceRevoked,
  DeviceTouched,
  PushUpdated,
} from "../src/aggregates/Device.ts";
import { Goal, GoalBound, VerdictRecorded } from "../src/aggregates/Goal.ts";
import {
  PeerBrain,
  PeerBrainLinked,
  PeerBrainUnlinked,
} from "../src/aggregates/PeerBrain.ts";
import {
  Project,
  ProjectAdded,
  ProjectRemoved,
  ProjectRenamed,
  ProjectThreadBound,
  ProjectThreadCleared,
} from "../src/aggregates/Project.ts";
import {
  PlanWindowUpdated,
  ProviderAccount,
  ProviderConnected,
  ProviderDisconnected,
} from "../src/aggregates/ProviderAccount.ts";
import {
  AllowedOriginsUpdated,
  ExecutorLinked,
  FavoriteModelAdded,
  FavoriteModelRemoved,
  LastUsedModelRecorded,
  Settings,
  SettingsUpdated,
} from "../src/aggregates/Settings.ts";
import {
  StopRequested,
  Thread,
  ThreadArchived,
  ThreadRenamed,
  ThreadUnarchived,
  WakeHeld,
} from "../src/aggregates/Thread.ts";
import {
  NodeReserved,
  NodeSettled,
  SpendRecorded,
  Workflow,
  WorkflowApproved,
  WorkflowFinished,
  WorkflowStarted,
} from "../src/aggregates/Workflow.ts";
import { CurrentActor, Forbidden } from "../src/Auth.ts";
import { ArchiveProjectThread } from "../src/decisions/ArchiveProjectThread.ts";
import { UnarchiveProjectThread } from "../src/decisions/UnarchiveProjectThread.ts";
import { ApprovalId, BRAIN_KEY } from "../src/Ids.ts";
import type { NodeId, ProjectId, ThreadId } from "../src/Ids.ts";
import { NO_LIMIT_BUDGET, NOTHING_SPENT } from "../src/Types.ts";
import type { CriterionSpec, Decider, Verdict } from "../src/Types.ts";
import {
  EarlierThreadQuery,
  EarlierThreadsQuery,
} from "../src/views/EarlierThreadsQuery.ts";
import { GoalPanelView } from "../src/views/GoalPanelView.ts";
import { SettingsView } from "../src/views/SettingsView.ts";
import { ShellSidebarView } from "../src/views/ShellSidebarView.ts";
import type {
  ProjectRow,
  ShellSidebar,
} from "../src/views/ShellSidebarView.ts";
import {
  RECENT_SETTLED_APPROVALS,
  ThreadDetailView,
} from "../src/views/ThreadDetailView.ts";
import type { ThreadDetail } from "../src/views/ThreadDetailView.ts";
import { UsagePageView } from "../src/views/UsagePageView.ts";
import { WorkflowStepsView } from "../src/views/WorkflowStepsView.ts";
import type { WorkflowStep } from "../src/views/WorkflowStepsView.ts";
import {
  A1,
  A2,
  A3,
  ACCOUNT,
  approvalRequestedBy,
  brief,
  budgetOf,
  C1,
  C2,
  C3,
  CHILD,
  CHILD2,
  commandJudge,
  criterion,
  DEVICE,
  DEVICE2,
  deviceActor,
  envelopeOf,
  GRANDCHILD,
  HAIKU,
  launchedHistory,
  launchSpec,
  modelJudge,
  N1,
  N2,
  N3,
  P1,
  P2,
  parentRoute,
  PEER,
  peerActor,
  proposeWorkflow,
  question,
  R1,
  receiptOf,
  requestApproval,
  requestLaunch,
  runSettled,
  runStarted,
  SCRATCH,
  scratchDir,
  SELF,
  SONNET,
  STORY_START,
  subagentOf,
  T1,
  T2,
  T3,
  T4,
  toolGate,
  userRoute,
  W1,
  W2,
  workflowProposedBy,
} from "./Fixtures.ts";
import { cairnStory, committed, withFrozenClock } from "./TestPorts.ts";

const { story } = cairnStory();

const asDevice = Story.provide(CurrentActor, deviceActor);

const asPeer = Story.provide(CurrentActor, peerActor);

const userDecider: Decider = { _tag: "User", deviceId: Option.some(DEVICE) };

const added = (title: string, isScratch = false) =>
  new ProjectAdded({ title, root: `/srv/${title.toLowerCase()}`, isScratch });

const bound = (
  threadId: ThreadId,
  replaces: Option.Option<ThreadId> = Option.none()
) => new ProjectThreadBound({ threadId, replaces });

const titled = (threadId: ThreadId) =>
  launchSpec({ title: Option.some(`thread ${threadId}`) });

const rootIn = (threadId: ThreadId, projectId: ProjectId = P1) =>
  launchedHistory(requestLaunch(threadId, projectId, titled(threadId)));

const subagentIn = (
  threadId: ThreadId,
  parent: ThreadId,
  root: ThreadId = parent
) =>
  launchedHistory(
    requestLaunch(
      threadId,
      P1,
      titled(threadId),
      Option.some(subagentOf(parent, root))
    )
  );

const userVerdict = (ok: boolean): Verdict => ({
  ok,
  judge: "user",
  judgeRunId: Option.none(),
  evidence: {
    exitCode: Option.none(),
    outputTail: Option.none(),
    commit: Option.none(),
    model: Option.none(),
    note: Option.none(),
  },
  at: STORY_START,
});

const idsOf = (lines: ReadonlyArray<{ readonly threadId: ThreadId }>) =>
  lines.map((line) => line.threadId);

const approvalIdsOf = (
  lines: ReadonlyArray<{ readonly approvalId: ApprovalId }>
) => lines.map((line) => line.approvalId);

const projectThreadOf = (row: ProjectRow | undefined) =>
  Option.map(
    Option.flatMap(Option.fromUndefinedOr(row), (found) => found.projectThread),
    (thread) => thread.threadId
  );

const rowSummary = (row: ProjectRow | undefined) => ({
  title: row?.title,
  projectThread: projectThreadOf(row),
  managed: idsOf(row?.managed ?? []),
  topLevel: idsOf(row?.topLevel ?? []),
  liveCount: row?.liveCount,
  restingCount: row?.restingCount,
  earlierCount: row?.earlierCount,
  pendingRequests: row?.pendingRequests,
  needsYou: row?.needsYou,
});

const requestsOf = (sidebar: ShellSidebar) =>
  sidebar.requests.map((request) => request.approvalId);

const detailSummary = (detail: ThreadDetail) => ({
  thread: detail.thread._tag,
  approvals: detail.approvals.map((line) => [
    line.approvalId,
    line.approval.status,
  ]),
  children: detail.children.map((line) => [
    line.threadId,
    line.thread.run.activity,
  ]),
  descendantRequests: approvalIdsOf(detail.descendantRequests),
});

const stepSummary = (step: WorkflowStep | undefined) => ({
  workflowId: step?.workflowId,
  status: step?.workflow.status,
  phases: step?.phases,
  nodeCount: step?.nodeCount,
  liveNodeCount: step?.liveNodeCount,
  stoppable: step?.stoppable,
  stoppableNodeIds: step?.stoppableNodeIds,
});

describe(ShellSidebarView, () => {
  it.effect(
    "lays out each project with its project thread, managed threads and top-level threads",
    () =>
      story(
        Story.given(Project.ref(P1), added("Cairn"), bound(T1)),
        Story.given(Thread.ref(T1), ...rootIn(T1)),
        Story.advance("1 minute"),
        Story.given(
          Thread.ref(CHILD),
          ...subagentIn(CHILD, T1),
          runStarted(R1)
        ),
        Story.advance("1 minute"),
        Story.given(Thread.ref(CHILD2), ...subagentIn(CHILD2, T1)),
        Story.given(Thread.ref(T2), ...rootIn(T2)),
        Story.view(ShellSidebarView, BRAIN_KEY, (sidebar) => {
          const [row] = sidebar.rows;

          expect({
            row: rowSummary(row),
            resting: row?.managed.map((thread) => thread.resting),
            relations: row?.managed.map((thread) => thread.relation),
            needsYouCount: sidebar.needsYouCount,
          }).toStrictEqual({
            row: {
              title: "Cairn",
              projectThread: Option.some(T1),
              managed: [CHILD2, CHILD],
              topLevel: [T2],
              liveCount: 1,
              restingCount: 1,
              earlierCount: 0,
              pendingRequests: 0,
              needsYou: false,
            },
            resting: [true, false],
            relations: [Option.some("subagent"), Option.some("subagent")],
            needsYouCount: 0,
          });
        })
      ).pipe(withFrozenClock)
  );

  it.effect(
    "counts the requests that wait on the user in a project's tree",
    () =>
      story(
        Story.given(Project.ref(P1), added("Cairn"), bound(T1)),
        Story.given(Project.ref(P2), added("Other")),
        Story.given(Thread.ref(T1), ...rootIn(T1)),
        Story.given(Thread.ref(CHILD), ...subagentIn(CHILD, T1)),
        Story.given(
          Approval.ref(A1),
          approvalRequestedBy(
            requestApproval(A1, CHILD, toolGate(), userRoute(T1))
          )
        ),
        Story.given(
          Approval.ref(A2),
          approvalRequestedBy(
            requestApproval(A2, CHILD, question(), parentRoute(T1))
          )
        ),
        Story.given(
          Approval.ref(A3),
          approvalRequestedBy(requestApproval(A3, T1, toolGate()))
        ),
        Story.view(ShellSidebarView, BRAIN_KEY, (sidebar) => {
          const [cairn, other] = sidebar.rows;

          expect({
            requests: requestsOf(sidebar),
            cairn: [cairn?.pendingRequests, cairn?.needsYou],
            child: cairn?.managed.map((thread) => [
              thread.pendingRequests,
              thread.resting,
            ]),
            other: other?.needsYou,
            needsYouCount: sidebar.needsYouCount,
          }).toStrictEqual({
            requests: [A1, A3],
            cairn: [2, true],
            child: [[1, false]],
            other: false,
            needsYouCount: 1,
          });
        }),
        Story.given(
          Approval.ref(A2),
          new ApprovalEscalated({ threadId: CHILD, reason: "parent_chose" })
        ),
        Story.given(
          Approval.ref(A1),
          new ApprovalAnswered({
            threadId: CHILD,
            kind: "tool_gate",
            answer: {
              _tag: "tool_gate",
              decision: "accept_once",
              note: Option.none(),
              refusedReadOnly: false,
            },
            decider: userDecider,
          })
        ),
        Story.view(ShellSidebarView, BRAIN_KEY, (sidebar) => {
          expect([
            requestsOf(sidebar),
            sidebar.rows[0]?.pendingRequests,
          ]).toStrictEqual([[A3, A2], 2]);
        }),
        Story.given(
          Approval.ref(A2),
          new ApprovalCancelled({ threadId: CHILD, reason: "run_stopped" })
        ),
        Story.given(
          Approval.ref(A3),
          new ApprovalCancelled({ threadId: T1, reason: "run_stopped" })
        ),
        Story.view(ShellSidebarView, BRAIN_KEY, (sidebar) => {
          expect([
            requestsOf(sidebar),
            sidebar.needsYouCount,
            sidebar.rows[0]?.needsYou,
          ]).toStrictEqual([[], 0, false]);
        })
      ).pipe(withFrozenClock)
  );

  it.effect(
    "never asks for the scratch project, and drops archived threads",
    () =>
      story(
        Story.given(Project.ref(SCRATCH), added("Scratch", true)),
        Story.given(
          Thread.ref(T3),
          ...launchedHistory(
            requestLaunch(T3, SCRATCH, launchSpec({ workspace: scratchDir }))
          )
        ),
        Story.given(
          Approval.ref(A1),
          approvalRequestedBy(requestApproval(A1, T3, toolGate()))
        ),
        Story.view(ShellSidebarView, BRAIN_KEY, (sidebar) => {
          const [row] = sidebar.rows;

          expect({
            isScratch: row?.isScratch,
            topLevel: idsOf(row?.topLevel ?? []),
            needsYou: row?.needsYou,
            requests: requestsOf(sidebar),
            needsYouCount: sidebar.needsYouCount,
          }).toStrictEqual({
            isScratch: true,
            topLevel: [T3],
            needsYou: false,
            requests: [A1],
            needsYouCount: 0,
          });
        }),
        Story.given(Thread.ref(T3), new ThreadArchived({})),
        Story.view(ShellSidebarView, BRAIN_KEY, (sidebar) => {
          expect([sidebar.threads, sidebar.rows[0]?.topLevel]).toStrictEqual([
            [],
            [],
          ]);
        })
      ).pipe(withFrozenClock)
  );

  it.effect("follows renames, refreshes, goal tallies and removals", () =>
    story(
      Story.given(Project.ref(P1), added("Cairn"), bound(T1)),
      Story.given(
        Thread.ref(T1),
        ...rootIn(T1),
        new ThreadRenamed({ title: "Main" })
      ),
      Story.given(
        Goal.ref(T1),
        new GoalBound({
          origin: Option.none(),
          objective: "Ship",
          criteria: [criterion(C1), criterion(C2)],
        }),
        new VerdictRecorded({
          criterionId: C1,
          state: "met",
          verdict: userVerdict(true),
        })
      ),
      Story.given(Project.ref(P1), new ProjectRenamed({ title: "Cairn 2" })),
      Story.view(ShellSidebarView, BRAIN_KEY, (sidebar) => {
        const [row] = sidebar.rows;
        const projectThread = Option.flatMap(
          Option.fromUndefinedOr(row),
          (found) => found.projectThread
        );

        expect({
          title: row?.title,
          threadTitle: Option.flatMap(projectThread, (thread) => thread.title),
          goal: Option.flatMap(projectThread, (thread) => thread.goal),
          earlierCount: row?.earlierCount,
        }).toStrictEqual({
          title: "Cairn 2",
          threadTitle: Option.some("Main"),
          goal: Option.some({ met: 1, notMet: 0, total: 2 }),
          earlierCount: 0,
        });
      }),
      Story.given(Thread.ref(T2), ...rootIn(T2)),
      Story.given(Project.ref(P1), bound(T2, Option.some(T1))),
      Story.view(ShellSidebarView, BRAIN_KEY, (sidebar) => {
        const [row] = sidebar.rows;

        expect([
          projectThreadOf(row),
          idsOf(row?.topLevel ?? []),
          row?.earlierCount,
        ]).toStrictEqual([Option.some(T2), [T1], 1]);
      }),
      Story.given(Project.ref(P1), new ProjectRemoved({})),
      Story.view(ShellSidebarView, BRAIN_KEY, { projects: [], rows: [] })
    ).pipe(withFrozenClock)
  );
});

describe(ThreadDetailView, () => {
  it.effect(
    "shows a thread, its own approvals, its children and the requests waiting below it",
    () =>
      story(
        Story.given(Thread.ref(T1), ...rootIn(T1)),
        Story.given(
          Thread.ref(CHILD),
          ...subagentIn(CHILD, T1),
          runStarted(R1)
        ),
        Story.given(
          Thread.ref(GRANDCHILD),
          ...subagentIn(GRANDCHILD, CHILD, T1)
        ),
        Story.given(
          Approval.ref(A1),
          approvalRequestedBy(requestApproval(A1, T1, toolGate()))
        ),
        Story.given(
          Approval.ref(A2),
          approvalRequestedBy(
            requestApproval(A2, CHILD, question(), parentRoute(T1))
          )
        ),
        Story.given(
          Approval.ref(A3),
          approvalRequestedBy(
            requestApproval(A3, GRANDCHILD, brief(), parentRoute(CHILD, T1))
          )
        ),
        Story.view(ThreadDetailView, Thread.ref(T1), (detail) => {
          expect(detailSummary(detail)).toStrictEqual({
            thread: "Thread",
            approvals: [[A1, "pending"]],
            children: [[CHILD, "working"]],
            descendantRequests: [A2, A3],
          });
        }),
        Story.view(ThreadDetailView, Thread.ref(CHILD), (detail) => {
          expect(detailSummary(detail)).toStrictEqual({
            thread: "Thread",
            approvals: [[A2, "pending"]],
            children: [[GRANDCHILD, "idle"]],
            descendantRequests: [A3],
          });
        }),
        Story.given(
          Approval.ref(A3),
          new ApprovalCancelled({ threadId: GRANDCHILD, reason: "superseded" })
        ),
        Story.given(
          Approval.ref(A1),
          new ApprovalCancelled({ threadId: T1, reason: "run_stopped" })
        ),
        Story.view(ThreadDetailView, Thread.ref(T1), (detail) => {
          expect(detailSummary(detail)).toStrictEqual({
            thread: "Thread",
            approvals: [[A1, "cancelled"]],
            children: [[CHILD, "working"]],
            descendantRequests: [A2],
          });
        }),
        Story.view(ThreadDetailView, Thread.ref(CHILD), {
          descendantRequests: [],
        }),
        Story.view(ThreadDetailView, Thread.ref(T4), Story.none)
      ).pipe(withFrozenClock)
  );

  it.effect(
    "keeps every pending approval and only the most recent settled ones",
    () => {
      const ids = Array.from(
        { length: RECENT_SETTLED_APPROVALS + 2 },
        (_, index) =>
          ApprovalId.make(`settled-${String(index).padStart(3, "0")}`)
      );

      return story(
        Story.given(Thread.ref(T1), ...rootIn(T1)),
        Story.given(
          Approval.ref(A1),
          approvalRequestedBy(requestApproval(A1, T1, toolGate()))
        ),
        ...ids.map((approvalId) =>
          Story.given(
            Approval.ref(approvalId),
            approvalRequestedBy(requestApproval(approvalId, T1, toolGate())),
            new ApprovalCancelled({ threadId: T1, reason: "boot" })
          )
        ),
        Story.view(ThreadDetailView, Thread.ref(T1), (detail) => {
          expect(approvalIdsOf(detail.approvals)).toStrictEqual([
            A1,
            ...ids.slice(2),
          ]);
        })
      ).pipe(withFrozenClock);
    }
  );
});

const nodeReserved = (nodeId: NodeId, phase: Option.Option<string>) =>
  new NodeReserved({
    nodeId,
    phase,
    label: `node ${nodeId}`,
    model: HAIKU,
    write: false,
    mode: "auto",
    briefId: Option.none(),
  });

const nodeSpent = { tokens: 10, listMicros: 20, unpricedTokens: 0 };

const workflowApproved = new WorkflowApproved({
  budget: envelopeOf().budget,
  runOnOne: false,
  decider: userDecider,
});

describe(WorkflowStepsView, () => {
  it.effect(
    "shows each workflow's phases, nodes and what stop may target",
    () =>
      story(
        Story.given(
          Workflow.ref(W1),
          workflowProposedBy(proposeWorkflow(W1, T1))
        ),
        Story.view(WorkflowStepsView, Thread.ref(T1), (steps) => {
          expect(steps.workflows.map(stepSummary)).toStrictEqual([
            {
              workflowId: W1,
              status: "proposed",
              phases: [{ title: "Plan", state: "pending", nodeIds: [] }],
              nodeCount: 0,
              liveNodeCount: 0,
              stoppable: false,
              stoppableNodeIds: [],
            },
          ]);
        }),
        Story.given(Workflow.ref(W1), workflowApproved),
        Story.view(WorkflowStepsView, Thread.ref(T1), (steps) => {
          expect([
            steps.workflows[0]?.stoppable,
            steps.workflows[0]?.stoppableNodeIds,
          ]).toStrictEqual([true, []]);
        }),
        Story.given(
          Workflow.ref(W1),
          new WorkflowStarted({ runId: R1 }),
          nodeReserved(N1, Option.some("Plan")),
          nodeReserved(N2, Option.some("Plan")),
          nodeReserved(N3, Option.none()),
          new NodeSettled({
            nodeId: N1,
            status: "done",
            childThreadId: Option.some(CHILD),
          }),
          new NodeSettled({
            nodeId: N2,
            status: "running",
            childThreadId: Option.some(CHILD2),
          }),
          new SpendRecorded({
            nodeId: N1,
            receipt: receiptOf(10, 20),
            nodeSpentAfter: nodeSpent,
            spentAfter: nodeSpent,
          })
        ),
        Story.given(
          Workflow.ref(W2),
          workflowProposedBy(proposeWorkflow(W2, T1, envelopeOf(), R1, A2))
        ),
        Story.view(WorkflowStepsView, Thread.ref(T1), (steps) => {
          const [first, second] = steps.workflows;

          expect({
            first: stepSummary(first),
            spent: first?.workflow.spent,
            second: second?.workflowId,
          }).toStrictEqual({
            first: {
              workflowId: W1,
              status: "running",
              phases: [{ title: "Plan", state: "running", nodeIds: [N1, N2] }],
              nodeCount: 3,
              liveNodeCount: 2,
              stoppable: true,
              stoppableNodeIds: [N2, N3],
            },
            spent: nodeSpent,
            second: W2,
          });
        }),
        Story.given(
          Workflow.ref(W1),
          new NodeSettled({
            nodeId: N2,
            status: "done",
            childThreadId: Option.none(),
          }),
          new WorkflowFinished({
            status: "finished",
            partialReason: Option.none(),
          })
        ),
        Story.view(WorkflowStepsView, Thread.ref(T1), (steps) => {
          const [first] = steps.workflows;

          expect([
            first?.phases[0]?.state,
            first?.stoppable,
            first?.stoppableNodeIds,
          ]).toStrictEqual(["done", false, []]);
        }),
        Story.view(WorkflowStepsView, Thread.ref(T2), Story.none)
      ).pipe(withFrozenClock)
  );
});

const goalCriteriaList: ReadonlyArray<CriterionSpec> = [
  criterion(C1),
  criterion(C2, modelJudge),
  criterion(C3, commandJudge),
];

describe(GoalPanelView, () => {
  it.effect("tallies met, not met and total criteria", () =>
    story(
      Story.view(GoalPanelView, Goal.ref(T1), Story.none),
      Story.given(
        Goal.ref(T1),
        new GoalBound({
          origin: Option.none(),
          objective: "Ship",
          criteria: goalCriteriaList,
        })
      ),
      Story.view(GoalPanelView, Goal.ref(T1), {
        tally: { met: 0, notMet: 0, total: 3 },
      }),
      Story.given(
        Goal.ref(T1),
        new VerdictRecorded({
          criterionId: C1,
          state: "met",
          verdict: userVerdict(true),
        }),
        new VerdictRecorded({
          criterionId: C2,
          state: "not_met",
          verdict: userVerdict(false),
        })
      ),
      Story.view(GoalPanelView, Goal.ref(T1), (panel) => {
        expect({
          tally: panel.tally,
          states:
            panel.goal._tag === "Bound"
              ? panel.goal.criteria.map((record) => record.state)
              : [],
        }).toStrictEqual({
          tally: { met: 1, notMet: 1, total: 3 },
          states: ["met", "not_met", "pending"],
        });
      }),
      Story.given(
        Goal.ref(T1),
        new VerdictRecorded({
          criterionId: C2,
          state: "met",
          verdict: userVerdict(true),
        })
      ),
      Story.view(GoalPanelView, Goal.ref(T1), {
        tally: { met: 2, notMet: 0, total: 3 },
      })
    ).pipe(withFrozenClock)
  );
});

const anthropicConnected = new ProviderConnected({
  provider: "anthropic",
  label: "Work",
  authKind: "api",
  source: "vault",
  keyPrefix: Option.none(),
  baseUrl: Option.none(),
});

const weekWindow = {
  id: "week",
  label: "Week",
  used: Option.some(0.5),
  resetsAt: Option.none(),
  exhausted: false,
};

const coreSettings = {
  brainId: Option.some(SELF),
  name: Option.none(),
  titleModel: Option.none(),
  judgeModel: Option.none(),
  defaultBudget: budgetOf(Option.some(9000)),
  bridgeEnabled: false,
  bridgeSlotCap: 4,
};

describe(UsagePageView, () => {
  it.effect(
    "totals spend by basis and lists threads with spend, workflows, providers and the default budget",
    () =>
      story(
        Story.given(
          Thread.ref(T1),
          ...rootIn(T1),
          runStarted(R1),
          runSettled(R1, "completed", receiptOf(100, 40))
        ),
        Story.given(
          Thread.ref(T2),
          ...rootIn(T2),
          runStarted(R1),
          runSettled(R1, "completed", receiptOf(5, 0, "list_on_plan"))
        ),
        Story.given(Thread.ref(T3), ...rootIn(T3)),
        Story.given(
          Thread.ref(T4),
          ...rootIn(T4),
          runStarted(R1),
          runSettled(
            R1,
            "failed",
            receiptOf(1, 2),
            NOTHING_SPENT,
            Option.some("provider_error")
          )
        ),
        Story.given(
          Workflow.ref(W1),
          workflowProposedBy(proposeWorkflow(W1, T1))
        ),
        Story.given(
          ProviderAccount.ref(ACCOUNT),
          anthropicConnected,
          new PlanWindowUpdated({
            usageReading: "read",
            planWindows: [weekWindow],
          })
        ),
        Story.given(
          Settings.ref(BRAIN_KEY),
          new SettingsUpdated({ settings: coreSettings })
        ),
        Story.view(UsagePageView, BRAIN_KEY, (page) => {
          expect({
            ledger: page.ledger,
            threads: page.threads.map((thread) => [
              thread.threadId,
              thread.spent.tokens,
            ]),
            workflows: page.workflows.map((workflow) => [
              workflow.workflowId,
              workflow.status,
              workflow.name,
            ]),
            providers: page.providers.map((provider) => [
              provider.accountId,
              provider.connected,
              provider.usageReading,
              provider.planWindows.length,
            ]),
            defaultBudget: page.defaultBudget,
          }).toStrictEqual({
            ledger: [
              {
                basis: "metered",
                tokens: 101,
                listMicros: 42,
                unpricedTokens: 0,
              },
              {
                basis: "list_on_plan",
                tokens: 5,
                listMicros: 0,
                unpricedTokens: 0,
              },
            ],
            threads: [
              [T1, 100],
              [T2, 5],
              [T4, 1],
            ],
            workflows: [[W1, "proposed", "Refactor"]],
            providers: [[ACCOUNT, true, "read", 1]],
            defaultBudget: budgetOf(Option.some(9000)),
          });
        }),
        Story.given(ProviderAccount.ref(ACCOUNT), new ProviderDisconnected({})),
        Story.view(UsagePageView, BRAIN_KEY, (page) => {
          expect(
            page.providers.map((provider) => [
              provider.connected,
              provider.planWindows,
            ])
          ).toStrictEqual([[false, []]]);
        })
      ).pipe(withFrozenClock)
  );

  it.effect("holds only the default budget when only settings changed", () =>
    story(
      Story.view(UsagePageView, BRAIN_KEY, Story.none),
      Story.given(
        Settings.ref(BRAIN_KEY),
        new SettingsUpdated({
          settings: { ...coreSettings, defaultBudget: NO_LIMIT_BUDGET },
        })
      ),
      Story.view(UsagePageView, BRAIN_KEY, {
        ledger: [],
        threads: [],
        workflows: [],
        providers: [],
        defaultBudget: NO_LIMIT_BUDGET,
      })
    ).pipe(withFrozenClock)
  );
});

describe(SettingsView, () => {
  it.effect("gathers settings, providers, devices and peers", () =>
    story(
      Story.given(
        Settings.ref(BRAIN_KEY),
        new ExecutorLinked({ url: "https://exec.example", grant: "connected" }),
        new AllowedOriginsUpdated({ origins: ["https://a.example"] })
      ),
      Story.given(
        ProviderAccount.ref(ACCOUNT),
        new ProviderConnected({
          provider: "openai",
          label: "Personal",
          authKind: "oauth",
          source: "pi-host",
          keyPrefix: Option.some("sk-proj"),
          baseUrl: Option.none(),
        })
      ),
      Story.given(
        Device.ref(DEVICE),
        new DevicePaired({
          label: "Phone",
          platform: "iphone",
          allowedOrigin: Option.none(),
        }),
        new PushUpdated({
          push: Option.some({ endpointHost: "push.example" }),
        }),
        new DeviceTouched({ at: STORY_START })
      ),
      Story.given(
        Device.ref(DEVICE2),
        new DevicePaired({
          label: "Laptop",
          platform: "desktop",
          allowedOrigin: Option.none(),
        }),
        new DeviceRevoked({})
      ),
      Story.given(
        PeerBrain.ref(PEER),
        new PeerBrainLinked({
          name: "Desk",
          baseUrl: "https://desk.example",
          capabilities: { protocolVersion: 1, delegation: true, handoff: true },
        })
      ),
      Story.view(SettingsView, BRAIN_KEY, (view) => {
        const [phone] = view.devices;

        expect({
          executor: view.settings.executor,
          allowedOrigins: view.settings.allowedOrigins,
          providers: view.providers.map((line) => [
            line.accountId,
            line.account._tag,
          ]),
          devices: view.devices.map((line) => [
            line.deviceId,
            line.device._tag,
          ]),
          phone:
            phone?.device._tag === "Paired"
              ? [phone.device.hasPush, phone.device.lastSeenAt]
              : [],
          peers: view.peers.map((line) => [line.brainId, line.peer._tag]),
        }).toStrictEqual({
          executor: Option.some({
            url: "https://exec.example",
            grant: "connected",
          }),
          allowedOrigins: ["https://a.example"],
          providers: [[ACCOUNT, "Connected"]],
          devices: [
            [DEVICE, "Paired"],
            [DEVICE2, "Revoked"],
          ],
          phone: [true, Option.some(STORY_START)],
          peers: [[PEER, "Linked"]],
        });
      }),
      Story.given(PeerBrain.ref(PEER), new PeerBrainUnlinked({})),
      Story.given(Device.ref(DEVICE), new PushUpdated({ push: Option.none() })),
      Story.view(SettingsView, BRAIN_KEY, (view) => {
        const [phone] = view.devices;

        expect([
          view.peers.map((line) => line.peer._tag),
          phone?.device._tag === "Paired" && phone.device.hasPush,
        ]).toStrictEqual([["Unlinked"], false]);
      })
    ).pipe(withFrozenClock)
  );

  it.effect(
    "rebuilds the last used model from a default model an update kept",
    () =>
      story(
        Story.given(
          Settings.ref(BRAIN_KEY),
          new SettingsUpdated({
            settings: { ...coreSettings, defaultModel: Option.some(SONNET) },
          }),
          new SettingsUpdated({ settings: coreSettings })
        ),
        Story.view(SettingsView, BRAIN_KEY, (view) => {
          expect({
            lastUsedModel: view.settings.lastUsedModel,
            favoriteModels: view.settings.favoriteModels,
          }).toStrictEqual({
            lastUsedModel: Option.some(SONNET),
            favoriteModels: [],
          });
          expect(Object.keys(view.settings)).not.toContain("defaultModel");
        })
      ).pipe(withFrozenClock)
  );

  it.effect("shows the last used model and the favorite models in order", () =>
    story(
      Story.view(SettingsView, BRAIN_KEY, Story.none),
      Story.given(
        Settings.ref(BRAIN_KEY),
        new LastUsedModelRecorded({ model: SONNET }),
        new FavoriteModelAdded({ model: HAIKU }),
        new FavoriteModelAdded({ model: SONNET }),
        new FavoriteModelRemoved({ model: HAIKU }),
        new LastUsedModelRecorded({ model: HAIKU })
      ),
      Story.view(SettingsView, BRAIN_KEY, (view) => {
        expect({
          lastUsedModel: view.settings.lastUsedModel,
          favoriteModels: view.settings.favoriteModels,
        }).toStrictEqual({
          lastUsedModel: Option.some(HAIKU),
          favoriteModels: [SONNET],
        });
      })
    ).pipe(withFrozenClock)
  );
});

const replacementHistory = [
  Story.given(Project.ref(P1), added("Cairn"), bound(T1)),
  Story.given(Thread.ref(T1), ...rootIn(T1)),
  Story.advance("1 hour"),
  Story.given(Thread.ref(T2), ...rootIn(T2)),
  Story.given(Project.ref(P1), bound(T2, Option.some(T1))),
  Story.advance("1 hour"),
  Story.given(Thread.ref(T3), ...rootIn(T3)),
  Story.given(Project.ref(P1), bound(T3, Option.some(T2))),
  Story.given(Thread.ref(T4), ...rootIn(T4)),
] as const;

const hoursIn = (hours: number) => DateTime.add(STORY_START, { hours });

describe(EarlierThreadsQuery, () => {
  it.effect(
    "lists a project's replaced project threads newest first, a page at a time",
    () =>
      story(
        asDevice,
        ...replacementHistory,
        Story.query(EarlierThreadsQuery, { projectId: P1 }, [
          {
            threadId: T2,
            projectId: P1,
            title: Option.some(`thread ${T2}`),
            requestedAt: hoursIn(1),
            replacedAt: hoursIn(2),
          },
          {
            threadId: T1,
            projectId: P1,
            title: Option.some(`thread ${T1}`),
            requestedAt: STORY_START,
            replacedAt: hoursIn(1),
          },
        ]),
        Story.query(
          EarlierThreadsQuery,
          { projectId: P1 },
          (page) => {
            expect([idsOf(page.entries), page.cursor]).toStrictEqual([
              [T2],
              T2,
            ]);
          },
          { take: 1 }
        ),
        Story.query(
          EarlierThreadsQuery,
          { projectId: P1 },
          (page) => {
            expect([idsOf(page.entries), page.cursor]).toStrictEqual([
              [T1],
              null,
            ]);
          },
          { take: 1, after: T2 }
        ),
        Story.query(EarlierThreadsQuery, { projectId: P1 }, [], {
          after: "unknown",
        }),
        Story.query(EarlierThreadsQuery, { projectId: P2 }, [])
      ).pipe(withFrozenClock)
  );

  it.effect(
    "drops an earlier project thread from the list and the sidebar once it is unarchived back as the project thread",
    () =>
      story(
        asDevice,
        ...replacementHistory,
        Story.given(Thread.ref(T1), new ThreadArchived({})),
        Story.given(Thread.ref(T2), new ThreadArchived({})),
        Story.when(new ArchiveProjectThread({ projectId: P1, threadId: T3 })),
        committed(
          Thread.ref(T3),
          new StopRequested({ subagents: "stop" }),
          new WakeHeld({}),
          new ThreadArchived({})
        ),
        committed(Project.ref(P1), new ProjectThreadCleared({ threadId: T3 })),
        Story.when(new UnarchiveProjectThread({ projectId: P1, threadId: T1 })),
        committed(Thread.ref(T1), new ThreadUnarchived({})),
        committed(Project.ref(P1), bound(T1)),
        Story.query(EarlierThreadsQuery, { projectId: P1 }, [
          {
            threadId: T2,
            projectId: P1,
            title: Option.some(`thread ${T2}`),
            requestedAt: hoursIn(1),
            replacedAt: hoursIn(2),
          },
        ]),
        Story.view(ShellSidebarView, BRAIN_KEY, (sidebar) => {
          const [row] = sidebar.rows;

          expect([projectThreadOf(row), row?.earlierCount]).toStrictEqual([
            Option.some(T1),
            1,
          ]);
        })
      ).pipe(withFrozenClock)
  );

  it.effect("refuses a peer brain", () =>
    story(
      asPeer,
      ...replacementHistory,
      Story.query(EarlierThreadsQuery, { projectId: P1 }),
      Story.rejected(new Forbidden({ reason: "peer_scope" }))
    ).pipe(withFrozenClock)
  );
});

describe(EarlierThreadQuery, () => {
  it.effect(
    "finds one earlier project thread by id and nothing for any other",
    () =>
      story(
        asDevice,
        ...replacementHistory,
        Story.query(EarlierThreadQuery, { threadId: T1 }, (found) => {
          expect(
            Option.map(found, (thread) => [thread.threadId, thread.replacedAt])
          ).toStrictEqual(Option.some([T1, hoursIn(1)]));
        }),
        Story.query(EarlierThreadQuery, { threadId: T3 }, (found) => {
          expect(found).toStrictEqual(Option.none());
        }),
        Story.query(EarlierThreadQuery, { threadId: T4 }, (found) => {
          expect(found).toStrictEqual(Option.none());
        }),
        Story.query(EarlierThreadQuery, { threadId: CHILD }, (found) => {
          expect(found).toStrictEqual(Option.none());
        })
      ).pipe(withFrozenClock)
  );

  it.effect("refuses a peer brain", () =>
    story(
      asPeer,
      ...replacementHistory,
      Story.query(EarlierThreadQuery, { threadId: T1 }),
      Story.rejected(new Forbidden({ reason: "peer_scope" }))
    ).pipe(withFrozenClock)
  );
});
