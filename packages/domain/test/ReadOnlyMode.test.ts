import { Story } from "@alchemy.run/domain/Story";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Option, Schema } from "effect";

import { Approval, ApprovalAnswered } from "../src/aggregates/Approval.ts";
import {
  Capacity,
  SlotReleased,
  SlotReserved,
} from "../src/aggregates/Capacity.ts";
import {
  Project,
  ProjectAdded,
  ProjectThreadBound,
} from "../src/aggregates/Project.ts";
import { LastUsedModelRecorded, Settings } from "../src/aggregates/Settings.ts";
import {
  ArchiveThread,
  ConversationEntryId,
  InvalidModeCeiling,
  InvalidReadOnlySpawn,
  LaunchRequested,
  PermissionsChanged,
  RequestStop,
  SetPermissions,
  StopRequested,
  Thread,
  ThreadArchived,
  ThreadLaunched,
  WakeHeld,
} from "../src/aggregates/Thread.ts";
import type { RunSettled } from "../src/aggregates/Thread.ts";
import { CurrentActor } from "../src/Auth.ts";
import type { Actor } from "../src/Auth.ts";
import { AnswerToolApproval } from "../src/decisions/AnswerToolApproval.ts";
import { ApproveAndReserveSubagent } from "../src/decisions/ApproveAndReserveSubagent.ts";
import { RefreshProjectThread } from "../src/decisions/RefreshProjectThread.ts";
import { SpawnSubagent } from "../src/decisions/SpawnSubagent.ts";
import { BRAIN_KEY } from "../src/Ids.ts";
import type { ThreadId } from "../src/Ids.ts";
import { POLICY_RETRY_ATTEMPTS } from "../src/policies/PolicyRetry.ts";
import { readOnlyNotAppliedRequestId } from "../src/policies/RestrictOnPeer.ts";
import { readOnlyWorktreeFailure } from "../src/sagas/LaunchFailure.ts";
import { NO_LIMIT_BUDGET, PermissionMode } from "../src/Types.ts";
import type { Permissions } from "../src/Types.ts";
import {
  A1,
  approvalRequestedBy,
  autoWakeCounted,
  brief,
  CHILD,
  checkout,
  DEVICE,
  deviceActor,
  launchedHistory,
  launchFailed,
  launchRequestedBy,
  launchSpec,
  P1,
  PEER,
  peerActor,
  R1,
  requestApproval,
  requestLaunch,
  runStarted,
  SCRATCH,
  scratchDir,
  SONNET,
  subagentOf,
  systemActor,
  T1,
  T2,
  toolGate,
  worktree,
} from "./Fixtures.ts";
import { cairnStory, committed, withFrozenClock } from "./TestPorts.ts";
import type { TestPorts } from "./TestPorts.ts";

const { story } = cairnStory();

const asDevice = Story.provide(CurrentActor, deviceActor);

const asSystemActor = Story.provide(CurrentActor, systemActor);

const asPeer = Story.provide(CurrentActor, peerActor);

const t1 = Thread.ref(T1);
const t2 = Thread.ref(T2);
const child = Thread.ref(CHILD);
const a1 = Approval.ref(A1);
const capacity = Capacity.ref(BRAIN_KEY);

const readOnly: Permissions = { mode: "read-only", allow: [] };

const launchIn = (mode: PermissionMode) =>
  requestLaunch(T1, P1, launchSpec({ permissions: { mode, allow: [] } }));

const working = (mode: PermissionMode) =>
  [...launchedHistory(launchIn(mode)), runStarted(R1)] as const;

const spawn = (
  overrides: Partial<ConstructorParameters<typeof SpawnSubagent>[0]> = {}
) =>
  new SpawnSubagent({
    parentThreadId: T1,
    childThreadId: CHILD,
    title: "Investigate",
    task: "Look into it",
    model: Option.none(),
    workspace: checkout,
    mode: Option.some("read-only"),
    budget: Option.none(),
    doneWhen: Option.none(),
    ...overrides,
  });

const investigation = (
  overrides: Partial<ConstructorParameters<typeof LaunchRequested>[0]> = {}
) =>
  new LaunchRequested({
    projectId: P1,
    lineage: Option.some(subagentOf(T1)),
    title: Option.some("Investigate"),
    model: Option.some(SONNET),
    workspace: checkout,
    origin: Option.none(),
    modeCeiling: "read-only",
    permissions: readOnly,
    budget: NO_LIMIT_BUDGET,
    initialPrompt: Option.some("Look into it"),
    doneWhen: Option.none(),
    ...overrides,
  });

const spawnedInvestigation = [
  investigation(),
  new ThreadLaunched({ workspace: checkout }),
] as const;

const unspawned = [
  committed(capacity),
  committed(child),
  Story.state(child, { _tag: "Absent" }),
] as const;

const go = new ApproveAndReserveSubagent({
  approvalId: A1,
  parentThreadId: T1,
  childThreadId: CHILD,
  note: Option.none(),
  budget: Option.none(),
  decider: Option.none(),
});

const goAnswered = new ApprovalAnswered({
  threadId: T1,
  kind: "subagent_brief",
  answer: {
    _tag: "subagent_brief",
    decision: "go",
    note: Option.none(),
    budget: Option.none(),
  },
  decider: { _tag: "User", deviceId: Option.some(DEVICE) },
});

const setMode = (mode: PermissionMode, threadId = T1) =>
  new SetPermissions({ threadId, permissions: { mode, allow: [] } });

const aboveCeiling = (mode: PermissionMode, ceiling: PermissionMode) =>
  new InvalidModeCeiling({ reason: "above_ceiling", mode, ceiling });

