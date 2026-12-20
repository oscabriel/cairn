import { Story } from "@alchemy.run/domain/Story";
import { describe, expect, it } from "@effect/vitest";
import { DateTime, Effect, Option, Predicate, Schema } from "effect";

import {
  Approval,
  ApprovalAnswered,
  ApprovalCancelled,
  ApprovalEscalated,
  ApprovalExpired,
  AnswerApproval,
  CancelApproval,
  ExpireApproval,
} from "../src/aggregates/Approval.ts";
import {
  Capacity,
  ReserveSlot,
  SlotReleased,
  SlotReserved,
} from "../src/aggregates/Capacity.ts";
import { Device, DevicePaired, PushUpdated } from "../src/aggregates/Device.ts";
import {
  Project,
  ProjectAdded,
  ProjectThreadBound,
} from "../src/aggregates/Project.ts";
import { LastUsedModelRecorded, Settings } from "../src/aggregates/Settings.ts";
import {
  ArchiveThread,
  MAX_AUTO_WAKES_PER_HOUR,
  ModelChanged,
  nextAutoWakeWindow,
  RecordRunState,
  RequestLaunch,
  RequestStop,
  RunSettled,
  RunStarted,
  SetModel,
  StopRequested,
  Thread,
  ThreadArchived,
  ThreadLaunched,
  WakeHeld,
} from "../src/aggregates/Thread.ts";
import type {
  AutoWakeCounted,
  RunReport,
  ThreadState,
} from "../src/aggregates/Thread.ts";
import {
  BudgetThresholdCrossed,
  InvalidWorkflowTransition,
  NodeSettled,
  NodeStopped,
  StopNode,
  StopWorkflow,
  WorkflowStopped,
  RecordSpend,
  SpendRecorded,
  Workflow,
  WorkflowApproved,
  WorkflowDeclined,
  WorkflowStarted,
  NodeReserved,
} from "../src/aggregates/Workflow.ts";
import { CurrentActor, Forbidden } from "../src/Auth.ts";
import type { Actor } from "../src/Auth.ts";
import { BRAIN_KEY, RunId, ThreadId, WorkflowId } from "../src/Ids.ts";
import type { BrainId } from "../src/Ids.ts";
import { ApplyModelChange } from "../src/policies/ApplyModelChange.ts";
import { BriefExpiry } from "../src/policies/BriefExpiry.ts";
import { DeliverApprovalSignal } from "../src/policies/DeliverApprovalSignal.ts";
import { EscalateOpenQuestions } from "../src/policies/EscalateOpenQuestions.ts";
import { ExecuteStop } from "../src/policies/ExecuteStop.ts";
import { ExecuteWorkflowStop } from "../src/policies/ExecuteWorkflowStop.ts";
import { LaunchRunWatcher } from "../src/policies/LaunchRunWatcher.ts";
import { PushNotifier } from "../src/policies/PushNotifier.ts";
import { TrackLastUsedModel } from "../src/policies/TrackLastUsedModel.ts";
import { WorkflowBudgetGuard } from "../src/policies/WorkflowBudgetGuard.ts";
import type { ApprovalSignalOutcome, RunOutcomeSummary } from "../src/Ports.ts";
import { LaunchThread } from "../src/sagas/LaunchThread.ts";
import { SettleSubagent } from "../src/sagas/SettleSubagent.ts";
import { StartSubagent } from "../src/sagas/StartSubagent.ts";
import {
  DisplayText,
  ModelSpec,
  NO_LIMIT_BUDGET,
  NOTHING_SPENT,
} from "../src/Types.ts";
import type {
  ApprovalPayload,
  Decider,
  RunFailureClass,
  RunOutcome,
  ThreadLineage,
} from "../src/Types.ts";
import {
  A1,
  A2,
  A3,
  approvalRequestedBy,
  autoWakeCounted,
  brief,
  budgetRaise,
  CHILD,
  CLOCK_START,
  DEVICE,
  deviceActor,
  peerActor,
  systemActor,
  envelopeOf,
  goalCriteria,
  HAIKU,
  launchedHistory,
  launchFailed,
  launchRequestedBy,
  launchStoppedRun,
  launchSpec,
  N1,
  NO_SPEND,
  OPUS,
  P1,
  parentRoute,
  PEER,
  proposeWorkflow,
  question,
  R1,
  R2,
  receiptOf,
  requestApproval,
  requestLaunch,
  runSettled,
  runStarted,
  SCRATCH,
  SONNET,
  subagentOf,
  T1,
  T2,
  T3,
  toolGate,
  userRoute,
  W1,
  W2,
  workflowLaunch,
  workflowProposedBy,
  worktree,
} from "./Fixtures.ts";
import { cairnStory, committed, withFrozenClock } from "./TestPorts.ts";
import type { TestPorts } from "./TestPorts.ts";

const asDevice = Story.provide(CurrentActor, deviceActor);

const asSystemActor = Story.provide(CurrentActor, systemActor);

const asPeer = Story.provide(CurrentActor, peerActor);

const userDecider: Decider = { _tag: "User", deviceId: Option.some(DEVICE) };

const W3 = WorkflowId.make("w-3");

const GRANDCHILD = ThreadId.make("grandchild-1");

const t1 = Thread.ref(T1);
const child = Thread.ref(CHILD);
const a1 = Approval.ref(A1);
const capacity = Capacity.ref(BRAIN_KEY);
const settings = Settings.ref(BRAIN_KEY);

const sonnetRecorded = new LastUsedModelRecorded({ model: SONNET });

const OPUS_HIGH = ModelSpec.make(`${OPUS}:high`);

const launchT1 = requestLaunch(T1);

const t2 = Thread.ref(T2);

const p1WithProjectThread = (threadId: ThreadId) =>
  [
    Story.given(
      Project.ref(P1),
      new ProjectAdded({
        title: "Cairn",
        root: "/srv/cairn",
        isScratch: false,
      }),
      new ProjectThreadBound({ threadId, replaces: Option.none() })
    ),
  ] as const;

const started = (threadId: ThreadId, runId: RunId = R1) =>
  new RecordRunState({
    threadId,
    runId,
    report: { _tag: "Started", at: runStarted(runId).at },
  });

const settledReport = (
  outcome: RunOutcome,
  errorClass: Option.Option<RunFailureClass> = Option.none(),
  continuedBy: Option.Option<RunId> = Option.none()
): RunReport => ({
  _tag: "Settled",
  at: runStarted(R1).at,
  outcome,
  errorClass,
  errorDetail: Option.none(),
  receipt: NO_SPEND,
  continuedBy,
});

const settled = (
  threadId: ThreadId,
  outcome: RunOutcome,
  errorClass: Option.Option<RunFailureClass> = Option.none(),
  runId: RunId = R1,
  continuedBy: Option.Option<RunId> = Option.none()
) =>
  new RecordRunState({
    threadId,
    runId,
    report: settledReport(outcome, errorClass, continuedBy),
  });

const handedOn = (threadId: ThreadId, runId: RunId, successor: RunId) =>
  settled(threadId, "completed", Option.none(), runId, Option.some(successor));

const handedOnRun = (runId: RunId, successor: RunId) =>
  runSettled(
    runId,
    "completed",
    NO_SPEND,
    undefined,
    Option.none(),
    Option.some(successor)
  );

const childLaunch = (
  overrides: Parameters<typeof launchSpec>[0] = {},
  lineage: ThreadLineage = subagentOf(T1)
) => requestLaunch(CHILD, P1, launchSpec(overrides), Option.some(lineage));

const stopWhilePreparing = (ports: TestPorts, threadId: ThreadId): void => {
  ports.duringPrepare((preparing) =>
    preparing === threadId
      ? Effect.serviceOption(Thread).pipe(
          Effect.flatMap(
            Option.match({
              onNone: () => Effect.die("no thread client while preparing"),
              onSome: (threads) =>
                threads
                  .send(new RequestStop({ threadId, subagents: "stop" }))
                  .pipe(
                    Effect.provideService(CurrentActor, systemActor),
                    Effect.orDie,
                    Effect.asVoid
                  ),
            })
          )
        )
      : Effect.void
  );
};

const pushDevice = [
  Story.given(
    Device.ref(DEVICE),
    new DevicePaired({
      label: "Phone",
      platform: "iphone",
      allowedOrigin: Option.none(),
    }),
    new PushUpdated({
      push: Option.some({ endpointHost: "push.example" }),
    })
  ),
] as const;

