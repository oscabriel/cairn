import { Story } from "@alchemy.run/domain/Story";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Layer, Option, Ref } from "effect";

import {
  AlwaysAllowedToolAdded,
  LastUsedModelRecorded,
  Settings,
} from "../src/aggregates/Settings.ts";
import {
  CannotRetryLaunch,
  couldNotStart,
  LaunchRetried,
  ModelChanged,
  RetryLaunch,
  RunSettled,
  SetModel,
  Thread,
  ThreadArchived,
  ThreadArchivedError,
  ThreadLaunched,
} from "../src/aggregates/Thread.ts";
import type { ThreadState } from "../src/aggregates/Thread.ts";
import { CurrentActor, Forbidden } from "../src/Auth.ts";
import { Cairn, CairnHandlers } from "../src/Cairn.ts";
import { BRAIN_KEY, RunId } from "../src/Ids.ts";
import type { ThreadId } from "../src/Ids.ts";
import { WorkspaceFailed, WorkspacePort } from "../src/Ports.ts";
import type { PreparedWorkspace } from "../src/Ports.ts";
import { DisplayText, NOTHING_SPENT } from "../src/Types.ts";
import type {
  Permissions,
  ThreadLineage,
  LocalWorkspace,
} from "../src/Types.ts";
import { ThreadIndexView } from "../src/views/ThreadIndexView.ts";
import {
  autoWakeCounted,
  CHILD,
  CLOCK_START,
  deviceActor,
  launchedHistory,
  launchFailed,
  launchRequestedBy,
  launchSpec,
  NO_SPEND,
  OPUS,
  P1,
  peerActor,
  PEER,
  requestLaunch,
  runSettled,
  runStarted,
  SONNET,
  subagentOf,
  systemActor,
  T1,
  worktree,
} from "./Fixtures.ts";
import {
  calmPorts,
  committed,
  makeTestPorts,
  withFrozenClock,
} from "./TestPorts.ts";
import type { PortScript } from "./TestPorts.ts";

const asDevice = Story.provide(CurrentActor, deviceActor);

const asSystem = Story.provide(CurrentActor, systemActor);

const asPeer = Story.provide(CurrentActor, peerActor);

const t1 = Thread.ref(T1);

const child = Thread.ref(CHILD);

const settings = Settings.ref(BRAIN_KEY);

const sonnetRecorded = new LastUsedModelRecorded({ model: SONNET });

const SETUP_TAIL = DisplayText.make(
  "The worktree setup script exited with code 1.\npnpm install: lockfile is out of date"
);

const LATER_RUN = RunId.make("run-later");

const supervised: Permissions = { mode: "approval-required", allow: [] };

const launchT1 = requestLaunch(T1, P1, launchSpec({ workspace: worktree }));

const retryT1 = new RetryLaunch({ threadId: T1 });

const failedWith = (
  threadId: ThreadId,
  detail: Option.Option<DisplayText>
): RunSettled =>
  new RunSettled({
    runId: RunId.make(threadId),
    at: CLOCK_START,
    outcome: "failed",
    errorClass: Option.some("unknown"),
    errorDetail: detail,
    receipt: NO_SPEND,
    spentAfter: NOTHING_SPENT,
    continuedBy: Option.none(),
  });

const failedLaunchOf = (threadId: ThreadId) =>
  failedWith(threadId, Option.some(SETUP_TAIL));

interface FlakyWorkspaces {
  readonly layer: Layer.Layer<WorkspacePort>;
  readonly prepared: () => ReadonlyArray<PreparedWorkspace>;
}

interface WorkspaceFailure {
  readonly reason: WorkspaceFailed["reason"];
  readonly detail: Option.Option<DisplayText>;
}

const SETUP_FAILURE: WorkspaceFailure = {
  reason: "setup_failed",
  detail: Option.some(SETUP_TAIL),
};

