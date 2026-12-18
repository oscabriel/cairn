import { Story } from "@alchemy.run/domain/Story";
import { describe, expect, it } from "@effect/vitest";
import { DateTime, Effect, Option, Schema } from "effect";

import {
  AlreadyEscalated,
  AlreadySettled,
  AnswerApproval,
  Approval,
  ApprovalAnswered,
  ApprovalCancelled,
  ApprovalEscalated,
  ApprovalExists,
  ApprovalExpired,
  ApprovalNotFound,
  CancelApproval,
  EscalateApproval,
  ExpireApproval,
  InvalidDecision,
  InvalidRoute,
  RequestApproval,
} from "../src/aggregates/Approval.ts";
import type { InvalidDecisionReason } from "../src/aggregates/Approval.ts";
import {
  Capacity,
  CapacityConfigured,
  CapacityFull,
  ConfigureCapacity,
  DEFAULT_MAX_SLOTS,
  InvalidCapacity,
  ReleaseSlot,
  ReserveSlot,
  SlotAlreadyReserved,
  SlotNotReserved,
  SlotReleased,
  SlotReserved,
} from "../src/aggregates/Capacity.ts";
import {
  Device,
  DeviceAlreadyRevoked,
  DeviceExists,
  DeviceNotFound,
  DevicePaired,
  DeviceRenamed,
  DeviceRevoked,
  DeviceTouched,
  PairDevice,
  PushUpdated,
  RenameDevice,
  RevokeDevice,
  TOUCH_INTERVAL_MILLIS,
  TouchDevice,
  UpdatePush,
} from "../src/aggregates/Device.ts";
import {
  BindGoal,
  Goal,
  GoalBound,
  GoalNotBound,
  InvalidCriteria,
  InvalidVerdict,
  JudgeRunQueued,
  MarkUserCriterion,
  NotUserJudged,
  QueueJudgeRun,
  RecordVerdict,
  UnknownCriterion,
  VerdictRecorded,
} from "../src/aggregates/Goal.ts";
import {
  CannotLinkSelf,
  LinkPeerBrain,
  PeerAlreadyUnlinked,
  PeerBrain,
  PeerBrainLinked,
  PeerBrainUnlinked,
  PeerExists,
  PeerNotFound,
  PeerStatusRecorded,
  PeerUnreachable,
  RecordPeerStatus,
  UnlinkPeerBrain,
} from "../src/aggregates/PeerBrain.ts";
import {
  AddProject,
  BindProjectThread,
  Project,
  ProjectAdded,
  ProjectExists,
  ProjectNotFound,
  ProjectRemoved,
  ProjectRemovedError,
  ProjectRenamed,
  ProjectThreadBound,
  ProjectThreadConflict,
  RemoveProject,
  RenameProject,
} from "../src/aggregates/Project.ts";
import {
  ConnectProvider,
  DisconnectProvider,
  InvalidModelSpec,
  ModelsUpdated,
  PlanWindowUpdated,
  ProviderAccount,
  ProviderConnected,
  ProviderDisabled,
  ProviderDisconnected,
  ProviderExists,
  ProviderNotFound,
  ProviderProbed,
  RecordPlanWindow,
  RecordProbe,
  SetEnabledModels,
} from "../src/aggregates/ProviderAccount.ts";
import {
  AllowedOriginsUpdated,
  DEFAULT_BRIDGE_SLOT_CAP,
  ExecutorLinked,
  ExecutorUnlinked,
  FavoriteModelAdded,
  FavoriteModelRemoved,
  InvalidSettings,
  LastUsedModelRecorded,
  LinkExecutor,
  MAX_BRIDGE_SLOT_CAP,
  MAX_FAVORITE_MODELS,
  RecordLastUsedModel,
  SetAllowedOrigins,
  SetFavoriteModel,
  Settings,
  SettingsState,
  SettingsUpdated,
  UnlinkExecutor,
  UpdateSettings,
} from "../src/aggregates/Settings.ts";
import type { CoreSettings } from "../src/aggregates/Settings.ts";
import {
  ArchiveThread,
  BudgetUpdated,
  InvalidBudget,
  InvalidModeCeiling,
  MarkLaunched,
  ModelChanged,
  ModelRequired,
  PermissionsChanged,
  RecordRunState,
  RenameThread,
  RequestStop,
  SetBudget,
  SetModel,
  SetPermissions,
  StopRequested,
  Thread,
  ThreadArchived,
  ThreadArchivedError,
  ThreadExists,
  ThreadLaunched,
  ThreadNotFound,
  ThreadRenamed,
  ThreadUnarchived,
  UnarchiveThread,
  WakeHeld,
} from "../src/aggregates/Thread.ts";
import {
  AddPhase,
  ApproveWorkflow,
  BeginWorkflow,
  BudgetSpent,
  BudgetThresholdCrossed,
  DeclineWorkflow,
  EnvelopeExceeded,
  FinishWorkflow,
  InvalidWorkflowTransition,
  NodeNotFound,
  NodeReserved,
  NodeSettled,
  NodeStopped,
  PhaseAdded,
  RecordSpend,
  ReserveNode,
  RunAlreadyEnded,
  SettleNode,
  SpendRecorded,
  StopNode,
  Workflow,
  WorkflowApproved,
  WorkflowDeclined,
  WorkflowExists,
  WorkflowFinished,
  WorkflowNotFound,
  WorkflowStarted,
} from "../src/aggregates/Workflow.ts";
import type {
  EnvelopeExceededReason,
  WorkflowEnd,
  WorkflowStatus,
  WorkflowTransition,
} from "../src/aggregates/Workflow.ts";
import { CurrentActor, Forbidden } from "../src/Auth.ts";
import { BRAIN_KEY, NodeId } from "../src/Ids.ts";
import type {
  ApprovalId,
  BrainId,
  RunId,
  ThreadId,
  WorkflowId,
} from "../src/Ids.ts";
import {
  isHttpUrl,
  KeyPrefix,
  ModelSpec,
  NO_LIMIT_BUDGET,
  NOTHING_SPENT,
} from "../src/Types.ts";
import type {
  ApprovalAnswer,
  ApprovalPayload,
  BudgetRequest,
  CriterionSpec,
  Decider,
  PeerHealth,
  PermissionMode,
  ScriptHash,
  Verdict,
} from "../src/Types.ts";
import {
  A1,
  A2,
  ACCOUNT,
  envelopeOf,
  HASH,
  N1,
  N2,
  N3,
  OTHER_HASH,
  proposeWorkflow,
  W1,
  W2,
  workflowProposedBy,
  approvalRequestedBy,
  brief,
  budgetOf,
  budgetRaise,
  C1,
  C2,
  C3,
  CHILD,
  CLOCK_START,
  commandJudge,
  criterion,
  goalCriteria,
  J1,
  J2,
  modelJudge,
  parentRoute,
  question,
  requestApproval,
  toolGate,
  workflowLaunch,
  checkout,
  DEVICE,
  DEVICE2,
  deviceActor,
  peerActor,
  systemActor,
  HAIKU,
  OPUS,
  PEER,
  SELF,
  SONNET,
  launchedHistory,
  launchRequestedBy,
  launchSpec,
  P1,
  P2,
  R1,
  R2,
  receiptOf,
  requestLaunch,
  runSettled,
  runStarted,
  scratchDir,
  SCRATCH,
  STORY_START,
  T1,
  T2,
  T3,
  userRoute,
} from "./Fixtures.ts";
import { cairnStory, committed, withFrozenClock } from "./TestPorts.ts";

const { story } = cairnStory();

const asDevice = Story.provide(CurrentActor, deviceActor);

const asSystemActor = Story.provide(CurrentActor, systemActor);

const asPeer = Story.provide(CurrentActor, peerActor);

const p1 = Project.ref(P1);
const scratchProject = Project.ref(SCRATCH);
const t1 = Thread.ref(T1);
const t2 = Thread.ref(T2);
const settings = Settings.ref(BRAIN_KEY);

const addP1 = new AddProject({
  projectId: P1,
  title: "Cairn",
  root: "/srv/cairn",
  isScratch: false,
});

const p1Added = new ProjectAdded({
  title: "Cairn",
  root: "/srv/cairn",
  isScratch: false,
});

const addScratch = new AddProject({
  projectId: SCRATCH,
  title: "Scratch",
  root: "/srv/scratch",
  isScratch: true,
});

const scratchAdded = new ProjectAdded({
  title: "Scratch",
  root: "/srv/scratch",
  isScratch: true,
});

describe(Project, () => {
  it.effect("adds, renames and removes a project, and re-adds it", () =>
    story(
      asDevice,
      Story.when(addP1),
      committed(p1, p1Added),
      Story.state(p1, (project) => {
        expect(project._tag).toBe("Active");
        expect(project._tag === "Active" && project.addedAt).toStrictEqual(
          STORY_START
        );
      }),
      Story.when(addP1),
      Story.rejected(new ProjectExists({ projectId: P1 })),
      Story.when(new RenameProject({ projectId: P1, title: "Cairn 2" })),
      committed(p1, new ProjectRenamed({ title: "Cairn 2" })),
      Story.when(new RenameProject({ projectId: P1, title: "Cairn 2" })),
      committed(p1),
      Story.when(new RemoveProject({ projectId: P1 })),
      committed(p1, new ProjectRemoved({})),
      Story.state(p1, { _tag: "Removed", title: "Cairn 2" }),
      Story.when(new RemoveProject({ projectId: P1 })),
      committed(p1),
      Story.when(new RenameProject({ projectId: P1, title: "Again" })),
      Story.rejected(new ProjectRemovedError({ projectId: P1 })),
      Story.when(
        new BindProjectThread({
          projectId: P1,
          threadId: T1,
          replaces: Option.none(),
        })
      ),
      Story.rejected(new ProjectRemovedError({ projectId: P1 })),
      Story.when(addP1),
      committed(p1, p1Added),
      Story.state(p1, { _tag: "Active", title: "Cairn" })
    ).pipe(withFrozenClock)
  );

  it.effect("refuses every command on a project it never added", () =>
    story(
      asDevice,
      Story.when(new RenameProject({ projectId: P2, title: "Nope" })),
      Story.rejected(new ProjectNotFound({ projectId: P2 })),
      Story.when(new RemoveProject({ projectId: P2 })),
      Story.rejected(new ProjectNotFound({ projectId: P2 })),
      Story.when(
        new BindProjectThread({
          projectId: P2,
          threadId: T1,
          replaces: Option.none(),
        })
      ),
      Story.rejected(new ProjectNotFound({ projectId: P2 })),
      committed(Project.ref(P2))
    ).pipe(withFrozenClock)
  );

  it.effect(
    "binds its project thread once, and moves it only when replaces names the current one",
    () =>
      story(
        asDevice,
        Story.given(p1, p1Added),
        Story.when(
          new BindProjectThread({
            projectId: P1,
            threadId: T1,
            replaces: Option.none(),
          })
        ),
        committed(
          p1,
          new ProjectThreadBound({ threadId: T1, replaces: Option.none() })
        ),
        Story.when(
          new BindProjectThread({
            projectId: P1,
            threadId: T1,
            replaces: Option.none(),
          })
        ),
        committed(p1),
        Story.when(
          new BindProjectThread({
            projectId: P1,
            threadId: T2,
            replaces: Option.none(),
          })
        ),
        Story.rejected(
          new ProjectThreadConflict({
            reason: "replaces_mismatch",
            current: Option.some(T1),
          })
        ),
        Story.when(
          new BindProjectThread({
            projectId: P1,
            threadId: T2,
            replaces: Option.some(T3),
          })
        ),
        Story.rejected(
          new ProjectThreadConflict({
            reason: "replaces_mismatch",
            current: Option.some(T1),
          })
        ),
        Story.when(
          new BindProjectThread({
            projectId: P1,
            threadId: T2,
            replaces: Option.some(T1),
          })
        ),
        committed(
          p1,
          new ProjectThreadBound({ threadId: T2, replaces: Option.some(T1) })
        ),
        Story.state(p1, (project) => {
          expect(
            project._tag === "Active" && project.projectThreadId
          ).toStrictEqual(Option.some(T2));
        })
      ).pipe(withFrozenClock)
  );

  it.effect("keeps the scratch project free of a project thread", () =>
    story(
      asDevice,
      Story.when(addScratch),
      committed(scratchProject, scratchAdded),
      Story.when(
        new BindProjectThread({
          projectId: SCRATCH,
          threadId: T1,
          replaces: Option.none(),
        })
      ),
      Story.rejected(
        new ProjectThreadConflict({
          reason: "scratch_project",
          current: Option.none(),
        })
      ),
      committed(scratchProject),
      Story.state(scratchProject, (project) => {
        expect(
          project._tag === "Active" && project.projectThreadId
        ).toStrictEqual(Option.none());
      })
    ).pipe(withFrozenClock)
  );
});

const launchT1 = requestLaunch(T1);

const t1Launched = launchedHistory(launchT1);

const invalidBudget: BudgetRequest = {
  maxListMicros: Option.some(-1),
  maxTokens: Option.none(),
  warnPercent: 80,
};