describe("an investigation", () => {
  it.effect(
    "starts read only with read only as its ceiling, so nobody can widen it later",
    () =>
      story(
        asSystemActor,
        Story.given(t1, ...working("full-access")),
        Story.when(spawn()),
        committed(capacity, new SlotReserved({ threadId: CHILD })),
        committed(child, ...spawnedInvestigation),
        asDevice,
        Story.when(setMode("auto", CHILD)),
        Story.rejected(aboveCeiling("auto", "read-only")),
        Story.state(child, (thread) => {
          expect(
            thread._tag === "Thread" && [thread.modeCeiling, thread.permissions]
          ).toStrictEqual(["read-only", readOnly]);
        })
      ).pipe(withFrozenClock)
  );

  it.effect(
    "is refused a worktree or a done-when command, and commits nothing",
    () =>
      Effect.all([
        story(
          asSystemActor,
          Story.given(t1, ...working("full-access")),
          Story.when(spawn({ workspace: worktree })),
          Story.rejected(new InvalidReadOnlySpawn({ reason: "worktree" })),
          ...unspawned
        ),
        story(
          asSystemActor,
          Story.given(t1, ...working("full-access")),
          Story.when(spawn({ doneWhen: Option.some("pnpm test") })),
          Story.rejected(new InvalidReadOnlySpawn({ reason: "done_when" })),
          ...unspawned
        ),
      ]).pipe(withFrozenClock)
  );

  it.effect(
    "is what a read-only parent starts, and a read-only parent cannot start a wider subagent",
    () =>
      Effect.all([
        story(
          asSystemActor,
          Story.given(t1, ...working("read-only")),
          Story.when(spawn({ mode: Option.none() })),
          committed(capacity, new SlotReserved({ threadId: CHILD })),
          committed(child, ...spawnedInvestigation)
        ),
        story(
          asSystemActor,
          Story.given(t1, ...working("read-only")),
          Story.when(spawn({ mode: Option.some("auto") })),
          Story.rejected(aboveCeiling("auto", "read-only")),
          ...unspawned
        ),
        story(
          asSystemActor,
          Story.given(t1, ...working("read-only")),
          Story.when(spawn({ mode: Option.none(), workspace: worktree })),
          Story.rejected(new InvalidReadOnlySpawn({ reason: "worktree" })),
          ...unspawned
        ),
      ]).pipe(withFrozenClock)
  );

  it.effect(
    "leaves a writable subagent of a writable parent its parent's mode as its ceiling",
    () =>
      story(
        asSystemActor,
        Story.given(t1, ...working("auto")),
        Story.when(
          spawn({ mode: Option.some("approval-required"), workspace: worktree })
        ),
        committed(capacity, new SlotReserved({ threadId: CHILD })),
        committed(
          child,
          investigation({
            workspace: worktree,
            modeCeiling: "auto",
            permissions: { mode: "approval-required", allow: [] },
          }),
          new ThreadLaunched({ workspace: worktree })
        )
      ).pipe(withFrozenClock)
  );

  it.effect(
    "starts from a read-only brief on Go, and a brief asking a worktree for it is refused",
    () =>
      Effect.all([
        story(
          asDevice,
          Story.given(t1, ...launchedHistory(launchIn("full-access"))),
          Story.given(
            a1,
            approvalRequestedBy(
              requestApproval(
                A1,
                T1,
                brief({ mode: "read-only", workspace: checkout })
              )
            )
          ),
          Story.when(go),
          committed(a1, goAnswered),
          committed(capacity, new SlotReserved({ threadId: CHILD })),
          committed(child, ...spawnedInvestigation)
        ),
        story(
          asDevice,
          Story.given(t1, ...launchedHistory(launchIn("full-access"))),
          Story.given(
            a1,
            approvalRequestedBy(
              requestApproval(A1, T1, brief({ mode: "read-only" }))
            )
          ),
          Story.when(go),
          Story.rejected(new InvalidReadOnlySpawn({ reason: "worktree" })),
          committed(a1),
          ...unspawned
        ),
        story(
          asDevice,
          Story.given(t1, ...launchedHistory(launchIn("read-only"))),
          Story.given(
            a1,
            approvalRequestedBy(
              requestApproval(A1, T1, brief({ workspace: checkout }))
            )
          ),
          Story.when(go),
          committed(a1, goAnswered),
          committed(capacity, new SlotReserved({ threadId: CHILD })),
          committed(child, ...spawnedInvestigation)
        ),
      ]).pipe(withFrozenClock)
  );
});

describe("read-only mode on a thread", () => {
  it.effect(
    "lets the user make a top-level thread read only and widen it again",
    () =>
      story(
        asDevice,
        Story.given(t1, ...launchedHistory(launchIn("full-access"))),
        Story.when(setMode("read-only")),
        committed(t1, new PermissionsChanged({ permissions: readOnly })),
        Story.when(setMode("full-access")),
        committed(
          t1,
          new PermissionsChanged({
            permissions: { mode: "full-access", allow: [] },
          })
        )
      ).pipe(withFrozenClock)
  );

  it.effect(
    "lets a scratch root be read only, and still refuses it any other mode below full access",
    () =>
      story(
        asDevice,
        Story.given(
          t2,
          ...launchedHistory(
            requestLaunch(T2, SCRATCH, launchSpec({ workspace: scratchDir }))
          )
        ),
        Story.when(setMode("read-only", T2)),
        committed(t2, new PermissionsChanged({ permissions: readOnly })),
        Story.when(setMode("approval-required", T2)),
        Story.rejected(
          new InvalidModeCeiling({
            reason: "scratch_full_access",
            mode: "approval-required",
            ceiling: "full-access",
          })
        ),
        Story.when(setMode("full-access", T2)),
        committed(
          t2,
          new PermissionsChanged({
            permissions: { mode: "full-access", allow: [] },
          })
        )
      ).pipe(withFrozenClock)
  );

  it.effect(
    "lets neither a device nor the peer that started it widen a thread above a read-only ceiling",
    () => {
      const peerInvestigation = requestLaunch(
        T2,
        P1,
        launchSpec({ modeCeiling: "read-only", permissions: readOnly }),
        Option.some(subagentOf(T1))
      );

      return Effect.all([
        story(
          asDevice,
          Story.given(t2, ...launchedHistory(peerInvestigation)),
          Story.when(setMode("approval-required", T2)),
          Story.rejected(aboveCeiling("approval-required", "read-only")),
          committed(t2)
        ),
        story(
          asPeer,
          Story.given(
            t2,
            ...launchedHistory(peerInvestigation, Option.some(PEER))
          ),
          Story.when(setMode("full-access", T2)),
          Story.rejected(aboveCeiling("full-access", "read-only")),
          Story.when(setMode("read-only", T2)),
          committed(t2, new PermissionsChanged({ permissions: readOnly }))
        ),
      ]).pipe(withFrozenClock);
    }
  );

  it.effect(
    "goes to the peer brain that runs the thread, while a wider change stays here",
    () =>
      Effect.gen(function* () {
        const { story: placed, ports } = cairnStory({
          placements: [[T1, PEER]],
        });

        yield* placed(
          asDevice,
          Story.given(t1, ...launchedHistory(launchIn("full-access"))),
          Story.when(setMode("read-only")),
          committed(t1, new PermissionsChanged({ permissions: readOnly })),
          Story.when(setMode("auto")),
          committed(
            t1,
            new PermissionsChanged({ permissions: { mode: "auto", allow: [] } })
          )
        ).pipe(withFrozenClock);

        expect({
          forwarded: ports.callsOf("PeerPermissions"),
          applied: ports.callsOf("SetPermissions"),
        }).toStrictEqual({
          forwarded: [
            {
              _tag: "PeerPermissions",
              brainId: PEER,
              choice: { threadId: T1, permissions: readOnly },
            },
          ],
          applied: [],
        });
      })
  );
});

