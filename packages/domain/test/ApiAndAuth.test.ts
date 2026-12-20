import * as Domain from "@alchemy.run/domain";
import * as DomainEffectUI from "@alchemy.run/domain/EffectUI";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Layer, Option } from "effect";

import { AuthMiddleware, Forbidden, Unauthenticated } from "../src/Auth.ts";
import { Cairn, CairnHandlers } from "../src/Cairn.ts";
import { CairnApi } from "../src/CairnApi.ts";
import { BRAIN_KEY } from "../src/Ids.ts";
import type { ProjectId, ThreadId } from "../src/Ids.ts";
import {
  CHILD,
  DEVICE,
  deviceActor,
  launchSpec,
  P1,
  PEER,
  peerActor,
  subagentOf,
  systemActor,
  T1,
  T2,
  worktree,
} from "./Fixtures.ts";
import {
  actorHeaders,
  calmPorts,
  makeTestPorts,
  TestAuthMiddleware,
} from "./TestPorts.ts";

const world = Cairn.layer(CairnHandlers).pipe(
  Layer.provide(makeTestPorts(calmPorts).layer),
  Layer.provide(Domain.InMemory)
);

const withCairn = <A, E>(
  use: (cairn: Domain.Api.ClientOf<typeof CairnApi>) => Effect.Effect<A, E>
) =>
  CairnApi.clientInProcess.pipe(
    Effect.flatMap(use),
    Effect.provide(TestAuthMiddleware),
    Effect.scoped,
    Effect.provide(world)
  );

const asDevice = { headers: actorHeaders(deviceActor) };

const asPeer = { headers: actorHeaders(peerActor) };

const deviceActorId = DEVICE;

const addProject = (projectId: ProjectId = P1) => ({
  projectId,
  title: "Cairn",
  root: "/srv/cairn",
  isScratch: false,
});

const projectThreadLaunch = (threadId: ThreadId = T1) => ({
  threadId,
  projectId: P1,
  launch: launchSpec(),
});

const rootLaunch = (threadId: ThreadId = T1) => ({
  threadId,
  projectId: P1,
  lineage: Option.none(),
  launch: launchSpec(),
  initialPrompt: Option.none(),
  doneWhen: Option.none(),
  forkFrom: Option.none(),
});

const peerChildLaunch = {
  threadId: CHILD,
  projectId: P1,
  lineage: Option.some(subagentOf(T1)),
  launch: launchSpec({
    workspace: worktree,
    modeCeiling: "auto",
    permissions: { mode: "auto", allow: [] },
  }),
  initialPrompt: Option.none(),
  doneWhen: Option.none(),
  forkFrom: Option.none(),
};

const tagOf = (error: { readonly _tag: string }) => error._tag;

const reasonOf = (error: { readonly _tag: string }) =>
  error instanceof Forbidden ? error.reason : error._tag;

