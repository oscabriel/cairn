import { Story } from "@alchemy.run/domain/Story";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Option } from "effect";

import {
  AlreadySettled,
  Approval,
  ApprovalAnswered,
  ApprovalCancelled,
  ApprovalNotFound,
  InvalidDecision,
} from "../src/aggregates/Approval.ts";
import type { InvalidDecisionReason } from "../src/aggregates/Approval.ts";
import {
  Capacity,
  CapacityConfigured,
  CapacityFull,
  SlotAlreadyReserved,
  SlotReserved,
} from "../src/aggregates/Capacity.ts";
import { Goal, GoalBound } from "../src/aggregates/Goal.ts";
import {
  Project,
  ProjectAdded,
  ProjectNotFound,
  ProjectRemoved,
  ProjectRemovedError,
  ProjectThreadBound,
  ProjectThreadCleared,
  ProjectThreadConflict,
} from "../src/aggregates/Project.ts";
import { LastUsedModelRecorded, Settings } from "../src/aggregates/Settings.ts";
import {
  BudgetUpdated,
  CannotSpawnSubagent,
  InvalidBudget,
  InvalidModeCeiling,
  LaunchRequested,
  ModelRequired,
  PermissionsChanged,
  StopRequested,
  SubagentAlreadySpawned,
  Thread,
  ThreadArchived,
  ThreadArchivedError,
  ThreadExists,
  ThreadLaunched,
  ThreadNotFound,
  ThreadUnarchived,
  WakeHeld,
} from "../src/aggregates/Thread.ts";
import {
  InvalidWorkflowTransition,
  Workflow,
  WorkflowApproved,
  WorkflowDeclined,
  WorkflowNotFound,
} from "../src/aggregates/Workflow.ts";
import { CurrentActor, Forbidden } from "../src/Auth.ts";
import { AnswerBudgetRaise } from "../src/decisions/AnswerBudgetRaise.ts";
import { AnswerGoalCriteria } from "../src/decisions/AnswerGoalCriteria.ts";
import { AnswerToolApproval } from "../src/decisions/AnswerToolApproval.ts";
import { AnswerWorkflowLaunch } from "../src/decisions/AnswerWorkflowLaunch.ts";
import { ApproveAndReserveSubagent } from "../src/decisions/ApproveAndReserveSubagent.ts";
import { ArchiveProjectThread } from "../src/decisions/ArchiveProjectThread.ts";
import { LaunchProjectThread } from "../src/decisions/LaunchProjectThread.ts";
import { LaunchScratchThread } from "../src/decisions/LaunchScratchThread.ts";
import { RefreshProjectThread } from "../src/decisions/RefreshProjectThread.ts";
import { SpawnSubagent } from "../src/decisions/SpawnSubagent.ts";
import { UnarchiveProjectThread } from "../src/decisions/UnarchiveProjectThread.ts";
import { BRAIN_KEY } from "../src/Ids.ts";
import type { ApprovalId, ThreadId } from "../src/Ids.ts";
import { NO_LIMIT_BUDGET } from "../src/Types.ts";
import type {
  AcceptDecision,
  ApprovalAnswer,
  Budget,
  Decider,
  LaunchDecision,
  ToolGateDecision,
} from "../src/Types.ts";
import {
  A1,
  A2,
  approvalRequestedBy,
  brief,
  budgetOf,
  budgetRaise,
  C1,
  C2,
  CHILD,
  criterion,
  DEVICE,
  deviceActor,
  peerActor,
  systemActor,
  checkout,
  envelopeOf,
  GRANDCHILD,
  HAIKU,
  goalCriteria,
  launchedHistory,
  launchRequestedBy,
  launchSpec,
  modelJudge,
  OPUS,
  OTHER_HASH,
  P1,
  P2,
  parentRoute,
  PEER,
  proposeWorkflow,
  question,
  R1,
  R2,
  requestApproval,
  requestLaunch,
  runStarted,
  SCRATCH,
  scratchDir,
  SONNET,
  subagentOf,
  T1,
  T2,
  T3,
  T4,
  toolGate,
  userRoute,
  W1,
  W2,
  workflowLaunch,
  workflowProposedBy,
  worktree,
} from "./Fixtures.ts";
import { cairnStory, committed, withFrozenClock } from "./TestPorts.ts";

const { story } = cairnStory();

const asDevice = Story.provide(CurrentActor, deviceActor);

const asSystemActor = Story.provide(CurrentActor, systemActor);

const asPeer = Story.provide(CurrentActor, peerActor);

const userDecider: Decider = { _tag: "User", deviceId: Option.some(DEVICE) };

const noNote = Option.none();

const p1 = Project.ref(P1);
const t1 = Thread.ref(T1);
const t2 = Thread.ref(T2);
const child = Thread.ref(CHILD);
const a1 = Approval.ref(A1);
const capacity = Capacity.ref(BRAIN_KEY);
const settings = Settings.ref(BRAIN_KEY);

const sonnetRecorded = new LastUsedModelRecorded({ model: SONNET });
const w1 = Workflow.ref(W1);
const goalT1 = Goal.ref(T1);

const p1Added = new ProjectAdded({
  title: "Cairn",
  root: "/srv/cairn",
  isScratch: false,
});

const boundTo = (threadId: ThreadId, replaces: Option.Option<ThreadId>) =>
  new ProjectThreadBound({ threadId, replaces });

const answered = (
  answer: ApprovalAnswer,
  threadId: ThreadId = T1,
  decider: Decider = userDecider
) => new ApprovalAnswered({ threadId, kind: answer._tag, answer, decider });

const invalid = (reason: InvalidDecisionReason, approvalId: ApprovalId = A1) =>
  new InvalidDecision({ approvalId, reason });

const launchT1 = requestLaunch(T1);

const refresh = (
  overrides: Partial<ConstructorParameters<typeof RefreshProjectThread>[0]> = {}
) =>
  new RefreshProjectThread({
    projectId: P1,
    replaces: T1,
    threadId: T2,
    launch: launchSpec(),
    ...overrides,
  });

const t2Launch = launchRequestedBy(requestLaunch(T2));

