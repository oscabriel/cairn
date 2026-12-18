import { Story } from "@alchemy.run/domain/Story";
import { assert, describe, expect, it } from "@effect/vitest";
import { RuntimeContext } from "alchemy/RuntimeContext";
import { Effect, Layer, Option, Predicate, Schema } from "effect";

import { Approval, ApprovalAnswered } from "../src/aggregates/Approval.ts";
import {
  InteractionModeChanged,
  PermissionsChanged,
  SetInteractionMode,
  SetPermissions,
  Thread,
  ThreadState,
  ThreadUnarchived,
  UnarchiveThread,
  ThreadArchived,
  ThreadArchivedError,
  ThreadLaunched,
} from "../src/aggregates/Thread.ts";
import type { ThreadRecord } from "../src/aggregates/Thread.ts";
import { CurrentActor, Forbidden } from "../src/Auth.ts";
import type { Actor } from "../src/Auth.ts";
import { AnswerToolApproval } from "../src/decisions/AnswerToolApproval.ts";
import { BrainId } from "../src/Ids.ts";
import {
  ApplyInteractionMode,
  ApplyInteractionModeLive,
} from "../src/policies/ApplyInteractionMode.ts";
import { isModeWithin } from "../src/Types.ts";
import type { PermissionMode, Permissions } from "../src/Types.ts";
import { ThreadDetail } from "../src/views/ThreadDetailView.ts";
import { ThreadIndexView } from "../src/views/ThreadIndexView.ts";
import {
  A1,
  approvalRequestedBy,
  DEVICE,
  deviceActor,
  launchedHistory,
  launchRequestedBy,
  launchSpec,
  P1,
  PEER,
  peerActor,
  requestApproval,
  requestLaunch,
  STORY_START,
  subagentOf,
  systemActor,
  T1,
  T2,
  toolGate,
} from "./Fixtures.ts";
import {
  cairnStory,
  calmPorts,
  committed,
  makeTestPorts,
  withFrozenClock,
} from "./TestPorts.ts";
import type { TestPorts } from "./TestPorts.ts";

const asDevice = Story.provide(CurrentActor, deviceActor);

const t1 = Thread.ref(T1);

const supervised: Permissions = { mode: "approval-required", allow: ["bash"] };

const readOnly: Permissions = { mode: "read-only", allow: [] };

const supervisedReadOnly: Permissions = { ...supervised, mode: "read-only" };

const launchedIn = (permissions: Permissions) =>
  launchedHistory(requestLaunch(T1, P1, launchSpec({ permissions })));

const plan = new InteractionModeChanged({ interaction: "plan" });

const acting = new InteractionModeChanged({ interaction: "default" });

const recordAfter = Effect.fnUntraced(function* (
  ...events: ReadonlyArray<
    InteractionModeChanged | PermissionsChanged | ThreadArchived
  >
) {
  const kept: Array<ThreadRecord> = [];

  yield* cairnStory()
    .story(
      asDevice,
      Story.given(t1, ...launchedIn(supervised), ...events),
      Story.state(t1, (state) => {
        if (state._tag === "Thread") {
          kept.push(state);
        }
      })
    )
    .pipe(withFrozenClock);

  const [record] = kept;

  return record ?? assert.fail("the story kept no thread");
});

const standingOf = (record: ThreadRecord) => ({
  permissions: record.permissions,
  held: record.heldByPlanMode,
});

const stored = Schema.toCodecJson(ThreadState);

const storedFields = (record: ThreadRecord) => {
  const json = Schema.encodeUnknownSync(stored)(record);

  return Predicate.isObject(json)
    ? Object.fromEntries(Object.entries(json))
    : assert.fail("a stored thread is an object");
};

const storedBefore = (
  record: ThreadRecord,
  interaction?: "plan" | "default"
) => {
  const { heldByPlanMode: _held, ...fields } = storedFields(record);

  return interaction === undefined ? fields : { ...fields, interaction };
};

const read = (json: unknown) => {
  const state = Schema.decodeUnknownSync(stored)(json);

  return state._tag === "Thread"
    ? state
    : assert.fail("a stored thread reads as a thread");
};