describe(Thread, () => {
  it.effect(
    "launches a root thread, marks it launched and refuses a twin",
    () =>
      story(
        asSystemActor,
        Story.when(launchT1),
        committed(
          t1,
          launchRequestedBy(launchT1),
          new ThreadLaunched({ workspace: checkout })
        ),
        committed(settings, new LastUsedModelRecorded({ model: SONNET })),
        Story.state(t1, (thread) => {
          expect(thread._tag).toBe("Thread");
          expect(thread._tag === "Thread" && thread.run.activity).toBe("idle");
          expect(thread._tag === "Thread" && thread.spent).toStrictEqual(
            NOTHING_SPENT
          );
          expect(thread._tag === "Thread" && thread.wakeHeld).toBeFalsy();
        }),
        Story.when(launchT1),
        Story.rejected(new ThreadExists({ threadId: T1 }))
      ).pipe(withFrozenClock)
  );

  it.effect("refuses a mode above its ceiling", () =>
    story(
      asSystemActor,
      Story.when(
        requestLaunch(
          T1,
          P1,
          launchSpec({
            modeCeiling: "auto",
            permissions: { mode: "full-access", allow: [] },
          })
        )
      ),
      Story.rejected(
        new InvalidModeCeiling({
          reason: "above_ceiling",
          mode: "full-access",
          ceiling: "auto",
        })
      ),
      committed(t1)
    ).pipe(withFrozenClock)
  );

  it.effect(
    "requires full access of a scratch root thread, and of nothing else",
    () => {
      const node = requestLaunch(
        T2,
        SCRATCH,
        launchSpec({
          workspace: scratchDir,
          permissions: { mode: "auto", allow: [] },
        }),
        Option.some({
          parentThreadId: T1,
          rootThreadId: T1,
          relation: "workflow_node",
        })
      );

      return story(
        asSystemActor,
        Story.when(
          requestLaunch(
            T1,
            SCRATCH,
            launchSpec({
              workspace: scratchDir,
              permissions: { mode: "auto", allow: [] },
            })
          )
        ),
        Story.rejected(
          new InvalidModeCeiling({
            reason: "scratch_full_access",
            mode: "auto",
            ceiling: "full-access",
          })
        ),
        committed(t1),
        Story.when(node),
        committed(
          t2,
          launchRequestedBy(node),
          new ThreadLaunched({ workspace: scratchDir })
        )
      ).pipe(withFrozenClock);
    }
  );

  it.effect("refuses a budget its schema does not allow", () =>
    story(
      asSystemActor,
      Story.when(requestLaunch(T1, P1, launchSpec({ budget: invalidBudget }))),
      Story.rejected(new InvalidBudget({ budget: invalidBudget })),
      Story.when(
        requestLaunch(
          T1,
          P1,
          launchSpec({ budget: { ...NO_LIMIT_BUDGET, warnPercent: 0 } })
        )
      ),
      Story.rejected(
        new InvalidBudget({ budget: { ...NO_LIMIT_BUDGET, warnPercent: 0 } })
      ),
      committed(t1)
    ).pipe(withFrozenClock)
  );

  it.effect("marks a preparing thread launched once", () =>
    story(
      Story.given(t1, launchRequestedBy(launchT1)),
      Story.when(new MarkLaunched({ threadId: T1, workspace: checkout })),
      committed(t1, new ThreadLaunched({ workspace: checkout })),
      Story.when(new MarkLaunched({ threadId: T1, workspace: checkout })),
      committed(t1),
      Story.when(new MarkLaunched({ threadId: T2, workspace: checkout })),
      Story.rejected(new ThreadNotFound({ threadId: T2 }))
    ).pipe(withFrozenClock)
  );

  it.effect(
    "records the prepared workspace and branch when the first run started before the launch was marked",
    () => {
      const prepared = {
        _tag: "ProjectCheckout" as const,
        branch: Option.some("cairn/t-1"),
        path: Option.some("/srv/cairn"),
      };

      return story(
        Story.given(t1, launchRequestedBy(launchT1), runStarted(R1)),
        Story.when(new MarkLaunched({ threadId: T1, workspace: prepared })),
        committed(t1, new ThreadLaunched({ workspace: prepared })),
        Story.state(t1, (thread) => {
          expect(
            thread._tag === "Thread" && [
              thread.workspace,
              thread.launched,
              thread.run.activity,
            ]
          ).toStrictEqual([prepared, true, "working"]);
        }),
        Story.when(new MarkLaunched({ threadId: T1, workspace: prepared })),
        committed(t1)
      ).pipe(withFrozenClock);
    }
  );

  it.effect(
    "keeps the requested workspace kind when the prepared one differs",
    () => {
      const autoRoot = requestLaunch(
        T1,
        P1,
        launchSpec({ permissions: { mode: "auto", allow: [] } })
      );
      const prepared = {
        _tag: "ProjectCheckout" as const,
        branch: Option.some("main"),
        path: Option.some("/srv/cairn"),
      };

      return story(
        Story.given(t1, launchRequestedBy(autoRoot)),
        Story.when(new MarkLaunched({ threadId: T1, workspace: scratchDir })),
        committed(t1, new ThreadLaunched({ workspace: checkout })),
        Story.state(t1, (thread) => {
          expect(thread._tag === "Thread" && thread.workspace).toStrictEqual(
            checkout
          );
          expect(thread._tag === "Thread" && thread.permissions.mode).toBe(
            "auto"
          );
        }),
        Story.given(t2, launchRequestedBy(requestLaunch(T2))),
        Story.when(new MarkLaunched({ threadId: T2, workspace: prepared })),
        committed(t2, new ThreadLaunched({ workspace: prepared }))
      ).pipe(withFrozenClock);
    }
  );

  it.effect("renames a thread, and refuses a thread it never launched", () =>
    story(
      asDevice,
      Story.given(t1, ...t1Launched),
      Story.when(new RenameThread({ threadId: T1, title: "Plan" })),
      committed(t1, new ThreadRenamed({ title: "Plan" })),
      Story.when(new RenameThread({ threadId: T1, title: "Plan" })),
      committed(t1),
      Story.when(new RenameThread({ threadId: T2, title: "Plan" })),
      Story.rejected(new ThreadNotFound({ threadId: T2 })),
      Story.when(
        new SetPermissions({
          threadId: T2,
          permissions: { mode: "auto", allow: [] },
        })
      ),
      Story.rejected(new ThreadNotFound({ threadId: T2 })),
      Story.when(new SetBudget({ threadId: T2, budget: NO_LIMIT_BUDGET })),
      Story.rejected(new ThreadNotFound({ threadId: T2 })),
      Story.when(new RequestStop({ threadId: T2, subagents: "keep" })),
      Story.rejected(new ThreadNotFound({ threadId: T2 })),
      Story.when(new ArchiveThread({ threadId: T2 })),
      Story.rejected(new ThreadNotFound({ threadId: T2 })),
      Story.when(new UnarchiveThread({ threadId: T2 })),
      Story.rejected(new ThreadNotFound({ threadId: T2 })),
      Story.when(
        new RecordRunState({
          threadId: T2,
          runId: R1,
          report: { _tag: "Started", at: STORY_START },
        })
      ),
      Story.rejected(new ThreadNotFound({ threadId: T2 }))
    ).pipe(withFrozenClock)
  );

  it.effect(
    "changes a thread's model to another model and remembers it as the last used model",
    () =>
      story(
        asDevice,
        Story.given(t1, ...t1Launched),
        Story.when(new SetModel({ threadId: T1, model: SONNET })),
        committed(t1),
        Story.when(new SetModel({ threadId: T1, model: HAIKU })),
        committed(t1, new ModelChanged({ model: Option.some(HAIKU) })),
        committed(settings, new LastUsedModelRecorded({ model: HAIKU })),
        Story.state(t1, (thread) => {
          expect(thread._tag === "Thread" && thread.model).toStrictEqual(
            Option.some(HAIKU)
          );
        }),
        Story.when(new SetModel({ threadId: T2, model: SONNET })),
        Story.rejected(new ThreadNotFound({ threadId: T2 }))
      ).pipe(withFrozenClock)
  );

  it.effect(
    "refuses a top-level launch that names no model, and lets a child inherit its parent's",
    () =>
      story(
        asSystemActor,
        Story.when(requestLaunch(T1, P1, launchSpec({ model: Option.none() }))),
        Story.rejected(new ModelRequired({ threadId: T1 })),
        committed(t1),
        Story.when(
          requestLaunch(
            T2,
            P1,
            launchSpec({ model: Option.none() }),
            Option.some({
              parentThreadId: T1,
              rootThreadId: T1,
              relation: "workflow_node",
            })
          )
        ),
        committed(
          t2,
          launchRequestedBy(
            requestLaunch(
              T2,
              P1,
              launchSpec({ model: Option.none() }),
              Option.some({
                parentThreadId: T1,
                rootThreadId: T1,
                relation: "workflow_node",
              })
            )
          ),
          new ThreadLaunched({ workspace: checkout })
        )
      ).pipe(withFrozenClock)
  );

  it.effect(
    "sets permissions inside the mode ceiling and the scratch rule",
    () => {
      const capped = requestLaunch(
        T1,
        P1,
        launchSpec({
          modeCeiling: "auto",
          permissions: { mode: "auto", allow: [] },
        })
      );
      const scratchRoot = requestLaunch(
        T2,
        SCRATCH,
        launchSpec({ workspace: scratchDir })
      );

      return story(
        asDevice,
        Story.given(t1, ...launchedHistory(capped)),
        Story.given(t2, ...launchedHistory(scratchRoot)),
        Story.when(
          new SetPermissions({
            threadId: T1,
            permissions: { mode: "approval-required", allow: ["bash"] },
          })
        ),
        committed(
          t1,
          new PermissionsChanged({
            permissions: { mode: "approval-required", allow: ["bash"] },
          })
        ),
        Story.when(
          new SetPermissions({
            threadId: T1,
            permissions: { mode: "full-access", allow: [] },
          })
        ),
        Story.rejected(
          new InvalidModeCeiling({
            reason: "above_ceiling",
            mode: "full-access",
            ceiling: "auto",
          })
        ),
        Story.when(
          new SetPermissions({
            threadId: T2,
            permissions: { mode: "auto", allow: [] },
          })
        ),
        Story.rejected(
          new InvalidModeCeiling({
            reason: "scratch_full_access",
            mode: "auto",
            ceiling: "full-access",
          })
        ),
        committed(t2),
        Story.state(t1, (thread) => {
          expect(thread._tag === "Thread" && thread.permissions).toStrictEqual({
            mode: "approval-required",
            allow: ["bash"],
          });
        })
      ).pipe(withFrozenClock);
    }
  );

  it.effect("sets a valid budget and refuses an invalid one", () => {
    const capped = {
      maxListMicros: Option.some(5000),
      maxTokens: Option.some(100_000),
      warnPercent: 90,
    };

    return story(
      asDevice,
      Story.given(t1, ...t1Launched),
      Story.when(new SetBudget({ threadId: T1, budget: capped })),
      committed(t1, new BudgetUpdated({ budget: capped })),
      Story.when(new SetBudget({ threadId: T1, budget: invalidBudget })),
      Story.rejected(new InvalidBudget({ budget: invalidBudget })),
      Story.state(t1, (thread) => {
        expect(thread._tag === "Thread" && thread.budget).toStrictEqual(capped);
      })
    ).pipe(withFrozenClock);
  });

  it.effect(
    "accumulates spend across runs and ignores a repeated report",
    () => {
      const first = receiptOf(100, 50);
      const second = receiptOf(10, 5, "list_on_plan");

      return story(
        Story.given(t1, ...t1Launched),
        Story.when(
          new RecordRunState({
            threadId: T1,
            runId: R1,
            report: { _tag: "Started", at: STORY_START },
          })
        ),
        committed(t1, runStarted(R1)),
        Story.when(
          new RecordRunState({
            threadId: T1,
            runId: R1,
            report: { _tag: "Started", at: STORY_START },
          })
        ),
        committed(t1),
        Story.when(
          new RecordRunState({
            threadId: T1,
            runId: R1,
            report: {
              _tag: "Settled",
              at: STORY_START,
              outcome: "completed",
              errorClass: Option.none(),
              receipt: first,
              continuedBy: Option.none(),
            },
          })
        ),
        committed(t1, runSettled(R1, "completed", first)),
        Story.when(
          new RecordRunState({
            threadId: T1,
            runId: R1,
            report: {
              _tag: "Settled",
              at: STORY_START,
              outcome: "completed",
              errorClass: Option.none(),
              receipt: first,
              continuedBy: Option.none(),
            },
          })
        ),
        committed(t1),
        Story.when(
          new RecordRunState({
            threadId: T1,
            runId: R2,
            report: { _tag: "Started", at: STORY_START },
          })
        ),
        committed(t1, runStarted(R2)),
        Story.when(
          new RecordRunState({
            threadId: T1,
            runId: R2,
            report: {
              _tag: "Settled",
              at: STORY_START,
              outcome: "failed",
              errorClass: Option.some("provider_error"),
              receipt: second,
              continuedBy: Option.none(),
            },
          })
        ),
        committed(
          t1,
          runSettled(
            R2,
            "failed",
            second,
            { tokens: 100, listMicros: 50, unpricedTokens: 0 },
            Option.some("provider_error")
          )
        ),
        Story.state(t1, (thread) => {
          expect(thread._tag === "Thread" && thread.spent).toStrictEqual({
            tokens: 110,
            listMicros: 55,
            unpricedTokens: 0,
          });
          expect(thread._tag === "Thread" && thread.run.activity).toBe(
            "failed"
          );
          expect(
            thread._tag === "Thread" && thread.run.errorClass
          ).toStrictEqual(Option.some("provider_error"));
        })
      ).pipe(withFrozenClock);
    }
  );

  it.effect(
    "adds a late settlement's spend without ending the run that is working",
    () => {
      const late = receiptOf(7, 3);

      return story(
        Story.given(t1, ...t1Launched, runStarted(R2)),
        Story.when(
          new RecordRunState({
            threadId: T1,
            runId: R1,
            report: {
              _tag: "Settled",
              at: STORY_START,
              outcome: "completed",
              errorClass: Option.none(),
              receipt: late,
              continuedBy: Option.none(),
            },
          })
        ),
        committed(t1, runSettled(R1, "completed", late)),
        Story.state(t1, (thread) => {
          expect(thread._tag === "Thread" && thread.run.activity).toBe(
            "working"
          );
          expect(thread._tag === "Thread" && thread.run.runId).toStrictEqual(
            Option.some(R2)
          );
          expect(thread._tag === "Thread" && thread.spent).toStrictEqual({
            tokens: 7,
            listMicros: 3,
            unpricedTokens: 0,
          });
        })
      ).pipe(withFrozenClock);
    }
  );

  it.effect(
    "holds wakes on a stop of its subagents, and releases them on its next run",
    () =>
      story(
        asDevice,
        Story.given(t1, ...t1Launched),
        Story.when(new RequestStop({ threadId: T1, subagents: "keep" })),
        committed(t1, new StopRequested({ subagents: "keep" })),
        Story.state(t1, { wakeHeld: false }),
        Story.when(new RequestStop({ threadId: T1, subagents: "stop" })),
        committed(
          t1,
          new StopRequested({ subagents: "stop" }),
          new WakeHeld({})
        ),
        Story.state(t1, { wakeHeld: true }),
        Story.when(new RequestStop({ threadId: T1, subagents: "stop" })),
        committed(t1, new StopRequested({ subagents: "stop" })),
        Story.when(
          new RecordRunState({
            threadId: T1,
            runId: R1,
            report: { _tag: "Started", at: STORY_START },
          })
        ),
        committed(t1, runStarted(R1)),
        Story.state(t1, { wakeHeld: false })
      ).pipe(withFrozenClock)
  );

  it.effect(
    "archives with a stop and a wake hold, then refuses every change but run state and unarchive",
    () =>
      story(
        asDevice,
        Story.given(t1, ...t1Launched),
        Story.when(new ArchiveThread({ threadId: T1 })),
        committed(
          t1,
          new StopRequested({ subagents: "stop" }),
          new WakeHeld({}),
          new ThreadArchived({})
        ),
        Story.when(new ArchiveThread({ threadId: T1 })),
        committed(t1),
        Story.when(new RenameThread({ threadId: T1, title: "Late" })),
        Story.rejected(new ThreadArchivedError({ threadId: T1 })),
        Story.when(
          new SetPermissions({
            threadId: T1,
            permissions: { mode: "auto", allow: [] },
          })
        ),
        Story.rejected(new ThreadArchivedError({ threadId: T1 })),
        Story.when(new SetBudget({ threadId: T1, budget: NO_LIMIT_BUDGET })),
        Story.rejected(new ThreadArchivedError({ threadId: T1 })),
        Story.when(new RequestStop({ threadId: T1, subagents: "keep" })),
        Story.rejected(new ThreadArchivedError({ threadId: T1 })),
        Story.when(new MarkLaunched({ threadId: T1, workspace: checkout })),
        Story.rejected(new ThreadArchivedError({ threadId: T1 })),
        Story.when(
          new RecordRunState({
            threadId: T1,
            runId: R1,
            report: { _tag: "Started", at: STORY_START },
          })
        ),
        committed(t1, runStarted(R1)),
        Story.when(new UnarchiveThread({ threadId: T1 })),
        committed(t1, new ThreadUnarchived({})),
        Story.when(new UnarchiveThread({ threadId: T1 })),
        committed(t1),
        Story.when(new RenameThread({ threadId: T1, title: "Back" })),
        committed(t1, new ThreadRenamed({ title: "Back" }))
      ).pipe(withFrozenClock)
  );

  it.effect(
    "archives a thread whose wakes are already held without a second hold",
    () =>
      story(
        asDevice,
        Story.given(t1, ...t1Launched, new WakeHeld({})),
        Story.when(new ArchiveThread({ threadId: T1 })),
        committed(
          t1,
          new StopRequested({ subagents: "stop" }),
          new ThreadArchived({})
        )
      ).pipe(withFrozenClock)
  );
});