describe(LaunchThread, () => {
  it.effect(
    "prepares the workspace, opens the conversation and marks the thread launched, leaving its first run to its first message",
    () =>
      Effect.gen(function* () {
        const { story, ports } = cairnStory();

        yield* story(
          asSystemActor,
          Story.when(launchT1),
          committed(settings, sonnetRecorded),
          committed(
            t1,
            launchRequestedBy(launchT1),
            new ThreadLaunched({ workspace: launchT1.launch.workspace })
          ),
          Story.state(t1, (thread) => {
            expect(thread._tag === "Thread" && thread.run.activity).toBe(
              "idle"
            );
          })
        ).pipe(withFrozenClock);

        expect({
          prepared: ports.callsOf("Prepare").map((call) => call.request),
          opened: ports.callsOf("Open").map((call) => call.spec.threadId),
          submitted: ports.callsOf("Submit").map((call) => call.request),
          released: ports.callsOf("Release"),
        }).toStrictEqual({
          prepared: [
            {
              threadId: T1,
              projectId: P1,
              workspace: launchT1.launch.workspace,
            },
          ],
          opened: [T1],
          submitted: [],
          released: [],
        });
      })
  );

  it.effect(
    "sends the first turn of a thread that continues another, such as a workflow node",
    () =>
      Effect.gen(function* () {
        const { story, ports } = cairnStory();
        const launchNode = childLaunch(
          {},
          { parentThreadId: T1, rootThreadId: T1, relation: "workflow_node" }
        );

        yield* story(
          asSystemActor,
          Story.given(t1, ...launchedHistory(launchT1)),
          Story.when(launchNode),
          committed(
            child,
            launchRequestedBy(launchNode),
            new ThreadLaunched({ workspace: launchNode.launch.workspace })
          )
        ).pipe(withFrozenClock);

        expect(
          ports.callsOf("Submit").map((call) => ({
            threadId: call.request.threadId,
            kind: call.request.kind,
            text: call.request.text,
          }))
        ).toStrictEqual([
          { threadId: CHILD, kind: "initial", text: Option.none() },
        ]);
      })
  );

  it.effect(
    "releases the workspace and records a failed run when the conversation will not open",
    () =>
      Effect.gen(function* () {
        const { story, ports } = cairnStory({
          failingOpens: [[T1, "provider_error"]],
        });

        yield* story(
          asSystemActor,
          Story.when(launchT1),
          committed(settings, sonnetRecorded),
          committed(
            t1,
            launchRequestedBy(launchT1),
            launchFailed(T1, "provider_error")
          ),
          Story.state(t1, (thread) => {
            expect(thread._tag === "Thread" && thread.run.activity).toBe(
              "failed"
            );
          })
        ).pipe(withFrozenClock);

        expect({
          released: ports.callsOf("Release").map((call) => call.threadId),
          submitted: ports.callsOf("Submit"),
        }).toStrictEqual({ released: [T1], submitted: [] });
      })
  );

  it.effect(
    "records an unknown failure, saying why, when the workspace cannot be prepared",
    () =>
      Effect.gen(function* () {
        const { story, ports } = cairnStory({ failingWorkspaces: [T1] });

        yield* story(
          asSystemActor,
          Story.when(launchT1),
          committed(settings, sonnetRecorded),
          committed(
            t1,
            launchRequestedBy(launchT1),
            new RunSettled({
              runId: RunId.make(T1),
              at: CLOCK_START,
              outcome: "failed",
              errorClass: Option.some("unknown"),
              errorDetail: Option.some(
                DisplayText.make(
                  "The brain could not read or write this thread's folder. Check that the project's folder is still there, then try again."
                )
              ),
              receipt: NO_SPEND,
              spentAfter: NOTHING_SPENT,
              continuedBy: Option.none(),
            })
          )
        ).pipe(withFrozenClock);

        expect({
          opened: ports.callsOf("Open"),
          released: ports.callsOf("Release").map((call) => call.threadId),
        }).toStrictEqual({ opened: [], released: [T1] });
      })
  );

  it.effect(
    "abandons a launch stopped while its workspace is prepared, releasing the workspace without opening the conversation",
    () =>
      Effect.gen(function* () {
        const { story, ports } = cairnStory();

        stopWhilePreparing(ports, T1);

        yield* story(
          asSystemActor,
          Story.when(launchT1),
          committed(settings, sonnetRecorded),
          committed(
            t1,
            launchRequestedBy(launchT1),
            new StopRequested({ subagents: "stop" }),
            new WakeHeld({}),
            launchStoppedRun(T1)
          ),
          Story.state(t1, (thread) => {
            expect(
              thread._tag === "Thread" && [thread.launched, thread.run.activity]
            ).toStrictEqual([false, "stopped"]);
          })
        ).pipe(withFrozenClock);

        expect({
          opened: ports.callsOf("Open"),
          submitted: ports.callsOf("Submit"),
          released: ports.callsOf("Release").map((call) => call.threadId),
        }).toStrictEqual({ opened: [], submitted: [], released: [T1] });
      })
  );
});

describe(StartSubagent, () => {
  const subagent = childLaunch({
    model: Option.some(SONNET),
    workspace: worktree,
    permissions: { mode: "auto", allow: [] },
  });

  it.effect(
    "checks the model and launches a subagent here, once, under its own saga",
    () =>
      Effect.gen(function* () {
        const { story, ports } = cairnStory();

        yield* story(
          asSystemActor,
          Story.given(t1, ...launchedHistory(launchT1)),
          Story.given(capacity, new SlotReserved({ threadId: CHILD })),
          Story.when(subagent),
          committed(
            child,
            launchRequestedBy(subagent),
            new ThreadLaunched({ workspace: worktree })
          )
        ).pipe(withFrozenClock);

        expect({
          checked: ports.callsOf("ModelCheck").map((call) => call.spec),
          prepared: ports
            .callsOf("Prepare")
            .map((call) => call.request.threadId),
          opened: ports
            .callsOf("Open")
            .map((call) => [call.spec.threadId, call.spec.lineage]),
          submitted: ports
            .callsOf("Submit")
            .map((call) => call.request.requestId),
          delegated: ports.callsOf("PeerLaunch"),
        }).toStrictEqual({
          checked: [SONNET],
          prepared: [CHILD],
          opened: [[CHILD, Option.some(subagentOf(T1))]],
          submitted: ["Thread/child-1:1:brief"],
          delegated: [],
        });
      })
  );

  it.effect("delegates a subagent to the peer brain that runs its model", () =>
    Effect.gen(function* () {
      const { story, ports } = cairnStory({
        models: [[SONNET, { _tag: "OnPeer", brainId: PEER }]],
      });

      yield* story(
        asSystemActor,
        Story.given(t1, ...launchedHistory(launchT1)),
        Story.when(subagent),
        committed(
          child,
          launchRequestedBy(subagent),
          new ThreadLaunched({ workspace: worktree })
        )
      ).pipe(withFrozenClock);

      expect({
        delegated: ports.callsOf("PeerLaunch").map((call) => call.request),
        prepared: ports.callsOf("Prepare"),
      }).toStrictEqual({
        delegated: [
          {
            brainId: PEER,
            threadId: CHILD,
            projectId: P1,
            lineage: subagentOf(T1),
            title: Option.none(),
            model: Option.some(SONNET),
            workspace: worktree,
            permissions: { mode: "auto", allow: [] },
            budget: subagent.launch.budget,
            initialPrompt: Option.none(),
            doneWhen: Option.none(),
            requestId: "Thread/child-1:1:brief",
          },
        ],
        prepared: [],
      });
    })
  );

  it.effect(
    "runs a subagent a peer sent here locally even when the model lives on a peer",
    () =>
      Effect.gen(function* () {
        const { story, ports } = cairnStory({
          models: [[SONNET, { _tag: "OnPeer", brainId: PEER }]],
        });
        const fromPeer = childLaunch({
          model: Option.some(SONNET),
          workspace: worktree,
          permissions: { mode: "auto", allow: [] },
        });

        yield* story(
          asPeer,
          Story.when(fromPeer),
          committed(
            child,
            launchRequestedBy(fromPeer, Option.some(PEER)),
            new ThreadLaunched({ workspace: worktree })
          )
        ).pipe(withFrozenClock);

        expect([
          ports.callsOf("PeerLaunch"),
          ports.callsOf("Prepare").map((call) => call.request.threadId),
        ]).toStrictEqual([[], [CHILD]]);
      })
  );

  it.effect(
    "frees the slot, releases the workspace and tells the parent without a wake when the model's plan window is closed",
    () =>
      Effect.gen(function* () {
        const { story, ports } = cairnStory({
          models: [
            [SONNET, { _tag: "Unavailable", reason: "plan_window_closed" }],
          ],
        });

        yield* story(
          asSystemActor,
          Story.given(t1, ...launchedHistory(launchT1)),
          Story.given(capacity, new SlotReserved({ threadId: CHILD })),
          Story.when(subagent),
          committed(
            child,
            launchRequestedBy(subagent),
            launchFailed(CHILD, "usage_limit")
          ),
          committed(capacity, new SlotReleased({ threadId: CHILD })),
          Story.state(capacity, { slots: [] })
        ).pipe(withFrozenClock);

        expect({
          released: ports.callsOf("Release").map((call) => call.threadId),
          prepared: ports.callsOf("Prepare"),
          notes: ports
            .callsOf("Note")
            .map((call) => [call.delivery.threadId, call.delivery.wake]),
        }).toStrictEqual({
          released: [CHILD],
          prepared: [],
          notes: [[T1, false]],
        });
      })
  );

  it.effect(
    "compensates a failed open or a failed peer delegation with the matching failure, a delegation only after marking the child launched",
    () =>
      Effect.gen(function* () {
        const local = cairnStory({ failingOpens: [[CHILD, "brain_restart"]] });
        const remote = cairnStory({
          models: [[SONNET, { _tag: "OnPeer", brainId: PEER }]],
          failingPeerLaunches: [CHILD],
        });

        yield* local
          .story(
            asSystemActor,
            Story.given(t1, ...launchedHistory(launchT1)),
            Story.when(subagent),
            committed(
              child,
              launchRequestedBy(subagent),
              launchFailed(CHILD, "brain_restart")
            ),
            committed(t1, autoWakeCounted(1))
          )
          .pipe(withFrozenClock);
        yield* remote
          .story(
            asSystemActor,
            Story.given(t1, ...launchedHistory(launchT1)),
            Story.when(subagent),
            committed(
              child,
              launchRequestedBy(subagent),
              new ThreadLaunched({ workspace: worktree }),
              launchFailed(CHILD, "transport_error")
            ),
            committed(t1, autoWakeCounted(1))
          )
          .pipe(withFrozenClock);

        expect([
          local.ports.callsOf("Release").map((call) => call.threadId),
          remote.ports.callsOf("Release").map((call) => call.threadId),
        ]).toStrictEqual([[CHILD], [CHILD]]);
      })
  );

  it.effect(
    "abandons a subagent stopped while its workspace is prepared, freeing its slot and workspace",
    () =>
      Effect.gen(function* () {
        const { story, ports } = cairnStory();

        stopWhilePreparing(ports, CHILD);

        yield* story(
          asSystemActor,
          Story.given(t1, ...launchedHistory(launchT1)),
          Story.given(capacity, new SlotReserved({ threadId: CHILD })),
          Story.when(subagent),
          committed(
            child,
            launchRequestedBy(subagent),
            new StopRequested({ subagents: "stop" }),
            new WakeHeld({}),
            launchStoppedRun(CHILD)
          ),
          committed(capacity, new SlotReleased({ threadId: CHILD })),
          committed(t1, autoWakeCounted(1))
        ).pipe(withFrozenClock);

        expect({
          opened: ports.callsOf("Open"),
          submitted: ports.callsOf("Submit"),
          released: ports.callsOf("Release").map((call) => call.threadId),
        }).toStrictEqual({ opened: [], submitted: [], released: [CHILD] });
      })
  );
});

const settlingChild = (
  overrides: Parameters<typeof launchSpec>[0] = {},
  origin: Option.Option<BrainId> = Option.none()
) => {
  const launch = childLaunch({ workspace: worktree, ...overrides });

  return [
    launchRequestedBy(launch, origin),
    new ThreadLaunched({ workspace: launch.launch.workspace }),
  ] as const;
};