describe("a thread record kept while threads had a plan mode", () => {
  it.effect(
    "reads plan as read only, keeping what it held, and default or no mode exactly as stored",
    () =>
      Effect.gen(function* () {
        const record = yield* recordAfter();

        expect({
          plan: standingOf(read(storedBefore(record, "plan"))),
          default: read(storedBefore(record, "default")),
          none: read(storedBefore(record)),
        }).toStrictEqual({
          plan: {
            permissions: supervisedReadOnly,
            held: Option.some(supervised),
          },
          default: record,
          none: record,
        });
      })
  );

  it.effect(
    "stays read only when written and read again, and is written with no interaction mode",
    () =>
      Effect.gen(function* () {
        const held = read(storedBefore(yield* recordAfter(), "plan"));
        const written = storedFields(held);

        expect({
          mentions: Object.hasOwn(written, "interaction"),
          mode: written.permissions,
          again: read(written),
        }).toStrictEqual({
          mentions: false,
          mode: { mode: "read-only", allow: ["bash"] },
          again: held,
        });
      })
  );

  it.effect("reads the same inside the view a client and a peer receive", () =>
    Effect.gen(function* () {
      const record = yield* recordAfter();
      const codec = Schema.toCodecJson(ThreadDetail);
      const detail = yield* Schema.decodeUnknownEffect(codec)({
        thread: storedBefore(record, "plan"),
        approvals: [],
        children: [],
        descendantRequests: [],
      });

      expect(
        detail.thread._tag === "Thread" && standingOf(detail.thread)
      ).toStrictEqual({
        permissions: supervisedReadOnly,
        held: Option.some(supervised),
      });
    })
  );
});

describe("a thread history with plan mode in it", () => {
  it.effect(
    "folds to the state its stored record reads as, whether it ended in plan or left it",
    () =>
      Effect.gen(function* () {
        const before = yield* recordAfter();

        expect({
          endedInPlan: yield* recordAfter(plan),
          leftPlan: yield* recordAfter(plan, acting),
          neverPlanned: yield* recordAfter(acting),
        }).toStrictEqual({
          endedInPlan: read(storedBefore(before, "plan")),
          leftPlan: before,
          neverPlanned: before,
        });
      })
  );

  it.effect(
    "stays read only through a permission change made in plan mode, and has that change after it",
    () =>
      Effect.gen(function* () {
        const changed = new PermissionsChanged({
          permissions: { mode: "full-access", allow: [] },
        });

        expect({
          during: standingOf(yield* recordAfter(plan, changed)),
          after: standingOf(yield* recordAfter(plan, changed, acting)),
          twice: standingOf(yield* recordAfter(plan, plan, acting)),
        }).toStrictEqual({
          during: {
            permissions: readOnly,
            held: Option.some({ mode: "full-access", allow: [] }),
          },
          after: {
            permissions: { mode: "full-access", allow: [] },
            held: Option.none(),
          },
          twice: { permissions: supervised, held: Option.none() },
        });
      })
  );

  it.effect(
    "never widens a thread made read only by the user when a default follows",
    () =>
      Effect.gen(function* () {
        const narrowed = new PermissionsChanged({ permissions: readOnly });

        expect({
          outside: standingOf(yield* recordAfter(narrowed, acting)),
          inPlan: standingOf(yield* recordAfter(plan, narrowed, acting)),
        }).toStrictEqual({
          outside: { permissions: readOnly, held: Option.none() },
          inPlan: { permissions: readOnly, held: Option.none() },
        });
      })
  );
});

const heldFrom: Permissions = { mode: "auto-accept-edits", allow: [] };