const answerWith = (
  decision: "accept_once" | "accept_for_thread" | "accept_always"
) =>
  Effect.gen(function* () {
    const { story: tracked, ports } = cairnStory();
    const settings = Settings.ref(BRAIN_KEY);

    yield* tracked(
      asDevice,
      Story.given(t1, ...launchedHistory(launchIn("approval-required"))),
      Story.given(
        a1,
        approvalRequestedBy(requestApproval(A1, T1, toolGate("bash")))
      ),
      Story.when(setMode("read-only")),
      committed(t1, new PermissionsChanged({ permissions: readOnly })),
      Story.when(
        new AnswerToolApproval({
          approvalId: A1,
          threadId: T1,
          decision,
          note: Option.none(),
          decider: Option.none(),
        })
      ),
      committed(
        a1,
        new ApprovalAnswered({
          threadId: T1,
          kind: "tool_gate",
          answer: {
            _tag: "tool_gate",
            decision,
            note: Option.none(),
            refusedReadOnly: true,
          },
          decider: { _tag: "User", deviceId: Option.some(DEVICE) },
        })
      ),
      committed(t1),
      committed(settings),
      Story.when(setMode("approval-required")),
      committed(
        t1,
        new PermissionsChanged({
          permissions: { mode: "approval-required", allow: [] },
        })
      ),
      Story.state(settings, (state) => {
        expect(state.alwaysAllowedTools).toStrictEqual([]);
      })
    ).pipe(withFrozenClock);

    return {
      applied: ports.callsOf("SetPermissions").map((call) => call.choice),
      signalled: ports
        .callsOf("Signal")
        .map(({ request: { signal } }) =>
          signal._tag === "Answered" && signal.answer._tag === "tool_gate"
            ? [signal.answer.decision, signal.answer.refusedReadOnly]
            : [signal._tag]
        ),
    };
  });

describe("a call that waited for an approval while its thread became read only", () => {
  it.effect(
    "grants neither a thread allow nor a standing allow, and tells the waiting call it was refused for read only, also when the thread is widened before the answer reaches it",
    () =>
      Effect.gen(function* () {
        const widened = [
          { threadId: T1, permissions: readOnly },
          {
            threadId: T1,
            permissions: { mode: "approval-required", allow: [] },
          },
        ];

        expect({
          once: yield* answerWith("accept_once"),
          forThread: yield* answerWith("accept_for_thread"),
          always: yield* answerWith("accept_always"),
        }).toStrictEqual({
          once: { applied: widened, signalled: [["accept_once", true]] },
          forThread: {
            applied: widened,
            signalled: [["accept_for_thread", true]],
          },
          always: { applied: widened, signalled: [["accept_always", true]] },
        });
      })
  );
});

describe("read only on a thread a peer brain runs", () => {
  const peerChild = requestLaunch(
    CHILD,
    P1,
    launchSpec(),
    Option.some(subagentOf(T1))
  );

  const refusedBy = (retryable: boolean) =>
    Effect.gen(function* () {
      const { story: placed, ports } = cairnStory({
        placements: [[CHILD, PEER]],
        failingPeerPermissions: [[CHILD, retryable]],
      });

      yield* placed(
        asDevice,
        Story.given(child, ...launchedHistory(peerChild)),
        Story.when(setMode("read-only", CHILD)),
        committed(
          child,
          new PermissionsChanged({ permissions: readOnly }),
          new StopRequested({ subagents: "stop" }),
          new WakeHeld({})
        )
      ).pipe(withFrozenClock);

      return {
        forwards: ports.callsOf("PeerPermissions").length,
        stops: ports
          .callsOf("PeerStop")
          .map((call) => [call.brainId, call.threadId]),
        notes: ports
          .callsOf("Note")
          .map((call) => [
            call.delivery.threadId,
            call.delivery.note,
            call.delivery.wake,
          ]),
      };
    });

  const notice = [
    T1,
    { _tag: "ReadOnlyNotApplied", childThreadId: CHILD, brainId: PEER },
    false,
  ];

  it.effect(
    "stops the thread at once and leaves its parent a note when that brain refuses the change",
    () =>
      Effect.gen(function* () {
        expect(yield* refusedBy(false)).toStrictEqual({
          forwards: 1,
          stops: [[PEER, CHILD]],
          notes: [notice],
        });
      })
  );

  it.effect(
    "stops the thread and leaves its parent a note when that brain cannot be reached after the retries",
    () =>
      Effect.gen(function* () {
        expect(yield* refusedBy(true)).toStrictEqual({
          forwards: POLICY_RETRY_ATTEMPTS + 1,
          stops: [[PEER, CHILD]],
          notes: [notice],
        });
      })
  );

  it.effect(
    "fails an investigation whose launch that brain refuses, freeing its slot, and sends it no change afterwards, as every delegation of an investigation carries read only",
    () =>
      Effect.gen(function* () {
        const { story: remote, ports } = cairnStory({
          models: [[SONNET, { _tag: "OnPeer", brainId: PEER }]],
          failingPeerLaunches: [CHILD],
        });

        yield* remote(
          asSystemActor,
          Story.given(t1, ...working("full-access")),
          Story.when(spawn({ model: Option.some(SONNET) })),
          committed(capacity, new SlotReserved({ threadId: CHILD })),
          committed(
            child,
            ...spawnedInvestigation,
            launchFailed(CHILD, "transport_error")
          ),
          committed(capacity, new SlotReleased({ threadId: CHILD })),
          committed(t1, autoWakeCounted(1)),
          Story.state(capacity, { slots: [] })
        ).pipe(withFrozenClock);

        expect({
          launched: ports
            .callsOf("PeerLaunch")
            .map((call) => [call.request.threadId, call.request.permissions]),
          opened: ports.callsOf("Open"),
          forwarded: ports.callsOf("PeerPermissions").length,
          stops: ports.callsOf("PeerStop").length,
        }).toStrictEqual({
          launched: [[CHILD, readOnly]],
          opened: [],
          forwarded: 0,
          stops: 0,
        });
      })
  );
});