describe(RefreshProjectThread, () => {
  it.effect(
    "archives the old project thread, launches the new one and moves the mark in one commit",
    () =>
      Effect.gen(function* () {
        const { story: tracked, ports } = cairnStory();

        yield* tracked(
          asDevice,
          Story.given(p1, p1Added, boundTo(T1, Option.none())),
          Story.given(t1, ...launchedHistory(launchT1)),
          Story.when(refresh()),
          committed(
            t1,
            new StopRequested({ subagents: "stop" }),
            new WakeHeld({}),
            new ThreadArchived({})
          ),
          committed(
            t2,
            t2Launch,
            new ThreadLaunched({ workspace: launchSpec().workspace })
          ),
          committed(p1, boundTo(T2, Option.some(T1))),
          committed(settings, sonnetRecorded),
          Story.state(p1, (project) => {
            expect(
              project._tag === "Active" && project.projectThreadId
            ).toStrictEqual(Option.some(T2));
          }),
          Story.state(t1, { archived: true, wakeHeld: true })
        ).pipe(withFrozenClock);

        expect(
          ports.callsOf("Abort").map((call) => call.threadId)
        ).toStrictEqual([T1]);
        expect(
          ports.callsOf("BridgeStop").map((call) => call.threadId)
        ).toStrictEqual([T1]);
        expect(
          ports.callsOf("Prepare").map((call) => call.request.threadId)
        ).toStrictEqual([T2]);
        expect(
          ports.callsOf("Open").map((call) => call.spec.threadId)
        ).toStrictEqual([T2]);
      })
  );

  it.effect(
    "binds the new thread when the one it replaces was never launched",
    () =>
      story(
        asDevice,
        Story.given(p1, p1Added, boundTo(T1, Option.none())),
        Story.when(refresh()),
        committed(t1),
        committed(
          t2,
          t2Launch,
          new ThreadLaunched({ workspace: launchSpec().workspace })
        ),
        committed(p1, boundTo(T2, Option.some(T1))),
        committed(settings, sonnetRecorded)
      ).pipe(withFrozenClock)
  );

  it.effect(
    "cancels the old thread's pending approvals once the stop runs",
    () => {
      const gate = requestApproval(A1, T1, toolGate());

      return story(
        asDevice,
        Story.given(p1, p1Added, boundTo(T1, Option.none())),
        Story.given(t1, ...launchedHistory(launchT1)),
        Story.given(a1, approvalRequestedBy(gate)),
        Story.when(refresh()),
        committed(
          t1,
          new StopRequested({ subagents: "stop" }),
          new WakeHeld({}),
          new ThreadArchived({})
        ),
        committed(
          t2,
          t2Launch,
          new ThreadLaunched({ workspace: launchSpec().workspace })
        ),
        committed(p1, boundTo(T2, Option.some(T1))),
        committed(settings, sonnetRecorded),
        committed(
          a1,
          new ApprovalCancelled({ threadId: T1, reason: "run_stopped" })
        )
      ).pipe(withFrozenClock);
    }
  );

  it.effect("rolls every stream back when any check fails", () => {
    const untouched = [
      committed(t1),
      committed(t2),
      committed(p1),
      Story.state(t1, { archived: false }),
    ] as const;

    return Effect.all([
      story(
        asDevice,
        Story.given(p1, p1Added, boundTo(T1, Option.none())),
        Story.given(t1, ...launchedHistory(launchT1)),
        Story.when(refresh({ replaces: T3 })),
        Story.rejected(
          new ProjectThreadConflict({
            reason: "replaces_mismatch",
            current: Option.some(T1),
          })
        ),
        ...untouched
      ),
      story(
        asDevice,
        Story.given(p1, p1Added, boundTo(T1, Option.none())),
        Story.given(t1, ...launchedHistory(launchT1)),
        Story.given(t2, ...launchedHistory(requestLaunch(T2))),
        Story.when(refresh()),
        Story.rejected(new ThreadExists({ threadId: T2 })),
        ...untouched
      ),
      story(
        asDevice,
        Story.given(p1, p1Added, boundTo(T1, Option.none())),
        Story.given(t1, ...launchedHistory(launchT1)),
        Story.when(
          refresh({
            launch: launchSpec({
              modeCeiling: "auto",
              permissions: { mode: "full-access", allow: [] },
            }),
          })
        ),
        Story.rejected(
          new InvalidModeCeiling({
            reason: "above_ceiling",
            mode: "full-access",
            ceiling: "auto",
          })
        ),
        ...untouched
      ),
      story(
        asDevice,
        Story.given(p1, p1Added, boundTo(T1, Option.none())),
        Story.given(t1, ...launchedHistory(launchT1)),
        Story.when(
          refresh({
            launch: launchSpec({
              budget: { ...NO_LIMIT_BUDGET, warnPercent: 0 },
            }),
          })
        ),
        Story.rejected(
          new InvalidBudget({ budget: { ...NO_LIMIT_BUDGET, warnPercent: 0 } })
        ),
        ...untouched
      ),
      story(
        asDevice,
        Story.given(t1, ...launchedHistory(launchT1)),
        Story.when(refresh()),
        Story.rejected(new ProjectNotFound({ projectId: P1 })),
        ...untouched
      ),
      story(
        asDevice,
        Story.given(
          p1,
          p1Added,
          boundTo(T1, Option.none()),
          new ProjectRemoved({})
        ),
        Story.given(t1, ...launchedHistory(launchT1)),
        Story.when(refresh()),
        Story.rejected(new ProjectRemovedError({ projectId: P1 })),
        ...untouched
      ),
      story(
        asDevice,
        Story.given(
          Project.ref(SCRATCH),
          new ProjectAdded({
            title: "Scratch",
            root: "/srv/scratch",
            isScratch: true,
          })
        ),
        Story.when(refresh({ projectId: SCRATCH })),
        Story.rejected(
          new ProjectThreadConflict({
            reason: "scratch_project",
            current: Option.none(),
          })
        ),
        committed(Project.ref(SCRATCH)),
        committed(t2)
      ),
    ]).pipe(withFrozenClock);
  });

  it.effect(
    "answers a repeated command id with the first commit and nothing new",
    () =>
      story(
        asDevice,
        Story.given(p1, p1Added, boundTo(T1, Option.none())),
        Story.given(t1, ...launchedHistory(launchT1)),
        Story.when(refresh(), { commandId: "refresh-1" }),
        committed(
          t1,
          new StopRequested({ subagents: "stop" }),
          new WakeHeld({}),
          new ThreadArchived({})
        ),
        committed(
          t2,
          t2Launch,
          new ThreadLaunched({ workspace: launchSpec().workspace })
        ),
        committed(p1, boundTo(T2, Option.some(T1))),
        committed(settings, sonnetRecorded),
        Story.when(refresh(), { commandId: "refresh-1" }),
        committed(t1),
        committed(t2),
        committed(p1),
        Story.when(refresh(), { commandId: "refresh-2" }),
        Story.rejected(
          new ProjectThreadConflict({
            reason: "replaces_mismatch",
            current: Option.some(T2),
          })
        )
      ).pipe(withFrozenClock)
  );
});

const go = (
  overrides: Partial<
    ConstructorParameters<typeof ApproveAndReserveSubagent>[0]
  > = {}
) =>
  new ApproveAndReserveSubagent({
    approvalId: A1,
    parentThreadId: T1,
    childThreadId: CHILD,
    note: noNote,
    budget: Option.none(),
    decider: Option.none(),
    ...overrides,
  });

const briefRequest = requestApproval(A1, T1, brief());

const goAnswer = (
  budget: Option.Option<Budget> = Option.none()
): ApprovalAnswer => ({
  _tag: "subagent_brief",
  decision: "go",
  note: noNote,
  budget,
});

const childLaunch = (
  overrides: Partial<ConstructorParameters<typeof LaunchRequested>[0]> = {}
) =>
  new LaunchRequested({
    projectId: P1,
    lineage: Option.some(subagentOf(T1)),
    title: Option.some("Investigate"),
    model: Option.some(SONNET),
    workspace: worktree,
    origin: Option.none(),
    modeCeiling: "full-access",
    permissions: { mode: "auto", allow: [] },
    budget: NO_LIMIT_BUDGET,
    initialPrompt: Option.some("Look into it"),
    doneWhen: Option.none(),
    ...overrides,
  });

const scratchAdded = new ProjectAdded({
  title: "Scratch",
  root: "/srv/scratch",
  isScratch: true,
});

const conflict = (
  reason: ConstructorParameters<typeof ProjectThreadConflict>[0]["reason"],
  current: Option.Option<ThreadId> = Option.none()
) => new ProjectThreadConflict({ reason, current });

describe(LaunchProjectThread, () => {
  it.effect(
    "launches a folder project's thread and marks it in one commit, and refuses a second, a scratch project or a peer brain",
    () =>
      story(
        asDevice,
        Story.given(p1, p1Added),
        Story.given(Project.ref(SCRATCH), scratchAdded),
        Story.when(
          new LaunchProjectThread({
            projectId: P1,
            threadId: T1,
            launch: launchSpec(),
          })
        ),
        committed(
          t1,
          launchRequestedBy(launchT1),
          new ThreadLaunched({ workspace: launchSpec().workspace })
        ),
        committed(p1, boundTo(T1, Option.none())),
        committed(settings, sonnetRecorded),
        Story.when(
          new LaunchProjectThread({
            projectId: P1,
            threadId: T2,
            launch: launchSpec(),
          })
        ),
        Story.rejected(conflict("project_thread_exists", Option.some(T1))),
        committed(t2),
        Story.when(
          new LaunchProjectThread({
            projectId: SCRATCH,
            threadId: T3,
            launch: launchSpec(),
          })
        ),
        Story.rejected(conflict("scratch_project")),
        committed(Thread.ref(T3)),
        asPeer,
        Story.when(
          new LaunchProjectThread({
            projectId: P1,
            threadId: T4,
            launch: launchSpec(),
          })
        ),
        Story.rejected(new Forbidden({ reason: "peer_scope" })),
        committed(Thread.ref(T4))
      ).pipe(withFrozenClock)
  );
});