describe(SettleSubagent, () => {
  it.effect(
    "checks done_when, frees the slot and wakes the parent with the settlement",
    () =>
      Effect.gen(function* () {
        const check = { status: "met" as const, detail: Option.some("ok") };
        const { story, ports } = cairnStory({ doneWhen: Option.some(check) });

        yield* story(
          Story.given(t1, ...launchedHistory(launchT1)),
          Story.given(child, ...settlingChild()),
          Story.given(capacity, new SlotReserved({ threadId: CHILD })),
          Story.when(started(CHILD)),
          committed(child, runStarted(R1)),
          Story.when(settled(CHILD, "completed")),
          committed(child, runSettled(R1, "completed", NO_SPEND)),
          committed(capacity, new SlotReleased({ threadId: CHILD })),
          committed(t1, autoWakeCounted(1)),
          Story.when(settled(CHILD, "completed")),
          committed(child),
          committed(capacity)
        ).pipe(withFrozenClock);

        expect({
          checked: ports
            .callsOf("DoneWhen")
            .map((call) => [call.request.threadId, call.request.runId]),
          notes: ports.callsOf("Note").map((call) => call.delivery),
        }).toStrictEqual({
          checked: [[CHILD, R1]],
          notes: [
            {
              threadId: T1,
              requestId: "settle:child-1:r-1",
              note: {
                _tag: "Settlement",
                childThreadId: CHILD,
                runId: R1,
                outcome: "completed",
                errorClass: Option.none(),
                handEnding: Option.none(),
                corrects: Option.none(),
                check: Option.some(check),
                title: Option.none(),
                workspace: Option.some(worktree),
                summary: Option.none(),
                result: Option.none(),
                resultMissing: false,
                changes: Option.none(),
                errorDetail: Option.none(),
                wakesPaused: false,
                parentStop: Option.none(),
              },
              wake: true,
            },
          ],
        });
      })
  );

  it.effect(
    "holds the wake when the parent holds wakes, has failed, or the child hit a usage limit",
    () =>
      Effect.gen(function* () {
        const held = cairnStory();
        const failedParent = cairnStory();
        const limited = cairnStory();

        yield* held
          .story(
            Story.given(t1, ...launchedHistory(launchT1), new WakeHeld({})),
            Story.given(child, ...settlingChild(), runStarted(R1)),
            Story.when(settled(CHILD, "stopped")),
            committed(child, runSettled(R1, "stopped", NO_SPEND))
          )
          .pipe(withFrozenClock);
        yield* failedParent
          .story(
            Story.given(
              t1,
              ...launchedHistory(launchT1),
              runStarted(R2),
              runSettled(R2, "failed", NO_SPEND)
            ),
            Story.given(child, ...settlingChild(), runStarted(R1)),
            Story.when(settled(CHILD, "completed")),
            committed(child, runSettled(R1, "completed", NO_SPEND))
          )
          .pipe(withFrozenClock);
        yield* limited
          .story(
            Story.given(t1, ...launchedHistory(launchT1)),
            Story.given(child, ...settlingChild(), runStarted(R1)),
            Story.when(settled(CHILD, "failed", Option.some("usage_limit"))),
            committed(
              child,
              runSettled(
                R1,
                "failed",
                NO_SPEND,
                undefined,
                Option.some("usage_limit")
              )
            )
          )
          .pipe(withFrozenClock);

        expect(
          [held, failedParent, limited].map(({ ports }) => ({
            wakes: ports.callsOf("Note").map((call) => call.delivery.wake),
            checks: ports.callsOf("DoneWhen").length,
          }))
        ).toStrictEqual([
          { wakes: [false], checks: 0 },
          { wakes: [false], checks: 1 },
          { wakes: [false], checks: 0 },
        ]);
      })
  );

  it.effect("hands a remote parent its settlement through the peer brain", () =>
    Effect.gen(function* () {
      const { story, ports } = cairnStory();

      yield* story(
        Story.given(
          child,
          ...settlingChild({}, Option.some(PEER)),
          runStarted(R1)
        ),
        Story.when(settled(CHILD, "completed")),
        committed(child, runSettled(R1, "completed", NO_SPEND))
      ).pipe(withFrozenClock);

      expect({
        settled: ports
          .callsOf("PeerSettle")
          .map((call) => [
            call.settlement.brainId,
            call.settlement.parentThreadId,
            call.settlement.delivery.wake,
          ]),
        notes: ports.callsOf("Note"),
      }).toStrictEqual({ settled: [[PEER, T1, true]], notes: [] });
    })
  );
});

const answeredGate = new ApprovalAnswered({
  threadId: T1,
  kind: "tool_gate",
  answer: {
    _tag: "tool_gate",
    decision: "decline",
    note: Option.none(),
    refusedReadOnly: false,
  },
  decider: userDecider,
});

const gateRequested = approvalRequestedBy(requestApproval(A1, T1, toolGate()));

const R3 = RunId.make("r-3");

const settlementsOf = (ports: TestPorts) =>
  ports.callsOf("Note").flatMap((call) =>
    call.delivery.note._tag === "Settlement"
      ? [
          {
            runId: call.delivery.note.runId,
            outcome: call.delivery.note.outcome,
            wake: call.delivery.wake,
          },
        ]
      : []
  );

const workingOn =
  (runId: RunId) =>
  (state: ThreadState): void => {
    expect(
      state._tag === "Thread" ? [state.run.activity, state.run.runId] : []
    ).toStrictEqual(["working", Option.some(runId)]);
  };

describe("a subagent's turn", () => {
  it.effect(
    "settles once, after the run that ends the turn, whichever of a hand-over's start and settle was recorded first",
    () =>
      Effect.gen(function* () {
        const { story, ports } = cairnStory();

        yield* story(
          Story.given(t1, ...launchedHistory(launchT1)),
          Story.given(child, ...settlingChild()),
          Story.given(capacity, new SlotReserved({ threadId: CHILD })),
          Story.when(started(CHILD)),
          committed(child, runStarted(R1)),
          Story.when(started(CHILD, R2)),
          committed(child, runStarted(R2)),
          Story.when(handedOn(CHILD, R1, R2)),
          committed(child, handedOnRun(R1, R2)),
          committed(capacity),
          committed(t1),
          Story.state(child, workingOn(R2)),
          Story.when(handedOn(CHILD, R2, R3)),
          committed(child, handedOnRun(R2, R3)),
          committed(capacity),
          committed(t1),
          Story.state(child, workingOn(R3)),
          Story.when(started(CHILD, R3)),
          committed(child),
          Story.when(settled(CHILD, "completed", Option.none(), R3)),
          committed(child, runSettled(R3, "completed", NO_SPEND)),
          committed(capacity, new SlotReleased({ threadId: CHILD })),
          committed(t1, autoWakeCounted(1))
        ).pipe(withFrozenClock);

        expect({
          checked: ports.callsOf("DoneWhen").map((call) => call.request.runId),
          read: ports.callsOf("ReadOutcome").map((call) => call.runId),
          settlements: settlementsOf(ports),
        }).toStrictEqual({
          checked: [R3],
          read: [R3],
          settlements: [{ runId: R3, outcome: "completed", wake: true }],
        });
      })
  );

  it.effect("settles a stopped or a failed child once, when it ends", () =>
    Effect.forEach(
      [
        ["stopped", Option.none<RunFailureClass>()],
        ["failed", Option.some<RunFailureClass>("provider_error")],
      ] as const,
      ([outcome, errorClass]) =>
        Effect.gen(function* () {
          const { story, ports } = cairnStory();

          yield* story(
            Story.given(t1, ...launchedHistory(launchT1)),
            Story.given(child, ...settlingChild(), runStarted(R1)),
            Story.given(capacity, new SlotReserved({ threadId: CHILD })),
            Story.when(handedOn(CHILD, R1, R2)),
            committed(child, handedOnRun(R1, R2)),
            committed(capacity),
            Story.when(settled(CHILD, outcome, errorClass, R2)),
            committed(
              child,
              runSettled(R2, outcome, NO_SPEND, undefined, errorClass)
            ),
            committed(capacity, new SlotReleased({ threadId: CHILD })),
            committed(t1, autoWakeCounted(1))
          ).pipe(withFrozenClock);

          expect({
            checks: ports.callsOf("DoneWhen").length,
            settlements: settlementsOf(ports),
          }).toStrictEqual({
            checks: 0,
            settlements: [{ runId: R2, outcome, wake: true }],
          });
        }),
      { discard: true }
    )
  );

  it.effect(
    "keeps the slot through a queued follow-up that its turn runs straight into, and settles once after it",
    () =>
      Effect.gen(function* () {
        const { story, ports } = cairnStory();

        yield* story(
          Story.given(t1, ...launchedHistory(launchT1)),
          Story.given(child, ...settlingChild(), runStarted(R1)),
          Story.given(capacity, new SlotReserved({ threadId: CHILD })),
          Story.when(handedOn(CHILD, R1, R2)),
          committed(child, handedOnRun(R1, R2)),
          committed(capacity),
          Story.state(capacity, { slots: [CHILD] }),
          Story.when(settled(CHILD, "completed", Option.none(), R2)),
          committed(child, runSettled(R2, "completed", NO_SPEND)),
          committed(capacity, new SlotReleased({ threadId: CHILD })),
          committed(t1, autoWakeCounted(1)),
          Story.state(capacity, { slots: [] })
        ).pipe(withFrozenClock);

        expect(settlementsOf(ports)).toStrictEqual([
          { runId: R2, outcome: "completed", wake: true },
        ]);
      })
  );

  it.effect(
    "wakes the parent once for each finished turn, and a later turn on a slot it regains settles again",
    () =>
      Effect.gen(function* () {
        const { story, ports } = cairnStory();

        yield* story(
          Story.given(t1, ...launchedHistory(launchT1)),
          Story.given(child, ...settlingChild(), runStarted(R1)),
          Story.given(capacity, new SlotReserved({ threadId: CHILD })),
          Story.when(settled(CHILD, "completed")),
          committed(child, runSettled(R1, "completed", NO_SPEND)),
          committed(capacity, new SlotReleased({ threadId: CHILD })),
          committed(t1, autoWakeCounted(1)),
          Story.when(new ReserveSlot({ threadId: CHILD })),
          committed(capacity, new SlotReserved({ threadId: CHILD })),
          Story.when(started(CHILD, R2)),
          committed(child, runStarted(R2)),
          Story.when(handedOn(CHILD, R2, R3)),
          committed(child, handedOnRun(R2, R3)),
          committed(capacity),
          committed(t1),
          Story.when(settled(CHILD, "completed", Option.none(), R3)),
          committed(child, runSettled(R3, "completed", NO_SPEND)),
          committed(capacity, new SlotReleased({ threadId: CHILD })),
          committed(t1, autoWakeCounted(2))
        ).pipe(withFrozenClock);

        expect(settlementsOf(ports)).toStrictEqual([
          { runId: R1, outcome: "completed", wake: true },
          { runId: R3, outcome: "completed", wake: true },
        ]);
      })
  );

  it.effect(
    "reads a settled run kept before hand-overs were recorded as one that ended the turn",
    () =>
      Effect.gen(function* () {
        const codec = Schema.toCodecJson(RunSettled);
        const stored = yield* Schema.encodeEffect(codec)(
          runSettled(R1, "completed", NO_SPEND)
        );
        const kept = Predicate.isObject(stored)
          ? Object.fromEntries(
              Object.entries(stored).filter(([key]) => key !== "continuedBy")
            )
          : stored;
        const read = yield* Schema.decodeUnknownEffect(codec)(kept);
        const { story, ports } = cairnStory();

        expect({
          storedWithIt: Predicate.isObject(stored) && "continuedBy" in stored,
          read,
        }).toStrictEqual({
          storedWithIt: true,
          read: runSettled(R1, "completed", NO_SPEND),
        });

        yield* story(
          Story.given(t1, ...launchedHistory(launchT1)),
          Story.given(child, ...settlingChild(), runStarted(R1), read),
          Story.given(capacity, new SlotReserved({ threadId: CHILD })),
          Story.state(child, (state) => {
            expect(
              state._tag === "Thread" ? state.run.activity : "absent"
            ).toBe("idle");
          }),
          Story.when(started(CHILD, R2)),
          committed(child, runStarted(R2)),
          Story.when(settled(CHILD, "completed", Option.none(), R2)),
          committed(child, runSettled(R2, "completed", NO_SPEND)),
          committed(capacity, new SlotReleased({ threadId: CHILD })),
          committed(t1, autoWakeCounted(1))
        ).pipe(withFrozenClock);

        expect(settlementsOf(ports)).toStrictEqual([
          { runId: R2, outcome: "completed", wake: true },
        ]);
      })
  );
});