const capacity = Capacity.ref(BRAIN_KEY);

const reserve = (threadId: ThreadId) => new ReserveSlot({ threadId });

describe(Capacity, () => {
  it.effect("starts with eight slots and reserves up to the limit", () =>
    story(
      Story.state(capacity, { maxSlots: DEFAULT_MAX_SLOTS, slots: [] }),
      Story.when(reserve(T1)),
      committed(capacity, new SlotReserved({ threadId: T1 })),
      Story.when(reserve(T1)),
      Story.rejected(new SlotAlreadyReserved({ threadId: T1 })),
      Story.when(new ReleaseSlot({ threadId: T1 })),
      committed(capacity, new SlotReleased({ threadId: T1 })),
      Story.when(new ReleaseSlot({ threadId: T1 })),
      Story.rejected(new SlotNotReserved({ threadId: T1 })),
      Story.state(capacity, { maxSlots: DEFAULT_MAX_SLOTS, slots: [] })
    ).pipe(withFrozenClock)
  );

  it.effect("refuses a slot past the limit until one is released", () =>
    story(
      asDevice,
      Story.when(new ConfigureCapacity({ maxSlots: 2 })),
      committed(capacity, new CapacityConfigured({ maxSlots: 2 })),
      Story.when(new ConfigureCapacity({ maxSlots: 2 })),
      committed(capacity),
      Story.when(reserve(T1)),
      committed(capacity, new SlotReserved({ threadId: T1 })),
      Story.when(reserve(T2)),
      committed(capacity, new SlotReserved({ threadId: T2 })),
      Story.when(reserve(T3)),
      Story.rejected(new CapacityFull({ maxSlots: 2, active: 2 })),
      Story.when(new ReleaseSlot({ threadId: T1 })),
      committed(capacity, new SlotReleased({ threadId: T1 })),
      Story.when(reserve(T3)),
      committed(capacity, new SlotReserved({ threadId: T3 })),
      Story.state(capacity, { maxSlots: 2, slots: [T2, T3] })
    ).pipe(withFrozenClock)
  );

  it.effect("refuses a limit below one or below the slots in use", () =>
    story(
      asDevice,
      Story.given(
        capacity,
        new SlotReserved({ threadId: T1 }),
        new SlotReserved({ threadId: T2 }),
        new SlotReserved({ threadId: T3 })
      ),
      Story.when(new ConfigureCapacity({ maxSlots: 0 })),
      Story.rejected(new InvalidCapacity({ maxSlots: 0, active: 3 })),
      Story.when(new ConfigureCapacity({ maxSlots: -4 })),
      Story.rejected(new InvalidCapacity({ maxSlots: -4, active: 3 })),
      Story.when(new ConfigureCapacity({ maxSlots: 2 })),
      Story.rejected(new InvalidCapacity({ maxSlots: 2, active: 3 })),
      Story.when(new ConfigureCapacity({ maxSlots: 3 })),
      committed(capacity, new CapacityConfigured({ maxSlots: 3 })),
      Story.state(capacity, { maxSlots: 3, slots: [T1, T2, T3] })
    ).pipe(withFrozenClock)
  );
});

const device = Device.ref(DEVICE);

const pairDevice = new PairDevice({
  deviceId: DEVICE,
  label: "Phone",
  platform: "iphone",
  allowedOrigin: Option.some("https://cairn.example"),
});

const devicePaired = new DevicePaired({
  label: "Phone",
  platform: "iphone",
  allowedOrigin: Option.some("https://cairn.example"),
});

const pushOf = (endpointHost: string) => Option.some({ endpointHost });

describe(Device, () => {
  it.effect("pairs a device once", () =>
    story(
      Story.when(pairDevice),
      committed(device, devicePaired),
      Story.state(device, (state) => {
        expect(state._tag).toBe("Paired");
        expect(state._tag === "Paired" && state.pairedAt).toStrictEqual(
          STORY_START
        );
        expect(state._tag === "Paired" && state.lastSeenAt).toStrictEqual(
          Option.none()
        );
      }),
      Story.when(pairDevice),
      Story.rejected(new DeviceExists({ deviceId: DEVICE }))
    ).pipe(withFrozenClock)
  );

  it.effect("renames and sets push only when they change", () =>
    story(
      asDevice,
      Story.given(device, devicePaired),
      Story.when(new RenameDevice({ deviceId: DEVICE, label: "Pocket" })),
      committed(device, new DeviceRenamed({ label: "Pocket" })),
      Story.when(new RenameDevice({ deviceId: DEVICE, label: "Pocket" })),
      committed(device),
      Story.when(
        new UpdatePush({ deviceId: DEVICE, push: pushOf("push-1.example") })
      ),
      committed(device, new PushUpdated({ push: pushOf("push-1.example") })),
      Story.when(
        new UpdatePush({ deviceId: DEVICE, push: pushOf("push-1.example") })
      ),
      committed(device),
      Story.when(
        new UpdatePush({ deviceId: DEVICE, push: pushOf("push-2.example") })
      ),
      committed(device, new PushUpdated({ push: pushOf("push-2.example") })),
      Story.when(new UpdatePush({ deviceId: DEVICE, push: Option.none() })),
      committed(device, new PushUpdated({ push: Option.none() })),
      Story.when(new UpdatePush({ deviceId: DEVICE, push: Option.none() })),
      committed(device),
      Story.state(device, { label: "Pocket" })
    ).pipe(withFrozenClock)
  );

  it.effect("records a sighting at most once a minute", () =>
    story(
      Story.given(device, devicePaired),
      Story.when(new TouchDevice({ deviceId: DEVICE })),
      committed(device, new DeviceTouched({ at: STORY_START })),
      Story.advance("59 seconds"),
      Story.when(new TouchDevice({ deviceId: DEVICE })),
      committed(device),
      Story.advance("1 second"),
      Story.when(new TouchDevice({ deviceId: DEVICE })),
      committed(
        device,
        new DeviceTouched({
          at: DateTime.makeUnsafe(
            DateTime.toEpochMillis(STORY_START) + TOUCH_INTERVAL_MILLIS
          ),
        })
      )
    ).pipe(withFrozenClock)
  );

  it.effect("revokes a device for good", () =>
    story(
      asDevice,
      Story.given(device, devicePaired),
      Story.when(new RevokeDevice({ deviceId: DEVICE })),
      committed(device, new DeviceRevoked({})),
      Story.state(device, { _tag: "Revoked", label: "Phone" }),
      Story.when(new RevokeDevice({ deviceId: DEVICE })),
      Story.rejected(new DeviceAlreadyRevoked({ deviceId: DEVICE })),
      Story.when(new RenameDevice({ deviceId: DEVICE, label: "Again" })),
      Story.rejected(new DeviceAlreadyRevoked({ deviceId: DEVICE })),
      Story.when(new UpdatePush({ deviceId: DEVICE, push: Option.none() })),
      Story.rejected(new DeviceAlreadyRevoked({ deviceId: DEVICE })),
      Story.when(new TouchDevice({ deviceId: DEVICE })),
      Story.rejected(new DeviceAlreadyRevoked({ deviceId: DEVICE })),
      Story.when(pairDevice),
      Story.rejected(new DeviceAlreadyRevoked({ deviceId: DEVICE }))
    ).pipe(withFrozenClock)
  );

  it.effect("refuses every command on a device it never paired", () =>
    story(
      asDevice,
      Story.when(new RenameDevice({ deviceId: DEVICE2, label: "Ghost" })),
      Story.rejected(new DeviceNotFound({ deviceId: DEVICE2 })),
      Story.when(new UpdatePush({ deviceId: DEVICE2, push: Option.none() })),
      Story.rejected(new DeviceNotFound({ deviceId: DEVICE2 })),
      Story.when(new TouchDevice({ deviceId: DEVICE2 })),
      Story.rejected(new DeviceNotFound({ deviceId: DEVICE2 })),
      Story.when(new RevokeDevice({ deviceId: DEVICE2 })),
      Story.rejected(new DeviceNotFound({ deviceId: DEVICE2 }))
    ).pipe(withFrozenClock)
  );
});

const peer = PeerBrain.ref(PEER);

const peerCapabilities = {
  protocolVersion: 1,
  delegation: true,
  handoff: false,
};