describe("a launch that names no model", () => {
  const unnamed = launchSpec({ model: Option.none() });
  const scratchUnnamed = launchSpec({
    model: Option.none(),
    workspace: scratchDir,
  });
  const haikuRecorded = new LastUsedModelRecorded({ model: HAIKU });

  it.effect(
    "starts a project, scratch or refreshed thread on the last used model, and keeps a named one",
    () =>
      story(
        asDevice,
        Story.given(settings, haikuRecorded),
        Story.given(p1, p1Added),
        Story.given(Project.ref(SCRATCH), scratchAdded),
        Story.when(
          new LaunchProjectThread({
            projectId: P1,
            threadId: T1,
            launch: unnamed,
          })
        ),
        committed(
          t1,
          launchRequestedBy(
            requestLaunch(T1, P1, launchSpec({ model: Option.some(HAIKU) }))
          ),
          new ThreadLaunched({ workspace: checkout })
        ),
        committed(p1, boundTo(T1, Option.none())),
        committed(settings),
        Story.when(
          new LaunchScratchThread({
            projectId: SCRATCH,
            threadId: T3,
            launch: scratchUnnamed,
          })
        ),
        committed(
          Thread.ref(T3),
          launchRequestedBy(
            requestLaunch(
              T3,
              SCRATCH,
              launchSpec({ model: Option.some(HAIKU), workspace: scratchDir })
            )
          ),
          new ThreadLaunched({ workspace: scratchDir })
        ),
        committed(Project.ref(SCRATCH)),
        Story.when(
          refresh({ launch: launchSpec({ model: Option.some(OPUS) }) })
        ),
        committed(
          t1,
          new StopRequested({ subagents: "stop" }),
          new WakeHeld({}),
          new ThreadArchived({})
        ),
        committed(
          t2,
          launchRequestedBy(
            requestLaunch(T2, P1, launchSpec({ model: Option.some(OPUS) }))
          ),
          new ThreadLaunched({ workspace: checkout })
        ),
        committed(p1, boundTo(T2, Option.some(T1))),
        committed(settings, new LastUsedModelRecorded({ model: OPUS })),
        Story.state(settings, (state) => {
          expect(state.lastUsedModel).toStrictEqual(Option.some(OPUS));
        })
      ).pipe(withFrozenClock)
  );

  it.effect(
    "refuses a project, scratch or refreshed thread when there is no last used model",
    () =>
      story(
        asDevice,
        Story.given(p1, p1Added, boundTo(T1, Option.none())),
        Story.given(Project.ref(SCRATCH), scratchAdded),
        Story.given(Project.ref(P2), p1Added),
        Story.given(t1, ...launchedHistory(launchT1)),
        Story.when(
          new LaunchProjectThread({
            projectId: P2,
            threadId: T4,
            launch: unnamed,
          })
        ),
        Story.rejected(new ModelRequired({ threadId: T4 })),
        Story.when(refresh({ launch: unnamed })),
        Story.rejected(new ModelRequired({ threadId: T2 })),
        Story.when(
          new LaunchScratchThread({
            projectId: SCRATCH,
            threadId: T3,
            launch: scratchUnnamed,
          })
        ),
        Story.rejected(new ModelRequired({ threadId: T3 })),
        committed(t1),
        committed(t2),
        committed(Thread.ref(T3)),
        committed(Thread.ref(T4)),
        committed(p1),
        committed(Project.ref(P2)),
        committed(settings),
        Story.state(t1, { archived: false })
      ).pipe(withFrozenClock)
  );
});

describe(LaunchScratchThread, () => {
  it.effect(
    "launches a thread in a scratch project without marking it, and refuses a folder project",
    () => {
      const scratchLaunch = launchSpec({ workspace: scratchDir });

      return story(
        asDevice,
        Story.given(p1, p1Added),
        Story.given(Project.ref(SCRATCH), scratchAdded),
        Story.when(
          new LaunchScratchThread({
            projectId: SCRATCH,
            threadId: T3,
            launch: scratchLaunch,
          })
        ),
        committed(
          Thread.ref(T3),
          launchRequestedBy(requestLaunch(T3, SCRATCH, scratchLaunch)),
          new ThreadLaunched({ workspace: scratchDir })
        ),
        committed(Project.ref(SCRATCH)),
        committed(settings, sonnetRecorded),
        Story.when(
          new LaunchScratchThread({
            projectId: P1,
            threadId: T4,
            launch: scratchLaunch,
          })
        ),
        Story.rejected(conflict("folder_project")),
        committed(Thread.ref(T4))
      ).pipe(withFrozenClock);
    }
  );
});

describe(ArchiveProjectThread, () => {
  it.effect(
    "archives a project thread and clears its mark, archives a non-project thread without clearing the mark, and refuses a thread from another project",
    () =>
      story(
        asDevice,
        Story.given(p1, p1Added, boundTo(T1, Option.none())),
        Story.given(t1, ...launchedHistory(launchT1)),
        Story.given(t2, ...launchedHistory(requestLaunch(T2))),
        Story.given(
          Thread.ref(T3),
          ...launchedHistory(
            requestLaunch(T3, SCRATCH, launchSpec({ workspace: scratchDir }))
          )
        ),
        Story.when(new ArchiveProjectThread({ projectId: P1, threadId: T3 })),
        Story.rejected(conflict("wrong_project", Option.some(T1))),
        committed(Thread.ref(T3)),
        Story.when(new ArchiveProjectThread({ projectId: P1, threadId: T2 })),
        committed(
          t2,
          new StopRequested({ subagents: "stop" }),
          new WakeHeld({}),
          new ThreadArchived({})
        ),
        committed(p1),
        Story.state(p1, (project) => {
          expect(
            project._tag === "Active" && project.projectThreadId
          ).toStrictEqual(Option.some(T1));
        }),
        Story.when(new ArchiveProjectThread({ projectId: P1, threadId: T1 })),
        committed(
          t1,
          new StopRequested({ subagents: "stop" }),
          new WakeHeld({}),
          new ThreadArchived({})
        ),
        committed(p1, new ProjectThreadCleared({ threadId: T1 })),
        Story.state(p1, (project) => {
          expect(
            project._tag === "Active" && project.projectThreadId
          ).toStrictEqual(Option.none());
        })
      ).pipe(withFrozenClock)
  );
});

describe(UnarchiveProjectThread, () => {
  it.effect(
    "unarchives a top-level thread and marks it the project thread again in one commit",
    () =>
      story(
        asDevice,
        Story.given(p1, p1Added),
        Story.given(t1, ...launchedHistory(launchT1), new ThreadArchived({})),
        Story.when(new UnarchiveProjectThread({ projectId: P1, threadId: T1 })),
        committed(t1, new ThreadUnarchived({})),
        committed(p1, boundTo(T1, Option.none())),
        Story.when(new UnarchiveProjectThread({ projectId: P1, threadId: T1 })),
        committed(t1),
        committed(p1)
      ).pipe(withFrozenClock)
  );

  it.effect(
    "unarchives an archived subagent of the current project thread and leaves the mark alone",
    () =>
      story(
        asDevice,
        Story.given(p1, p1Added, boundTo(T1, Option.none())),
        Story.given(t1, ...launchedHistory(launchT1)),
        Story.given(
          child,
          ...launchedHistory(
            requestLaunch(
              CHILD,
              P1,
              launchSpec({ workspace: worktree }),
              Option.some(subagentOf(T1))
            )
          ),
          new ThreadArchived({})
        ),
        Story.when(
          new UnarchiveProjectThread({ projectId: P1, threadId: CHILD })
        ),
        committed(child, new ThreadUnarchived({})),
        committed(p1),
        Story.when(
          new UnarchiveProjectThread({ projectId: P1, threadId: CHILD })
        ),
        committed(child),
        committed(p1)
      ).pipe(withFrozenClock)
  );

  it.effect("refuses a workflow node of the current project thread", () =>
    story(
      asDevice,
      Story.given(p1, p1Added, boundTo(T1, Option.none())),
      Story.given(t1, ...launchedHistory(launchT1)),
      Story.given(
        child,
        ...launchedHistory(
          requestLaunch(
            CHILD,
            P1,
            launchSpec({ workspace: worktree }),
            Option.some({
              parentThreadId: T1,
              rootThreadId: T1,
              relation: "workflow_node",
            })
          )
        ),
        new ThreadArchived({})
      ),
      Story.when(
        new UnarchiveProjectThread({ projectId: P1, threadId: CHILD })
      ),
      Story.rejected(conflict("not_project_thread", Option.some(T1))),
      committed(child)
    ).pipe(withFrozenClock)
  );

  it.effect(
    "refuses while another thread holds the mark, and refuses a subagent or a scratch project",
    () => {
      const childOfT1 = requestLaunch(
        CHILD,
        P1,
        launchSpec({ workspace: worktree }),
        Option.some(subagentOf(T1))
      );

      return Effect.all([
        story(
          asDevice,
          Story.given(p1, p1Added, boundTo(T2, Option.some(T1))),
          Story.given(t1, ...launchedHistory(launchT1), new ThreadArchived({})),
          Story.given(child, ...launchedHistory(childOfT1)),
          Story.when(
            new UnarchiveProjectThread({ projectId: P1, threadId: T1 })
          ),
          Story.rejected(conflict("project_thread_exists", Option.some(T2))),
          committed(t1),
          Story.when(
            new UnarchiveProjectThread({ projectId: P1, threadId: CHILD })
          ),
          Story.rejected(conflict("not_project_thread", Option.some(T2))),
          committed(p1)
        ),
        story(
          asDevice,
          Story.given(Project.ref(SCRATCH), scratchAdded),
          Story.given(
            Thread.ref(T3),
            launchRequestedBy(
              requestLaunch(T3, SCRATCH, launchSpec({ workspace: scratchDir }))
            ),
            new ThreadArchived({})
          ),
          Story.when(
            new UnarchiveProjectThread({ projectId: SCRATCH, threadId: T3 })
          ),
          Story.rejected(conflict("scratch_project")),
          committed(Thread.ref(T3))
        ),
      ]).pipe(withFrozenClock);
    }
  );
});