describe("a parent's turn", () => {
  const openQuestion = approvalRequestedBy(
    requestApproval(A2, CHILD, question(), parentRoute(T1))
  );

  it.effect(
    "passes no question up while the parent's runs hand its turn on, and passes it up when the turn ends",
    () =>
      cairnStory()
        .story(
          Story.given(t1, ...launchedHistory(launchT1), runStarted(R1)),
          Story.given(child, ...settlingChild()),
          Story.given(Approval.ref(A2), openQuestion),
          Story.when(handedOn(T1, R1, R2)),
          committed(t1, handedOnRun(R1, R2)),
          committed(Approval.ref(A2)),
          Story.when(
            settled(
              T1,
              "failed",
              Option.some("provider_error"),
              R2,
              Option.some(R3)
            )
          ),
          committed(
            t1,
            runSettled(
              R2,
              "failed",
              NO_SPEND,
              undefined,
              Option.some("provider_error"),
              Option.some(R3)
            )
          ),
          committed(Approval.ref(A2)),
          Story.state(Approval.ref(A2), { route: "parent" }),
          Story.when(settled(T1, "completed", Option.none(), R3)),
          committed(t1, runSettled(R3, "completed", NO_SPEND)),
          committed(
            Approval.ref(A2),
            new ApprovalEscalated({ threadId: CHILD, reason: "run_ended" })
          ),
          Story.state(Approval.ref(A2), { route: "user" })
        )
        .pipe(withFrozenClock)
  );

  it.effect(
    "pushes a top-level thread's turn once, when its last run settles",
    () =>
      Effect.gen(function* () {
        const { story, ports } = cairnStory();

        yield* story(
          ...pushDevice,
          ...p1WithProjectThread(T1),
          Story.given(t1, ...launchedHistory(launchT1), runStarted(R1)),
          Story.when(handedOn(T1, R1, R2)),
          committed(t1, handedOnRun(R1, R2)),
          Story.when(settled(T1, "completed", Option.none(), R2)),
          committed(t1, runSettled(R2, "completed", NO_SPEND))
        ).pipe(withFrozenClock);

        expect(
          ports.callsOf("Push").map((call) => call.delivery.intent)
        ).toStrictEqual([
          {
            _tag: "RunSettled",
            threadId: T1,
            runId: R2,
            outcome: "completed",
          },
        ]);
      })
  );
});

describe(DeliverApprovalSignal, () => {
  it.effect(
    "signals an answered, expired or cancelled approval to its conversation",
    () =>
      Effect.gen(function* () {
        const answered = cairnStory();
        const expired = cairnStory();
        const cancelled = cairnStory();

        yield* answered
          .story(
            asDevice,
            Story.given(a1, gateRequested),
            Story.when(
              new AnswerApproval({
                approvalId: A1,
                answer: answeredGate.answer,
                decider: Option.none(),
              })
            ),
            committed(a1, answeredGate)
          )
          .pipe(withFrozenClock);
        yield* expired
          .story(
            Story.given(a1, gateRequested),
            Story.when(new ExpireApproval({ approvalId: A1 })),
            committed(a1, new ApprovalExpired({ threadId: T1 }))
          )
          .pipe(withFrozenClock);
        yield* cancelled
          .story(
            Story.given(a1, gateRequested),
            Story.when(
              new CancelApproval({ approvalId: A1, reason: "superseded" })
            ),
            committed(
              a1,
              new ApprovalCancelled({ threadId: T1, reason: "superseded" })
            )
          )
          .pipe(withFrozenClock);

        expect(
          [answered, expired, cancelled].flatMap(({ ports }) =>
            ports
              .callsOf("Signal")
              .map((call) => [
                call.request.threadId,
                call.request.key,
                call.request.signal,
              ])
          )
        ).toStrictEqual([
          [
            T1,
            "Approval/a-1:2:signal",
            {
              _tag: "Answered",
              kind: "tool_gate",
              answer: answeredGate.answer,
            },
          ],
          [T1, "Approval/a-1:2:signal", { _tag: "Expired" }],
          [
            T1,
            "Approval/a-1:2:signal",
            { _tag: "Cancelled", reason: "superseded" },
          ],
        ]);
      })
  );

  it.effect(
    "settles a delivered, duplicate or closed signal on the first try",
    () =>
      Effect.forEach(
        ["delivered", "duplicate", "closed"] as const,
        (outcome) =>
          Effect.gen(function* () {
            const { story, ports } = cairnStory({ signalOutcomes: [outcome] });

            yield* story(
              Story.given(a1, gateRequested),
              Story.when(new ExpireApproval({ approvalId: A1 })),
              committed(a1, new ApprovalExpired({ threadId: T1 }))
            ).pipe(withFrozenClock);

            expect(
              ports.callsOf("Signal").map((call) => call.outcome)
            ).toStrictEqual([outcome]);
          }),
        { discard: true }
      )
  );

  it.effect(
    "delivers an invalid or unknown signal again until it settles",
    () =>
      Effect.gen(function* () {
        const outcomes: ReadonlyArray<ApprovalSignalOutcome> = [
          "invalid",
          "not_found",
          "delivered",
        ];
        const { story, ports } = cairnStory({ signalOutcomes: outcomes });

        yield* story(
          Story.given(a1, gateRequested),
          Story.when(new ExpireApproval({ approvalId: A1 })),
          committed(a1, new ApprovalExpired({ threadId: T1 }))
        ).pipe(withFrozenClock);

        expect(
          ports
            .callsOf("Signal")
            .map((call) => [call.outcome, call.request.key])
        ).toStrictEqual(
          outcomes.map((outcome) => [outcome, "Approval/a-1:2:signal"])
        );
      })
  );

  it.effect(
    "never signals a brief or budget raise, which park no harness task, and signals goal criteria, whose propose_goal call waits",
    () =>
      Effect.gen(function* () {
        const payloads: ReadonlyArray<ApprovalPayload> = [
          brief(),
          budgetRaise(NO_LIMIT_BUDGET, NO_LIMIT_BUDGET),
          goalCriteria(),
        ];
        const cancelled = yield* Effect.forEach(payloads, (payload) =>
          Effect.gen(function* () {
            const { story, ports } = cairnStory();

            yield* story(
              Story.given(
                a1,
                approvalRequestedBy(requestApproval(A1, T1, payload))
              ),
              Story.when(
                new CancelApproval({ approvalId: A1, reason: "superseded" })
              ),
              committed(
                a1,
                new ApprovalCancelled({ threadId: T1, reason: "superseded" })
              )
            ).pipe(withFrozenClock);

            return ports.callsOf("Signal").length;
          })
        );
        const answered = cairnStory();
        const declined = {
          _tag: "subagent_brief" as const,
          decision: "decline" as const,
          note: Option.none(),
          budget: Option.none(),
        };

        yield* answered
          .story(
            asDevice,
            Story.given(
              a1,
              approvalRequestedBy(requestApproval(A1, T1, brief()))
            ),
            Story.when(
              new AnswerApproval({
                approvalId: A1,
                answer: declined,
                decider: Option.none(),
              })
            ),
            committed(
              a1,
              new ApprovalAnswered({
                threadId: T1,
                kind: "subagent_brief",
                answer: declined,
                decider: userDecider,
              })
            )
          )
          .pipe(withFrozenClock);

        expect({
          cancelled,
          answered: answered.ports.callsOf("Signal").length,
        }).toStrictEqual({ cancelled: [0, 0, 1], answered: 0 });
      })
  );

  it.effect(
    "signals a settled workflow launch to the workflow_plan call that waits on it",
    () =>
      Effect.gen(function* () {
        const { story, ports } = cairnStory();

        yield* story(
          Story.given(
            a1,
            approvalRequestedBy(requestApproval(A1, T1, workflowLaunch()))
          ),
          Story.when(
            new CancelApproval({ approvalId: A1, reason: "superseded" })
          ),
          committed(
            a1,
            new ApprovalCancelled({ threadId: T1, reason: "superseded" })
          )
        ).pipe(withFrozenClock);

        expect(
          ports.callsOf("Signal").map((call) => call.request.signal)
        ).toStrictEqual([{ _tag: "Cancelled", reason: "superseded" }]);
      })
  );
});