describe(AuthMiddleware, () => {
  it("answers an unauthenticated caller 401 and a forbidden one 403", () => {
    expect([
      Unauthenticated.ast.annotations?.httpApiStatus,
      Forbidden.ast.annotations?.httpApiStatus,
    ]).toStrictEqual([401, 403]);
  });

  it.live(
    "refuses a command, a view and a query that carry no actor as Unauthenticated",
    () =>
      withCairn((cairn) =>
        Effect.gen(function* () {
          const command = yield* Effect.flip(cairn.AddProject(addProject()));
          const view = yield* Effect.flip(
            cairn.ShellSidebarView.get(BRAIN_KEY)
          );
          const query = yield* Effect.flip(
            cairn.EarlierThreadsQuery({ projectId: P1 })
          );
          const garbled = yield* Effect.flip(
            cairn.SettingsView.get(BRAIN_KEY, {
              headers: { "x-cairn-test-actor": "{not an actor" },
            })
          );

          expect([command, view, query, garbled].map(tagOf)).toStrictEqual([
            "Unauthenticated",
            "Unauthenticated",
            "Unauthenticated",
            "Unauthenticated",
          ]);
        })
      )
  );

  it.live("admits a paired device to send commands and read every screen", () =>
    withCairn((cairn) =>
      Effect.gen(function* () {
        yield* cairn.AddProject(addProject(), asDevice);
        yield* cairn.LaunchProjectThread(projectThreadLaunch(), {
          ...asDevice,
          consistency: "strong",
        });
        const sidebar = yield* cairn.ShellSidebarView.get(BRAIN_KEY, asDevice);
        const detail = yield* cairn.ThreadDetailView.get(T1, asDevice);
        const earlier = yield* cairn.EarlierThreadsQuery(
          { projectId: P1 },
          asDevice
        );

        expect({
          projects: sidebar?.projects.map((project) => project.projectId),
          thread:
            detail?.thread._tag === "Thread" ? detail.thread.projectId : null,
          earlier: earlier.entries,
          system: yield* cairn.SettingsView.get(BRAIN_KEY, {
            headers: actorHeaders(systemActor),
          }).pipe(Effect.map((settings) => settings !== undefined)),
        }).toStrictEqual({
          projects: [P1],
          thread: P1,
          earlier: [],
          system: true,
        });
      })
    )
  );

  it.live(
    "keeps a peer brain out of every brain-wide screen and query with peer_scope",
    () =>
      withCairn((cairn) =>
        Effect.gen(function* () {
          const refusals = yield* Effect.all([
            Effect.flip(cairn.ShellSidebarView.get(BRAIN_KEY, asPeer)),
            Effect.flip(cairn.SettingsView.get(BRAIN_KEY, asPeer)),
            Effect.flip(cairn.UsagePageView.get(BRAIN_KEY, asPeer)),
            Effect.flip(cairn.MachinesView.get(BRAIN_KEY, asPeer)),
            Effect.flip(cairn.GoalPanelView.get(T1, asPeer)),
            Effect.flip(cairn.WorkflowStepsView.get(T1, asPeer)),
            Effect.flip(cairn.EarlierThreadsQuery({ projectId: P1 }, asPeer)),
            Effect.flip(cairn.EarlierThreadQuery({ threadId: T1 }, asPeer)),
          ]);

          expect(
            refusals.map((refusal) =>
              refusal._tag === "Forbidden" ? refusal.reason : refusal._tag
            )
          ).toStrictEqual(Array.from({ length: 8 }, () => "peer_scope"));
        })
      )
  );

  it.live("lets a peer brain read only the threads it sent here", () =>
    withCairn((cairn) =>
      Effect.gen(function* () {
        yield* cairn.AddProject(addProject(), asDevice);
        yield* cairn.LaunchProjectThread(projectThreadLaunch(), {
          ...asDevice,
          consistency: "strong",
        });
        yield* cairn.RequestLaunch(peerChildLaunch, {
          ...asPeer,
          consistency: "strong",
        });

        const own = yield* cairn.ThreadDetailView.get(CHILD, asPeer);
        const local = yield* Effect.flip(
          cairn.ThreadDetailView.get(T1, asPeer)
        );

        expect({
          own: own?.thread._tag === "Thread" ? own.thread.origin : null,
          local: local._tag === "Forbidden" ? local.reason : local._tag,
        }).toStrictEqual({ own: Option.some(PEER), local: "peer_scope" });
      })
    )
  );

  it.live("refuses a peer brain every brain-wide command with peer_scope", () =>
    withCairn((cairn) =>
      Effect.gen(function* () {
        yield* cairn.AddProject(addProject(), asDevice);

        const refusals = yield* Effect.all([
          Effect.flip(cairn.AddProject(addProject(), asPeer)),
          Effect.flip(
            cairn.RenameProject({ projectId: P1, title: "X" }, asPeer)
          ),
          Effect.flip(cairn.RemoveProject({ projectId: P1 }, asPeer)),
          Effect.flip(cairn.LaunchProjectThread(projectThreadLaunch(), asPeer)),
          Effect.flip(
            cairn.ArchiveProjectThread({ projectId: P1, threadId: T1 }, asPeer)
          ),
          Effect.flip(
            cairn.UnarchiveProjectThread(
              { projectId: P1, threadId: T1 },
              asPeer
            )
          ),
          Effect.flip(cairn.ConfigureCapacity({ maxSlots: 4 }, asPeer)),
          Effect.flip(cairn.UnlinkExecutor({}, asPeer)),
          Effect.flip(cairn.SetAllowedOrigins({ origins: [] }, asPeer)),
          Effect.flip(cairn.UnlinkPeerBrain({ brainId: PEER }, asPeer)),
          Effect.flip(cairn.RevokeDevice({ deviceId: deviceActorId }, asPeer)),
        ]);

        expect(refusals.map(reasonOf)).toStrictEqual(
          Array.from({ length: 11 }, () => "peer_scope")
        );
      })
    )
  );

  it.live(
    "admits a peer brain to its own threads only, and derives launch origins from the actor",
    () =>
      withCairn((cairn) =>
        Effect.gen(function* () {
          yield* cairn.AddProject(addProject(), asDevice);
          yield* cairn.LaunchProjectThread(projectThreadLaunch(), {
            ...asDevice,
            consistency: "strong",
          });
          yield* cairn.RequestLaunch(peerChildLaunch, {
            ...asPeer,
            consistency: "strong",
          });
          yield* cairn.RenameThread(
            { threadId: CHILD, title: "Mine" },
            { ...asPeer, consistency: "strong" }
          );

          const refusals = yield* Effect.all([
            Effect.flip(
              cairn.RenameThread({ threadId: T1, title: "X" }, asPeer)
            ),
            Effect.flip(
              cairn.RequestStop({ threadId: T1, subagents: "keep" }, asPeer)
            ),
            Effect.flip(
              cairn.ArchiveProjectThread(
                { projectId: P1, threadId: T1 },
                asPeer
              )
            ),
            Effect.flip(cairn.RequestLaunch(rootLaunch(T2), asPeer)),
            Effect.flip(cairn.RequestLaunch(rootLaunch(T2), asDevice)),
          ]);
          yield* cairn.ArchiveProjectThread(
            { projectId: P1, threadId: CHILD },
            { ...asPeer, consistency: "strong" }
          );
          const child = yield* cairn.ThreadDetailView.get(CHILD, asPeer);

          expect({
            refusals: refusals.map(reasonOf),
            child:
              child?.thread._tag === "Thread"
                ? [
                    child.thread.origin,
                    child.thread.title,
                    child.thread.archived,
                  ]
                : null,
          }).toStrictEqual({
            refusals: [
              "peer_scope",
              "peer_scope",
              "peer_scope",
              "peer_scope",
              "system_only",
            ],
            child: [Option.some(PEER), Option.some("Mine"), true],
          });
        })
      )
  );
});