describe(ApproveAndReserveSubagent, () => {
  it.effect(
    "answers the brief, claims a slot and launches the child in one commit",
    () =>
      Effect.gen(function* () {
        const { story: tracked, ports } = cairnStory();

        yield* tracked(
          asDevice,
          Story.given(t1, ...launchedHistory(launchT1)),
          Story.given(a1, approvalRequestedBy(briefRequest)),
          Story.when(go()),
          committed(a1, answered(goAnswer())),
          committed(capacity, new SlotReserved({ threadId: CHILD })),
          committed(
            child,
            childLaunch(),
            new ThreadLaunched({ workspace: worktree })
          ),
          Story.state(capacity, { slots: [CHILD] }),
          Story.state(child, (thread) => {
            expect(thread._tag === "Thread" && thread.run.activity).toBe(
              "idle"
            );
          })
        ).pipe(withFrozenClock);

        expect(
          ports.callsOf("Prepare").map((call) => call.request.threadId)
        ).toStrictEqual([CHILD]);
        expect(
          ports.callsOf("Open").map((call) => call.spec.lineage)
        ).toStrictEqual([Option.some(subagentOf(T1))]);
        expect(
          ports
            .callsOf("Submit")
            .map((call) => [call.request.inputKind, call.request.text])
        ).toStrictEqual([["brain", Option.some("Look into it")]]);
        expect(
          ports.callsOf("Signal").map((call) => call.request.approvalId)
        ).toStrictEqual([]);
      })
  );

  it.effect(
    "runs the child on the brief's model, else its parent's, else the last used model, and refuses it with none",
    () => {
      const modelless = requestLaunch(
        T1,
        P1,
        launchSpec({ model: Option.none() })
      );
      const briefNaming = requestApproval(
        A1,
        T1,
        brief({ model: Option.some(OPUS) })
      );
      const launchedModelless = [
        launchRequestedBy(modelless),
        new ThreadLaunched({ workspace: checkout }),
      ] as const;

      return Effect.all([
        story(
          asDevice,
          Story.given(t1, ...launchedHistory(launchT1)),
          Story.given(a1, approvalRequestedBy(briefNaming)),
          Story.when(go()),
          committed(a1, answered(goAnswer())),
          committed(capacity, new SlotReserved({ threadId: CHILD })),
          committed(
            child,
            childLaunch({ model: Option.some(OPUS) }),
            new ThreadLaunched({ workspace: worktree })
          )
        ),
        story(
          asDevice,
          Story.given(settings, new LastUsedModelRecorded({ model: HAIKU })),
          Story.given(t1, ...launchedModelless),
          Story.given(a1, approvalRequestedBy(briefRequest)),
          Story.when(go()),
          committed(a1, answered(goAnswer())),
          committed(capacity, new SlotReserved({ threadId: CHILD })),
          committed(
            child,
            childLaunch({ model: Option.some(HAIKU) }),
            new ThreadLaunched({ workspace: worktree })
          )
        ),
        story(
          asDevice,
          Story.given(t1, ...launchedModelless),
          Story.given(a1, approvalRequestedBy(briefRequest)),
          Story.when(go()),
          Story.rejected(new ModelRequired({ threadId: CHILD })),
          committed(a1),
          committed(capacity),
          committed(child),
          Story.state(a1, { status: "pending" })
        ),
      ]).pipe(withFrozenClock);
    }
  );

  it.effect(
    "clamps the brief's mode to the parent's, keeps the root and takes a budget override",
    () => {
      const override = budgetOf(Option.some(5000));
      const mid = requestLaunch(
        CHILD,
        P1,
        launchSpec({
          model: Option.some(SONNET),
          permissions: { mode: "auto", allow: [] },
        }),
        Option.some(subagentOf(T1))
      );
      const wideBrief = requestApproval(
        A1,
        CHILD,
        brief({ mode: "full-access", workspace: worktree })
      );

      return story(
        asDevice,
        Story.given(
          child,
          launchRequestedBy(mid),
          new ThreadLaunched({ workspace: mid.launch.workspace })
        ),
        Story.given(a1, approvalRequestedBy(wideBrief)),
        Story.when(
          go({
            parentThreadId: CHILD,
            childThreadId: GRANDCHILD,
            budget: Option.some(override),
          })
        ),
        committed(a1, answered(goAnswer(Option.some(override)), CHILD)),
        committed(capacity, new SlotReserved({ threadId: GRANDCHILD })),
        committed(
          Thread.ref(GRANDCHILD),
          childLaunch({
            lineage: Option.some(subagentOf(CHILD, T1)),
            model: Option.some(SONNET),
            modeCeiling: "auto",
            permissions: { mode: "auto", allow: [] },
            budget: override,
          }),
          new ThreadLaunched({ workspace: worktree })
        )
      ).pipe(withFrozenClock);
    }
  );

  it.effect(
    "leaves the brief pending and the child unborn when capacity is full",
    () =>
      story(
        asDevice,
        Story.given(t1, ...launchedHistory(launchT1)),
        Story.given(a1, approvalRequestedBy(briefRequest)),
        Story.given(
          capacity,
          new CapacityConfigured({ maxSlots: 1 }),
          new SlotReserved({ threadId: T4 })
        ),
        Story.when(go()),
        Story.rejected(new CapacityFull({ maxSlots: 1, active: 1 })),
        committed(a1),
        committed(capacity),
        committed(child),
        Story.state(a1, { status: "pending" }),
        Story.state(child, { _tag: "Absent" }),
        Story.state(capacity, { slots: [T4] })
      ).pipe(withFrozenClock)
  );

  it.effect("rolls back on every other refusal", () => {
    const untouched = [
      committed(a1),
      committed(capacity),
      committed(child),
    ] as const;
    const launched = Story.given(t1, ...launchedHistory(launchT1));

    return Effect.all([
      story(
        asDevice,
        launched,
        Story.when(go()),
        Story.rejected(new ApprovalNotFound({ approvalId: A1 })),
        ...untouched
      ),
      story(
        asDevice,
        launched,
        Story.given(
          a1,
          approvalRequestedBy(requestApproval(A1, T1, toolGate()))
        ),
        Story.when(go()),
        Story.rejected(invalid("kind_mismatch")),
        ...untouched
      ),
      story(
        asDevice,
        launched,
        Story.given(a1, approvalRequestedBy(briefRequest)),
        Story.when(go({ parentThreadId: T2 })),
        Story.rejected(invalid("thread_mismatch")),
        ...untouched
      ),
      story(
        asDevice,
        Story.given(a1, approvalRequestedBy(briefRequest)),
        Story.when(go()),
        Story.rejected(new ThreadNotFound({ threadId: T1 })),
        ...untouched
      ),
      story(
        asDevice,
        Story.given(t1, ...launchedHistory(launchT1), new ThreadArchived({})),
        Story.given(a1, approvalRequestedBy(briefRequest)),
        Story.when(go()),
        Story.rejected(new ThreadArchivedError({ threadId: T1 })),
        ...untouched
      ),
      story(
        asDevice,
        launched,
        Story.given(child, ...launchedHistory(requestLaunch(CHILD))),
        Story.given(a1, approvalRequestedBy(briefRequest)),
        Story.when(go()),
        Story.rejected(new ThreadExists({ threadId: CHILD })),
        ...untouched
      ),
      story(
        asDevice,
        launched,
        Story.given(a1, approvalRequestedBy(briefRequest)),
        Story.given(capacity, new SlotReserved({ threadId: CHILD })),
        Story.when(go()),
        Story.rejected(new SlotAlreadyReserved({ threadId: CHILD })),
        ...untouched
      ),
      story(
        asSystemActor,
        launched,
        Story.given(
          a1,
          approvalRequestedBy(requestApproval(A1, T1, brief(), parentRoute(T2)))
        ),
        Story.when(
          go({ decider: Option.some({ _tag: "ParentThread", threadId: T3 }) })
        ),
        Story.rejected(invalid("route_mismatch")),
        ...untouched
      ),
      story(
        asDevice,
        launched,
        Story.given(
          a1,
          approvalRequestedBy(briefRequest),
          answered({
            _tag: "subagent_brief",
            decision: "decline",
            note: noNote,
            budget: Option.none(),
          })
        ),
        Story.when(go()),
        Story.rejected(
          new AlreadySettled({ approvalId: A1, status: "answered" })
        ),
        ...untouched
      ),
    ]).pipe(withFrozenClock);
  });

  it.effect(
    "answers a repeated command id with the first commit and nothing new",
    () =>
      story(
        asDevice,
        Story.given(t1, ...launchedHistory(launchT1)),
        Story.given(a1, approvalRequestedBy(briefRequest)),
        Story.when(go(), { commandId: "go-1" }),
        committed(a1, answered(goAnswer())),
        committed(capacity, new SlotReserved({ threadId: CHILD })),
        committed(
          child,
          childLaunch(),
          new ThreadLaunched({ workspace: worktree })
        ),
        Story.when(go(), { commandId: "go-1" }),
        committed(a1),
        committed(capacity),
        committed(child),
        Story.when(go(), { commandId: "go-2" }),
        Story.rejected(
          new AlreadySettled({ approvalId: A1, status: "answered" })
        )
      ).pipe(withFrozenClock)
  );
});