const flakyWorkspaces = (
  failures: number,
  failure: WorkspaceFailure
): FlakyWorkspaces => {
  const prepared: Array<PreparedWorkspace> = [];

  return {
    layer: Layer.effect(
      WorkspacePort,
      Effect.gen(function* () {
        const failed = yield* Ref.make(0);

        prepared.length = 0;

        return WorkspacePort.of({
          prepare: (request) =>
            Effect.gen(function* () {
              prepared.push(request);
              const before = yield* Ref.getAndUpdate(failed, (n) => n + 1);

              if (before < failures) {
                return yield* new WorkspaceFailed({
                  threadId: request.threadId,
                  reason: failure.reason,
                  retryable: false,
                  detail: failure.detail,
                });
              }

              return request.workspace;
            }),
          release: () => Effect.void,
          discard: () => Effect.void,
        });
      })
    ),
    prepared: () => [...prepared],
  };
};

const flakyStory = (
  failures: number,
  script: Partial<PortScript> = {},
  failure: WorkspaceFailure = SETUP_FAILURE
) => {
  const ports = makeTestPorts({ ...calmPorts, ...script });
  const workspaces = flakyWorkspaces(failures, failure);

  return {
    story: Story.make(Cairn, {
      layer: CairnHandlers.pipe(
        Layer.provide(workspaces.layer),
        Layer.provide(ports.layer)
      ),
    }),
    ports,
    workspaces,
  };
};

const launchChild = (lineage: ThreadLineage) =>
  requestLaunch(
    CHILD,
    P1,
    launchSpec({
      modeCeiling: "approval-required",
      permissions: supervised,
    }),
    Option.some(lineage)
  );

const relationOf = (relation: ThreadLineage["relation"]): ThreadLineage => ({
  parentThreadId: T1,
  rootThreadId: T1,
  relation,
});

const runOf = (state: ThreadState) =>
  state._tag === "Thread"
    ? Option.some({
        activity: state.run.activity,
        launched: state.launched,
        errorDetail: state.run.errorDetail,
        couldNotStart: couldNotStart(T1, state.run),
      })
    : Option.none();

const workspacesOf = (
  prepared: ReadonlyArray<PreparedWorkspace>
): ReadonlyArray<readonly [ThreadId, LocalWorkspace]> =>
  prepared.map((request) => [request.threadId, request.workspace] as const);