const linkPeer = (handshake: PeerHealth, brainId: BrainId = PEER) =>
  new LinkPeerBrain({
    brainId,
    selfBrainId: SELF,
    name: "Desk",
    baseUrl: "https://desk.example",
    capabilities: peerCapabilities,
    handshake,
  });

const peerLinked = new PeerBrainLinked({
  name: "Desk",
  baseUrl: "https://desk.example",
  capabilities: peerCapabilities,
});

describe(PeerBrain, () => {
  it.effect("links a peer only on an ok handshake", () =>
    story(
      asDevice,
      Story.when(linkPeer("unreachable")),
      Story.rejected(
        new PeerUnreachable({ brainId: PEER, health: "unreachable" })
      ),
      Story.when(linkPeer("unauthorized")),
      Story.rejected(
        new PeerUnreachable({ brainId: PEER, health: "unauthorized" })
      ),
      Story.when(linkPeer("unknown")),
      Story.rejected(new PeerUnreachable({ brainId: PEER, health: "unknown" })),
      committed(peer),
      Story.when(linkPeer("ok")),
      committed(peer, peerLinked),
      Story.state(peer, { _tag: "Linked", health: "ok" }),
      Story.when(linkPeer("ok")),
      Story.rejected(new PeerExists({ brainId: PEER }))
    ).pipe(withFrozenClock)
  );

  it.effect("never links this brain to itself", () =>
    story(
      asDevice,
      Story.when(linkPeer("ok", SELF)),
      Story.rejected(new CannotLinkSelf({ brainId: SELF })),
      committed(PeerBrain.ref(SELF))
    ).pipe(withFrozenClock)
  );

  it.effect("records status, keeping capabilities a probe did not read", () => {
    const upgraded = { protocolVersion: 2, delegation: true, handoff: true };

    return story(
      Story.given(peer, peerLinked),
      Story.when(
        new RecordPeerStatus({
          brainId: PEER,
          health: "unreachable",
          capabilities: Option.none(),
        })
      ),
      committed(
        peer,
        new PeerStatusRecorded({
          health: "unreachable",
          capabilities: peerCapabilities,
        })
      ),
      Story.when(
        new RecordPeerStatus({
          brainId: PEER,
          health: "ok",
          capabilities: Option.some(upgraded),
        })
      ),
      committed(
        peer,
        new PeerStatusRecorded({ health: "ok", capabilities: upgraded })
      ),
      Story.state(peer, { health: "ok", capabilities: upgraded })
    ).pipe(withFrozenClock);
  });

  it.effect("unlinks once and then refuses status and a second unlink", () =>
    story(
      asDevice,
      Story.when(new UnlinkPeerBrain({ brainId: PEER })),
      Story.rejected(new PeerNotFound({ brainId: PEER })),
      Story.when(
        new RecordPeerStatus({
          brainId: PEER,
          health: "ok",
          capabilities: Option.none(),
        })
      ),
      Story.rejected(new PeerNotFound({ brainId: PEER })),
      Story.given(peer, peerLinked),
      Story.when(new UnlinkPeerBrain({ brainId: PEER })),
      committed(peer, new PeerBrainUnlinked({})),
      Story.state(peer, { _tag: "Unlinked", name: "Desk" }),
      Story.when(new UnlinkPeerBrain({ brainId: PEER })),
      Story.rejected(new PeerAlreadyUnlinked({ brainId: PEER })),
      Story.when(
        new RecordPeerStatus({
          brainId: PEER,
          health: "ok",
          capabilities: Option.none(),
        })
      ),
      Story.rejected(new PeerAlreadyUnlinked({ brainId: PEER })),
      Story.when(linkPeer("ok")),
      committed(peer, peerLinked)
    ).pipe(withFrozenClock)
  );
});

const SONNET_HIGH = ModelSpec.make(`${SONNET}:high`);

const manyModels = Array.from({ length: MAX_FAVORITE_MODELS }, (_, index) =>
  ModelSpec.make(`openrouter/model-${index}`)
);

const StoredSettingsJson = Schema.toCodecJson(SettingsState);

const decodeStoredSettings = Schema.decodeUnknownSync(StoredSettingsJson);

const encodeStoredSettings = Schema.encodeSync(StoredSettingsJson);

const coreSettings = (overrides: Partial<CoreSettings> = {}): CoreSettings => ({
  brainId: Option.none(),
  name: Option.none(),
  titleModel: Option.none(),
  judgeModel: Option.none(),
  defaultBudget: NO_LIMIT_BUDGET,
  bridgeEnabled: false,
  bridgeSlotCap: DEFAULT_BRIDGE_SLOT_CAP,
  ...overrides,
});

const updateSettings = (
  patch: Partial<ConstructorParameters<typeof UpdateSettings>[0]>
) =>
  new UpdateSettings({
    brainId: Option.none(),
    name: Option.none(),
    titleModel: Option.none(),
    judgeModel: Option.none(),
    defaultBudget: Option.none(),
    bridgeEnabled: Option.none(),
    bridgeSlotCap: Option.none(),
    ...patch,
  });

describe(Settings, () => {
  it.effect(
    "patches only the fields it names and clears the clearable ones",
    () =>
      story(
        asDevice,
        Story.when(
          new UpdateSettings({
            brainId: Option.some(SELF),
            name: Option.some(Option.some("Home server")),
            titleModel: Option.some(Option.some(HAIKU)),
            judgeModel: Option.some(Option.some(OPUS)),
            defaultBudget: Option.none(),
            bridgeEnabled: Option.some(true),
            bridgeSlotCap: Option.some(MAX_BRIDGE_SLOT_CAP),
          })
        ),
        committed(
          settings,
          new SettingsUpdated({
            settings: coreSettings({
              brainId: Option.some(SELF),
              name: Option.some("Home server"),
              titleModel: Option.some(HAIKU),
              judgeModel: Option.some(OPUS),
              bridgeEnabled: true,
              bridgeSlotCap: MAX_BRIDGE_SLOT_CAP,
            }),
          })
        ),
        Story.when(
          new UpdateSettings({
            brainId: Option.none(),
            name: Option.none(),
            titleModel: Option.some(Option.none()),
            judgeModel: Option.some(Option.none()),
            defaultBudget: Option.some(budgetOf(Option.some(500))),
            bridgeEnabled: Option.none(),
            bridgeSlotCap: Option.some(1),
          })
        ),
        committed(
          settings,
          new SettingsUpdated({
            settings: coreSettings({
              brainId: Option.some(SELF),
              name: Option.some("Home server"),
              defaultBudget: budgetOf(Option.some(500)),
              bridgeEnabled: true,
              bridgeSlotCap: 1,
            }),
          })
        ),
        Story.state(settings, (state) => {
          expect(state.titleModel).toStrictEqual(Option.none());
          expect(state.judgeModel).toStrictEqual(Option.none());
          expect(state.lastUsedModel).toStrictEqual(Option.none());
          expect(state.bridgeSlotCap).toBe(1);
        })
      ).pipe(withFrozenClock)
  );

  it.effect("keeps the brain id it was first given", () =>
    story(
      asDevice,
      Story.given(
        settings,
        new SettingsUpdated({
          settings: coreSettings({ brainId: Option.some(SELF) }),
        })
      ),
      Story.when(updateSettings({ brainId: Option.some(PEER) })),
      Story.rejected(new InvalidSettings({ field: "brainId" })),
      Story.when(updateSettings({ brainId: Option.some(SELF) })),
      committed(
        settings,
        new SettingsUpdated({
          settings: coreSettings({ brainId: Option.some(SELF) }),
        })
      )
    ).pipe(withFrozenClock)
  );

  it.effect("refuses an invalid value and names its field", () =>
    story(
      asDevice,
      Story.when(updateSettings({ name: Option.some(Option.some("  ")) })),
      Story.rejected(new InvalidSettings({ field: "name" })),
      Story.when(
        updateSettings({ titleModel: Option.some(Option.some("no-slash")) })
      ),
      Story.rejected(new InvalidSettings({ field: "titleModel" })),
      Story.when(updateSettings({ judgeModel: Option.some(Option.some("")) })),
      Story.rejected(new InvalidSettings({ field: "judgeModel" })),
      Story.when(
        updateSettings({
          defaultBudget: Option.some({ ...NO_LIMIT_BUDGET, warnPercent: 101 }),
        })
      ),
      Story.rejected(new InvalidSettings({ field: "defaultBudget" })),
      Story.when(updateSettings({ bridgeSlotCap: Option.some(0) })),
      Story.rejected(new InvalidSettings({ field: "bridgeSlotCap" })),
      Story.when(
        updateSettings({ bridgeSlotCap: Option.some(MAX_BRIDGE_SLOT_CAP + 1) })
      ),
      Story.rejected(new InvalidSettings({ field: "bridgeSlotCap" })),
      committed(settings),
      Story.state(settings, { bridgeSlotCap: DEFAULT_BRIDGE_SLOT_CAP })
    ).pipe(withFrozenClock)
  );

  it.effect(
    "records the last used model once per change, thinking level and all",
    () =>
      story(
        Story.when(new RecordLastUsedModel({ model: SONNET })),
        committed(settings, new LastUsedModelRecorded({ model: SONNET })),
        Story.when(new RecordLastUsedModel({ model: SONNET })),
        committed(settings),
        Story.when(new RecordLastUsedModel({ model: SONNET_HIGH })),
        committed(settings, new LastUsedModelRecorded({ model: SONNET_HIGH })),
        Story.state(settings, (state) => {
          expect(state.lastUsedModel).toStrictEqual(Option.some(SONNET_HIGH));
        })
      ).pipe(withFrozenClock)
  );

  it.effect(
    "takes the default model an update kept as the last used model, until a newer model is recorded",
    () =>
      story(
        asDevice,
        Story.given(
          settings,
          new SettingsUpdated({
            settings: {
              ...coreSettings({ titleModel: Option.some(HAIKU) }),
              defaultModel: Option.some(SONNET_HIGH),
            },
          })
        ),
        Story.state(settings, (state) => {
          expect([state.lastUsedModel, state.titleModel]).toStrictEqual([
            Option.some(SONNET_HIGH),
            Option.some(HAIKU),
          ]);
          expect(Object.keys(state)).not.toContain("defaultModel");
        }),
        Story.when(updateSettings({ name: Option.some(Option.some("Desk")) })),
        committed(
          settings,
          new SettingsUpdated({
            settings: coreSettings({
              name: Option.some("Desk"),
              titleModel: Option.some(HAIKU),
            }),
          })
        ),
        Story.state(settings, (state) => {
          expect(state.lastUsedModel).toStrictEqual(Option.some(SONNET_HIGH));
        }),
        Story.when(new RecordLastUsedModel({ model: OPUS })),
        committed(settings, new LastUsedModelRecorded({ model: OPUS })),
        Story.state(settings, (state) => {
          expect(state.lastUsedModel).toStrictEqual(Option.some(OPUS));
        })
      ).pipe(withFrozenClock)
  );

  it.effect("stars and unstars a model to the state asked for, once each", () =>
    story(
      asDevice,
      Story.when(new SetFavoriteModel({ model: SONNET, favorite: true })),
      committed(settings, new FavoriteModelAdded({ model: SONNET })),
      Story.when(new SetFavoriteModel({ model: HAIKU, favorite: true })),
      committed(settings, new FavoriteModelAdded({ model: HAIKU })),
      Story.when(new SetFavoriteModel({ model: SONNET, favorite: true })),
      committed(settings),
      Story.state(settings, { favoriteModels: [SONNET, HAIKU] }),
      Story.when(new SetFavoriteModel({ model: SONNET, favorite: false })),
      committed(settings, new FavoriteModelRemoved({ model: SONNET })),
      Story.when(new SetFavoriteModel({ model: SONNET, favorite: false })),
      committed(settings),
      Story.state(settings, { favoriteModels: [HAIKU] })
    ).pipe(withFrozenClock)
  );

  it.effect(
    "refuses a favorite with a thinking level, a malformed one, one past the limit and a peer brain",
    () =>
      story(
        asDevice,
        Story.given(
          settings,
          ...manyModels.map((model) => new FavoriteModelAdded({ model }))
        ),
        Story.when(
          new SetFavoriteModel({ model: SONNET_HIGH, favorite: true })
        ),
        Story.rejected(new InvalidSettings({ field: "favoriteModels" })),
        Story.when(new SetFavoriteModel({ model: "no-slash", favorite: true })),
        Story.rejected(new InvalidSettings({ field: "favoriteModels" })),
        Story.when(new SetFavoriteModel({ model: SONNET, favorite: true })),
        Story.rejected(new InvalidSettings({ field: "favoriteModels" })),
        Story.when(
          new SetFavoriteModel({
            model: manyModels[0] ?? SONNET,
            favorite: false,
          })
        ),
        committed(
          settings,
          new FavoriteModelRemoved({ model: manyModels[0] ?? SONNET })
        ),
        Story.when(new SetFavoriteModel({ model: SONNET, favorite: true })),
        committed(settings, new FavoriteModelAdded({ model: SONNET })),
        asPeer,
        Story.when(new SetFavoriteModel({ model: HAIKU, favorite: true })),
        Story.rejected(new Forbidden({ reason: "peer_scope" }))
      ).pipe(withFrozenClock)
  );

  it("reads a settings row kept with a default model as one with that last used model and no favorites", () => {
    const keptBefore = {
      brainId: "brain-self",
      name: null,
      defaultModel: SONNET_HIGH,
      titleModel: HAIKU,
      judgeModel: null,
      defaultBudget: { maxListMicros: null, maxTokens: null, warnPercent: 80 },
      bridgeEnabled: true,
      bridgeSlotCap: 4,
      executor: null,
      allowedOrigins: [],
    };
    const stored = decodeStoredSettings(keptBefore);

    expect({
      lastUsedModel: stored.lastUsedModel,
      favoriteModels: stored.favoriteModels,
      titleModel: stored.titleModel,
      bridgeEnabled: stored.bridgeEnabled,
      encoded: encodeStoredSettings(stored),
      recorded: decodeStoredSettings({
        ...keptBefore,
        lastUsedModel: OPUS,
        favoriteModels: [HAIKU],
      }).lastUsedModel,
    }).toStrictEqual({
      lastUsedModel: Option.some(SONNET_HIGH),
      favoriteModels: [],
      titleModel: Option.some(HAIKU),
      bridgeEnabled: true,
      encoded: {
        brainId: "brain-self",
        name: null,
        titleModel: HAIKU,
        judgeModel: null,
        defaultBudget: {
          maxListMicros: null,
          maxTokens: null,
          warnPercent: 80,
        },
        bridgeEnabled: true,
        bridgeSlotCap: 4,
        lastUsedModel: SONNET_HIGH,
        favoriteModels: [],
        executor: null,
        allowedOrigins: [],
        alwaysAllowedTools: [],
      },
      recorded: Option.some(OPUS),
    });
  });

  it.effect("links and unlinks Executor", () =>
    story(
      asDevice,
      Story.when(new UnlinkExecutor({})),
      committed(settings),
      Story.when(new LinkExecutor({ url: "ftp://exec", grant: "connected" })),
      Story.rejected(new InvalidSettings({ field: "executorUrl" })),
      Story.when(
        new LinkExecutor({
          url: "https://exec.example",
          grant: "needs-sign-in",
        })
      ),
      committed(
        settings,
        new ExecutorLinked({
          url: "https://exec.example",
          grant: "needs-sign-in",
        })
      ),
      Story.when(
        new LinkExecutor({
          url: "https://exec.example",
          grant: "needs-sign-in",
        })
      ),
      committed(settings),
      Story.when(
        new LinkExecutor({ url: "https://exec.example", grant: "connected" })
      ),
      committed(
        settings,
        new ExecutorLinked({ url: "https://exec.example", grant: "connected" })
      ),
      Story.state(settings, (state) => {
        expect(state.executor).toStrictEqual(
          Option.some({ url: "https://exec.example", grant: "connected" })
        );
      }),
      Story.when(new UnlinkExecutor({})),
      committed(settings, new ExecutorUnlinked({})),
      Story.state(settings, (state) => {
        expect(state.executor).toStrictEqual(Option.none());
      })
    ).pipe(withFrozenClock)
  );

  it.effect("sets allowed origins without repeats and refuses a bad one", () =>
    story(
      asDevice,
      Story.when(
        new SetAllowedOrigins({
          origins: [
            "https://a.example",
            "http://b.local:3774",
            "https://a.example",
          ],
        })
      ),
      committed(
        settings,
        new AllowedOriginsUpdated({
          origins: ["https://a.example", "http://b.local:3774"],
        })
      ),
      Story.when(
        new SetAllowedOrigins({ origins: ["https://a.example/path"] })
      ),
      Story.rejected(new InvalidSettings({ field: "allowedOrigins" })),
      Story.when(new SetAllowedOrigins({ origins: ["a.example"] })),
      Story.rejected(new InvalidSettings({ field: "allowedOrigins" })),
      Story.when(new SetAllowedOrigins({ origins: [] })),
      committed(settings, new AllowedOriginsUpdated({ origins: [] })),
      Story.state(settings, { allowedOrigins: [] })
    ).pipe(withFrozenClock)
  );
});