describe("DomainEffectUI.make(CairnApi)", () => {
  const ui = DomainEffectUI.make(CairnApi);

  it("keeps secret and handshake commands, the project thread mark and the brain's own subagent commands off the client Api", () => {
    const served = new Set<string>(
      CairnApi.commands.map((command) => command.tag)
    );

    expect(
      [
        "PairDevice",
        "TouchDevice",
        "LinkPeerBrain",
        "SeedHand",
        "RegisterHand",
        "UpdateHand",
        "RecordHandStatus",
        "SetHandFolder",
        "ClearHandFolder",
        "RemoveHand",
        "LinkExecutor",
        "ConnectProvider",
        "BindProjectThread",
        "ClearProjectThread",
        "ArchiveThread",
        "UnarchiveThread",
        "RegisterAttachment",
        "ClaimAttachment",
        "RecordLastUsedModel",
        "SpawnSubagent",
        "CountAutoWake",
        "RecordGeneratedTitle",
      ].filter((tag) => served.has(tag))
    ).toStrictEqual([]);
  });

  it("builds a typed command, view and query for everything CairnApi serves", () => {
    const served = [
      ...CairnApi.commands.map((command) => command.tag),
      "ShellSidebarView",
      "ThreadDetailView",
      "WorkflowStepsView",
      "GoalPanelView",
      "UsagePageView",
      "SettingsView",
      "ScheduledTasksView",
      "MachinesView",
      "EarlierThreadsQuery",
      "EarlierThreadQuery",
    ];

    expect({
      served: served.filter((name) => !(name in ui)),
      commands: CairnApi.commands.length,
      layer: Layer.isLayer(ui.layer),
    }).toStrictEqual({ served: [], commands: 53, layer: true });
  });

  it("types each entry from the Api", () => {
    const entries: ReadonlyArray<unknown> = [
      ui.AddProject,
      ui.RequestLaunch,
      ui.AnswerToolApproval,
      ui.RefreshProjectThread,
      ui.ShellSidebarView.watch,
      ui.ThreadDetailView.events,
      ui.EarlierThreadsQuery,
      ui.EarlierThreadQuery,
    ];

    expect(entries.every((entry) => entry !== undefined)).toBeTruthy();
  });
});