const gateRequest = requestApproval(A1, T1, toolGate("bash"));

const answerGate = (
  decision: ToolGateDecision,
  overrides: Partial<ConstructorParameters<typeof AnswerToolApproval>[0]> = {}
) =>
  new AnswerToolApproval({
    approvalId: A1,
    threadId: T1,
    decision,
    note: noNote,
    decider: Option.none(),
    ...overrides,
  });

const gateAnswer = (decision: ToolGateDecision): ApprovalAnswer => ({
  _tag: "tool_gate",
  decision,
  note: noNote,
  refusedReadOnly: false,
});

const autoLaunch = requestLaunch(
  T1,
  P1,
  launchSpec({ permissions: { mode: "auto", allow: ["read"] } })
);

const spawn = (
  overrides: Partial<ConstructorParameters<typeof SpawnSubagent>[0]> = {}
) =>
  new SpawnSubagent({
    parentThreadId: T1,
    childThreadId: CHILD,
    title: "Investigate",
    task: "Look into it",
    model: Option.none(),
    workspace: worktree,
    mode: Option.some("auto"),
    budget: Option.none(),
    doneWhen: Option.none(),
    ...overrides,
  });

const working = [...launchedHistory(launchT1), runStarted(R1)] as const;

const spawnedChild = (
  overrides: Partial<ConstructorParameters<typeof LaunchRequested>[0]> = {}
) => [childLaunch(overrides), new ThreadLaunched({ workspace: worktree })];

const unspawned = [
  committed(capacity),
  committed(child),
  Story.state(child, { _tag: "Absent" }),
] as const;

const cannotSpawn = (
  reason: ConstructorParameters<typeof CannotSpawnSubagent>[0]["reason"],
  parentThreadId: ThreadId = T1
) => new CannotSpawnSubagent({ parentThreadId, reason });