const account = ProviderAccount.ref(ACCOUNT);

const connect = new ConnectProvider({
  accountId: ACCOUNT,
  provider: "anthropic",
  label: "Work",
  authKind: "api",
  source: "vault",
  keyPrefix: Option.some("sk-ant-a"),
  baseUrl: Option.none(),
});

const providerConnected = new ProviderConnected({
  provider: "anthropic",
  label: "Work",
  authKind: "api",
  source: "vault",
  keyPrefix: Option.some("sk-ant-a"),
  baseUrl: Option.none(),
});

const planWindow = {
  id: "five-hour",
  label: "5 hour window",
  used: Option.some(0.4),
  resetsAt: Option.some(STORY_START),
  exhausted: false,
};

describe(ProviderAccount, () => {
  it.effect("connects once and keeps only a short key prefix", () =>
    story(
      asDevice,
      Story.when(connect),
      committed(account, providerConnected),
      Story.state(account, {
        _tag: "Connected",
        health: "unknown",
        usageReading: "unsupported",
        enabledModels: [],
      }),
      Story.when(connect),
      Story.rejected(new ProviderExists({ accountId: ACCOUNT }))
    ).pipe(withFrozenClock)
  );

  it("admits a key prefix of at most eight characters without whitespace", () => {
    expect(
      [
        "sk-ant-a",
        "sk",
        "sk-ant-ap",
        "sk-ant-api03",
        "",
        "sk ant",
        "sk\tant",
      ].map(Schema.is(KeyPrefix))
    ).toStrictEqual([true, true, false, false, false, false, false]);
  });

  it("admits an http url only without credentials, a query or a fragment", () => {
    expect(
      [
        "https://api.example.com/v1",
        "http://127.0.0.1:4400",
        "https://example.com/a@b",
        "https://user:pass@example.com",
        "https://user@example.com/v1",
        "https://example.com/v1?api_key=secret",
        "https://example.com/v1#token",
        "ftp://example.com",
        "https://exa mple.com",
      ].map(isHttpUrl)
    ).toStrictEqual([
      true,
      true,
      true,
      false,
      false,
      false,
      false,
      false,
      false,
    ]);
  });

  it.effect("records a probe without repeating a model", () =>
    story(
      Story.given(account, providerConnected),
      Story.when(
        new RecordProbe({
          accountId: ACCOUNT,
          health: "ok",
          availableModels: [SONNET, HAIKU, SONNET],
        })
      ),
      committed(
        account,
        new ProviderProbed({ health: "ok", availableModels: [SONNET, HAIKU] })
      ),
      Story.state(account, (state) => {
        expect(state._tag === "Connected" && state.probedAt).toStrictEqual(
          Option.some(STORY_START)
        );
      })
    ).pipe(withFrozenClock)
  );

  it.effect("enables model specs and refuses role aliases", () =>
    story(
      asDevice,
      Story.given(account, providerConnected),
      Story.when(
        new SetEnabledModels({
          accountId: ACCOUNT,
          models: [SONNET, "anthropic/claude-opus:high", SONNET],
        })
      ),
      committed(
        account,
        new ModelsUpdated({
          enabledModels: [SONNET, ModelSpec.make("anthropic/claude-opus:high")],
        })
      ),
      Story.when(
        new SetEnabledModels({
          accountId: ACCOUNT,
          models: [SONNET, "@coder", "plain"],
        })
      ),
      Story.rejected(new InvalidModelSpec({ specs: ["@coder", "plain"] })),
      Story.when(new SetEnabledModels({ accountId: ACCOUNT, models: [] })),
      committed(account, new ModelsUpdated({ enabledModels: [] }))
    ).pipe(withFrozenClock)
  );

  it.effect("records plan windows", () =>
    story(
      Story.given(account, providerConnected),
      Story.when(
        new RecordPlanWindow({
          accountId: ACCOUNT,
          usageReading: "read",
          planWindows: [planWindow],
        })
      ),
      committed(
        account,
        new PlanWindowUpdated({
          usageReading: "read",
          planWindows: [planWindow],
        })
      ),
      Story.state(account, { usageReading: "read" })
    ).pipe(withFrozenClock)
  );

  it.effect("disconnects, then refuses every change as disabled", () =>
    story(
      asDevice,
      Story.when(new DisconnectProvider({ accountId: ACCOUNT })),
      Story.rejected(new ProviderNotFound({ accountId: ACCOUNT })),
      Story.when(
        new RecordProbe({
          accountId: ACCOUNT,
          health: "ok",
          availableModels: [],
        })
      ),
      Story.rejected(new ProviderNotFound({ accountId: ACCOUNT })),
      Story.given(account, providerConnected),
      Story.when(new DisconnectProvider({ accountId: ACCOUNT })),
      committed(account, new ProviderDisconnected({})),
      Story.state(account, { _tag: "Disconnected", label: "Work" }),
      Story.when(new DisconnectProvider({ accountId: ACCOUNT })),
      committed(account),
      Story.when(
        new RecordProbe({
          accountId: ACCOUNT,
          health: "ok",
          availableModels: [],
        })
      ),
      Story.rejected(new ProviderDisabled({ accountId: ACCOUNT })),
      Story.when(
        new SetEnabledModels({ accountId: ACCOUNT, models: [SONNET] })
      ),
      Story.rejected(new ProviderDisabled({ accountId: ACCOUNT })),
      Story.when(
        new RecordPlanWindow({
          accountId: ACCOUNT,
          usageReading: "read",
          planWindows: [],
        })
      ),
      Story.rejected(new ProviderDisabled({ accountId: ACCOUNT })),
      Story.when(connect),
      committed(account, providerConnected)
    ).pipe(withFrozenClock)
  );
});

const approval = Approval.ref(A1);

const userDecider: Decider = { _tag: "User", deviceId: Option.some(DEVICE) };

const answer = (
  answerValue: ApprovalAnswer,
  decider: Option.Option<Decider> = Option.none()
) => new AnswerApproval({ approvalId: A1, answer: answerValue, decider });

const answeredBy = (
  answerValue: ApprovalAnswer,
  decider: Decider = userDecider,
  threadId: ThreadId = T1
) =>
  new ApprovalAnswered({
    threadId,
    kind: answerValue._tag,
    answer: answerValue,
    decider,
  });

const rightWith = (reason: Option.Option<string>): ApprovalAnswer => ({
  _tag: "question",
  decision: "answer",
  text: "right",
  reason,
  answers: Option.none(),
});

const invalid = (reason: InvalidDecisionReason) =>
  new InvalidDecision({ approvalId: A1, reason });

const noNote = Option.none();