describe(ApplyModelChange, () => {
  it.effect("carries a thread's changed model to its conversation", () =>
    Effect.gen(function* () {
      const { story, ports } = cairnStory();

      yield* story(
        asDevice,
        Story.given(t1, ...launchedHistory(launchT1)),
        Story.when(new SetModel({ threadId: T1, model: HAIKU })),
        committed(t1, new ModelChanged({ model: Option.some(HAIKU) })),
        committed(settings, new LastUsedModelRecorded({ model: HAIKU }))
      ).pipe(withFrozenClock);

      expect(
        ports.callsOf("SetModel").map((call) => call.choice)
      ).toStrictEqual([
        { threadId: T1, lineage: Option.none(), model: Option.some(HAIKU) },
      ]);
    })
  );

  it.effect("leaves a thread a peer brain runs on that brain's model", () =>
    Effect.gen(function* () {
      const { story, ports } = cairnStory({ placements: [[T1, PEER]] });

      yield* story(
        asDevice,
        Story.given(t1, ...launchedHistory(launchT1)),
        Story.when(new SetModel({ threadId: T1, model: HAIKU })),
        committed(t1, new ModelChanged({ model: Option.some(HAIKU) })),
        committed(settings, new LastUsedModelRecorded({ model: HAIKU }))
      ).pipe(withFrozenClock);

      expect(ports.callsOf("SetModel")).toStrictEqual([]);
    })
  );
});

describe(TrackLastUsedModel, () => {
  it.effect(
    "remembers a top-level launch's model and a changed model, thinking level and all",
    () =>
      cairnStory()
        .story(
          asSystemActor,
          Story.when(launchT1),
          committed(settings, sonnetRecorded),
          committed(
            t1,
            launchRequestedBy(launchT1),
            new ThreadLaunched({ workspace: launchT1.launch.workspace })
          ),
          asDevice,
          Story.when(new SetModel({ threadId: T1, model: OPUS_HIGH })),
          committed(t1, new ModelChanged({ model: Option.some(OPUS_HIGH) })),
          committed(settings, new LastUsedModelRecorded({ model: OPUS_HIGH })),
          Story.state(settings, (state) => {
            expect(state.lastUsedModel).toStrictEqual(Option.some(OPUS_HIGH));
          })
        )
        .pipe(withFrozenClock)
  );

  it.effect(
    "leaves the last used model alone for a subagent's or workflow node's launch and a thread a peer brain started",
    () => {
      const nodeLaunch = requestLaunch(
        T2,
        P1,
        launchSpec({ model: Option.some(HAIKU) }),
        Option.some({
          parentThreadId: T1,
          rootThreadId: T1,
          relation: "workflow_node",
        })
      );
      const fromPeer = requestLaunch(
        T3,
        P1,
        launchSpec({ model: Option.some(OPUS) }),
        Option.some(subagentOf(T1))
      );

      return cairnStory()
        .story(
          Story.given(settings, sonnetRecorded),
          Story.given(t1, ...launchedHistory(launchT1)),
          Story.given(
            Thread.ref(T3),
            ...launchedHistory(fromPeer, Option.some(PEER))
          ),
          asSystemActor,
          Story.when(nodeLaunch),
          committed(
            t2,
            launchRequestedBy(nodeLaunch),
            new ThreadLaunched({ workspace: nodeLaunch.launch.workspace })
          ),
          asPeer,
          Story.when(new SetModel({ threadId: T3, model: HAIKU })),
          committed(
            Thread.ref(T3),
            new ModelChanged({ model: Option.some(HAIKU) })
          ),
          committed(settings),
          Story.state(settings, (state) => {
            expect(state.lastUsedModel).toStrictEqual(Option.some(SONNET));
          })
        )
        .pipe(withFrozenClock);
    }
  );
});

describe(ExecuteStop, () => {
  it.effect(
    "aborts the conversation, fires the bridge stop, cancels pending approvals and stops live children",
    () =>
      Effect.gen(function* () {
        const { story, ports } = cairnStory();

        yield* story(
          asDevice,
          Story.given(t1, ...launchedHistory(launchT1)),
          Story.given(child, ...settlingChild(), runStarted(R1)),
          Story.given(a1, gateRequested),
          Story.when(new RequestStop({ threadId: T1, subagents: "stop" })),
          committed(
            t1,
            new StopRequested({ subagents: "stop" }),
            new WakeHeld({})
          ),
          committed(
            a1,
            new ApprovalCancelled({ threadId: T1, reason: "run_stopped" })
          ),
          committed(
            child,
            new StopRequested({ subagents: "stop" }),
            new WakeHeld({})
          )
        ).pipe(withFrozenClock);

        expect({
          aborted: ports
            .callsOf("Abort")
            .map((call) => [call.threadId, call.scope]),
          bridged: ports.callsOf("BridgeStop").map((call) => call.threadId),
          signals: ports.callsOf("Signal").map((call) => call.request.signal),
        }).toStrictEqual({
          aborted: [
            [T1, { _tag: "Conversation", keepQueue: true }],
            [CHILD, { _tag: "Conversation", keepQueue: true }],
          ],
          bridged: [T1, CHILD],
          signals: [{ _tag: "Cancelled", reason: "run_stopped" }],
        });
      })
  );

  it.effect("keeps live children running when the stop keeps them", () =>
    Effect.gen(function* () {
      const { story, ports } = cairnStory();

      yield* story(
        asDevice,
        Story.given(t1, ...launchedHistory(launchT1)),
        Story.given(child, ...settlingChild(), runStarted(R1)),
        Story.when(new RequestStop({ threadId: T1, subagents: "keep" })),
        committed(t1, new StopRequested({ subagents: "keep" })),
        committed(child)
      ).pipe(withFrozenClock);

      expect(ports.callsOf("Abort").map((call) => call.threadId)).toStrictEqual(
        [T1]
      );
    })
  );

  it.effect("asks the peer brain that runs the thread to stop it", () =>
    Effect.gen(function* () {
      const { story, ports } = cairnStory({ placements: [[T1, PEER]] });

      yield* story(
        asDevice,
        Story.given(t1, ...launchedHistory(launchT1)),
        Story.when(new RequestStop({ threadId: T1, subagents: "stop" })),
        committed(
          t1,
          new StopRequested({ subagents: "stop" }),
          new WakeHeld({})
        )
      ).pipe(withFrozenClock);

      expect({
        stopped: ports
          .callsOf("PeerStop")
          .map((call) => [call.brainId, call.threadId, call.subagents]),
        aborted: ports.callsOf("Abort"),
        bridged: ports.callsOf("BridgeStop"),
      }).toStrictEqual({
        stopped: [[PEER, T1, "stop"]],
        aborted: [],
        bridged: [],
      });
    })
  );

  it.effect(
    "carries a stop down through a child to its own live subagent",
    () =>
      Effect.gen(function* () {
        const { story, ports } = cairnStory();
        const grandchild = Thread.ref(GRANDCHILD);
        const grandchildLaunch = requestLaunch(
          GRANDCHILD,
          P1,
          launchSpec({ workspace: worktree }),
          Option.some(subagentOf(CHILD))
        );

        yield* story(
          asDevice,
          Story.given(t1, ...launchedHistory(launchT1)),
          Story.given(child, ...settlingChild(), runStarted(R1)),
          Story.given(
            grandchild,
            launchRequestedBy(grandchildLaunch),
            new ThreadLaunched({ workspace: worktree }),
            runStarted(R2)
          ),
          Story.when(new RequestStop({ threadId: T1, subagents: "stop" })),
          committed(
            t1,
            new StopRequested({ subagents: "stop" }),
            new WakeHeld({})
          ),
          committed(
            child,
            new StopRequested({ subagents: "stop" }),
            new WakeHeld({})
          ),
          committed(
            grandchild,
            new StopRequested({ subagents: "stop" }),
            new WakeHeld({})
          )
        ).pipe(withFrozenClock);

        expect(
          ports.callsOf("Abort").map((call) => call.threadId)
        ).toStrictEqual([T1, CHILD, GRANDCHILD]);
      })
  );
});

describe(ExecuteWorkflowStop, () => {
  const launchGate = approvalRequestedBy(
    requestApproval(A1, T1, {
      _tag: "workflow_launch",
      workflowId: W1,
      scriptHash: envelopeOf().scriptHash,
      nodeCount: 1,
      budget: envelopeOf().budget,
      plan: Option.none(),
    })
  );

  it.effect(
    "stops a running workflow: aborts its script and stops its live node children, once",
    () =>
      Effect.gen(function* () {
        const { story, ports } = cairnStory();

        yield* story(
          ...runningWorkflow,
          asDevice,
          Story.when(new StopWorkflow({ workflowId: W1 })),
          committed(
            Workflow.ref(W1),
            new WorkflowStopped({
              threadId: T1,
              approvalId: A1,
              started: true,
            })
          ),
          committed(
            child,
            new StopRequested({ subagents: "stop" }),
            new WakeHeld({})
          ),
          Story.state(Workflow.ref(W1), { status: "stopped" }),
          Story.when(new StopWorkflow({ workflowId: W1 })),
          committed(Workflow.ref(W1))
        ).pipe(withFrozenClock);

        expect(
          ports.callsOf("Abort").map((call) => [call.threadId, call.scope])
        ).toStrictEqual([
          [T1, { _tag: "WorkflowScript", workflowId: W1 }],
          [CHILD, { _tag: "Conversation", keepQueue: true }],
        ]);
      })
  );

  it.effect(
    "stops a proposed workflow by cancelling its waiting launch approval, with no script to abort",
    () =>
      Effect.gen(function* () {
        const { story, ports } = cairnStory();

        yield* story(
          asDevice,
          Story.given(t1, ...launchedHistory(launchT1), runStarted(R1)),
          Story.given(a1, launchGate),
          Story.given(
            Workflow.ref(W1),
            workflowProposedBy(proposeWorkflow(W1, T1))
          ),
          Story.when(new StopWorkflow({ workflowId: W1 })),
          committed(
            Workflow.ref(W1),
            new WorkflowStopped({
              threadId: T1,
              approvalId: A1,
              started: false,
            })
          ),
          committed(
            a1,
            new ApprovalCancelled({ threadId: T1, reason: "run_stopped" })
          )
        ).pipe(withFrozenClock);

        expect(ports.callsOf("Abort")).toStrictEqual([]);
      })
  );

  it.effect("stops a node by stopping its child thread", () =>
    Effect.gen(function* () {
      const { story, ports } = cairnStory();

      yield* story(
        ...runningWorkflow,
        asDevice,
        Story.when(new StopNode({ workflowId: W1, nodeId: N1 })),
        committed(Workflow.ref(W1), new NodeStopped({ nodeId: N1 })),
        committed(
          child,
          new StopRequested({ subagents: "stop" }),
          new WakeHeld({})
        )
      ).pipe(withFrozenClock);

      expect(
        ports.callsOf("Abort").map((call) => [call.threadId, call.scope])
      ).toStrictEqual([[CHILD, { _tag: "Conversation", keepQueue: true }]]);
    })
  );

  it.effect(
    "refuses to stop an ended workflow, and refuses a peer brain the workflow's thread does not come from",
    () =>
      cairnStory()
        .story(
          Story.given(t1, ...launchedHistory(launchT1)),
          Story.given(
            Workflow.ref(W1),
            workflowProposedBy(proposeWorkflow(W1, T1)),
            new WorkflowDeclined({ reason: "user_declined" })
          ),
          Story.given(
            Workflow.ref(W2),
            workflowProposedBy(proposeWorkflow(W2, T1, envelopeOf(), R1, A2))
          ),
          Story.given(
            Workflow.ref(W3),
            workflowProposedBy(
              proposeWorkflow(
                W3,
                T1,
                envelopeOf(),
                R1,
                A3,
                ["Plan"],
                Option.some(PEER)
              )
            )
          ),
          asDevice,
          Story.when(new StopWorkflow({ workflowId: W1 })),
          Story.rejected(
            new InvalidWorkflowTransition({
              workflowId: W1,
              status: "declined",
              transition: "stop",
            })
          ),
          asPeer,
          Story.when(new StopWorkflow({ workflowId: W2 })),
          Story.rejected(new Forbidden({ reason: "peer_scope" })),
          Story.when(new StopNode({ workflowId: W2, nodeId: N1 })),
          Story.rejected(new Forbidden({ reason: "peer_scope" })),
          Story.when(new StopWorkflow({ workflowId: W3 })),
          committed(
            Workflow.ref(W3),
            new WorkflowStopped({
              threadId: T1,
              approvalId: A3,
              started: false,
            })
          )
        )
        .pipe(withFrozenClock)
  );
});