const modesSavedWhilePicking = Effect.fnUntraced(function* (
  mode: PermissionMode
) {
  const saved: Array<PermissionMode> = [];
  const picked: Permissions = { mode, allow: [] };

  yield* cairnStory()
    .story(
      asDevice,
      Story.given(t1, ...launchedIn(heldFrom), plan),
      Story.when(new SetPermissions({ threadId: T1, permissions: picked })),
      committed(
        t1,
        Story.anyOrder(acting, new PermissionsChanged({ permissions: picked }))
      ),
      Story.emitted(ThreadIndexView, t1, (entries) => {
        for (const { state } of entries.slice(launchedIn(heldFrom).length)) {
          if (state?._tag === "Thread") {
            saved.push(state.permissions.mode);
          }
        }
      })
    )
    .pipe(withFrozenClock);

  return saved;
});

describe("a thread held read only since plan mode was retired", () => {
  it.effect(
    "never shows a mode wider than the user's pick while the pick reaches the thread index",
    () =>
      Effect.gen(function* () {
        const picks = [
          "read-only",
          "approval-required",
          "auto-accept-edits",
          "full-access",
        ] as const;
        const seen = yield* Effect.forEach(picks, (mode) =>
          Effect.map(modesSavedWhilePicking(mode), (saved) => ({
            mode,
            saved,
            wider: saved.filter((shown) => !isModeWithin(shown, mode)),
          }))
        );

        expect(seen).toStrictEqual(
          picks.map((mode) => ({
            mode,
            saved: ["read-only", "read-only", mode],
            wider: [],
          }))
        );
      })
  );

  it.effect("takes the mode the user picks, here and in its conversation", () =>
    Effect.gen(function* () {
      const { story, ports } = cairnStory();
      const picked: Permissions = { mode: "full-access", allow: [] };

      yield* story(
        asDevice,
        Story.given(t1, ...launchedIn(supervised), plan),
        Story.when(new SetPermissions({ threadId: T1, permissions: picked })),
        committed(t1, new PermissionsChanged({ permissions: picked }), acting),
        Story.state(t1, {
          permissions: picked,
          heldByPlanMode: Option.none(),
        })
      ).pipe(withFrozenClock);

      expect(
        ports.callsOf("SetPermissions").map((call) => call.choice)
      ).toStrictEqual([{ threadId: T1, permissions: picked }]);
    })
  );

  it.effect("refuses a command that was waiting for an answer", () =>
    cairnStory()
      .story(
        asDevice,
        Story.given(
          t1,
          ...launchedIn({ mode: "approval-required", allow: [] }),
          plan
        ),
        Story.given(
          Approval.ref(A1),
          approvalRequestedBy(requestApproval(A1, T1, toolGate("bash")))
        ),
        Story.when(
          new AnswerToolApproval({
            approvalId: A1,
            threadId: T1,
            decision: "accept_for_thread",
            note: Option.none(),
            decider: Option.none(),
          })
        ),
        committed(
          Approval.ref(A1),
          new ApprovalAnswered({
            threadId: T1,
            kind: "tool_gate",
            answer: {
              _tag: "tool_gate",
              decision: "accept_for_thread",
              note: Option.none(),
              refusedReadOnly: true,
            },
            decider: { _tag: "User", deviceId: Option.some(DEVICE) },
          })
        ),
        committed(t1)
      )
      .pipe(withFrozenClock)
  );

  it.effect("takes read only to its conversation when it is unarchived", () =>
    Effect.gen(function* () {
      const { story, ports } = cairnStory();

      yield* story(
        asDevice,
        Story.given(
          t1,
          ...launchedIn(supervised),
          plan,
          new ThreadArchived({})
        ),
        Story.when(new UnarchiveThread({ threadId: T1 })),
        committed(t1, new ThreadUnarchived({})),
        Story.state(t1, { permissions: supervisedReadOnly })
      ).pipe(withFrozenClock);

      expect(
        ports.callsOf("RebindRole").map((call) => call.rebind.heldByPlanMode)
      ).toStrictEqual([true]);
    })
  );
});

const runtime: RuntimeContext["Service"] = {
  Type: "RetiredPlanMode",
  id: "retired-plan-mode",
  env: {},
  get: () => Effect.undefined,
  set: (id) => Effect.succeed(id),
};