describe("Try again on a launch that could not start", () => {
  it.effect(
    "keeps the setup script's output on the failed launch and launches the same thread when retried",
    () =>
      Effect.gen(function* () {
        const { story, ports, workspaces } = flakyStory(1);

        yield* story(
          asSystem,
          Story.when(launchT1),
          committed(settings, sonnetRecorded),
          committed(t1, launchRequestedBy(launchT1), failedLaunchOf(T1)),
          Story.state(t1, (state) => {
            expect(runOf(state)).toStrictEqual(
              Option.some({
                activity: "failed",
                launched: false,
                errorDetail: Option.some(SETUP_TAIL),
                couldNotStart: true,
              })
            );
          }),
          asDevice,
          Story.when(retryT1),
          committed(
            t1,
            new LaunchRetried({}),
            new ThreadLaunched({ workspace: worktree })
          ),
          Story.state(t1, (state) => {
            expect(runOf(state)).toStrictEqual(
              Option.some({
                activity: "idle",
                launched: true,
                errorDetail: Option.none(),
                couldNotStart: false,
              })
            );
          }),
          Story.view(ThreadIndexView, t1, (state) => {
            expect(runOf(state)).toStrictEqual(
              Option.some({
                activity: "idle",
                launched: true,
                errorDetail: Option.none(),
                couldNotStart: false,
              })
            );
          })
        ).pipe(withFrozenClock);

        expect({
          prepared: workspacesOf(workspaces.prepared()),
          opened: ports.callsOf("Open").map((call) => call.spec.threadId),
        }).toStrictEqual({
          prepared: [
            [T1, worktree],
            [T1, worktree],
          ],
          opened: [T1],
        });
      })
  );

  it.effect("records a launch that fails again after a retry", () =>
    Effect.gen(function* () {
      const { story, workspaces } = flakyStory(1);

      yield* story(
        Story.given(t1, launchRequestedBy(launchT1), failedLaunchOf(T1)),
        asDevice,
        Story.when(retryT1),
        committed(t1, new LaunchRetried({}), failedLaunchOf(T1)),
        Story.state(t1, (state) => {
          expect(runOf(state)).toStrictEqual(
            Option.some({
              activity: "failed",
              launched: false,
              errorDetail: Option.some(SETUP_TAIL),
              couldNotStart: true,
            })
          );
        }),
        Story.when(retryT1),
        committed(
          t1,
          new LaunchRetried({}),
          new ThreadLaunched({ workspace: worktree })
        )
      ).pipe(withFrozenClock);

      expect(workspaces.prepared()).toHaveLength(2);
    })
  );

  it.effect(
    "opens a retried launch on the model the thread has now, with the standing allows of a thread with no parent",
    () =>
      Effect.gen(function* () {
        const { story, ports } = flakyStory(0);
        const supervisedT1 = requestLaunch(
          T1,
          P1,
          launchSpec({ permissions: supervised })
        );

        yield* story(
          Story.given(
            t1,
            launchRequestedBy(supervisedT1),
            launchFailed(T1, "provider_error")
          ),
          Story.given(settings, new AlwaysAllowedToolAdded({ tool: "bash" })),
          asDevice,
          Story.when(new SetModel({ threadId: T1, model: OPUS })),
          committed(t1, new ModelChanged({ model: Option.some(OPUS) })),
          committed(settings, new LastUsedModelRecorded({ model: OPUS })),
          Story.when(retryT1),
          committed(
            t1,
            new LaunchRetried({}),
            new ThreadLaunched({ workspace: supervisedT1.launch.workspace })
          )
        ).pipe(withFrozenClock);

        expect(
          ports.callsOf("Open").map((call) => ({
            model: call.spec.model,
            permissions: call.spec.permissions,
          }))
        ).toStrictEqual([
          {
            model: Option.some(OPUS),
            permissions: { mode: "approval-required", allow: ["bash"] },
          },
        ]);
      })
  );

  it.effect(
    "refuses to retry the launch of a thread with a parent, whose failure has already settled to its parent or workflow",
    () =>
      Effect.gen(function* () {
        const { story, ports } = flakyStory(0);
        yield* story(
          Story.given(t1, ...launchedHistory(launchT1)),
          Story.given(
            child,
            launchRequestedBy(launchChild(subagentOf(T1))),
            launchFailed(CHILD, "unknown")
          ),
          Story.given(settings, new AlwaysAllowedToolAdded({ tool: "bash" })),
          asDevice,
          Story.when(new RetryLaunch({ threadId: CHILD })),
          Story.rejected(
            new CannotRetryLaunch({ threadId: CHILD, reason: "has_parent" })
          )
        ).pipe(withFrozenClock);
        yield* story(
          Story.given(t1, ...launchedHistory(launchT1)),
          Story.given(
            child,
            launchRequestedBy(launchChild(relationOf("workflow_node"))),
            launchFailed(CHILD, "provider_error")
          ),
          asDevice,
          Story.when(new RetryLaunch({ threadId: CHILD })),
          Story.rejected(
            new CannotRetryLaunch({ threadId: CHILD, reason: "has_parent" })
          )
        ).pipe(withFrozenClock);
        yield* story(
          Story.given(
            child,
            launchRequestedBy(
              launchChild(relationOf("judge")),
              Option.some(PEER)
            ),
            launchFailed(CHILD, "transport_error")
          ),
          asPeer,
          Story.when(new RetryLaunch({ threadId: CHILD })),
          Story.rejected(
            new CannotRetryLaunch({ threadId: CHILD, reason: "has_parent" })
          )
        ).pipe(withFrozenClock);

        expect({
          opened: ports.callsOf("Open"),
          submitted: ports.callsOf("Submit"),
        }).toStrictEqual({ opened: [], submitted: [] });
      })
  );

  it.effect(
    "refuses a retry on a launched thread, idle or after a later run failed, a launch still preparing, an archived thread and a peer's foreign thread",
    () =>
      Effect.gen(function* () {
        const { story, ports } = flakyStory(0);

        yield* story(
          Story.given(t1, ...launchedHistory(launchT1)),
          asDevice,
          Story.when(retryT1),
          Story.rejected(
            new CannotRetryLaunch({ threadId: T1, reason: "launched" })
          )
        ).pipe(withFrozenClock);
        yield* story(
          Story.given(
            t1,
            ...launchedHistory(launchT1),
            runStarted(LATER_RUN),
            runSettled(
              LATER_RUN,
              "failed",
              NO_SPEND,
              NOTHING_SPENT,
              Option.some("provider_error")
            )
          ),
          Story.state(t1, (state) => {
            expect(state._tag === "Thread" && state.run.activity).toBe(
              "failed"
            );
          }),
          asDevice,
          Story.when(retryT1),
          Story.rejected(
            new CannotRetryLaunch({ threadId: T1, reason: "launched" })
          )
        ).pipe(withFrozenClock);
        yield* story(
          Story.given(t1, launchRequestedBy(launchT1)),
          asDevice,
          Story.when(retryT1),
          Story.rejected(
            new CannotRetryLaunch({ threadId: T1, reason: "not_failed" })
          )
        ).pipe(withFrozenClock);
        yield* story(
          Story.given(
            t1,
            launchRequestedBy(launchT1),
            failedLaunchOf(T1),
            new ThreadArchived({})
          ),
          asDevice,
          Story.when(retryT1),
          Story.rejected(new ThreadArchivedError({ threadId: T1 }))
        ).pipe(withFrozenClock);
        yield* story(
          Story.given(t1, launchRequestedBy(launchT1), failedLaunchOf(T1)),
          asPeer,
          Story.when(retryT1),
          Story.rejected(new Forbidden({ reason: "peer_scope" }))
        ).pipe(withFrozenClock);

        expect(ports.callsOf("Open")).toStrictEqual([]);
      })
  );
});