describe(EscalateOpenQuestions, () => {
  const openQuestion = approvalRequestedBy(
    requestApproval(A2, CHILD, question(), parentRoute(T1))
  );
  const parentGate = approvalRequestedBy(
    requestApproval(A3, CHILD, toolGate(), parentRoute(T1))
  );

  it.effect(
    "passes a child's open question to the user with the reason the parent's run ended",
    () =>
      Effect.forEach(
        [
          ["completed", "run_ended"],
          ["stopped", "parent_stopped"],
          ["failed", "parent_failed"],
        ] as const,
        ([outcome, reason]) =>
          cairnStory()
            .story(
              Story.given(t1, ...launchedHistory(launchT1), runStarted(R1)),
              Story.given(child, ...settlingChild()),
              Story.given(Approval.ref(A2), openQuestion),
              Story.given(Approval.ref(A3), parentGate),
              Story.when(settled(T1, outcome)),
              committed(t1, runSettled(R1, outcome, NO_SPEND)),
              committed(
                Approval.ref(A2),
                new ApprovalEscalated({ threadId: CHILD, reason })
              ),
              committed(Approval.ref(A3)),
              Story.state(Approval.ref(A2), { route: "user" })
            )
            .pipe(withFrozenClock),
        { discard: true }
      )
  );

  it.effect("leaves questions alone while the parent keeps working", () =>
    cairnStory()
      .story(
        Story.given(t1, ...launchedHistory(launchT1)),
        Story.given(child, ...settlingChild()),
        Story.given(Approval.ref(A2), openQuestion),
        Story.when(started(T1)),
        committed(t1, runStarted(R1)),
        committed(Approval.ref(A2))
      )
      .pipe(withFrozenClock)
  );
});

const spentAt = (listMicros: number) => ({
  tokens: 0,
  listMicros,
  unpricedTokens: 0,
});

const nodeChild = childLaunch(
  { workspace: worktree },
  {
    parentThreadId: T1,
    rootThreadId: T1,
    relation: "workflow_node",
  }
);

const runningWorkflow = [
  Story.given(t1, ...launchedHistory(launchT1)),
  Story.given(child, ...launchedHistory(nodeChild), runStarted(R2)),
  Story.given(
    Workflow.ref(W1),
    workflowProposedBy(proposeWorkflow(W1, T1)),
    new WorkflowApproved({
      budget: envelopeOf().budget,
      runOnOne: false,
      decider: userDecider,
    }),
    new WorkflowStarted({ runId: R1 }),
    new NodeReserved({
      nodeId: N1,
      phase: Option.none(),
      label: "node",
      model: HAIKU,
      write: false,
      mode: "auto",
      briefId: Option.none(),
    }),
    new NodeSettled({
      nodeId: N1,
      status: "running",
      childThreadId: Option.some(CHILD),
    })
  ),
] as const;

const spendOnN1 = (listMicros: number) =>
  new RecordSpend({
    workflowId: W1,
    nodeId: N1,
    receipt: receiptOf(0, listMicros),
  });

describe(WorkflowBudgetGuard, () => {
  it.effect(
    "leaves a passive notice and tells push devices past the soft line",
    () =>
      Effect.gen(function* () {
        const { story, ports } = cairnStory();

        yield* story(
          ...pushDevice,
          ...runningWorkflow,
          Story.when(spendOnN1(800)),
          committed(
            Workflow.ref(W1),
            new SpendRecorded({
              nodeId: N1,
              receipt: receiptOf(0, 800),
              nodeSpentAfter: spentAt(800),
              spentAfter: spentAt(800),
            }),
            new BudgetThresholdCrossed({
              threadId: T1,
              line: "soft",
              budget: envelopeOf().budget,
              spent: spentAt(800),
            })
          ),
          committed(child)
        ).pipe(withFrozenClock);

        expect({
          notes: ports
            .callsOf("Note")
            .map((call) => [
              call.delivery.threadId,
              call.delivery.note._tag,
              call.delivery.wake,
            ]),
          pushes: ports.callsOf("Push").map((call) => call.delivery.intent),
          aborted: ports.callsOf("Abort"),
        }).toStrictEqual({
          notes: [[T1, "BudgetNotice", false]],
          pushes: [
            {
              _tag: "BudgetLineCrossed",
              workflowId: W1,
              threadId: T1,
              line: "soft",
            },
          ],
          aborted: [],
        });
      })
  );

  it.effect(
    "past the hard line, aborts the script and stops live node children before it tells push devices",
    () =>
      Effect.gen(function* () {
        const { story, ports } = cairnStory();
        const spent = spentAt(1000);

        yield* story(
          ...pushDevice,
          ...runningWorkflow,
          Story.when(spendOnN1(1000)),
          committed(
            Workflow.ref(W1),
            new SpendRecorded({
              nodeId: N1,
              receipt: receiptOf(0, 1000),
              nodeSpentAfter: spent,
              spentAfter: spent,
            }),
            new BudgetThresholdCrossed({
              threadId: T1,
              line: "soft",
              budget: envelopeOf().budget,
              spent,
            }),
            new BudgetThresholdCrossed({
              threadId: T1,
              line: "hard",
              budget: envelopeOf().budget,
              spent,
            })
          ),
          committed(
            child,
            new StopRequested({ subagents: "stop" }),
            new WakeHeld({})
          )
        ).pipe(withFrozenClock);

        expect({
          aborted: ports
            .callsOf("Abort")
            .map((call) => [call.threadId, call.scope]),
          notes: ports.callsOf("Note").map((call) => call.delivery.note._tag),
          pushes: ports
            .callsOf("Push")
            .map((call) => [
              call.delivery.intent._tag === "BudgetLineCrossed" &&
                call.delivery.intent.line,
              call.delivery.dedupeKey,
            ]),
          hardLine: ports
            .calls()
            .flatMap((call) =>
              (call._tag === "Abort" && call.scope._tag === "WorkflowScript") ||
              (call._tag === "Push" &&
                call.delivery.intent._tag === "BudgetLineCrossed" &&
                call.delivery.intent.line === "hard")
                ? [call._tag]
                : []
            ),
        }).toStrictEqual({
          aborted: [
            [T1, { _tag: "WorkflowScript", workflowId: W1 }],
            [CHILD, { _tag: "Conversation", keepQueue: true }],
          ],
          notes: ["BudgetNotice"],
          pushes: [
            ["soft", "Workflow/w-1:7:budget-push"],
            ["hard", "Workflow/w-1:8:budget-push"],
          ],
          hardLine: ["Abort", "Push"],
        });
      })
  );
});

describe(LaunchRunWatcher, () => {
  it.effect(
    "declines the workflows a settled run never began and cancels a waiting launch approval",
    () =>
      Effect.gen(function* () {
        const { story, ports } = cairnStory();

        yield* story(
          Story.given(t1, ...launchedHistory(launchT1), runStarted(R1)),
          Story.given(
            a1,
            approvalRequestedBy(
              requestApproval(A1, T1, {
                _tag: "workflow_launch",
                workflowId: W1,
                scriptHash: envelopeOf().scriptHash,
                nodeCount: 1,
                budget: envelopeOf().budget,
                plan: Option.none(),
              })
            )
          ),
          Story.given(
            Workflow.ref(W1),
            workflowProposedBy(proposeWorkflow(W1, T1))
          ),
          Story.given(
            Workflow.ref(W2),
            workflowProposedBy(proposeWorkflow(W2, T1, envelopeOf(), R1, A2)),
            new WorkflowApproved({
              budget: envelopeOf().budget,
              runOnOne: false,
              decider: userDecider,
            })
          ),
          Story.given(
            Workflow.ref(W3),
            workflowProposedBy(proposeWorkflow(W3, T1, envelopeOf(), R1, A3)),
            new WorkflowApproved({
              budget: envelopeOf().budget,
              runOnOne: false,
              decider: userDecider,
            }),
            new WorkflowStarted({ runId: R1 })
          ),
          Story.when(settled(T1, "completed")),
          committed(t1, runSettled(R1, "completed", NO_SPEND)),
          committed(
            Workflow.ref(W1),
            new WorkflowDeclined({ reason: "run_stopped" })
          ),
          committed(
            Workflow.ref(W2),
            new WorkflowDeclined({ reason: "run_stopped" })
          ),
          committed(Workflow.ref(W3)),
          committed(
            a1,
            new ApprovalCancelled({ threadId: T1, reason: "run_stopped" })
          )
        ).pipe(withFrozenClock);

        expect(
          ports.callsOf("Signal").map((call) => call.request.signal)
        ).toStrictEqual([{ _tag: "Cancelled", reason: "run_stopped" }]);
      })
  );

  it.effect("leaves another run's workflows alone", () =>
    cairnStory()
      .story(
        Story.given(t1, ...launchedHistory(launchT1), runStarted(R2)),
        Story.given(
          Workflow.ref(W1),
          workflowProposedBy(proposeWorkflow(W1, T1))
        ),
        Story.when(settled(T1, "completed", Option.none(), R2)),
        committed(t1, runSettled(R2, "completed", NO_SPEND)),
        committed(Workflow.ref(W1)),
        Story.state(Workflow.ref(W1), { status: "proposed" })
      )
      .pipe(withFrozenClock)
  );
});