describe(Approval, () => {
  it.effect(
    "lets a peer brain answer only its own threads' requests, as itself",
    () => {
      const once: ApprovalAnswer = {
        _tag: "tool_gate",
        decision: "accept_once",
        note: noNote,
        refusedReadOnly: false,
      };

      return Effect.all([
        story(
          asPeer,
          Story.given(
            approval,
            approvalRequestedBy(requestApproval(A1, T1, toolGate()))
          ),
          Story.when(answer(once)),
          Story.rejected(new Forbidden({ reason: "peer_scope" })),
          committed(approval)
        ),
        story(
          asPeer,
          Story.given(
            approval,
            approvalRequestedBy(
              requestApproval(
                A1,
                T1,
                toolGate(),
                userRoute(T1),
                Option.some(PEER)
              )
            )
          ),
          Story.when(answer(once, Option.some(userDecider))),
          Story.rejected(new Forbidden({ reason: "system_only" })),
          Story.when(answer(once)),
          committed(approval, answeredBy(once, { _tag: "Peer", brainId: PEER }))
        ),
      ]).pipe(withFrozenClock);
    }
  );

  it.effect(
    "requests each kind a plain answer can settle, and settles it once",
    () => {
      const cases: ReadonlyArray<readonly [ApprovalPayload, ApprovalAnswer]> = [
        [
          toolGate(),
          {
            _tag: "tool_gate",
            decision: "accept_once",
            note: noNote,
            refusedReadOnly: false,
          },
        ],
        [
          brief(),
          {
            _tag: "subagent_brief",
            decision: "send_back",
            note: Option.some("narrower"),
            budget: Option.none(),
          },
        ],
        [
          question(),
          {
            _tag: "question",
            decision: "answer",
            text: "left",
            reason: Option.none(),
            answers: Option.none(),
          },
        ],
        [
          budgetRaise(NO_LIMIT_BUDGET, budgetOf(Option.some(10))),
          { _tag: "budget_raise", decision: "decline", note: noNote },
        ],
        [
          goalCriteria(),
          { _tag: "goal_criteria", decision: "decline", note: noNote },
        ],
      ];

      return Effect.forEach(
        cases,
        ([payload, reply]) => {
          const request = requestApproval(A1, T1, payload);

          return story(
            asDevice,
            Story.when(request),
            committed(approval, approvalRequestedBy(request)),
            Story.state(approval, {
              _tag: "Requested",
              kind: payload._tag,
              status: "pending",
              route: "user",
            }),
            Story.when(request),
            Story.rejected(new ApprovalExists({ approvalId: A1 })),
            Story.when(answer(reply)),
            committed(approval, answeredBy(reply)),
            Story.state(approval, (state) => {
              expect(state._tag === "Requested" && state.status).toBe(
                "answered"
              );
              expect(state._tag === "Requested" && state.answer).toStrictEqual(
                Option.some(reply)
              );
              expect(state._tag === "Requested" && state.decider).toStrictEqual(
                Option.some(userDecider)
              );
              expect(
                state._tag === "Requested" && state.settledAt
              ).toStrictEqual(Option.some(STORY_START));
            }),
            Story.when(answer(reply)),
            Story.rejected(
              new AlreadySettled({ approvalId: A1, status: "answered" })
            )
          ).pipe(withFrozenClock);
        },
        { discard: true }
      );
    }
  );

  it.effect("requests a workflow launch, which no plain answer settles", () => {
    const request = requestApproval(A1, T1, workflowLaunch());

    return story(
      asDevice,
      Story.when(request),
      committed(approval, approvalRequestedBy(request)),
      Story.state(approval, { kind: "workflow_launch", status: "pending" }),
      Story.when(
        answer({
          _tag: "workflow_launch",
          decision: "go",
          note: noNote,
          budget: Option.none(),
        })
      ),
      Story.rejected(invalid("needs_decision")),
      Story.when(
        answer({
          _tag: "workflow_launch",
          decision: "send_back",
          note: Option.some("smaller"),
          budget: Option.none(),
        })
      ),
      Story.rejected(invalid("needs_decision")),
      committed(approval)
    ).pipe(withFrozenClock);
  });

  it.effect("leaves every accepting answer to its decision", () => {
    const decisive: ReadonlyArray<readonly [ApprovalPayload, ApprovalAnswer]> =
      [
        [
          toolGate(),
          {
            _tag: "tool_gate",
            decision: "accept_for_thread",
            note: noNote,
            refusedReadOnly: false,
          },
        ],
        [
          brief(),
          {
            _tag: "subagent_brief",
            decision: "go",
            note: noNote,
            budget: Option.none(),
          },
        ],
        [
          workflowLaunch(),
          {
            _tag: "workflow_launch",
            decision: "decline",
            note: noNote,
            budget: Option.none(),
          },
        ],
        [
          budgetRaise(NO_LIMIT_BUDGET, budgetOf(Option.some(10))),
          { _tag: "budget_raise", decision: "accept", note: noNote },
        ],
        [
          goalCriteria(),
          { _tag: "goal_criteria", decision: "accept", note: noNote },
        ],
      ];

    return Effect.forEach(
      decisive,
      ([payload, reply]) => {
        const request = requestApproval(A1, T1, payload);

        return story(
          asDevice,
          Story.given(approval, approvalRequestedBy(request)),
          Story.when(answer(reply)),
          Story.rejected(invalid("needs_decision")),
          committed(approval),
          Story.state(approval, { status: "pending" })
        ).pipe(withFrozenClock);
      },
      { discard: true }
    );
  });

  it.effect(
    "refuses a mismatched kind, a send back without a note and a budget without go",
    () => {
      const briefRequest = requestApproval(A1, T1, brief());

      return story(
        asDevice,
        Story.given(approval, approvalRequestedBy(briefRequest)),
        Story.when(
          answer({
            _tag: "question",
            decision: "answer",
            text: "x",
            reason: Option.none(),
            answers: Option.none(),
          })
        ),
        Story.rejected(invalid("kind_mismatch")),
        Story.when(
          answer({
            _tag: "subagent_brief",
            decision: "send_back",
            note: noNote,
            budget: Option.none(),
          })
        ),
        Story.rejected(invalid("missing_note")),
        Story.when(
          answer({
            _tag: "subagent_brief",
            decision: "decline",
            note: noNote,
            budget: Option.some(budgetOf(Option.some(5))),
          })
        ),
        Story.rejected(invalid("budget_without_go")),
        committed(approval),
        Story.when(
          answer({
            _tag: "subagent_brief",
            decision: "decline",
            note: Option.some("not now"),
            budget: Option.none(),
          })
        ),
        committed(
          approval,
          answeredBy({
            _tag: "subagent_brief",
            decision: "decline",
            note: Option.some("not now"),
            budget: Option.none(),
          })
        )
      ).pipe(withFrozenClock);
    }
  );

  it.effect(
    "refuses a choice that needs a reason without one, and takes it with one",
    () => {
      const request = requestApproval(A1, T1, {
        _tag: "question",
        question: "Which bed?",
        options: ["left", "right"],
        reasonFor: ["right"],
        questions: Option.none(),
        blocking: true,
      });

      return story(
        asDevice,
        Story.given(approval, approvalRequestedBy(request)),
        Story.when(answer(rightWith(Option.none()))),
        Story.rejected(invalid("missing_note")),
        Story.when(answer(rightWith(Option.some("  ")))),
        Story.rejected(invalid("missing_note")),
        committed(approval),
        Story.when(answer(rightWith(Option.some("more sun")))),
        committed(approval, answeredBy(rightWith(Option.some("more sun"))))
      ).pipe(withFrozenClock);
    }
  );

  it.effect("refuses a parent route without a parent", () =>
    story(
      Story.when(
        new RequestApproval({
          approvalId: A1,
          threadId: CHILD,
          parentThreadId: Option.none(),
          rootThreadId: T1,
          origin: Option.none(),
          route: "parent",
          payload: question(),
        })
      ),
      Story.rejected(new InvalidRoute({ approvalId: A1 })),
      committed(approval)
    ).pipe(withFrozenClock)
  );

  it.effect(
    "lets only the named parent answer a parent-routed question",
    () => {
      const request = requestApproval(A1, CHILD, question(), parentRoute(T1));
      const reply: ApprovalAnswer = {
        _tag: "question",
        decision: "answer",
        text: "left",
        reason: Option.none(),
        answers: Option.none(),
      };
      const parent: Decider = { _tag: "ParentThread", threadId: T1 };
      const stranger: Decider = { _tag: "ParentThread", threadId: T2 };

      return story(
        asSystemActor,
        Story.given(approval, approvalRequestedBy(request)),
        Story.when(answer(reply, Option.some(stranger))),
        Story.rejected(invalid("route_mismatch")),
        Story.when(answer(reply, Option.some(parent))),
        committed(approval, answeredBy(reply, parent, CHILD))
      ).pipe(withFrozenClock);
    }
  );

  it.effect(
    "escalates to the user once, and then refuses the parent's answer",
    () => {
      const request = requestApproval(A1, CHILD, question(), parentRoute(T1));
      const reply: ApprovalAnswer = {
        _tag: "question",
        decision: "answer",
        text: "right",
        reason: Option.none(),
        answers: Option.none(),
      };

      return story(
        asDevice,
        Story.given(approval, approvalRequestedBy(request)),
        Story.when(
          new EscalateApproval({ approvalId: A1, reason: "parent_chose" })
        ),
        committed(
          approval,
          new ApprovalEscalated({ threadId: CHILD, reason: "parent_chose" })
        ),
        Story.state(approval, (state) => {
          expect(state._tag === "Requested" && state.route).toBe("user");
          expect(state._tag === "Requested" && state.escalation).toStrictEqual(
            Option.some("parent_chose")
          );
        }),
        Story.when(
          new EscalateApproval({ approvalId: A1, reason: "timed_out" })
        ),
        Story.rejected(new AlreadyEscalated({ approvalId: A1 })),
        asSystemActor,
        Story.when(
          answer(reply, Option.some({ _tag: "ParentThread", threadId: T1 }))
        ),
        Story.rejected(invalid("route_mismatch")),
        asDevice,
        Story.when(answer(reply)),
        committed(approval, answeredBy(reply, userDecider, CHILD)),
        Story.when(
          new EscalateApproval({ approvalId: A1, reason: "timed_out" })
        ),
        Story.rejected(
          new AlreadySettled({ approvalId: A1, status: "answered" })
        )
      ).pipe(withFrozenClock);
    }
  );

  it.effect(
    "refuses to escalate or answer an approval it never requested",
    () =>
      story(
        asDevice,
        Story.when(
          new EscalateApproval({ approvalId: A1, reason: "run_ended" })
        ),
        Story.rejected(new ApprovalNotFound({ approvalId: A1 })),
        Story.when(
          answer({
            _tag: "question",
            decision: "decline",
            text: "",
            reason: Option.none(),
            answers: Option.none(),
          })
        ),
        Story.rejected(new ApprovalNotFound({ approvalId: A1 })),
        Story.when(new CancelApproval({ approvalId: A1, reason: "boot" })),
        committed(approval),
        Story.when(new ExpireApproval({ approvalId: A1 })),
        committed(approval)
      ).pipe(withFrozenClock)
  );

  it.effect("cancels once and ignores a later cancel or expiry", () => {
    const request = requestApproval(A1, T1, toolGate());

    return story(
      asDevice,
      Story.given(approval, approvalRequestedBy(request)),
      Story.when(new CancelApproval({ approvalId: A1, reason: "run_stopped" })),
      committed(
        approval,
        new ApprovalCancelled({ threadId: T1, reason: "run_stopped" })
      ),
      Story.when(new CancelApproval({ approvalId: A1, reason: "boot" })),
      committed(approval),
      Story.when(new ExpireApproval({ approvalId: A1 })),
      committed(approval),
      Story.state(approval, (state) => {
        expect(state._tag === "Requested" && state.status).toBe("cancelled");
        expect(state._tag === "Requested" && state.cancelReason).toStrictEqual(
          Option.some("run_stopped")
        );
      }),
      Story.when(
        answer({
          _tag: "tool_gate",
          decision: "decline",
          note: noNote,
          refusedReadOnly: false,
        })
      ),
      Story.rejected(
        new AlreadySettled({ approvalId: A1, status: "cancelled" })
      )
    ).pipe(withFrozenClock);
  });

  it.effect("expires once and ignores a later expiry or cancel", () => {
    const request = requestApproval(A1, T1, toolGate());

    return story(
      Story.given(approval, approvalRequestedBy(request)),
      Story.when(new ExpireApproval({ approvalId: A1 })),
      committed(approval, new ApprovalExpired({ threadId: T1 })),
      Story.when(new ExpireApproval({ approvalId: A1 })),
      committed(approval),
      Story.when(new CancelApproval({ approvalId: A1, reason: "superseded" })),
      committed(approval),
      Story.state(approval, { status: "expired" })
    ).pipe(withFrozenClock);
  });
});

const goal = Goal.ref(T1);

const goalCriteriaList = [
  criterion(C1),
  criterion(C2, modelJudge),
  criterion(C3, commandJudge),
];

const bindGoal = (criteria: ReadonlyArray<CriterionSpec> = goalCriteriaList) =>
  new BindGoal({
    threadId: T1,
    origin: Option.none(),
    objective: "Ship it",
    criteria,
  });

const goalBoundEvent = new GoalBound({
  origin: Option.none(),
  objective: "Ship it",
  criteria: goalCriteriaList,
});

const evidence = {
  exitCode: Option.some(0),
  outputTail: Option.some("ok"),
  commit: Option.none(),
  model: Option.none(),
  note: Option.none(),
};

const commandVerdict = (ok: boolean, judgeRunId = J1): Verdict => ({
  ok,
  judge: "command",
  judgeRunId: Option.some(judgeRunId),
  evidence,
  at: STORY_START,
});

const userVerdict = (ok: boolean, note: Option.Option<string>): Verdict => ({
  ok,
  judge: "user",
  judgeRunId: Option.none(),
  evidence: {
    exitCode: Option.none(),
    outputTail: Option.none(),
    commit: Option.none(),
    model: Option.none(),
    note,
  },
  at: STORY_START,
});