const deliver = Effect.fnUntraced(function* (
  ports: TestPorts,
  record: ThreadRecord,
  interaction: "default" | "plan"
) {
  const event = yield* Schema.decodeEffect(
    Schema.toCodecJson(InteractionModeChanged)
  )({ _tag: "InteractionModeChanged", interaction });

  yield* Effect.gen(function* () {
    const handle = yield* ApplyInteractionMode;

    yield* handle({
      key: t1,
      route: undefined,
      source: t1,
      event,
      envelope: {
        id: T1,
        stream: `Thread/${T1}`,
        seq: 3,
        at: STORY_START,
        commandId: "c-plan",
        correlationId: "c-plan",
      },
      state: undefined,
    });
  }).pipe(
    Effect.provide(
      ApplyInteractionModeLive.pipe(
        Layer.provide(ports.layer),
        Layer.provide(Layer.mock(Thread, { get: () => Effect.succeed(record) }))
      )
    ),
    Effect.provideService(RuntimeContext, runtime)
  );

  return {
    here: ports.callsOf("SetPermissions").map((call) => call.choice),
    onPeer: ports.callsOf("PeerPermissions").map((call) => call.choice),
  };
});

describe(ApplyInteractionMode, () => {
  it.effect(
    "makes the conversation read only for a plan change left undelivered, here or on the peer that runs it",
    () =>
      Effect.gen(function* () {
        const held = yield* recordAfter(plan);

        expect({
          local: yield* deliver(makeTestPorts(calmPorts), held, "plan"),
          peer: yield* deliver(
            makeTestPorts({ ...calmPorts, placements: [[T1, PEER]] }),
            held,
            "plan"
          ),
        }).toStrictEqual({
          local: {
            here: [{ threadId: T1, permissions: supervisedReadOnly }],
            onPeer: [],
          },
          peer: { here: [], onPeer: [{ threadId: T1, permissions: readOnly }] },
        });
      })
  );

  it.effect(
    "carries nothing for a default change, nor for a plan change the user has since moved on from",
    () =>
      Effect.gen(function* () {
        const nothing = { here: [], onPeer: [] };

        expect({
          default: yield* deliver(
            makeTestPorts(calmPorts),
            yield* recordAfter(plan, acting),
            "default"
          ),
          defaultWhileHeld: yield* deliver(
            makeTestPorts(calmPorts),
            yield* recordAfter(plan),
            "default"
          ),
          stalePlan: yield* deliver(
            makeTestPorts(calmPorts),
            yield* recordAfter(plan, acting),
            "plan"
          ),
        }).toStrictEqual({
          default: nothing,
          defaultWhileHeld: nothing,
          stalePlan: nothing,
        });
      })
  );
});

const asPeer = Story.provide(CurrentActor, peerActor);

const sentByPeer = (interaction: "default" | "plan") =>
  new SetInteractionMode({ threadId: T1, interaction });

const hostedLaunch = requestLaunch(
  T1,
  P1,
  launchSpec({ permissions: supervised })
);

const fromPeer = Option.some(PEER);

const hosted = launchedHistory(hostedLaunch, fromPeer);

const narrowed = new PermissionsChanged({ permissions: supervisedReadOnly });