describe("permission modes kept in stored launches", () => {
  it("reads a launch kept in each mode, the modes kept before read only included", () => {
    const codec = Schema.toCodecJson(LaunchRequested);
    const keptIn = (mode: PermissionMode) =>
      Schema.decodeSync(codec)(
        Schema.encodeSync(codec)(
          investigation({
            modeCeiling: "full-access",
            permissions: { mode, allow: ["bash"] },
          })
        )
      );

    expect(
      PermissionMode.literals.map((mode) => keptIn(mode).permissions.mode)
    ).toStrictEqual(PermissionMode.literals);
  });
});

describe("a refreshed thread that was read only", () => {
  const readOnlyLaunch = launchSpec({ permissions: readOnly });
  const entryId = ConversationEntryId.make(7);
  const refreshed = (
    forkFrom: Option.Option<{ readonly entryId: typeof entryId }>
  ) =>
    new RefreshProjectThread({
      projectId: P1,
      replaces: T1,
      threadId: T2,
      launch: readOnlyLaunch,
      forkFrom,
    });
  const refreshedWith = (
    forkFrom: Option.Option<{
      readonly threadId: typeof T1;
      readonly entryId: typeof entryId;
    }>
  ) =>
    Effect.gen(function* () {
      const { story: tracked, ports } = cairnStory();
      const p1 = Project.ref(P1);

      yield* tracked(
        asDevice,
        Story.given(
          p1,
          new ProjectAdded({
            title: "Cairn",
            root: "/srv/cairn",
            isScratch: false,
          }),
          new ProjectThreadBound({ threadId: T1, replaces: Option.none() })
        ),
        Story.given(t1, ...launchedHistory(launchIn("read-only"))),
        Story.when(
          refreshed(
            Option.map(forkFrom, (point) => ({ entryId: point.entryId }))
          )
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
            requestLaunch(T2, P1, readOnlyLaunch),
            Option.none(),
            forkFrom
          ),
          new ThreadLaunched({ workspace: checkout })
        ),
        committed(
          p1,
          new ProjectThreadBound({ threadId: T2, replaces: Option.some(T1) })
        ),
        committed(
          Settings.ref(BRAIN_KEY),
          new LastUsedModelRecorded({ model: SONNET })
        ),
        Story.state(t2, (thread) => {
          expect(thread._tag === "Thread" && thread.permissions).toStrictEqual(
            readOnly
          );
        })
      ).pipe(withFrozenClock);

      return [
        ...ports.callsOf("Open").map((call) => call.spec.permissions),
        ...ports.callsOf("Fork").map((call) => call.spec.permissions),
      ];
    });

  it.effect(
    "starts the new thread read only, whether it opens afresh or forks the old conversation",
    () =>
      Effect.gen(function* () {
        expect({
          fresh: yield* refreshedWith(Option.none()),
          forked: yield* refreshedWith(Option.some({ threadId: T1, entryId })),
        }).toStrictEqual({ fresh: [readOnly], forked: [readOnly] });
      })
  );
});

const sendFromPort = (
  command: SetPermissions | ArchiveThread | RequestStop,
  actor: Actor = deviceActor
) =>
  Effect.serviceOption(Thread).pipe(
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.die("no thread client in a port call"),
        onSome: (threads) =>
          threads
            .send(command)
            .pipe(
              Effect.provideService(CurrentActor, actor),
              Effect.orDie,
              Effect.asVoid
            ),
      })
    )
  );

const narrowWhilePreparing = (
  ports: TestPorts,
  threadId: ThreadId,
  mode: PermissionMode
): void => {
  ports.duringPrepare((preparing) =>
    preparing === threadId ? sendFromPort(setMode(mode, threadId)) : Effect.void
  );
};

const modesOf = (ports: TestPorts, threadId: ThreadId) => ({
  opened: [
    ...ports.callsOf("Open").map((call) => call.spec),
    ...ports.callsOf("Fork").map((call) => call.spec),
  ]
    .filter((spec) => spec.threadId === threadId)
    .map((spec) => spec.permissions.mode),
  turns: ports
    .turnsUnder(threadId)
    .map((permissions) => Option.map(permissions, (found) => found.mode)),
  conversation: Option.map(
    ports.conversationPermissions(threadId),
    (permissions) => permissions.mode
  ),
});

const subagentNarrowedWhilePreparing = (mode: PermissionMode) =>
  Effect.gen(function* () {
    const { story: tracked, ports } = cairnStory();

    narrowWhilePreparing(ports, CHILD, mode);

    yield* tracked(
      asSystemActor,
      Story.given(t1, ...working("full-access")),
      Story.when(spawn({ mode: Option.some("auto") })),
      committed(capacity, new SlotReserved({ threadId: CHILD })),
      committed(
        child,
        investigation({
          modeCeiling: "full-access",
          permissions: { mode: "auto", allow: [] },
        }),
        new PermissionsChanged({ permissions: { mode, allow: [] } }),
        new ThreadLaunched({ workspace: checkout })
      )
    ).pipe(withFrozenClock);

    return modesOf(ports, CHILD);
  });

const childRecord = Effect.serviceOption(Thread).pipe(
  Effect.flatMap(
    Option.match({
      onNone: () => Effect.die("no thread client in a port call"),
      onSome: (threads) => Effect.orDie(threads.get(CHILD)),
    })
  )
);