describe(Goal, () => {
  it.effect("binds criteria and refuses an empty or repeated list", () =>
    story(
      Story.when(bindGoal([])),
      Story.rejected(new InvalidCriteria({ reason: "empty" })),
      Story.when(bindGoal([criterion(C1), criterion(C1, modelJudge)])),
      Story.rejected(new InvalidCriteria({ reason: "duplicate_id" })),
      committed(goal),
      Story.when(bindGoal()),
      committed(goal, goalBoundEvent),
      Story.state(goal, (state) => {
        expect(state._tag).toBe("Bound");
        expect(
          state._tag === "Bound" && state.criteria.map((c) => c.state)
        ).toStrictEqual(["pending", "pending", "pending"]);
      }),
      Story.when(bindGoal([criterion(C2)])),
      committed(
        goal,
        new GoalBound({
          origin: Option.none(),
          objective: "Ship it",
          criteria: [criterion(C2)],
        })
      ),
      Story.state(goal, (state) => {
        expect(
          state._tag === "Bound" && state.criteria.map((c) => c.spec.id)
        ).toStrictEqual([C2]);
      })
    ).pipe(withFrozenClock)
  );

  it.effect(
    "replaces a stuck judge run, and drops the verdict the replaced run sends late",
    () =>
      story(
        Story.given(
          goal,
          goalBoundEvent,
          new JudgeRunQueued({ judgeRunId: J1, criterionId: C3 })
        ),
        Story.when(
          new QueueJudgeRun({ threadId: T1, judgeRunId: J1, criterionId: C3 })
        ),
        committed(goal),
        Story.when(
          new QueueJudgeRun({ threadId: T1, judgeRunId: J2, criterionId: C3 })
        ),
        committed(
          goal,
          new JudgeRunQueued({ judgeRunId: J2, criterionId: C3 }),
          new VerdictRecorded({
            criterionId: C3,
            state: "not_met",
            verdict: {
              ok: false,
              judge: "command",
              judgeRunId: Option.some(J2),
              evidence: {
                exitCode: Option.some(1),
                outputTail: Option.none(),
                commit: Option.none(),
                model: Option.none(),
                note: Option.none(),
              },
              at: CLOCK_START,
            },
          })
        ),
        Story.state(goal, (state) => {
          expect(
            state._tag === "Bound" &&
              state.judgeRuns.map((run) => [run.judgeRunId, run.status])
          ).toStrictEqual([
            [J1, "superseded"],
            [J2, "recorded"],
          ]);
        }),
        Story.when(
          new RecordVerdict({
            threadId: T1,
            criterionId: C3,
            verdict: commandVerdict(false, J1),
          })
        ),
        committed(goal),
        Story.when(
          new RecordVerdict({
            threadId: T1,
            criterionId: C3,
            verdict: commandVerdict(true, J2),
          })
        ),
        committed(
          goal,
          new VerdictRecorded({
            criterionId: C3,
            state: "met",
            verdict: commandVerdict(true, J2),
          })
        ),
        Story.state(goal, (state) => {
          const c3 =
            state._tag === "Bound"
              ? state.criteria.find((c) => c.spec.id === C3)
              : undefined;
          expect(c3?.state).toBe("met");
          expect(
            state._tag === "Bound" && state.judgeRuns.map((run) => run.status)
          ).toStrictEqual(["superseded", "recorded"]);
        })
      ).pipe(withFrozenClock)
  );

  it.effect(
    "refuses a verdict from a judge other than the criterion's, so no model or command marks a user criterion",
    () =>
      story(
        Story.given(goal, goalBoundEvent),
        Story.when(
          new RecordVerdict({
            threadId: T1,
            criterionId: C1,
            verdict: commandVerdict(true),
          })
        ),
        Story.rejected(
          new InvalidVerdict({
            criterionId: C1,
            expected: "user",
            judge: "command",
          })
        ),
        Story.when(
          new RecordVerdict({
            threadId: T1,
            criterionId: C3,
            verdict: userVerdict(true, Option.none()),
          })
        ),
        Story.rejected(
          new InvalidVerdict({
            criterionId: C3,
            expected: "command",
            judge: "user",
          })
        ),
        committed(goal),
        Story.state(goal, (state) => {
          expect(
            state._tag === "Bound" && state.criteria.map((c) => c.state)
          ).toStrictEqual(["pending", "pending", "pending"]);
        })
      ).pipe(withFrozenClock)
  );

  it.effect("refuses an unknown criterion and an unbound goal", () =>
    story(
      asDevice,
      Story.when(
        new QueueJudgeRun({ threadId: T1, judgeRunId: J1, criterionId: C1 })
      ),
      Story.rejected(new GoalNotBound({ threadId: T1 })),
      Story.when(
        new RecordVerdict({
          threadId: T1,
          criterionId: C1,
          verdict: commandVerdict(true),
        })
      ),
      Story.rejected(new GoalNotBound({ threadId: T1 })),
      Story.when(
        new MarkUserCriterion({
          threadId: T1,
          criterionId: C1,
          ok: true,
          note: Option.none(),
        })
      ),
      Story.rejected(new GoalNotBound({ threadId: T1 })),
      Story.given(
        goal,
        new GoalBound({
          origin: Option.none(),
          objective: "Ship it",
          criteria: [criterion(C1)],
        })
      ),
      Story.when(
        new QueueJudgeRun({ threadId: T1, judgeRunId: J1, criterionId: C3 })
      ),
      Story.rejected(new UnknownCriterion({ criterionId: C3 })),
      Story.when(
        new RecordVerdict({
          threadId: T1,
          criterionId: C3,
          verdict: commandVerdict(true),
        })
      ),
      Story.rejected(new UnknownCriterion({ criterionId: C3 })),
      Story.when(
        new MarkUserCriterion({
          threadId: T1,
          criterionId: C3,
          ok: true,
          note: Option.none(),
        })
      ),
      Story.rejected(new UnknownCriterion({ criterionId: C3 }))
    ).pipe(withFrozenClock)
  );

  it.effect("lets the user mark only a user-judged criterion", () =>
    story(
      asDevice,
      Story.given(goal, goalBoundEvent),
      Story.when(
        new MarkUserCriterion({
          threadId: T1,
          criterionId: C2,
          ok: true,
          note: Option.none(),
        })
      ),
      Story.rejected(new NotUserJudged({ criterionId: C2 })),
      Story.when(
        new MarkUserCriterion({
          threadId: T1,
          criterionId: C3,
          ok: true,
          note: Option.none(),
        })
      ),
      Story.rejected(new NotUserJudged({ criterionId: C3 })),
      Story.when(
        new MarkUserCriterion({
          threadId: T1,
          criterionId: C1,
          ok: true,
          note: Option.some("looks right"),
        })
      ),
      committed(
        goal,
        new VerdictRecorded({
          criterionId: C1,
          state: "met",
          verdict: userVerdict(true, Option.some("looks right")),
        })
      ),
      Story.when(
        new MarkUserCriterion({
          threadId: T1,
          criterionId: C1,
          ok: false,
          note: Option.none(),
        })
      ),
      committed(
        goal,
        new VerdictRecorded({
          criterionId: C1,
          state: "not_met",
          verdict: userVerdict(false, Option.none()),
        })
      )
    ).pipe(withFrozenClock)
  );

  it.effect(
    "lets a peer brain mark a criterion only on a goal its own thread bound",
    () =>
      story(
        Story.given(goal, goalBoundEvent),
        Story.given(
          Goal.ref(T2),
          new GoalBound({
            origin: Option.some(PEER),
            objective: "Ship it",
            criteria: [criterion(C1)],
          })
        ),
        asPeer,
        Story.when(
          new MarkUserCriterion({
            threadId: T1,
            criterionId: C1,
            ok: true,
            note: Option.none(),
          })
        ),
        Story.rejected(new Forbidden({ reason: "peer_scope" })),
        committed(goal),
        Story.when(
          new MarkUserCriterion({
            threadId: T2,
            criterionId: C1,
            ok: true,
            note: Option.none(),
          })
        ),
        committed(
          Goal.ref(T2),
          new VerdictRecorded({
            criterionId: C1,
            state: "met",
            verdict: userVerdict(true, Option.none()),
          })
        )
      ).pipe(withFrozenClock)
  );
});

const workflow = Workflow.ref(W1);

const proposal = proposeWorkflow();

const proposed = workflowProposedBy(proposal);

const envelopeBudget = envelopeOf().budget;

const approvedDefault = new WorkflowApproved({
  budget: envelopeBudget,
  runOnOne: false,
  decider: userDecider,
});

const startedR1 = new WorkflowStarted({ runId: R1 });

const reserveNode = (
  nodeId: NodeId,
  overrides: Partial<{
    readonly workflowId: WorkflowId;
    readonly phase: Option.Option<string>;
    readonly model: ModelSpec;
    readonly write: boolean;
    readonly mode: PermissionMode;
    readonly briefId: Option.Option<ApprovalId>;
  }> = {}
) =>
  new ReserveNode({
    workflowId: W1,
    nodeId,
    phase: Option.none(),
    label: `node ${nodeId}`,
    model: HAIKU,
    write: false,
    mode: "auto",
    briefId: Option.none(),
    ...overrides,
  });

const reservedBy = (command: ReserveNode) =>
  new NodeReserved({
    nodeId: command.nodeId,
    phase: command.phase,
    label: command.label,
    model: command.model,
    write: command.write,
    mode: command.mode,
    briefId: command.briefId,
  });

const exceeded = (reason: EnvelopeExceededReason) =>
  new EnvelopeExceeded({ workflowId: W1, reason });

const transition = (status: WorkflowStatus, name: WorkflowTransition) =>
  new InvalidWorkflowTransition({ workflowId: W1, status, transition: name });

const begin = (runId: RunId = R1, scriptHash: ScriptHash = HASH) =>
  new BeginWorkflow({ workflowId: W1, runId, scriptHash });

const finish = (status: WorkflowEnd) =>
  new FinishWorkflow({ workflowId: W1, status, partialReason: Option.none() });

const listSpent = (listMicros: number) => ({
  tokens: 0,
  listMicros,
  unpricedTokens: 0,
});

const spendOnFirstNode = (listMicros: number) =>
  new RecordSpend({
    workflowId: W1,
    nodeId: N1,
    receipt: receiptOf(0, listMicros),
  });

