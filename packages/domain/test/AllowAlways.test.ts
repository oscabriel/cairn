import { Story } from "@alchemy.run/domain/Story";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Option, Predicate, Schema } from "effect";

import {
  AnswerApproval,
  Approval,
  ApprovalAnswered,
  InvalidDecision,
} from "../src/aggregates/Approval.ts";
import { Capacity, SlotReserved } from "../src/aggregates/Capacity.ts";
import {
  AlwaysAllowedToolAdded,
  AlwaysAllowedToolRemoved,
  LastUsedModelRecorded,
  RemoveAlwaysAllowedTool,
  Settings,
  SettingsState,
} from "../src/aggregates/Settings.ts";
import {
  PermissionsChanged,
  Thread,
  ThreadLaunched,
} from "../src/aggregates/Thread.ts";
import { CurrentActor, Forbidden } from "../src/Auth.ts";
import { AnswerToolApproval } from "../src/decisions/AnswerToolApproval.ts";
import { BRAIN_KEY } from "../src/Ids.ts";
import { APPROVE_STEP_TOOL } from "../src/Types.ts";
import type { Permissions, ToolGateDecision } from "../src/Types.ts";
import { SettingsView } from "../src/views/SettingsView.ts";
import {
  A1,
  approvalRequestedBy,
  CHILD,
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
  SONNET,
  subagentOf,
  systemActor,
  T1,
  T2,
  toolGate,
  userRoute,
  worktree,
} from "./Fixtures.ts";
import { cairnStory, committed, withFrozenClock } from "./TestPorts.ts";

const asDevice = Story.provide(CurrentActor, deviceActor);

const asSystem = Story.provide(CurrentActor, systemActor);

const asPeer = Story.provide(CurrentActor, peerActor);

const t1 = Thread.ref(T1);

const t2 = Thread.ref(T2);

const child = Thread.ref(CHILD);

const settings = Settings.ref(BRAIN_KEY);

const supervised: Permissions = { mode: "approval-required", allow: [] };

const supervisedLaunch = (threadId: typeof T1) =>
  requestLaunch(threadId, P1, launchSpec({ permissions: supervised }));

const bashGateFor = (threadId: typeof T1) =>
  Story.given(
    Approval.ref(A1),
    approvalRequestedBy(requestApproval(A1, threadId, toolGate("bash")))
  );

const answer = (decision: ToolGateDecision) =>
  new AnswerToolApproval({
    approvalId: A1,
    threadId: T1,
    decision,
    note: Option.none(),
    decider: Option.none(),
  });

const answeredAlways = new ApprovalAnswered({
  threadId: T1,
  kind: "tool_gate",
  answer: {
    _tag: "tool_gate",
    decision: "accept_always",
    note: Option.none(),
    refusedReadOnly: false,
  },
  decider: { _tag: "User", deviceId: Option.some(DEVICE) },
});

const bashAlways = new AlwaysAllowedToolAdded({ tool: "bash" });

const lastUsedSonnet = new LastUsedModelRecorded({ model: SONNET });

const StoredSettingsJson = Schema.toCodecJson(SettingsState);