const atDelegation = (ports: TestPorts, change: Effect.Effect<void>): void => {
  const changed = { done: false };

  ports.duringCall("Placement", (call) =>
    Effect.gen(function* () {
      if (changed.done || call.threadId !== CHILD) {
        return;
      }

      const state = yield* childRecord;

      if (state._tag === "Thread" && state.launched) {
        changed.done = true;
        yield* change;
      }
    })
  );
};

type PeerNarrowing =
  | "ModelCheck"
  | "PeerLaunch"
  | "Delegation"
  | "WidenedAtDelegation"
  | "WidenedAtPeerLaunch";

const narrowedEvents = (
  during: PeerNarrowing
): ReadonlyArray<PermissionsChanged | ThreadLaunched> => {
  const launched = new ThreadLaunched({ workspace: checkout });
  const narrowed = new PermissionsChanged({ permissions: readOnly });
  const widened = new PermissionsChanged({
    permissions: { mode: "auto", allow: [] },
  });
  const orders: Readonly<
    Record<PeerNarrowing, ReadonlyArray<PermissionsChanged | ThreadLaunched>>
  > = {
    ModelCheck: [narrowed, launched],
    PeerLaunch: [launched, narrowed],
    Delegation: [launched, narrowed],
    WidenedAtDelegation: [narrowed, launched, widened],
    WidenedAtPeerLaunch: [narrowed, launched, widened],
  };

  return orders[during];
};

const peerChildNarrowed = (
  during: PeerNarrowing,
  script: {
    readonly failingPeerPermissions?: ReadonlyArray<
      readonly [ThreadId, boolean]
    >;
    readonly failingPeerLaunches?: ReadonlyArray<ThreadId>;
    readonly after?: ReadonlyArray<StopRequested | WakeHeld | RunSettled>;
    readonly launchFails?: boolean;
  } = {}
) =>
  Effect.gen(function* () {
    const { story: remote, ports } = cairnStory({
      models: [[SONNET, { _tag: "OnPeer", brainId: PEER }]],
      failingPeerPermissions: script.failingPeerPermissions ?? [],
      failingPeerLaunches: script.failingPeerLaunches ?? [],
    });
    const narrow = sendFromPort(setMode("read-only", CHILD));
    const widen = sendFromPort(setMode("auto", CHILD));

    const changes: Readonly<Record<PeerNarrowing, () => void>> = {
      ModelCheck: () => {
        ports.duringCall("ModelCheck", () => narrow);
      },
      PeerLaunch: () => {
        ports.duringCall("PeerLaunch", () => narrow);
      },
      Delegation: () => {
        atDelegation(ports, narrow);
      },
      WidenedAtDelegation: () => {
        ports.duringCall("ModelCheck", () => narrow);
        atDelegation(ports, widen);
      },
      WidenedAtPeerLaunch: () => {
        ports.duringCall("ModelCheck", () => narrow);
        ports.duringCall("PeerLaunch", () => widen);
      },
    };

    changes[during]();

    yield* remote(
      asSystemActor,
      Story.given(t1, ...working("full-access")),
      Story.when(
        spawn({ model: Option.some(SONNET), mode: Option.some("auto") })
      ),
      committed(capacity, new SlotReserved({ threadId: CHILD })),
      committed(
        child,
        investigation({
          modeCeiling: "full-access",
          permissions: { mode: "auto", allow: [] },
        }),
        ...narrowedEvents(during),
        ...(script.after ?? [])
      ),
      ...(script.launchFails === true
        ? [
            committed(capacity, new SlotReleased({ threadId: CHILD })),
            committed(t1, autoWakeCounted(1)),
          ]
        : [])
    ).pipe(withFrozenClock);

    return {
      launched: ports
        .callsOf("PeerLaunch")
        .map((call) => call.request.permissions.mode),
      forwarded: ports
        .callsOf("PeerPermissions")
        .map((call) => [call.brainId, call.choice.permissions.mode]),
      opened: ports.callsOf("Open").length,
      stops: ports.callsOf("PeerStop").length,
      notes: ports
        .callsOf("Note")
        .map((call) => [call.delivery.threadId, call.delivery.note._tag]),
    };
  });