describe(Workflow, () => {
  it.effect("proposes once, keeping each phase once", () => {
    const repeated = proposeWorkflow(W1, T1, envelopeOf(), R1, A1, [
      "Plan",
      "Build",
      "Plan",
    ]);

    return story(
      Story.when(repeated),
      committed(
        workflow,
        workflowProposedBy(
          proposeWorkflow(W1, T1, envelopeOf(), R1, A1, ["Plan", "Build"])
        )
      ),
      Story.state(workflow, {
        _tag: "Workflow",
        status: "proposed",
        runOnOne: false,
        phases: ["Plan", "Build"],
        softLineCrossed: false,
        hardLineCrossed: false,
      }),
      Story.when(proposal),
      Story.rejected(new WorkflowExists({ workflowId: W1 }))
    ).pipe(withFrozenClock);
  });

  it.effect(
    "approves on the envelope budget, or on an override that runs one node",
    () => {
      const override = budgetOf(Option.some(250), Option.some(10_000), 50);

      return Effect.all([
        story(
          Story.given(workflow, proposed),
          Story.when(
            new ApproveWorkflow({
              workflowId: W1,
              budget: Option.none(),
              runOnOne: false,
              decider: userDecider,
            })
          ),
          committed(workflow, approvedDefault),
          Story.when(
            new ApproveWorkflow({
              workflowId: W1,
              budget: Option.some(override),
              runOnOne: true,
              decider: userDecider,
            })
          ),
          committed(workflow),
          Story.state(workflow, { status: "approved", budget: envelopeBudget })
        ),
        story(
          Story.given(workflow, proposed),
          Story.when(
            new ApproveWorkflow({
              workflowId: W1,
              budget: Option.some(override),
              runOnOne: true,
              decider: userDecider,
            })
          ),
          committed(
            workflow,
            new WorkflowApproved({
              budget: override,
              runOnOne: true,
              decider: userDecider,
            })
          ),
          Story.state(workflow, {
            status: "approved",
            budget: override,
            runOnOne: true,
          })
        ),
      ]).pipe(withFrozenClock);
    }
  );

  it.effect("declines a proposed or approved workflow and nothing later", () =>
    Effect.all([
      story(
        Story.given(workflow, proposed),
        Story.when(
          new DeclineWorkflow({ workflowId: W1, reason: "user_declined" })
        ),
        committed(workflow, new WorkflowDeclined({ reason: "user_declined" })),
        Story.when(
          new DeclineWorkflow({ workflowId: W1, reason: "sent_back" })
        ),
        committed(workflow),
        Story.state(workflow, (state) => {
          expect(
            state._tag === "Workflow" && state.declineReason
          ).toStrictEqual(Option.some("user_declined"));
          expect(state._tag === "Workflow" && state.endedAt).toStrictEqual(
            Option.some(STORY_START)
          );
        }),
        Story.when(
          new ApproveWorkflow({
            workflowId: W1,
            budget: Option.none(),
            runOnOne: false,
            decider: userDecider,
          })
        ),
        Story.rejected(transition("declined", "approve")),
        Story.when(begin()),
        Story.rejected(transition("declined", "begin")),
        Story.when(finish("stopped")),
        committed(workflow)
      ),
      story(
        Story.given(workflow, proposed, approvedDefault),
        Story.when(
          new DeclineWorkflow({ workflowId: W1, reason: "run_stopped" })
        ),
        committed(workflow, new WorkflowDeclined({ reason: "run_stopped" })),
        Story.when(begin()),
        Story.rejected(new RunAlreadyEnded({ workflowId: W1, launchRunId: R1 }))
      ),
      story(
        Story.given(workflow, proposed, approvedDefault, startedR1),
        Story.when(
          new DeclineWorkflow({ workflowId: W1, reason: "user_declined" })
        ),
        Story.rejected(transition("running", "decline"))
      ),
    ]).pipe(withFrozenClock)
  );

  it.effect("begins only on its launch run, approved, with its script", () =>
    story(
      Story.given(workflow, proposed),
      Story.when(begin()),
      Story.rejected(transition("proposed", "begin")),
      Story.given(workflow, approvedDefault),
      Story.when(begin(R2)),
      Story.rejected(new RunAlreadyEnded({ workflowId: W1, launchRunId: R1 })),
      Story.when(begin(R1, OTHER_HASH)),
      Story.rejected(exceeded("script_hash")),
      Story.when(begin()),
      committed(workflow, startedR1),
      Story.state(workflow, (state) => {
        expect(state._tag === "Workflow" && state.status).toBe("running");
        expect(state._tag === "Workflow" && state.startedAt).toStrictEqual(
          Option.some(STORY_START)
        );
      }),
      Story.when(begin()),
      committed(workflow),
      Story.when(begin(R2)),
      Story.rejected(new RunAlreadyEnded({ workflowId: W1, launchRunId: R1 }))
    ).pipe(withFrozenClock)
  );

  it.effect("appends phases while approved or running, never twice", () =>
    story(
      Story.given(workflow, proposed),
      Story.when(new AddPhase({ workflowId: W1, title: "Build" })),
      Story.rejected(transition("proposed", "add_phase")),
      Story.given(workflow, approvedDefault),
      Story.when(new AddPhase({ workflowId: W1, title: "Build" })),
      committed(workflow, new PhaseAdded({ title: "Build" })),
      Story.when(new AddPhase({ workflowId: W1, title: "Plan" })),
      committed(workflow),
      Story.given(workflow, startedR1),
      Story.when(new AddPhase({ workflowId: W1, title: "Verify" })),
      committed(workflow, new PhaseAdded({ title: "Verify" })),
      Story.state(workflow, { phases: ["Plan", "Build", "Verify"] })
    ).pipe(withFrozenClock)
  );

  it.effect("reserves nodes inside its envelope and refuses the rest", () => {
    const first = reserveNode(N1, {
      phase: Option.some("Build"),
      model: SONNET,
      write: true,
    });
    const second = reserveNode(N2, { phase: Option.some("Plan") });

    return story(
      Story.given(workflow, proposed, approvedDefault),
      Story.when(reserveNode(N1)),
      Story.rejected(transition("approved", "reserve_node")),
      Story.given(workflow, startedR1),
      Story.when(reserveNode(N1, { model: OPUS })),
      Story.rejected(exceeded("model")),
      Story.when(reserveNode(N1, { write: true })),
      Story.rejected(exceeded("write")),
      Story.when(reserveNode(N1, { mode: "full-access" })),
      Story.rejected(exceeded("mode")),
      Story.when(first),
      committed(
        workflow,
        new PhaseAdded({ title: "Build" }),
        reservedBy(first)
      ),
      Story.when(first),
      committed(workflow),
      Story.when(second),
      committed(workflow, reservedBy(second)),
      Story.when(reserveNode(N3, { mode: "approval-required" })),
      committed(
        workflow,
        reservedBy(reserveNode(N3, { mode: "approval-required" }))
      ),
      Story.when(reserveNode(NodeId.make("n-4"))),
      Story.rejected(exceeded("node_cap")),
      Story.state(workflow, (state) => {
        expect(
          state._tag === "Workflow" && state.nodes.map((node) => node.nodeId)
        ).toStrictEqual([N1, N2, N3]);
        expect(
          state._tag === "Workflow" && state.nodes.map((node) => node.status)
        ).toStrictEqual(["queued", "queued", "queued"]);
      })
    ).pipe(withFrozenClock);
  });

  it.effect(
    "lets an approved brief reserve a node outside the envelope",
    () => {
      const briefed = reserveNode(N1, {
        model: OPUS,
        write: true,
        mode: "full-access",
        briefId: Option.some(A2),
      });

      return story(
        Story.given(workflow, proposed, approvedDefault, startedR1),
        Story.when(briefed),
        committed(workflow, reservedBy(briefed))
      ).pipe(withFrozenClock);
    }
  );

  it.effect("settles nodes and keeps a final status final", () =>
    story(
      Story.given(
        workflow,
        proposed,
        approvedDefault,
        startedR1,
        reservedBy(reserveNode(N1))
      ),
      Story.when(
        new SettleNode({
          workflowId: W1,
          nodeId: N1,
          status: "running",
          childThreadId: Option.some(CHILD),
        })
      ),
      committed(
        workflow,
        new NodeSettled({
          nodeId: N1,
          status: "running",
          childThreadId: Option.some(CHILD),
        })
      ),
      Story.when(
        new SettleNode({
          workflowId: W1,
          nodeId: N1,
          status: "running",
          childThreadId: Option.none(),
        })
      ),
      committed(workflow),
      Story.when(
        new SettleNode({
          workflowId: W1,
          nodeId: N1,
          status: "done",
          childThreadId: Option.none(),
        })
      ),
      committed(
        workflow,
        new NodeSettled({
          nodeId: N1,
          status: "done",
          childThreadId: Option.none(),
        })
      ),
      Story.state(workflow, (state) => {
        expect(
          state._tag === "Workflow" && state.nodes[0]?.childThreadId
        ).toStrictEqual(Option.some(CHILD));
        expect(state._tag === "Workflow" && state.nodes[0]?.status).toBe(
          "done"
        );
      }),
      Story.when(
        new SettleNode({
          workflowId: W1,
          nodeId: N1,
          status: "failed",
          childThreadId: Option.none(),
        })
      ),
      committed(workflow),
      Story.when(
        new SettleNode({
          workflowId: W1,
          nodeId: N2,
          status: "done",
          childThreadId: Option.none(),
        })
      ),
      Story.rejected(new NodeNotFound({ workflowId: W1, nodeId: N2 }))
    ).pipe(withFrozenClock)
  );

  it.effect(
    "records spend and crosses the soft and hard lines once each, then refuses nodes",
    () =>
      story(
        Story.given(
          workflow,
          proposed,
          approvedDefault,
          startedR1,
          reservedBy(reserveNode(N1))
        ),
        Story.when(spendOnFirstNode(500)),
        committed(
          workflow,
          new SpendRecorded({
            nodeId: N1,
            receipt: receiptOf(0, 500),
            nodeSpentAfter: listSpent(500),
            spentAfter: listSpent(500),
          })
        ),
        Story.when(spendOnFirstNode(300)),
        committed(
          workflow,
          new SpendRecorded({
            nodeId: N1,
            receipt: receiptOf(0, 300),
            nodeSpentAfter: listSpent(800),
            spentAfter: listSpent(800),
          }),
          new BudgetThresholdCrossed({
            threadId: T1,
            line: "soft",
            budget: envelopeBudget,
            spent: listSpent(800),
          })
        ),
        Story.state(workflow, {
          softLineCrossed: true,
          hardLineCrossed: false,
        }),
        Story.when(spendOnFirstNode(100)),
        committed(
          workflow,
          new SpendRecorded({
            nodeId: N1,
            receipt: receiptOf(0, 100),
            nodeSpentAfter: listSpent(900),
            spentAfter: listSpent(900),
          })
        ),
        Story.when(reserveNode(N2)),
        committed(workflow, reservedBy(reserveNode(N2))),
        Story.when(spendOnFirstNode(100)),
        committed(
          workflow,
          new SpendRecorded({
            nodeId: N1,
            receipt: receiptOf(0, 100),
            nodeSpentAfter: listSpent(1000),
            spentAfter: listSpent(1000),
          }),
          new BudgetThresholdCrossed({
            threadId: T1,
            line: "hard",
            budget: envelopeBudget,
            spent: listSpent(1000),
          })
        ),
        Story.state(workflow, { softLineCrossed: true, hardLineCrossed: true }),
        Story.when(spendOnFirstNode(50)),
        committed(
          workflow,
          new SpendRecorded({
            nodeId: N1,
            receipt: receiptOf(0, 50),
            nodeSpentAfter: listSpent(1050),
            spentAfter: listSpent(1050),
          })
        ),
        Story.when(reserveNode(N3)),
        Story.rejected(
          new BudgetSpent({
            workflowId: W1,
            budget: envelopeBudget,
            spent: listSpent(1050),
          })
        ),
        Story.when(reserveNode(N2)),
        committed(workflow),
        Story.when(
          new RecordSpend({
            workflowId: W1,
            nodeId: N3,
            receipt: receiptOf(0, 1),
          })
        ),
        Story.rejected(new NodeNotFound({ workflowId: W1, nodeId: N3 }))
      ).pipe(withFrozenClock)
  );

  it.effect(
    "crosses both lines at once when one receipt jumps past the budget",
    () => {
      const spent = { tokens: 0, listMicros: 2000, unpricedTokens: 0 };

      return story(
        Story.given(
          workflow,
          proposed,
          approvedDefault,
          startedR1,
          reservedBy(reserveNode(N1))
        ),
        Story.when(
          new RecordSpend({
            workflowId: W1,
            nodeId: N1,
            receipt: receiptOf(0, 2000),
          })
        ),
        committed(
          workflow,
          new SpendRecorded({
            nodeId: N1,
            receipt: receiptOf(0, 2000),
            nodeSpentAfter: spent,
            spentAfter: spent,
          }),
          new BudgetThresholdCrossed({
            threadId: T1,
            line: "soft",
            budget: envelopeBudget,
            spent,
          }),
          new BudgetThresholdCrossed({
            threadId: T1,
            line: "hard",
            budget: envelopeBudget,
            spent,
          })
        )
      ).pipe(withFrozenClock);
    }
  );

  it.effect("stops a live node once", () =>
    story(
      asDevice,
      Story.given(
        workflow,
        proposed,
        approvedDefault,
        startedR1,
        reservedBy(reserveNode(N1))
      ),
      Story.when(new StopNode({ workflowId: W1, nodeId: N1 })),
      committed(workflow, new NodeStopped({ nodeId: N1 })),
      Story.when(new StopNode({ workflowId: W1, nodeId: N1 })),
      committed(workflow),
      Story.when(new StopNode({ workflowId: W1, nodeId: N2 })),
      Story.rejected(new NodeNotFound({ workflowId: W1, nodeId: N2 })),
      Story.state(workflow, (state) => {
        expect(state._tag === "Workflow" && state.nodes[0]?.status).toBe(
          "stopped"
        );
      })
    ).pipe(withFrozenClock)
  );

  it.effect("finishes a running workflow once, and stops an approved one", () =>
    Effect.all([
      story(
        Story.given(workflow, proposed),
        Story.when(finish("finished")),
        Story.rejected(transition("proposed", "finish")),
        Story.given(workflow, approvedDefault, startedR1),
        Story.when(
          new FinishWorkflow({
            workflowId: W1,
            status: "failed",
            partialReason: Option.some("script_error"),
          })
        ),
        committed(
          workflow,
          new WorkflowFinished({
            status: "failed",
            partialReason: Option.some("script_error"),
          })
        ),
        Story.when(finish("finished")),
        committed(workflow),
        Story.state(workflow, (state) => {
          expect(state._tag === "Workflow" && state.status).toBe("failed");
          expect(state._tag === "Workflow" && state.endedAt).toStrictEqual(
            Option.some(STORY_START)
          );
        }),
        Story.when(reserveNode(N1)),
        Story.rejected(transition("failed", "reserve_node"))
      ),
      story(
        Story.given(workflow, proposed, approvedDefault),
        Story.when(finish("finished")),
        Story.rejected(transition("approved", "finish")),
        Story.when(finish("stopped")),
        committed(
          workflow,
          new WorkflowFinished({
            status: "stopped",
            partialReason: Option.none(),
          })
        )
      ),
    ]).pipe(withFrozenClock)
  );

  it.effect("refuses every command on a workflow it never proposed", () =>
    story(
      asDevice,
      Story.when(
        new ApproveWorkflow({
          workflowId: W2,
          budget: Option.none(),
          runOnOne: false,
          decider: userDecider,
        })
      ),
      Story.rejected(new WorkflowNotFound({ workflowId: W2 })),
      Story.when(
        new DeclineWorkflow({ workflowId: W2, reason: "user_declined" })
      ),
      Story.rejected(new WorkflowNotFound({ workflowId: W2 })),
      Story.when(
        new BeginWorkflow({ workflowId: W2, runId: R1, scriptHash: HASH })
      ),
      Story.rejected(new WorkflowNotFound({ workflowId: W2 })),
      Story.when(new AddPhase({ workflowId: W2, title: "Plan" })),
      Story.rejected(new WorkflowNotFound({ workflowId: W2 })),
      Story.when(reserveNode(N1, { workflowId: W2 })),
      Story.rejected(new WorkflowNotFound({ workflowId: W2 })),
      Story.when(
        new SettleNode({
          workflowId: W2,
          nodeId: N1,
          status: "done",
          childThreadId: Option.none(),
        })
      ),
      Story.rejected(new WorkflowNotFound({ workflowId: W2 })),
      Story.when(
        new RecordSpend({
          workflowId: W2,
          nodeId: N1,
          receipt: receiptOf(1, 1),
        })
      ),
      Story.rejected(new WorkflowNotFound({ workflowId: W2 })),
      Story.when(new StopNode({ workflowId: W2, nodeId: N1 })),
      Story.rejected(new WorkflowNotFound({ workflowId: W2 })),
      Story.when(
        new FinishWorkflow({
          workflowId: W2,
          status: "finished",
          partialReason: Option.none(),
        })
      ),
      Story.rejected(new WorkflowNotFound({ workflowId: W2 }))
    ).pipe(withFrozenClock)
  );
});