describe(SpawnSubagent, () => {
  it.effect(
    "claims a slot and launches the child with its brief as the first input, with no Go",
    () =>
      Effect.gen(function* () {
        const { story: tracked, ports } = cairnStory();

        yield* tracked(
          asSystemActor,
          Story.given(t1, ...working),
          Story.when(spawn({ doneWhen: Option.some("pnpm test") })),
          committed(capacity, new SlotReserved({ threadId: CHILD })),
          committed(
            child,
            ...spawnedChild({ doneWhen: Option.some("pnpm test") })
          ),
          committed(t1),
          Story.state(child, { doneWhen: Option.some("pnpm test") })
        ).pipe(withFrozenClock);

        expect(
          ports
            .callsOf("Open")
            .map((call) => [call.spec.role, call.spec.lineage])
        ).toStrictEqual([["subagent", Option.some(subagentOf(T1))]]);
        expect(
          ports
            .callsOf("Submit")
            .map((call) => [
              call.request.threadId,
              call.request.inputKind,
              call.request.text,
            ])
        ).toStrictEqual([[CHILD, "brain", Option.some("Look into it")]]);
      })
  );

  it.effect(
    "runs the child on the named model, else its parent's, else the last used model, and refuses it with none",
    () => {
      const modelless = requestLaunch(
        T1,
        P1,
        launchSpec({ model: Option.none() })
      );
      const workingModelless = [
        ...launchedHistory(modelless),
        runStarted(R1),
      ] as const;

      return Effect.all([
        story(
          asSystemActor,
          Story.given(t1, ...working),
          Story.when(spawn({ model: Option.some(OPUS) })),
          committed(capacity, new SlotReserved({ threadId: CHILD })),
          committed(child, ...spawnedChild({ model: Option.some(OPUS) }))
        ),
        story(
          asSystemActor,
          Story.given(t1, ...working),
          Story.when(spawn()),
          committed(capacity, new SlotReserved({ threadId: CHILD })),
          committed(child, ...spawnedChild())
        ),
        story(
          asSystemActor,
          Story.given(settings, new LastUsedModelRecorded({ model: HAIKU })),
          Story.given(t1, ...workingModelless),
          Story.when(spawn()),
          committed(capacity, new SlotReserved({ threadId: CHILD })),
          committed(child, ...spawnedChild({ model: Option.some(HAIKU) }))
        ),
        story(
          asSystemActor,
          Story.given(t1, ...workingModelless),
          Story.when(spawn()),
          Story.rejected(new ModelRequired({ threadId: CHILD })),
          ...unspawned
        ),
      ]).pipe(withFrozenClock);
    }
  );

  it.effect(
    "starts the child in its parent's mode unless it names a narrower one, and refuses a wider one",
    () => {
      const autoParent = requestLaunch(
        T1,
        P1,
        launchSpec({
          modeCeiling: "auto",
          permissions: { mode: "auto", allow: [] },
        })
      );

      return Effect.all([
        story(
          asSystemActor,
          Story.given(t1, ...working),
          Story.when(spawn({ mode: Option.none() })),
          committed(capacity, new SlotReserved({ threadId: CHILD })),
          committed(
            child,
            ...spawnedChild({
              permissions: { mode: "full-access", allow: [] },
            })
          )
        ),
        story(
          asSystemActor,
          Story.given(t1, ...launchedHistory(autoParent), runStarted(R1)),
          Story.when(spawn({ mode: Option.some("full-access") })),
          Story.rejected(
            new InvalidModeCeiling({
              reason: "above_ceiling",
              mode: "full-access",
              ceiling: "auto",
            })
          ),
          ...unspawned
        ),
      ]).pipe(withFrozenClock);
    }
  );

  it.effect(
    "refuses a parent that is missing, archived, idle, stopping or itself a child, and commits nothing",
    () => {
      const childOfT1 = requestLaunch(
        CHILD,
        P1,
        launchSpec(),
        Option.some(subagentOf(T1))
      );

      return Effect.all([
        story(
          asSystemActor,
          Story.when(spawn()),
          Story.rejected(new ThreadNotFound({ threadId: T1 })),
          ...unspawned
        ),
        story(
          asSystemActor,
          Story.given(t1, ...working, new ThreadArchived({})),
          Story.when(spawn()),
          Story.rejected(new ThreadArchivedError({ threadId: T1 })),
          ...unspawned
        ),
        story(
          asSystemActor,
          Story.given(t1, ...launchedHistory(launchT1)),
          Story.when(spawn()),
          Story.rejected(cannotSpawn("not_working")),
          ...unspawned
        ),
        story(
          asSystemActor,
          Story.given(t1, ...working, new StopRequested({ subagents: "stop" })),
          Story.when(spawn()),
          Story.rejected(cannotSpawn("stop_requested")),
          ...unspawned
        ),
        story(
          asSystemActor,
          Story.given(child, ...launchedHistory(childOfT1), runStarted(R1)),
          Story.when(
            spawn({ parentThreadId: CHILD, childThreadId: GRANDCHILD })
          ),
          Story.rejected(cannotSpawn("depth_exceeded", CHILD)),
          committed(capacity),
          committed(Thread.ref(GRANDCHILD)),
          committed(child)
        ),
      ]).pipe(withFrozenClock);
    }
  );

  it.effect("refuses when no slot is free or the budget is not allowed", () => {
    const badBudget = { ...NO_LIMIT_BUDGET, warnPercent: 0 };

    return Effect.all([
      story(
        asSystemActor,
        Story.given(t1, ...working),
        Story.given(
          capacity,
          new CapacityConfigured({ maxSlots: 1 }),
          new SlotReserved({ threadId: T4 })
        ),
        Story.when(spawn()),
        Story.rejected(new CapacityFull({ maxSlots: 1, active: 1 })),
        ...unspawned,
        Story.state(capacity, { slots: [T4] })
      ),
      story(
        asSystemActor,
        Story.given(t1, ...working),
        Story.when(spawn({ budget: Option.some(badBudget) })),
        Story.rejected(new InvalidBudget({ budget: badBudget })),
        ...unspawned
      ),
    ]).pipe(withFrozenClock);
  });

  it.effect(
    "starts one child for a repeated command and tells its own child apart from someone else's thread",
    () =>
      Effect.gen(function* () {
        const { story: tracked, ports } = cairnStory();

        yield* tracked(
          asSystemActor,
          Story.given(t1, ...working),
          Story.given(
            t2,
            ...launchedHistory(requestLaunch(T2)),
            runStarted(R2)
          ),
          Story.when(spawn(), { commandId: "spawn-1" }),
          committed(capacity, new SlotReserved({ threadId: CHILD })),
          committed(child, ...spawnedChild()),
          Story.when(spawn(), { commandId: "spawn-1" }),
          committed(capacity),
          committed(child),
          Story.when(spawn(), { commandId: "spawn-2" }),
          Story.rejected(
            new SubagentAlreadySpawned({
              parentThreadId: T1,
              childThreadId: CHILD,
            })
          ),
          Story.when(spawn({ parentThreadId: T2 }), { commandId: "spawn-3" }),
          Story.rejected(new ThreadExists({ threadId: CHILD })),
          Story.when(spawn({ childThreadId: T2 }), { commandId: "spawn-4" }),
          Story.rejected(new ThreadExists({ threadId: T2 })),
          committed(capacity),
          committed(child),
          committed(t2),
          Story.state(capacity, { slots: [CHILD] })
        ).pipe(withFrozenClock);

        expect(
          ports.callsOf("Submit").map((call) => call.request.threadId)
        ).toStrictEqual([CHILD]);
      })
  );
});

describe(AnswerToolApproval, () => {
  it.effect(
    "allows the tool for the thread with its answer in one commit",
    () =>
      story(
        asDevice,
        Story.given(t1, ...launchedHistory(autoLaunch)),
        Story.given(a1, approvalRequestedBy(gateRequest)),
        Story.when(answerGate("accept_for_thread")),
        committed(a1, answered(gateAnswer("accept_for_thread"))),
        committed(
          t1,
          new PermissionsChanged({
            permissions: { mode: "auto", allow: ["read", "bash"] },
          })
        ),
        Story.state(t1, (thread) => {
          expect(
            thread._tag === "Thread" && thread.permissions.allow
          ).toStrictEqual(["read", "bash"]);
        })
      ).pipe(withFrozenClock)
  );

  it.effect("answers alone when the thread already allows the tool", () =>
    story(
      asDevice,
      Story.given(
        t1,
        ...launchedHistory(
          requestLaunch(
            T1,
            P1,
            launchSpec({ permissions: { mode: "auto", allow: ["bash"] } })
          )
        )
      ),
      Story.given(a1, approvalRequestedBy(gateRequest)),
      Story.when(answerGate("accept_for_thread")),
      committed(a1, answered(gateAnswer("accept_for_thread"))),
      committed(t1)
    ).pipe(withFrozenClock)
  );

  it.effect("records accept once and decline without touching the thread", () =>
    Effect.forEach(
      ["accept_once", "decline"] as const,
      (decision) =>
        story(
          asDevice,
          Story.given(t1, ...launchedHistory(autoLaunch)),
          Story.given(a1, approvalRequestedBy(gateRequest)),
          Story.when(answerGate(decision)),
          committed(a1, answered(gateAnswer(decision))),
          committed(t1),
          Story.state(t1, { permissions: { mode: "auto", allow: ["read"] } })
        ),
      { discard: true }
    ).pipe(withFrozenClock)
  );

  it.effect("accepts once even for a thread that is gone", () =>
    story(
      asDevice,
      Story.given(a1, approvalRequestedBy(gateRequest)),
      Story.when(answerGate("accept_once")),
      committed(a1, answered(gateAnswer("accept_once")))
    ).pipe(withFrozenClock)
  );

  it.effect("rolls back on a missing, archived or mismatched thread", () =>
    Effect.all([
      story(
        asDevice,
        Story.given(a1, approvalRequestedBy(gateRequest)),
        Story.when(answerGate("accept_for_thread")),
        Story.rejected(new ThreadNotFound({ threadId: T1 })),
        committed(a1),
        Story.state(a1, { status: "pending" })
      ),
      story(
        asDevice,
        Story.given(t1, ...launchedHistory(autoLaunch), new ThreadArchived({})),
        Story.given(a1, approvalRequestedBy(gateRequest)),
        Story.when(answerGate("accept_for_thread")),
        Story.rejected(new ThreadArchivedError({ threadId: T1 })),
        committed(a1),
        committed(t1)
      ),
      story(
        asDevice,
        Story.given(t1, ...launchedHistory(autoLaunch)),
        Story.given(a1, approvalRequestedBy(gateRequest)),
        Story.when(answerGate("accept_for_thread", { threadId: T2 })),
        Story.rejected(invalid("thread_mismatch")),
        committed(a1),
        committed(t1)
      ),
      story(
        asDevice,
        Story.given(
          a1,
          approvalRequestedBy(requestApproval(A1, T1, question()))
        ),
        Story.when(answerGate("accept_once")),
        Story.rejected(invalid("kind_mismatch")),
        committed(a1)
      ),
    ]).pipe(withFrozenClock)
  );

  it.effect(
    "answers a repeated command id with the first commit and nothing new",
    () =>
      story(
        asDevice,
        Story.given(t1, ...launchedHistory(autoLaunch)),
        Story.given(a1, approvalRequestedBy(gateRequest)),
        Story.when(answerGate("accept_for_thread"), { commandId: "gate-1" }),
        committed(a1, answered(gateAnswer("accept_for_thread"))),
        committed(
          t1,
          new PermissionsChanged({
            permissions: { mode: "auto", allow: ["read", "bash"] },
          })
        ),
        Story.when(answerGate("accept_for_thread"), { commandId: "gate-1" }),
        committed(a1),
        committed(t1),
        Story.when(answerGate("decline"), { commandId: "gate-2" }),
        Story.rejected(
          new AlreadySettled({ approvalId: A1, status: "answered" })
        )
      ).pipe(withFrozenClock)
  );
});