describe("a mode chosen while a thread prepares", () => {
  it.effect(
    "holds from a subagent's first call when its preparation outlasts every retry of carrying the change",
    () =>
      Effect.gen(function* () {
        expect(
          yield* subagentNarrowedWhilePreparing("read-only")
        ).toStrictEqual({
          opened: ["read-only"],
          turns: [Option.some("read-only")],
          conversation: Option.some("read-only"),
        });
      })
  );

  it.effect(
    "holds the same way for a narrowing that still asks, such as approval required",
    () =>
      Effect.gen(function* () {
        expect(
          yield* subagentNarrowedWhilePreparing("approval-required")
        ).toStrictEqual({
          opened: ["approval-required"],
          turns: [Option.some("approval-required")],
          conversation: Option.some("approval-required"),
        });
      })
  );

  it.effect(
    "opens a top-level thread in the mode chosen while it prepared",
    () =>
      Effect.gen(function* () {
        const { story: tracked, ports } = cairnStory();
        const launch = requestLaunch(T1);

        narrowWhilePreparing(ports, T1, "read-only");

        yield* tracked(
          asSystemActor,
          Story.when(launch),
          committed(
            Settings.ref(BRAIN_KEY),
            new LastUsedModelRecorded({ model: SONNET })
          ),
          committed(
            t1,
            launchRequestedBy(launch),
            new PermissionsChanged({ permissions: readOnly }),
            new ThreadLaunched({ workspace: checkout })
          )
        ).pipe(withFrozenClock);

        expect(modesOf(ports, T1)).toStrictEqual({
          opened: ["read-only"],
          turns: [],
          conversation: Option.some("read-only"),
        });
      })
  );

  it.effect(
    "forks a refreshed thread's conversation in the mode chosen while it prepared",
    () =>
      Effect.gen(function* () {
        const { story: tracked, ports } = cairnStory();
        const p1 = Project.ref(P1);
        const entryId = ConversationEntryId.make(7);
        const fullAccess = launchSpec();

        narrowWhilePreparing(ports, T2, "read-only");

        yield* tracked(
          asDevice,
          Story.given(
            p1,
            new ProjectAdded({
              title: "Cairn",
              root: "/srv/cairn",
              isScratch: false,
            }),
            new ProjectThreadBound({ threadId: T1, replaces: Option.none() })
          ),
          Story.given(t1, ...launchedHistory(launchIn("full-access"))),
          Story.when(
            new RefreshProjectThread({
              projectId: P1,
              replaces: T1,
              threadId: T2,
              launch: fullAccess,
              forkFrom: Option.some({ entryId }),
            })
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
              requestLaunch(T2, P1, fullAccess),
              Option.none(),
              Option.some({ threadId: T1, entryId })
            ),
            new PermissionsChanged({ permissions: readOnly }),
            new ThreadLaunched({ workspace: checkout })
          ),
          committed(
            p1,
            new ProjectThreadBound({ threadId: T2, replaces: Option.some(T1) })
          ),
          committed(
            Settings.ref(BRAIN_KEY),
            new LastUsedModelRecorded({ model: SONNET })
          )
        ).pipe(withFrozenClock);

        expect(modesOf(ports, T2)).toStrictEqual({
          opened: ["read-only"],
          turns: [],
          conversation: Option.some("read-only"),
        });
      })
  );

  it.effect(
    "delegates a subagent to a peer brain in the mode it has when the delegation goes out, then gives it read only from that brain again, as an earlier delegation of it may have carried a wider mode",
    () =>
      Effect.gen(function* () {
        expect(yield* peerChildNarrowed("ModelCheck")).toStrictEqual({
          launched: ["read-only"],
          forwarded: [[PEER, "read-only"]],
          opened: 0,
          stops: 0,
          notes: [],
        });
      })
  );

  it.effect(
    "delegates read only, never a wider mode, to a subagent made read only after it was marked launched and before its delegation went out",
    () =>
      Effect.gen(function* () {
        expect(yield* peerChildNarrowed("Delegation")).toStrictEqual({
          launched: ["read-only"],
          forwarded: [
            [PEER, "read-only"],
            [PEER, "read-only"],
          ],
          opened: 0,
          stops: 0,
          notes: [],
        });
      })
  );

  it.effect(
    "gives a subagent made read only while its delegation was on its way read only from that brain afterwards",
    () =>
      Effect.gen(function* () {
        expect(yield* peerChildNarrowed("PeerLaunch")).toStrictEqual({
          launched: ["auto"],
          forwarded: [
            [PEER, "read-only"],
            [PEER, "read-only"],
          ],
          opened: 0,
          stops: 0,
          notes: [],
        });
      })
  );

  it.effect(
    "delegates the wider mode a subagent was given back before its delegation went out, and sends nothing wider than the subagent has after it went out",
    () =>
      Effect.gen(function* () {
        expect({
          beforeDelegation: yield* peerChildNarrowed("WidenedAtDelegation"),
          afterDelegation: yield* peerChildNarrowed("WidenedAtPeerLaunch"),
        }).toStrictEqual({
          beforeDelegation: {
            launched: ["auto"],
            forwarded: [],
            opened: 0,
            stops: 0,
            notes: [],
          },
          afterDelegation: {
            launched: ["read-only"],
            forwarded: [],
            opened: 0,
            stops: 0,
            notes: [],
          },
        });
      })
  );

  it.effect(
    "stops a subagent made read only before its delegation, and tells its parent, when that brain cannot be reached afterwards to confirm read only",
    () =>
      Effect.gen(function* () {
        expect(
          yield* peerChildNarrowed("ModelCheck", {
            failingPeerPermissions: [[CHILD, true]],
            after: [new StopRequested({ subagents: "stop" }), new WakeHeld({})],
          })
        ).toStrictEqual({
          launched: ["read-only"],
          forwarded: Array.from({ length: POLICY_RETRY_ATTEMPTS + 1 }, () => [
            PEER,
            "read-only",
          ]),
          opened: 0,
          stops: 1,
          notes: [[T1, "ReadOnlyNotApplied"]],
        });
      })
  );

  it.effect(
    "stops a subagent made read only whose delegation that brain refused, and tells its parent, as that brain may already run it from an earlier delegation",
    () =>
      Effect.gen(function* () {
        expect(
          yield* peerChildNarrowed("ModelCheck", {
            failingPeerLaunches: [CHILD],
            failingPeerPermissions: [[CHILD, false]],
            after: [
              new StopRequested({ subagents: "stop" }),
              new WakeHeld({}),
              launchFailed(CHILD, "transport_error"),
            ],
            launchFails: true,
          })
        ).toStrictEqual({
          launched: ["read-only"],
          forwarded: [[PEER, "read-only"]],
          opened: 0,
          stops: 1,
          notes: [
            [T1, "ReadOnlyNotApplied"],
            [T1, "Settlement"],
          ],
        });
      })
  );
});

describe("read only a peer brain could not take, while the user changed their mind", () => {
  const peerChild = requestLaunch(
    CHILD,
    P1,
    launchSpec(),
    Option.some(subagentOf(T1))
  );

  const changedMeanwhile = (
    change: SetPermissions | ArchiveThread,
    expected: ReadonlyArray<
      PermissionsChanged | StopRequested | WakeHeld | ThreadArchived
    >
  ) =>
    Effect.gen(function* () {
      const { story: placed, ports } = cairnStory({
        placements: [[CHILD, PEER]],
        failingPeerPermissions: [[CHILD, true]],
      });
      const changed = { done: false };

      ports.duringCall("PeerPermissions", () =>
        Effect.suspend(() => {
          if (changed.done) {
            return Effect.void;
          }

          changed.done = true;

          return sendFromPort(change);
        })
      );

      yield* placed(
        asDevice,
        Story.given(child, ...launchedHistory(peerChild)),
        Story.when(setMode("read-only", CHILD)),
        committed(child, ...expected)
      ).pipe(withFrozenClock);

      return {
        stops: ports.callsOf("PeerStop").length,
        notes: ports.callsOf("Note").length,
      };
    });

  it.effect(
    "leaves a thread widened or archived meanwhile as the user left it, with no stop of its own and no note to its parent",
    () =>
      Effect.gen(function* () {
        expect({
          widened: yield* changedMeanwhile(setMode("auto", CHILD), [
            new PermissionsChanged({ permissions: readOnly }),
            new PermissionsChanged({
              permissions: { mode: "auto", allow: [] },
            }),
          ]),
          archived: yield* changedMeanwhile(
            new ArchiveThread({ threadId: CHILD }),
            [
              new PermissionsChanged({ permissions: readOnly }),
              new StopRequested({ subagents: "stop" }),
              new WakeHeld({}),
              new ThreadArchived({}),
            ]
          ),
        }).toStrictEqual({
          widened: { stops: 0, notes: 0 },
          archived: { stops: 1, notes: 0 },
        });
      })
  );
});