describe(BriefExpiry, () => {
  const briefRequest = requestApproval(A1, T1, brief());

  it.effect("expires a brief nobody answered after seven days", () =>
    Effect.gen(function* () {
      const { story, ports } = cairnStory();

      yield* story(
        Story.when(briefRequest),
        committed(a1, approvalRequestedBy(briefRequest)),
        Story.advance("6 days"),
        committed(a1),
        Story.advance("1 day"),
        committed(a1, new ApprovalExpired({ threadId: T1 })),
        Story.state(a1, { status: "expired" })
      ).pipe(withFrozenClock);

      expect(
        ports.callsOf("Signal").map((call) => call.request.signal)
      ).toStrictEqual([]);
    })
  );

  it.effect("leaves an answered brief answered when its expiry comes", () =>
    cairnStory()
      .story(
        asDevice,
        Story.when(briefRequest),
        committed(a1, approvalRequestedBy(briefRequest)),
        Story.when(
          new AnswerApproval({
            approvalId: A1,
            answer: {
              _tag: "subagent_brief",
              decision: "decline",
              note: Option.none(),
              budget: Option.none(),
            },
            decider: Option.none(),
          })
        ),
        committed(
          a1,
          new ApprovalAnswered({
            threadId: T1,
            kind: "subagent_brief",
            answer: {
              _tag: "subagent_brief",
              decision: "decline",
              note: Option.none(),
              budget: Option.none(),
            },
            decider: userDecider,
          })
        ),
        Story.advance("7 days"),
        committed(a1),
        Story.state(a1, { status: "answered" })
      )
      .pipe(withFrozenClock)
  );

  it.effect("schedules nothing for an approval that is not a brief", () =>
    cairnStory()
      .story(
        Story.when(requestApproval(A1, T1, toolGate())),
        committed(a1, gateRequested),
        Story.advance("8 days"),
        committed(a1),
        Story.state(a1, { status: "pending" })
      )
      .pipe(withFrozenClock)
  );
});

const pushesWhenSettledDuringAnOutage = (
  settle: AnswerApproval | CancelApproval,
  settlement: ApprovalAnswered | ApprovalCancelled,
  actor: Actor
) =>
  Effect.gen(function* () {
    const { story, ports } = cairnStory();
    const childRequest = requestApproval(A1, CHILD, toolGate(), userRoute(T1));

    ports.duringCall("Push", () =>
      ports.callsOf("Push").length > 1
        ? Effect.void
        : Effect.serviceOption(Approval).pipe(
            Effect.flatMap(
              Option.match({
                onNone: () => Effect.die("no approval client in a port call"),
                onSome: (approvals) =>
                  approvals
                    .send(settle)
                    .pipe(
                      Effect.provideService(CurrentActor, actor),
                      Effect.orDie
                    ),
              })
            ),
            Effect.andThen(Effect.die("the push service is down"))
          )
    );

    yield* story(
      ...pushDevice,
      ...p1WithProjectThread(T1),
      Story.given(t1, ...launchedHistory(launchT1)),
      Story.given(child, ...settlingChild(), runStarted(R1)),
      Story.when(childRequest),
      committed(a1, approvalRequestedBy(childRequest)),
      committed(a1, settlement)
    ).pipe(withFrozenClock);

    return ports.callsOf("Push").length;
  });

describe(PushNotifier, () => {
  it.effect(
    "pushes a child's request under its root, and nothing when the child's run settles",
    () =>
      Effect.gen(function* () {
        const { story, ports } = cairnStory();
        const childRequest = requestApproval(
          A1,
          CHILD,
          toolGate(),
          userRoute(T1)
        );

        yield* story(
          ...pushDevice,
          ...p1WithProjectThread(T1),
          Story.given(t1, ...launchedHistory(launchT1)),
          Story.given(child, ...settlingChild(), runStarted(R1)),
          Story.when(childRequest),
          committed(a1, approvalRequestedBy(childRequest)),
          Story.when(settled(CHILD, "completed")),
          committed(child, runSettled(R1, "completed", NO_SPEND)),
          committed(t1, autoWakeCounted(1))
        ).pipe(withFrozenClock);

        expect(
          ports
            .callsOf("Push")
            .map((call) => [
              call.delivery.dedupeKey,
              call.delivery.deviceIds,
              call.delivery.groupThreadId,
              call.delivery.badge,
              call.delivery.intent,
            ])
        ).toStrictEqual([
          [
            "ApprovalIndexView/a-1:1:push",
            [DEVICE],
            T1,
            1,
            {
              _tag: "ApprovalWaiting",
              approvalId: A1,
              threadId: CHILD,
              kind: "tool_gate",
              fromChild: true,
            },
          ],
        ]);
      })
  );

  it.effect(
    "badges the Needs you count: a tree's requests count once on its root, and an archived earlier thread's never",
    () =>
      Effect.gen(function* () {
        const { story, ports } = cairnStory();
        const childRequest = requestApproval(
          A1,
          CHILD,
          toolGate(),
          userRoute(T1)
        );
        const rootRequest = requestApproval(A2, T1, question());
        const earlierRequest = requestApproval(A3, T2, toolGate());

        yield* story(
          ...pushDevice,
          Story.given(t2, ...launchedHistory(requestLaunch(T2))),
          ...p1WithProjectThread(T2),
          Story.given(t1, ...launchedHistory(launchT1)),
          Story.given(
            Project.ref(P1),
            new ProjectThreadBound({
              threadId: T1,
              replaces: Option.some(T2),
            })
          ),
          Story.given(t2, new ThreadArchived({})),
          Story.given(child, ...settlingChild()),
          Story.when(childRequest),
          committed(a1, approvalRequestedBy(childRequest)),
          Story.when(rootRequest),
          committed(Approval.ref(A2), approvalRequestedBy(rootRequest)),
          Story.when(earlierRequest),
          committed(Approval.ref(A3), approvalRequestedBy(earlierRequest))
        ).pipe(withFrozenClock);

        expect(
          ports
            .callsOf("Push")
            .map((call) => [call.delivery.intent._tag, call.delivery.badge])
        ).toStrictEqual([
          ["ApprovalWaiting", 1],
          ["ApprovalWaiting", 1],
          ["ApprovalWaiting", 1],
        ]);
      })
  );

  it.effect(
    "pushes a top-level thread's settled run with a stable dedupe key",
    () =>
      Effect.gen(function* () {
        const { story, ports } = cairnStory();

        yield* story(
          ...pushDevice,
          ...p1WithProjectThread(T1),
          Story.given(t1, ...launchedHistory(launchT1), runStarted(R1)),
          Story.when(settled(T1, "completed")),
          committed(t1, runSettled(R1, "completed", NO_SPEND))
        ).pipe(withFrozenClock);

        expect(
          ports
            .callsOf("Push")
            .map((call) => [
              call.delivery.dedupeKey,
              call.delivery.badge,
              call.delivery.intent,
            ])
        ).toStrictEqual([
          [
            "ThreadIndexView/t-1:4:push",
            1,
            {
              _tag: "RunSettled",
              threadId: T1,
              runId: R1,
              outcome: "completed",
            },
          ],
        ]);
      })
  );

  it.effect(
    "pushes a parent's question only once it escalates to the user",
    () =>
      Effect.gen(function* () {
        const { story, ports } = cairnStory();
        const childQuestion = requestApproval(
          A2,
          CHILD,
          question(),
          parentRoute(T1)
        );

        yield* story(
          ...pushDevice,
          Story.given(t1, ...launchedHistory(launchT1), runStarted(R2)),
          Story.given(child, ...settlingChild()),
          Story.when(childQuestion),
          committed(Approval.ref(A2), approvalRequestedBy(childQuestion)),
          Story.when(settled(T1, "stopped", Option.none(), R2)),
          committed(t1, runSettled(R2, "stopped", NO_SPEND)),
          committed(
            Approval.ref(A2),
            new ApprovalEscalated({
              threadId: CHILD,
              reason: "parent_stopped",
            })
          )
        ).pipe(withFrozenClock);

        expect(
          ports.callsOf("Push").map((call) => call.delivery.intent._tag)
        ).toStrictEqual(["RunSettled", "ApprovalWaiting"]);
      })
  );

  it.effect(
    "does not push a request again once it settled while its push was failing",
    () =>
      Effect.gen(function* () {
        expect([
          yield* pushesWhenSettledDuringAnOutage(
            new AnswerApproval({
              approvalId: A1,
              answer: answeredGate.answer,
              decider: Option.none(),
            }),
            new ApprovalAnswered({
              threadId: CHILD,
              kind: "tool_gate",
              answer: answeredGate.answer,
              decider: userDecider,
            }),
            deviceActor
          ),
          yield* pushesWhenSettledDuringAnOutage(
            new CancelApproval({ approvalId: A1, reason: "run_stopped" }),
            new ApprovalCancelled({ threadId: CHILD, reason: "run_stopped" }),
            systemActor
          ),
        ]).toStrictEqual([1, 1]);
      })
  );

  it.effect("pushes nothing when no device takes push", () =>
    Effect.gen(function* () {
      const { story, ports } = cairnStory();
      const request = requestApproval(A1, T1, toolGate());

      yield* story(
        Story.given(t1, ...launchedHistory(launchT1)),
        Story.when(request),
        committed(a1, approvalRequestedBy(request))
      ).pipe(withFrozenClock);

      expect(ports.callsOf("Push")).toStrictEqual([]);
    })
  );
});