describe("Always allow", () => {
  it.effect(
    "adds the tool to the standing allows and to the thread that asked",
    () =>
      Effect.gen(function* () {
        const { story, ports } = cairnStory();

        yield* story(
          asDevice,
          Story.given(t1, ...launchedHistory(supervisedLaunch(T1))),
          bashGateFor(T1),
          Story.when(answer("accept_always")),
          committed(Approval.ref(A1), answeredAlways),
          committed(settings, bashAlways),
          committed(
            t1,
            new PermissionsChanged({
              permissions: { mode: "approval-required", allow: ["bash"] },
            })
          ),
          Story.state(settings, (state) => {
            expect(state.alwaysAllowedTools).toStrictEqual(["bash"]);
          }),
          Story.view(SettingsView, BRAIN_KEY, (view) => {
            expect(view.settings.alwaysAllowedTools).toStrictEqual(["bash"]);
          })
        ).pipe(withFrozenClock);

        expect(
          ports.callsOf("SetPermissions").map((call) => call.choice)
        ).toStrictEqual([
          {
            threadId: T1,
            permissions: { mode: "approval-required", allow: ["bash"] },
          },
        ]);
      })
  );

  it.effect(
    "records a standing allow once when the thread already allows the tool",
    () =>
      Effect.gen(function* () {
        const { story } = cairnStory();

        yield* story(
          asDevice,
          Story.given(t1, ...launchedHistory(supervisedLaunch(T1))),
          Story.given(settings, bashAlways),
          bashGateFor(T1),
          Story.when(answer("accept_always")),
          committed(Approval.ref(A1), answeredAlways),
          committed(settings),
          committed(
            t1,
            new PermissionsChanged({
              permissions: { mode: "approval-required", allow: ["bash"] },
            })
          ),
          Story.state(settings, (state) => {
            expect(state.alwaysAllowedTools).toStrictEqual(["bash"]);
          })
        ).pipe(withFrozenClock);
      })
  );

  it.effect(
    "opens a thread launched later with the tool allowed and its own mode",
    () =>
      Effect.gen(function* () {
        const { story, ports } = cairnStory();
        const launchT2 = supervisedLaunch(T2);

        yield* story(
          asSystem,
          Story.given(settings, bashAlways),
          Story.when(launchT2),
          committed(settings, lastUsedSonnet),
          committed(
            t2,
            launchRequestedBy(launchT2),
            new ThreadLaunched({ workspace: launchT2.launch.workspace })
          )
        ).pipe(withFrozenClock);

        expect(
          ports.callsOf("Open").map((call) => call.spec.permissions)
        ).toStrictEqual([{ mode: "approval-required", allow: ["bash"] }]);
      })
  );

  it.effect(
    "opens a subagent with only what its launch names, whatever the standing allows",
    () =>
      Effect.gen(function* () {
        const { story, ports } = cairnStory();
        const launchT1 = supervisedLaunch(T1);
        const subagent = requestLaunch(
          CHILD,
          P1,
          launchSpec({
            workspace: worktree,
            modeCeiling: "approval-required",
            permissions: { mode: "approval-required", allow: ["read_file"] },
          }),
          Option.some(subagentOf(T1))
        );

        yield* story(
          asSystem,
          Story.given(t1, ...launchedHistory(launchT1)),
          Story.given(settings, bashAlways),
          Story.given(
            Capacity.ref(BRAIN_KEY),
            new SlotReserved({ threadId: CHILD })
          ),
          Story.when(subagent),
          committed(
            child,
            launchRequestedBy(subagent),
            new ThreadLaunched({ workspace: worktree })
          )
        ).pipe(withFrozenClock);

        expect(
          ports.callsOf("Open").map((call) => call.spec.permissions)
        ).toStrictEqual([{ mode: "approval-required", allow: ["read_file"] }]);
      })
  );

  it.effect(
    "opens a workflow node with only what its launch names, whatever the standing allows",
    () =>
      Effect.gen(function* () {
        const { story, ports } = cairnStory();
        const launchT1 = supervisedLaunch(T1);
        const node = requestLaunch(
          CHILD,
          P1,
          launchSpec({
            modeCeiling: "approval-required",
            permissions: supervised,
          }),
          Option.some({
            parentThreadId: T1,
            rootThreadId: T1,
            relation: "workflow_node",
          })
        );

        yield* story(
          asSystem,
          Story.given(t1, ...launchedHistory(launchT1)),
          Story.given(settings, bashAlways),
          Story.when(node),
          committed(
            child,
            launchRequestedBy(node),
            new ThreadLaunched({ workspace: node.launch.workspace })
          )
        ).pipe(withFrozenClock);

        expect(
          ports.callsOf("Open").map((call) => call.spec.permissions)
        ).toStrictEqual([{ mode: "approval-required", allow: [] }]);
      })
  );

  it.effect(
    "stops allowing a removed tool in threads launched afterwards",
    () =>
      Effect.gen(function* () {
        const { story, ports } = cairnStory();
        const launchT2 = supervisedLaunch(T2);

        yield* story(
          asDevice,
          Story.given(settings, bashAlways),
          Story.when(new RemoveAlwaysAllowedTool({ tool: "bash" })),
          committed(settings, new AlwaysAllowedToolRemoved({ tool: "bash" })),
          Story.when(new RemoveAlwaysAllowedTool({ tool: "bash" })),
          committed(settings),
          Story.view(SettingsView, BRAIN_KEY, (view) => {
            expect(view.settings.alwaysAllowedTools).toStrictEqual([]);
          }),
          asSystem,
          Story.when(launchT2),
          committed(settings, lastUsedSonnet),
          committed(
            t2,
            launchRequestedBy(launchT2),
            new ThreadLaunched({ workspace: launchT2.launch.workspace })
          )
        ).pipe(withFrozenClock);

        expect(
          ports.callsOf("Open").map((call) => call.spec.permissions)
        ).toStrictEqual([supervised]);
      })
  );

  it.effect("refuses a standing allow and its removal from a peer brain", () =>
    Effect.gen(function* () {
      const { story } = cairnStory();

      yield* story(
        asPeer,
        Story.given(
          t1,
          ...launchedHistory(supervisedLaunch(T1), Option.some(PEER))
        ),
        Story.given(
          Approval.ref(A1),
          approvalRequestedBy(
            requestApproval(
              A1,
              T1,
              toolGate("bash"),
              userRoute(T1),
              Option.some(PEER)
            )
          )
        ),
        Story.given(settings, bashAlways),
        Story.when(answer("accept_always")),
        Story.rejected(new Forbidden({ reason: "peer_scope" })),
        Story.when(new RemoveAlwaysAllowedTool({ tool: "bash" })),
        Story.rejected(new Forbidden({ reason: "peer_scope" }))
      ).pipe(withFrozenClock);
    })
  );

  it.effect("takes Always allow only through the tool approval decision", () =>
    Effect.gen(function* () {
      const { story } = cairnStory();

      yield* story(
        asDevice,
        Story.given(t1, ...launchedHistory(supervisedLaunch(T1))),
        bashGateFor(T1),
        Story.when(
          new AnswerApproval({
            approvalId: A1,
            answer: {
              _tag: "tool_gate",
              decision: "accept_always",
              note: Option.none(),
              refusedReadOnly: false,
            },
            decider: Option.none(),
          })
        ),
        Story.rejected(
          new InvalidDecision({ approvalId: A1, reason: "needs_decision" })
        )
      ).pipe(withFrozenClock);
    })
  );

  it.effect.each(["accept_always", "accept_for_thread"] as const)(
    "refuses %s on a workflow's approve step, which asks every time",
    (decision) =>
      Effect.gen(function* () {
        const { story } = cairnStory();

        yield* story(
          asDevice,
          Story.given(t1, ...launchedHistory(supervisedLaunch(T1))),
          Story.given(
            Approval.ref(A1),
            approvalRequestedBy(
              requestApproval(A1, T1, toolGate(APPROVE_STEP_TOOL))
            )
          ),
          Story.when(answer(decision)),
          Story.rejected(
            new InvalidDecision({ approvalId: A1, reason: "once_only" })
          )
        ).pipe(withFrozenClock);
      })
  );

  it("reads a settings row kept before standing allows as one with none", () => {
    const keptBefore = {
      brainId: "brain-self",
      name: null,
      titleModel: null,
      judgeModel: null,
      defaultBudget: { maxListMicros: null, maxTokens: null, warnPercent: 80 },
      bridgeEnabled: false,
      bridgeSlotCap: 4,
      lastUsedModel: SONNET,
      favoriteModels: [],
      executor: null,
      allowedOrigins: [],
    };

    expect({
      kept: Schema.decodeSync(StoredSettingsJson)(keptBefore)
        .alwaysAllowedTools,
      written: Predicate.hasProperty(
        Schema.encodeSync(StoredSettingsJson)(Settings.definition.initial),
        "alwaysAllowedTools"
      ),
    }).toStrictEqual({ kept: [], written: true });
  });
});