const worktreeNarrowed = (when: "local" | "peer" | "peerAtDelegation") =>
  Effect.gen(function* () {
    const { story: tracked, ports } = cairnStory(
      when === "local"
        ? {}
        : { models: [[SONNET, { _tag: "OnPeer", brainId: PEER }]] }
    );
    const narrow = sendFromPort(setMode("read-only", CHILD));

    if (when === "peerAtDelegation") {
      atDelegation(ports, narrow);
    } else {
      ports.duringCall("ModelCheck", () => narrow);
    }

    const narrowed = new PermissionsChanged({ permissions: readOnly });
    const launched = new ThreadLaunched({ workspace: worktree });

    yield* tracked(
      asSystemActor,
      Story.given(t1, ...working("full-access")),
      Story.when(
        spawn({
          model: Option.some(SONNET),
          mode: Option.some("auto"),
          workspace: worktree,
        })
      ),
      committed(capacity, new SlotReserved({ threadId: CHILD })),
      committed(
        child,
        investigation({
          modeCeiling: "full-access",
          permissions: { mode: "auto", allow: [] },
          workspace: worktree,
        }),
        ...{
          local: [narrowed],
          peer: [narrowed, launched],
          peerAtDelegation: [launched, narrowed],
        }[when],
        launchFailed(CHILD, "unknown", readOnlyWorktreeFailure.errorDetail)
      ),
      committed(capacity, new SlotReleased({ threadId: CHILD })),
      committed(t1, autoWakeCounted(1)),
      Story.state(capacity, { slots: [] })
    ).pipe(withFrozenClock);

    return {
      prepared: ports.callsOf("Prepare").length,
      delegated: ports.callsOf("PeerLaunch").length,
      opened: ports.callsOf("Open").length,
      released: ports.callsOf("Release").map((call) => call.threadId),
    };
  });

describe("a worktree subagent made read only before its workspace is prepared", () => {
  const refused = {
    prepared: 0,
    delegated: 0,
    opened: 0,
    released: [CHILD],
  };

  it.effect(
    "fails its launch and frees its slot without preparing the worktree, as a read-only spawn into a worktree is refused",
    () =>
      Effect.gen(function* () {
        expect(yield* worktreeNarrowed("local")).toStrictEqual(refused);
      })
  );

  it.effect(
    "fails the same way without delegating it when a peer brain would run it",
    () =>
      Effect.gen(function* () {
        expect(yield* worktreeNarrowed("peer")).toStrictEqual(refused);
      })
  );

  it.effect(
    "fails the same way without delegating it when it is made read only after it was marked launched and before its delegation went out",
    () =>
      Effect.gen(function* () {
        expect(yield* worktreeNarrowed("peerAtDelegation")).toStrictEqual(
          refused
        );
      })
  );
});

describe("read only a peer brain refuses while the subagent's launch is on its way", () => {
  it.effect(
    "leaves its parent one note however many steps find the refusal",
    () =>
      Effect.gen(function* () {
        const { story: remote, ports } = cairnStory({
          models: [[SONNET, { _tag: "OnPeer", brainId: PEER }]],
          placements: [[CHILD, PEER]],
          failingPeerPermissions: [[CHILD, false]],
        });

        ports.duringCall("PeerLaunch", () =>
          sendFromPort(setMode("read-only", CHILD))
        );

        yield* remote(
          asSystemActor,
          Story.given(t1, ...working("full-access")),
          Story.when(
            spawn({ model: Option.some(SONNET), mode: Option.some("auto") })
          ),
          committed(capacity, new SlotReserved({ threadId: CHILD })),
          committed(
            child,
            investigation({
              modeCeiling: "full-access",
              permissions: { mode: "auto", allow: [] },
            }),
            new ThreadLaunched({ workspace: checkout }),
            new PermissionsChanged({ permissions: readOnly }),
            new StopRequested({ subagents: "stop" }),
            new WakeHeld({})
          )
        ).pipe(withFrozenClock);

        const notes = ports.callsOf("Note").map((call) => call.delivery);

        expect({
          forwards: ports.callsOf("PeerPermissions").length,
          notified: [...new Set(notes.map((note) => note.threadId))],
          notes: new Set(notes.map((note) => note.requestId)).size,
          kinds: [...new Set(notes.map((note) => note.note._tag))],
          stopped: ports.callsOf("PeerStop").length > 0,
        }).toStrictEqual({
          forwards: 2,
          notified: [T1],
          notes: 1,
          kinds: ["ReadOnlyNotApplied"],
          stopped: true,
        });
      })
  );
});

describe("a refused delegation whose read-only follow-up dies", () => {
  it.effect(
    "still frees the subagent's slot and settles its run with its parent once",
    () =>
      Effect.gen(function* () {
        const { story: remote, ports } = cairnStory({
          models: [[SONNET, { _tag: "OnPeer", brainId: PEER }]],
          failingPeerLaunches: [CHILD],
          failingPeerPermissions: [[CHILD, false]],
        });

        ports.duringCall("ModelCheck", () =>
          sendFromPort(setMode("read-only", CHILD))
        );
        ports.duringCall("Note", (call) =>
          call.delivery.note._tag === "ReadOnlyNotApplied"
            ? Effect.die("parent conversation gone")
            : Effect.void
        );

        yield* remote(
          asSystemActor,
          Story.given(t1, ...working("full-access")),
          Story.when(
            spawn({ model: Option.some(SONNET), mode: Option.some("auto") })
          ),
          committed(
            capacity,
            new SlotReserved({ threadId: CHILD }),
            new SlotReleased({ threadId: CHILD })
          ),
          committed(
            child,
            investigation({
              modeCeiling: "full-access",
              permissions: { mode: "auto", allow: [] },
            }),
            new PermissionsChanged({ permissions: readOnly }),
            new ThreadLaunched({ workspace: checkout }),
            new StopRequested({ subagents: "stop" }),
            new WakeHeld({}),
            launchFailed(CHILD, "transport_error")
          ),
          committed(t1, autoWakeCounted(1))
        ).pipe(withFrozenClock);

        expect({
          released: ports.callsOf("Release").map((call) => call.threadId),
          notes: ports
            .callsOf("Note")
            .map((call) => [call.delivery.threadId, call.delivery.note._tag]),
        }).toStrictEqual({
          released: [CHILD],
          notes: [
            [T1, "ReadOnlyNotApplied"],
            [T1, "Settlement"],
          ],
        });
      })
  );
});