describe("a launched thread's role and first input", () => {
  const scratchLaunch = requestLaunch(T2, SCRATCH, launchSpec());
  const briefed = new RequestLaunch({
    threadId: CHILD,
    projectId: P1,
    lineage: Option.some(subagentOf(T1)),
    launch: launchSpec({ workspace: worktree }),
    initialPrompt: Option.some("Look into it"),
    doneWhen: Option.some("pnpm test"),
  });

  it.effect(
    "opens a project, scratch or child conversation with the role its lineage and project give it",
    () =>
      Effect.gen(function* () {
        const { story, ports } = cairnStory();

        yield* story(
          asSystemActor,
          ...p1WithProjectThread(T1),
          Story.given(
            Project.ref(SCRATCH),
            new ProjectAdded({
              title: "Scratch",
              root: "/srv/scratch",
              isScratch: true,
            })
          ),
          Story.when(launchT1),
          committed(settings, sonnetRecorded),
          committed(
            t1,
            launchRequestedBy(launchT1),
            new ThreadLaunched({ workspace: launchT1.launch.workspace })
          ),
          Story.when(scratchLaunch),
          committed(
            t2,
            launchRequestedBy(scratchLaunch),
            new ThreadLaunched({ workspace: scratchLaunch.launch.workspace })
          ),
          Story.when(briefed),
          committed(
            child,
            launchRequestedBy(briefed),
            new ThreadLaunched({ workspace: worktree })
          )
        ).pipe(withFrozenClock);

        expect({
          opened: ports
            .callsOf("Open")
            .map((call) => [
              call.spec.threadId,
              call.spec.role,
              call.spec.projectTitle,
            ]),
          submitted: ports
            .callsOf("Submit")
            .map((call) => [
              call.request.threadId,
              call.request.inputKind,
              call.request.text,
            ]),
        }).toStrictEqual({
          opened: [
            [T1, "project", Option.some("Cairn")],
            [T2, "scratch", Option.some("Scratch")],
            [CHILD, "subagent", Option.some("Cairn")],
          ],
          submitted: [[CHILD, "brain", Option.some("Look into it")]],
        });
      })
  );

  it.effect(
    "starts a child launched with no brief with no text, and hands a peer the brief and done_when",
    () =>
      Effect.gen(function* () {
        const local = cairnStory();
        const remote = cairnStory({
          models: [[SONNET, { _tag: "OnPeer", brainId: PEER }]],
        });
        const plain = childLaunch({ workspace: worktree });

        yield* local
          .story(
            asSystemActor,
            Story.given(t1, ...launchedHistory(launchT1)),
            Story.when(plain),
            committed(
              child,
              launchRequestedBy(plain),
              new ThreadLaunched({ workspace: worktree })
            )
          )
          .pipe(withFrozenClock);
        yield* remote
          .story(
            asSystemActor,
            Story.given(t1, ...launchedHistory(launchT1)),
            Story.when(briefed),
            committed(
              child,
              launchRequestedBy(briefed),
              new ThreadLaunched({ workspace: worktree })
            )
          )
          .pipe(withFrozenClock);

        expect({
          submitted: local.ports
            .callsOf("Submit")
            .map((call) => [call.request.inputKind, call.request.text]),
          delegated: remote.ports
            .callsOf("PeerLaunch")
            .map((call) => [call.request.initialPrompt, call.request.doneWhen]),
        }).toStrictEqual({
          submitted: [["brain", Option.none()]],
          delegated: [[Option.some("Look into it"), Option.some("pnpm test")]],
        });
      })
  );
});

describe("a settlement note", () => {
  const titled = new RequestLaunch({
    threadId: CHILD,
    projectId: P1,
    lineage: Option.some(subagentOf(T1)),
    launch: launchSpec({
      title: Option.some("Investigate"),
      workspace: worktree,
    }),
    initialPrompt: Option.some("Look into it"),
    doneWhen: Option.some("pnpm test"),
  });
  const outcome: RunOutcomeSummary = {
    summary: Option.some({
      text: "Found it in the parser",
      from: "report",
      status: Option.some("done"),
      truncated: false,
    }),
    errorDetail: Option.none(),
    result: Option.none(),
    resultMissing: false,
    changes: Option.none(),
  };

  it.effect(
    "checks the child's own done_when command and carries its title and what it reported",
    () =>
      Effect.gen(function* () {
        const check = { status: "met" as const, detail: Option.none() };
        const { story, ports } = cairnStory({
          doneWhen: Option.some(check),
          outcomes: [[CHILD, outcome]],
        });

        yield* story(
          Story.given(t1, ...launchedHistory(launchT1)),
          Story.given(
            child,
            launchRequestedBy(titled),
            new ThreadLaunched({ workspace: worktree }),
            runStarted(R1)
          ),
          Story.when(settled(CHILD, "completed")),
          committed(child, runSettled(R1, "completed", NO_SPEND)),
          committed(t1, autoWakeCounted(1))
        ).pipe(withFrozenClock);

        expect({
          checked: ports
            .callsOf("DoneWhen")
            .map((call) => call.request.command),
          read: ports
            .callsOf("ReadOutcome")
            .map((call) => [call.threadId, call.runId]),
          notes: ports.callsOf("Note").map((call) => call.delivery.note),
        }).toStrictEqual({
          checked: [Option.some("pnpm test")],
          read: [[CHILD, R1]],
          notes: [
            {
              _tag: "Settlement",
              childThreadId: CHILD,
              runId: R1,
              outcome: "completed",
              errorClass: Option.none(),
              handEnding: Option.none(),
              corrects: Option.none(),
              check: Option.some(check),
              title: Option.some("Investigate"),
              workspace: Option.some(worktree),
              summary: outcome.summary,
              result: Option.none(),
              resultMissing: false,
              changes: Option.none(),
              errorDetail: Option.none(),
              wakesPaused: false,
              parentStop: Option.none(),
            },
          ],
        });
      })
  );
});

describe("the settlement wake guard", () => {
  const settle = (
    window: AutoWakeCounted,
    parentCommit: ReturnType<typeof committed>
  ) =>
    Effect.gen(function* () {
      const { story, ports } = cairnStory();

      yield* story(
        Story.given(t1, ...launchedHistory(launchT1), window),
        Story.given(child, ...settlingChild(), runStarted(R1)),
        Story.when(settled(CHILD, "completed")),
        committed(child, runSettled(R1, "completed", NO_SPEND)),
        parentCommit,
        Story.state(t1, (thread) => {
          expect(thread._tag === "Thread" && thread.autoWakes).toStrictEqual(
            Option.some(
              parentCommit === pausedCommit
                ? window.window
                : { startedAt: CLOCK_START, count: 1 }
            )
          );
        })
      ).pipe(withFrozenClock);

      return ports
        .callsOf("Note")
        .map((call) => [
          call.delivery.wake,
          call.delivery.note._tag === "Settlement" &&
            call.delivery.note.wakesPaused,
        ]);
    });
  const pausedCommit = committed(t1);

  it.effect(
    "pauses wakes after sixty in the hour and starts a fresh hour once it has passed",
    () =>
      Effect.gen(function* () {
        const full = yield* settle(
          autoWakeCounted(MAX_AUTO_WAKES_PER_HOUR),
          pausedCommit
        );
        const lapsed = yield* settle(
          autoWakeCounted(
            MAX_AUTO_WAKES_PER_HOUR,
            DateTime.subtract(CLOCK_START, { hours: 2 })
          ),
          committed(t1, autoWakeCounted(1))
        );

        expect([full, lapsed]).toStrictEqual([
          [[false, true]],
          [[true, false]],
        ]);
      })
  );

  it("counts wakes inside a rolling hour and refuses the sixty-first", () => {
    const start = CLOCK_START;
    const later = DateTime.add(start, { minutes: 30 });
    const anHourOn = DateTime.add(start, { hours: 1 });
    const before = DateTime.subtract(start, { minutes: 1 });
    const window = (count: number) => Option.some({ startedAt: start, count });

    expect([
      nextAutoWakeWindow(Option.none(), start),
      nextAutoWakeWindow(window(1), later),
      nextAutoWakeWindow(window(MAX_AUTO_WAKES_PER_HOUR - 1), later),
      nextAutoWakeWindow(window(MAX_AUTO_WAKES_PER_HOUR), later),
      nextAutoWakeWindow(window(MAX_AUTO_WAKES_PER_HOUR), anHourOn),
      nextAutoWakeWindow(window(MAX_AUTO_WAKES_PER_HOUR), before),
    ]).toStrictEqual([
      Option.some({ startedAt: start, count: 1 }),
      Option.some({ startedAt: start, count: 2 }),
      Option.some({ startedAt: start, count: MAX_AUTO_WAKES_PER_HOUR }),
      Option.none(),
      Option.some({ startedAt: anHourOn, count: 1 }),
      Option.some({ startedAt: before, count: 1 }),
    ]);
  });
});

describe("escalation timing", () => {
  const openQuestion = approvalRequestedBy(
    requestApproval(A2, CHILD, question(), parentRoute(T1))
  );
  const anHourBefore = DateTime.subtract(CLOCK_START, { hours: 1 });

  it.effect(
    "keeps a question asked during a completed run for the run it wakes, and passes it up when that run ends",
    () =>
      cairnStory()
        .story(
          Story.given(
            t1,
            ...launchedHistory(launchT1),
            new RunStarted({ runId: R1, at: anHourBefore })
          ),
          Story.given(child, ...settlingChild()),
          Story.given(Approval.ref(A2), openQuestion),
          Story.when(settled(T1, "completed")),
          committed(t1, runSettled(R1, "completed", NO_SPEND)),
          committed(Approval.ref(A2)),
          Story.state(Approval.ref(A2), { route: "parent" }),
          Story.when(started(T1, R2)),
          committed(t1, runStarted(R2)),
          Story.when(settled(T1, "completed", Option.none(), R2)),
          committed(t1, runSettled(R2, "completed", NO_SPEND)),
          committed(
            Approval.ref(A2),
            new ApprovalEscalated({ threadId: CHILD, reason: "run_ended" })
          ),
          Story.state(Approval.ref(A2), { route: "user" })
        )
        .pipe(withFrozenClock)
  );

  it.effect("passes every open question up when the parent is archived", () =>
    cairnStory()
      .story(
        asSystemActor,
        Story.given(t1, ...launchedHistory(launchT1)),
        Story.given(child, ...settlingChild()),
        Story.given(Approval.ref(A2), openQuestion),
        Story.when(new ArchiveThread({ threadId: T1 })),
        committed(
          t1,
          new StopRequested({ subagents: "stop" }),
          new WakeHeld({}),
          new ThreadArchived({})
        ),
        committed(
          Approval.ref(A2),
          new ApprovalEscalated({ threadId: CHILD, reason: "parent_archived" })
        ),
        Story.state(Approval.ref(A2), { route: "user" })
      )
      .pipe(withFrozenClock)
  );
});