const launchRequest = requestApproval(A1, T1, workflowLaunch(W1));
const workflowProposed = workflowProposedBy(proposeWorkflow());

const answerLaunch = (
  decision: LaunchDecision,
  overrides: Partial<ConstructorParameters<typeof AnswerWorkflowLaunch>[0]> = {}
) =>
  new AnswerWorkflowLaunch({
    approvalId: A1,
    workflowId: W1,
    decision,
    note: decision === "send_back" ? Option.some("smaller") : noNote,
    budget: Option.none(),
    decider: Option.none(),
    ...overrides,
  });

const launchAnswer = (
  decision: LaunchDecision,
  budget: Option.Option<Budget> = Option.none()
): ApprovalAnswer => ({
  _tag: "workflow_launch",
  decision,
  note: decision === "send_back" ? Option.some("smaller") : noNote,
  budget,
});

const launchReady = [
  Story.given(a1, approvalRequestedBy(launchRequest)),
  Story.given(w1, workflowProposed),
] as const;

describe(AnswerWorkflowLaunch, () => {
  it.effect("approves on go with the envelope budget", () =>
    story(
      asDevice,
      ...launchReady,
      Story.when(answerLaunch("go")),
      committed(a1, answered(launchAnswer("go"))),
      committed(
        w1,
        new WorkflowApproved({
          budget: envelopeOf().budget,
          runOnOne: false,
          decider: userDecider,
        })
      ),
      Story.state(w1, { status: "approved" })
    ).pipe(withFrozenClock)
  );

  it.effect("approves one node on run_on_one with a budget override", () => {
    const override = budgetOf(Option.some(200));

    return story(
      asDevice,
      ...launchReady,
      Story.when(answerLaunch("run_on_one", { budget: Option.some(override) })),
      committed(
        a1,
        answered(launchAnswer("run_on_one", Option.some(override)))
      ),
      committed(
        w1,
        new WorkflowApproved({
          budget: override,
          runOnOne: true,
          decider: userDecider,
        })
      ),
      Story.state(w1, { status: "approved", runOnOne: true, budget: override })
    ).pipe(withFrozenClock);
  });

  it.effect("declines on send_back and decline with their reasons", () =>
    Effect.all([
      story(
        asDevice,
        ...launchReady,
        Story.when(answerLaunch("send_back")),
        committed(a1, answered(launchAnswer("send_back"))),
        committed(w1, new WorkflowDeclined({ reason: "sent_back" }))
      ),
      story(
        asDevice,
        ...launchReady,
        Story.when(answerLaunch("decline")),
        committed(a1, answered(launchAnswer("decline"))),
        committed(w1, new WorkflowDeclined({ reason: "user_declined" }))
      ),
    ]).pipe(withFrozenClock)
  );

  it.effect(
    "rolls back on a mismatched workflow, hash, thread or state",
    () => {
      const untouched = [committed(a1), committed(w1)] as const;

      return Effect.all([
        story(
          asDevice,
          ...launchReady,
          Story.when(answerLaunch("go", { workflowId: W2 })),
          Story.rejected(invalid("workflow_mismatch")),
          ...untouched
        ),
        story(
          asDevice,
          Story.given(
            a1,
            approvalRequestedBy(
              requestApproval(A1, T1, workflowLaunch(W1, OTHER_HASH))
            )
          ),
          Story.given(w1, workflowProposed),
          Story.when(answerLaunch("go")),
          Story.rejected(invalid("workflow_mismatch")),
          ...untouched
        ),
        story(
          asDevice,
          Story.given(
            a1,
            approvalRequestedBy(requestApproval(A1, T2, workflowLaunch(W1)))
          ),
          Story.given(w1, workflowProposed),
          Story.when(answerLaunch("go")),
          Story.rejected(invalid("workflow_mismatch")),
          ...untouched
        ),
        story(
          asDevice,
          Story.given(a1, approvalRequestedBy(launchRequest)),
          Story.when(answerLaunch("go")),
          Story.rejected(new WorkflowNotFound({ workflowId: W1 })),
          committed(a1)
        ),
        story(
          asDevice,
          Story.given(a1, approvalRequestedBy(launchRequest)),
          Story.given(
            w1,
            workflowProposed,
            new WorkflowApproved({
              budget: NO_LIMIT_BUDGET,
              runOnOne: false,
              decider: userDecider,
            })
          ),
          Story.when(answerLaunch("decline")),
          Story.rejected(
            new InvalidWorkflowTransition({
              workflowId: W1,
              status: "approved",
              transition: "decline",
            })
          ),
          ...untouched
        ),
        story(
          asDevice,
          ...launchReady,
          Story.when(answerLaunch("send_back", { note: noNote })),
          Story.rejected(invalid("missing_note")),
          ...untouched
        ),
        story(
          asDevice,
          ...launchReady,
          Story.when(
            answerLaunch("decline", {
              budget: Option.some(budgetOf(Option.some(1))),
            })
          ),
          Story.rejected(invalid("budget_without_go")),
          ...untouched
        ),
        story(
          asDevice,
          Story.given(
            a1,
            approvalRequestedBy(requestApproval(A1, T1, toolGate()))
          ),
          Story.given(w1, workflowProposed),
          Story.when(answerLaunch("go")),
          Story.rejected(invalid("kind_mismatch")),
          ...untouched
        ),
      ]).pipe(withFrozenClock);
    }
  );

  it.effect(
    "answers a repeated command id with the first commit and nothing new",
    () =>
      story(
        asDevice,
        ...launchReady,
        Story.when(answerLaunch("go"), { commandId: "launch-1" }),
        committed(a1, answered(launchAnswer("go"))),
        committed(
          w1,
          new WorkflowApproved({
            budget: envelopeOf().budget,
            runOnOne: false,
            decider: userDecider,
          })
        ),
        Story.when(answerLaunch("go"), { commandId: "launch-1" }),
        committed(a1),
        committed(w1),
        Story.when(answerLaunch("go"), { commandId: "launch-2" }),
        Story.rejected(
          new AlreadySettled({ approvalId: A1, status: "answered" })
        )
      ).pipe(withFrozenClock)
  );
});

const proposedCriteria = [criterion(C1), criterion(C2, modelJudge)] as const;
const criteriaProposal = requestApproval(
  A1,
  T1,
  goalCriteria(proposedCriteria)
);

const answerCriteria = (
  decision: AcceptDecision,
  overrides: Partial<ConstructorParameters<typeof AnswerGoalCriteria>[0]> = {}
) =>
  new AnswerGoalCriteria({
    approvalId: A1,
    threadId: T1,
    decision,
    note: noNote,
    decider: Option.none(),
    ...overrides,
  });

const criteriaAnswer = (decision: AcceptDecision): ApprovalAnswer => ({
  _tag: "goal_criteria",
  decision,
  note: noNote,
});