describe("a workspace that could not be prepared", () => {
  it.effect(
    "says why on the failed launch when the brain has no output to show",
    () =>
      Effect.gen(function* () {
        const { story } = flakyStory(
          1,
          {},
          { reason: "not_a_repository", detail: Option.none() }
        );

        yield* story(
          asSystem,
          Story.when(launchT1),
          committed(settings, sonnetRecorded),
          committed(
            t1,
            launchRequestedBy(launchT1),
            failedWith(
              T1,
              Option.some(
                DisplayText.make(
                  "The project's folder is missing or is not a git repository, so the brain could not prepare this thread's folder."
                )
              )
            )
          )
        ).pipe(withFrozenClock);
      })
  );
});

describe("a worktree setup that fails a subagent's launch", () => {
  it.effect(
    "hands the parent the end of the script's output in its settlement note",
    () =>
      Effect.gen(function* () {
        const { story, ports } = flakyStory(1);
        const subagent = requestLaunch(
          CHILD,
          P1,
          launchSpec({ workspace: worktree }),
          Option.some(subagentOf(T1))
        );

        yield* story(
          asSystem,
          Story.given(t1, ...launchedHistory(launchT1)),
          Story.when(subagent),
          committed(child, launchRequestedBy(subagent), failedLaunchOf(CHILD)),
          committed(t1, autoWakeCounted(1))
        ).pipe(withFrozenClock);

        expect(
          ports
            .callsOf("Note")
            .map((call) =>
              call.delivery.note._tag === "Settlement"
                ? Option.some([
                    call.delivery.note.childThreadId,
                    call.delivery.note.outcome,
                    call.delivery.note.errorDetail,
                  ] as const)
                : Option.none()
            )
        ).toStrictEqual([
          Option.some([CHILD, "failed", Option.some(SETUP_TAIL)] as const),
        ]);
      })
  );
});