describe(SetInteractionMode, () => {
  it.effect(
    "makes a thread read only for the older peer brain it came from, here and in its conversation, and once",
    () =>
      Effect.gen(function* () {
        const { story, ports } = cairnStory();

        yield* story(
          asPeer,
          Story.given(t1, ...hosted),
          Story.when(sentByPeer("plan")),
          committed(t1, narrowed),
          Story.state(t1, {
            permissions: supervisedReadOnly,
            heldByPlanMode: Option.none(),
          }),
          Story.when(sentByPeer("plan")),
          committed(t1)
        ).pipe(withFrozenClock);

        expect(
          ports.callsOf("SetPermissions").map((call) => call.choice)
        ).toStrictEqual([{ threadId: T1, permissions: supervisedReadOnly }]);
      })
  );

  it.effect("makes a thread read only before it has launched", () =>
    cairnStory()
      .story(
        asPeer,
        Story.given(t1, launchRequestedBy(hostedLaunch, fromPeer)),
        Story.when(sentByPeer("plan")),
        committed(t1, narrowed),
        Story.state(t1, { permissions: supervisedReadOnly, launched: false })
      )
      .pipe(withFrozenClock)
  );

  it.effect(
    "opens the conversation read only when it arrives while the thread prepares",
    () =>
      Effect.gen(function* () {
        const { story, ports } = cairnStory();

        ports.duringPrepare(() =>
          Effect.serviceOption(Thread).pipe(
            Effect.flatMap(
              Option.match({
                onNone: () => Effect.die("no thread client in a port call"),
                onSome: (threads) =>
                  threads
                    .send(sentByPeer("plan"))
                    .pipe(
                      Effect.provideService(CurrentActor, peerActor),
                      Effect.orDie,
                      Effect.asVoid
                    ),
              })
            )
          )
        );

        const launch = requestLaunch(
          T1,
          P1,
          launchSpec({ permissions: supervised }),
          Option.some(subagentOf(T2))
        );

        yield* story(
          asPeer,
          Story.when(launch),
          committed(
            t1,
            launchRequestedBy(launch, fromPeer),
            narrowed,
            new ThreadLaunched({ workspace: launch.launch.workspace })
          )
        ).pipe(withFrozenClock);

        expect({
          opened: ports.callsOf("Open").map((call) => call.spec.permissions),
          conversation: ports.conversationPermissions(T1),
        }).toStrictEqual({
          opened: [supervisedReadOnly],
          conversation: Option.some(supervisedReadOnly),
        });
      })
  );

  it.effect(
    "accepts default and changes nothing, on a writable, a read-only and a held thread",
    () =>
      Effect.gen(function* () {
        const { story, ports } = cairnStory();

        yield* story(
          asPeer,
          Story.given(t1, ...hosted),
          Story.when(sentByPeer("default")),
          committed(t1),
          Story.state(t1, { permissions: supervised }),
          Story.when(sentByPeer("plan")),
          committed(t1, narrowed),
          Story.when(sentByPeer("default")),
          committed(t1),
          Story.state(t1, { permissions: supervisedReadOnly })
        ).pipe(withFrozenClock);
        yield* cairnStory()
          .story(
            asPeer,
            Story.given(t1, ...hosted, plan),
            Story.when(sentByPeer("default")),
            committed(t1),
            Story.when(sentByPeer("plan")),
            committed(t1),
            Story.state(t1, {
              permissions: supervisedReadOnly,
              heldByPlanMode: Option.some(supervised),
            })
          )
          .pipe(withFrozenClock);

        expect(ports.callsOf("SetPermissions")).toHaveLength(1);
      })
  );

  it.effect(
    "refuses a device, the system and a peer brain the thread did not come from, and changes nothing",
    () =>
      Effect.gen(function* () {
        const otherPeer: Actor = {
          _tag: "PeerBrain",
          brainId: BrainId.make("brain-other"),
        };
        const refused = new Forbidden({ reason: "peer_scope" });
        const local = launchedIn(supervised);

        for (const [actor, history] of [
          [deviceActor, hosted],
          [systemActor, hosted],
          [otherPeer, hosted],
          [deviceActor, local],
          [systemActor, local],
          [peerActor, local],
        ] as const) {
          for (const interaction of ["plan", "default"] as const) {
            const { story, ports } = cairnStory();

            yield* story(
              Story.provide(CurrentActor, actor),
              Story.given(t1, ...history),
              Story.when(sentByPeer(interaction)),
              Story.rejected(refused),
              committed(t1),
              Story.state(t1, { permissions: supervised })
            ).pipe(withFrozenClock);

            expect(ports.callsOf("SetPermissions")).toStrictEqual([]);
          }
        }
      })
  );

  it.effect("refuses an archived thread, as SetPermissions does", () =>
    cairnStory()
      .story(
        asPeer,
        Story.given(t1, ...hosted, new ThreadArchived({})),
        Story.when(sentByPeer("plan")),
        Story.rejected(new ThreadArchivedError({ threadId: T1 })),
        committed(t1)
      )
      .pipe(withFrozenClock)
  );
});