describe(AnswerGoalCriteria, () => {
  it.effect("binds the goal with its answer on accept", () =>
    story(
      asDevice,
      Story.given(a1, approvalRequestedBy(criteriaProposal)),
      Story.when(answerCriteria("accept")),
      committed(a1, answered(criteriaAnswer("accept"))),
      committed(
        goalT1,
        new GoalBound({
          origin: Option.none(),
          objective: "Ship it",
          criteria: proposedCriteria,
        })
      ),
      Story.state(goalT1, { _tag: "Bound", objective: "Ship it" })
    ).pipe(withFrozenClock)
  );

  it.effect("records a decline without binding", () =>
    story(
      asDevice,
      Story.given(a1, approvalRequestedBy(criteriaProposal)),
      Story.when(answerCriteria("decline")),
      committed(a1, answered(criteriaAnswer("decline"))),
      committed(goalT1),
      Story.state(goalT1, { _tag: "Unbound" })
    ).pipe(withFrozenClock)
  );

  it.effect("rolls back on a mismatched thread or kind", () =>
    Effect.all([
      story(
        asDevice,
        Story.given(a1, approvalRequestedBy(criteriaProposal)),
        Story.when(answerCriteria("accept", { threadId: T2 })),
        Story.rejected(invalid("thread_mismatch")),
        committed(a1),
        committed(goalT1),
        committed(Goal.ref(T2))
      ),
      story(
        asDevice,
        Story.given(
          a1,
          approvalRequestedBy(requestApproval(A1, T1, question()))
        ),
        Story.when(answerCriteria("accept")),
        Story.rejected(invalid("kind_mismatch")),
        committed(a1),
        committed(goalT1)
      ),
      story(
        asDevice,
        Story.when(answerCriteria("accept", { approvalId: A2 })),
        Story.rejected(new ApprovalNotFound({ approvalId: A2 })),
        committed(goalT1)
      ),
    ]).pipe(withFrozenClock)
  );

  it.effect(
    "answers a repeated command id with the first commit and nothing new",
    () =>
      story(
        asDevice,
        Story.given(a1, approvalRequestedBy(criteriaProposal)),
        Story.when(answerCriteria("accept"), {
          commandId: "criteria-1",
        }),
        committed(a1, answered(criteriaAnswer("accept"))),
        committed(
          goalT1,
          new GoalBound({
            origin: Option.none(),
            objective: "Ship it",
            criteria: proposedCriteria,
          })
        ),
        Story.when(answerCriteria("accept"), {
          commandId: "criteria-1",
        }),
        committed(a1),
        committed(goalT1),
        Story.when(answerCriteria("decline"), {
          commandId: "criteria-2",
        }),
        Story.rejected(
          new AlreadySettled({ approvalId: A1, status: "answered" })
        )
      ).pipe(withFrozenClock)
  );
});

const budgetFrom = budgetOf(Option.some(1000));
const budgetTo = budgetOf(Option.some(5000));
const raiseRequest = requestApproval(A1, T1, budgetRaise(budgetFrom, budgetTo));
const cappedLaunch = requestLaunch(T1, P1, launchSpec({ budget: budgetFrom }));

const answerRaise = (
  decision: AcceptDecision,
  overrides: Partial<ConstructorParameters<typeof AnswerBudgetRaise>[0]> = {}
) =>
  new AnswerBudgetRaise({
    approvalId: A1,
    threadId: T1,
    decision,
    note: noNote,
    decider: Option.none(),
    ...overrides,
  });

const raiseAnswer = (decision: AcceptDecision): ApprovalAnswer => ({
  _tag: "budget_raise",
  decision,
  note: noNote,
});

describe(AnswerBudgetRaise, () => {
  it.effect("raises the thread's budget with its answer on accept", () =>
    story(
      asDevice,
      Story.given(t1, ...launchedHistory(cappedLaunch)),
      Story.given(a1, approvalRequestedBy(raiseRequest)),
      Story.when(answerRaise("accept")),
      committed(a1, answered(raiseAnswer("accept"))),
      committed(t1, new BudgetUpdated({ budget: budgetTo })),
      Story.state(t1, { budget: budgetTo })
    ).pipe(withFrozenClock)
  );

  it.effect("records a decline and keeps the budget", () =>
    story(
      asDevice,
      Story.given(t1, ...launchedHistory(cappedLaunch)),
      Story.given(a1, approvalRequestedBy(raiseRequest)),
      Story.when(answerRaise("decline")),
      committed(a1, answered(raiseAnswer("decline"))),
      committed(t1),
      Story.state(t1, { budget: budgetFrom })
    ).pipe(withFrozenClock)
  );

  it.effect("rolls back on a missing, archived or mismatched thread", () =>
    Effect.all([
      story(
        asDevice,
        Story.given(a1, approvalRequestedBy(raiseRequest)),
        Story.when(answerRaise("accept")),
        Story.rejected(new ThreadNotFound({ threadId: T1 })),
        committed(a1),
        Story.state(a1, { status: "pending" })
      ),
      story(
        asDevice,
        Story.given(
          t1,
          ...launchedHistory(cappedLaunch),
          new ThreadArchived({})
        ),
        Story.given(a1, approvalRequestedBy(raiseRequest)),
        Story.when(answerRaise("accept")),
        Story.rejected(new ThreadArchivedError({ threadId: T1 })),
        committed(a1),
        committed(t1)
      ),
      story(
        asDevice,
        Story.given(t1, ...launchedHistory(cappedLaunch)),
        Story.given(a1, approvalRequestedBy(raiseRequest)),
        Story.when(answerRaise("accept", { threadId: T2 })),
        Story.rejected(invalid("thread_mismatch")),
        committed(a1),
        committed(t1)
      ),
      story(
        asDevice,
        Story.given(t1, ...launchedHistory(cappedLaunch)),
        Story.given(
          a1,
          approvalRequestedBy(requestApproval(A1, T1, toolGate()))
        ),
        Story.when(answerRaise("accept")),
        Story.rejected(invalid("kind_mismatch")),
        committed(a1),
        committed(t1)
      ),
    ]).pipe(withFrozenClock)
  );

  it.effect(
    "refuses to accept a raise drawn against a budget that has since changed, and still records a decline",
    () =>
      Effect.gen(function* () {
        const changed = budgetOf(Option.some(2000));

        yield* story(
          asDevice,
          Story.given(
            t1,
            ...launchedHistory(cappedLaunch),
            new BudgetUpdated({ budget: changed })
          ),
          Story.given(a1, approvalRequestedBy(raiseRequest)),
          Story.when(answerRaise("accept")),
          Story.rejected(invalid("stale_budget")),
          committed(a1),
          committed(t1),
          Story.state(t1, { budget: changed }),
          Story.when(answerRaise("decline")),
          committed(a1, answered(raiseAnswer("decline"))),
          committed(t1)
        ).pipe(withFrozenClock);
      })
  );

  it.effect(
    "takes the decider from the actor: a device answers as its user, a peer brain as itself, and only the system names one",
    () => {
      const peerRaise = requestApproval(
        A1,
        T1,
        budgetRaise(budgetFrom, budgetTo),
        userRoute(T1),
        Option.some(PEER)
      );
      const named: Decider = { _tag: "User", deviceId: Option.none() };

      return Effect.all([
        story(
          asDevice,
          Story.given(t1, ...launchedHistory(cappedLaunch)),
          Story.given(a1, approvalRequestedBy(raiseRequest)),
          Story.when(answerRaise("accept", { decider: Option.some(named) })),
          Story.rejected(new Forbidden({ reason: "system_only" })),
          committed(a1),
          asPeer,
          Story.when(answerRaise("accept")),
          Story.rejected(new Forbidden({ reason: "peer_scope" })),
          committed(a1),
          asSystemActor,
          Story.when(answerRaise("decline", { decider: Option.some(named) })),
          committed(a1, answered(raiseAnswer("decline"), T1, named))
        ),
        story(
          asPeer,
          Story.given(t1, ...launchedHistory(cappedLaunch, Option.some(PEER))),
          Story.given(a1, approvalRequestedBy(peerRaise)),
          Story.when(answerRaise("accept")),
          committed(
            a1,
            answered(raiseAnswer("accept"), T1, {
              _tag: "Peer",
              brainId: PEER,
            })
          ),
          committed(t1, new BudgetUpdated({ budget: budgetTo }))
        ),
      ]).pipe(withFrozenClock);
    }
  );

  it.effect(
    "answers a repeated command id with the first commit and nothing new",
    () =>
      story(
        asDevice,
        Story.given(t1, ...launchedHistory(cappedLaunch)),
        Story.given(a1, approvalRequestedBy(raiseRequest)),
        Story.when(answerRaise("accept"), { commandId: "raise-1" }),
        committed(a1, answered(raiseAnswer("accept"))),
        committed(t1, new BudgetUpdated({ budget: budgetTo })),
        Story.when(answerRaise("accept"), { commandId: "raise-1" }),
        committed(a1),
        committed(t1),
        Story.when(answerRaise("accept"), { commandId: "raise-2" }),
        Story.rejected(
          new AlreadySettled({ approvalId: A1, status: "answered" })
        )
      ).pipe(withFrozenClock)
  );
});