const notice = readOnlyNotAppliedRequestId(CHILD, PEER);

const exchangesPerRun = (
  ports: TestPorts,
  duringLaunch: ReadonlyArray<readonly [SetPermissions | RequestStop, Actor]>
) => {
  const runs: Array<Array<string>> = [];
  const add = (entry: string) =>
    Effect.sync(() => {
      runs.at(-1)?.push(entry);
    });

  ports.duringCall("PeerLaunch", () =>
    Effect.sync(() => {
      runs.push([]);
    }).pipe(
      Effect.andThen(
        Effect.forEach(
          duringLaunch,
          ([command, actor]) => sendFromPort(command, actor),
          { discard: true }
        )
      )
    )
  );
  ports.duringCall("PeerPermissions", () => add("refused"));
  ports.duringCall("PeerStop", () => add("stop"));
  ports.duringCall("Note", (call) => add(call.delivery.requestId));

  return runs;
};

const exchangeSummary = (run: ReadonlyArray<string>) => ({
  stoppedAfterLastRefusal: run.lastIndexOf("stop") > run.lastIndexOf("refused"),
  notes: [...new Set(run.filter((entry) => entry === notice))],
});

const stopBeforeLastRefusal = (run: ReadonlyArray<string>) =>
  run.includes("stop") && run.indexOf("stop") < run.lastIndexOf("refused");

const stopRequestedDuringLaunch = (
  duringLaunch: ReadonlyArray<readonly [SetPermissions | RequestStop, Actor]>,
  recorded: ReadonlyArray<PermissionsChanged | StopRequested | WakeHeld>
) =>
  Effect.gen(function* () {
    const { story: remote, ports } = cairnStory({
      models: [[SONNET, { _tag: "OnPeer", brainId: PEER }]],
      placements: [[CHILD, PEER]],
      failingPeerPermissions: [[CHILD, false]],
    });
    const runs = exchangesPerRun(ports, duringLaunch);

    yield* remote(
      asSystemActor,
      Story.given(t1, ...working("full-access")),
      Story.when(
        spawn({ model: Option.some(SONNET), mode: Option.some("auto") })
      ),
      committed(capacity, new SlotReserved({ threadId: CHILD })),
      committed(
        child,
        investigation({
          modeCeiling: "full-access",
          permissions: { mode: "auto", allow: [] },
        }),
        new ThreadLaunched({ workspace: checkout }),
        ...recorded
      )
    ).pipe(withFrozenClock);

    return {
      played: runs.some(stopBeforeLastRefusal),
      runs: runs.map(exchangeSummary),
      resent: ports
        .callsOf("PeerStop")
        .filter((call) => call.subagents === "keep")
        .map((call) => [call.brainId, call.threadId]),
    };
  });

const stoppedOnceAndResent = (runs: ReadonlyArray<unknown>) => ({
  played: true,
  runs: runs.map(() => ({ stoppedAfterLastRefusal: true, notes: [notice] })),
  resent: [
    [PEER, CHILD],
    [PEER, CHILD],
  ],
});

describe("a stop that reached a peer brain before the subagent's launch did", () => {
  it.effect(
    "is sent to that brain again once the launch has landed and the brain refuses read only, with one stop on the subagent and one note to its parent",
    () =>
      Effect.gen(function* () {
        const outcome = yield* stopRequestedDuringLaunch(
          [
            [setMode("read-only", CHILD), deviceActor],
            [
              new RequestStop({ threadId: CHILD, subagents: "stop" }),
              systemActor,
            ],
          ],
          [
            new PermissionsChanged({ permissions: readOnly }),
            new StopRequested({ subagents: "stop" }),
            new WakeHeld({}),
          ]
        );

        expect(outcome).toStrictEqual(stoppedOnceAndResent(outcome.runs));
      })
  );

  it.effect(
    "is sent to that brain again when the user stopped the subagent during its launch and then made it read only",
    () =>
      Effect.gen(function* () {
        const outcome = yield* stopRequestedDuringLaunch(
          [
            [
              new RequestStop({ threadId: CHILD, subagents: "stop" }),
              deviceActor,
            ],
            [setMode("read-only", CHILD), deviceActor],
          ],
          [
            new StopRequested({ subagents: "stop" }),
            new WakeHeld({}),
            new PermissionsChanged({ permissions: readOnly }),
          ]
        );

        expect(outcome).toStrictEqual(stoppedOnceAndResent(outcome.runs));
      })
  );
});

describe("a note about read only a peer brain refused, whose delivery fails once", () => {
  it.effect(
    "reaches the parent on a retry, after one refused change and one stop",
    () =>
      Effect.gen(function* () {
        const { story: placed, ports } = cairnStory({
          placements: [[CHILD, PEER]],
          failingPeerPermissions: [[CHILD, false]],
          notesFailingOnce: [notice],
        });

        yield* placed(
          asDevice,
          Story.given(
            child,
            ...launchedHistory(
              requestLaunch(
                CHILD,
                P1,
                launchSpec(),
                Option.some(subagentOf(T1))
              )
            )
          ),
          Story.when(setMode("read-only", CHILD)),
          committed(
            child,
            new PermissionsChanged({ permissions: readOnly }),
            new StopRequested({ subagents: "stop" }),
            new WakeHeld({})
          )
        ).pipe(withFrozenClock);

        expect({
          forwards: ports.callsOf("PeerPermissions").length,
          stops: ports.callsOf("PeerStop").length,
          deliveries: ports
            .callsOf("Note")
            .map((call) => [call.delivery.threadId, call.delivery.requestId]),
        }).toStrictEqual({
          forwards: 1,
          stops: 1,
          deliveries: [
            [T1, notice],
            [T1, notice],
          ],
        });
      })
  );
});
