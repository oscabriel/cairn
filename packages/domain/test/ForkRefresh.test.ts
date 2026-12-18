import { Story } from "@alchemy.run/domain/Story";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Option, Predicate, Schema } from "effect";

import {
  Project,
  ProjectAdded,
  ProjectThreadBound,
  ProjectThreadConflict,
} from "../src/aggregates/Project.ts";
import { LastUsedModelRecorded, Settings } from "../src/aggregates/Settings.ts";
import {
  ConversationEntryId,
  LaunchRequested,
  LaunchRetried,
  RetryLaunch,
  RunSettled,
  StopRequested,
  Thread,
  ThreadArchived,
  ThreadLaunched,
  ThreadState,
  WakeHeld,
} from "../src/aggregates/Thread.ts";
import type { ForkPoint, ThreadRecord } from "../src/aggregates/Thread.ts";
import { CurrentActor } from "../src/Auth.ts";
import {
  ForkSourceNotLaunched,
  RefreshProjectThread,
} from "../src/decisions/RefreshProjectThread.ts";
import { BRAIN_KEY, RunId } from "../src/Ids.ts";
import type { ThreadId } from "../src/Ids.ts";
import { RequestId } from "../src/Ports.ts";
import { firstLaunchKeyOf, LaunchThread } from "../src/sagas/LaunchThread.ts";
import { NOTHING_SPENT } from "../src/Types.ts";
import {
  CLOCK_START,
  deviceActor,
  launchedHistory,
  launchFailed,
  launchRequestedBy,
  launchSpec,
  NO_SPEND,
  P1,
  requestLaunch,
  SONNET,
  T1,
  T2,
  T3,
} from "./Fixtures.ts";
import { cairnStory, committed, withFrozenClock } from "./TestPorts.ts";

const asDevice = Story.provide(CurrentActor, deviceActor);

const p1 = Project.ref(P1);
const t1 = Thread.ref(T1);
const t2 = Thread.ref(T2);
const settings = Settings.ref(BRAIN_KEY);

const ENTRY = ConversationEntryId.make(7);

const FROM_T1: ForkPoint = { threadId: T1, entryId: ENTRY };

const p1Added = new ProjectAdded({
  title: "Cairn",
  root: "/srv/cairn",
  isScratch: false,
});

const boundTo = (threadId: ThreadId, replaces: Option.Option<ThreadId>) =>
  new ProjectThreadBound({ threadId, replaces });

const forkingRefresh = (replaces: ThreadId = T1) =>
  new RefreshProjectThread({
    projectId: P1,
    replaces,
    threadId: T2,
    launch: launchSpec(),
    forkFrom: Option.some({ entryId: ENTRY }),
  });

const t2ForkedLaunch = launchRequestedBy(
  requestLaunch(T2),
  Option.none(),
  Option.some(FROM_T1)
);

const archivedT1 = [
  new StopRequested({ subagents: "stop" }),
  new WakeHeld({}),
  new ThreadArchived({}),
] as const;

const failedFork = (threadId: ThreadId, detail: string): RunSettled =>
  new RunSettled({
    runId: RunId.make(threadId),
    at: CLOCK_START,
    outcome: "failed",
    errorClass: Option.some("unknown"),
    errorDetail: Option.some(detail),
    receipt: NO_SPEND,
    spentAfter: NOTHING_SPENT,
    continuedBy: Option.none(),
  });

const FORK_FAILURE =
  "The brain could not copy the earlier thread's conversation up to the chosen message, so this thread has no conversation yet. Try again, or refresh this thread to start one without the earlier conversation.";

const storedEntries = (json: unknown): ReadonlyArray<[string, unknown]> =>
  Predicate.isObject(json) ? Object.entries(json) : [];

const readWithout = <
  S extends Schema.Top & {
    readonly DecodingServices: never;
    readonly EncodingServices: never;
  },
>(
  schema: S,
  value: S["Type"],
  key: string
): unknown => {
  const codec = Schema.toCodecJson(schema);
  const entries = storedEntries(Schema.encodeUnknownSync(codec)(value));

  return Schema.decodeUnknownSync(codec)(
    Object.fromEntries(entries.filter(([stored]) => stored !== key))
  );
};

describe("a refresh whose conversation is a fork", () => {
  it.effect(
    "archives the old thread, moves the mark and forks the old conversation at the entry instead of opening a new one",
    () =>
      Effect.gen(function* () {
        const { story, ports } = cairnStory();

        yield* story(
          asDevice,
          Story.given(p1, p1Added, boundTo(T1, Option.none())),
          Story.given(t1, ...launchedHistory(requestLaunch(T1))),
          Story.when(forkingRefresh()),
          committed(t1, ...archivedT1),
          committed(
            t2,
            t2ForkedLaunch,
            new ThreadLaunched({ workspace: launchSpec().workspace })
          ),
          committed(p1, boundTo(T2, Option.some(T1))),
          committed(settings, new LastUsedModelRecorded({ model: SONNET })),
          Story.state(t2, (state) => {
            expect(
              state._tag === "Thread" ? state.forkFrom : Option.none()
            ).toStrictEqual(Option.some(FROM_T1));
          })
        ).pipe(withFrozenClock);

        expect({
          forks: ports
            .callsOf("Fork")
            .map((call) => [
              call.from,
              call.spec.threadId,
              call.spec.role,
              call.spec.permissions,
            ]),
          opens: ports.callsOf("Open").length,
        }).toStrictEqual({
          forks: [[FROM_T1, T2, "project", { mode: "full-access", allow: [] }]],
          opens: 0,
        });
      })
  );

  it.effect(
    "refuses a fork of a thread that is not the project thread, or of one never launched",
    () =>
      Effect.gen(function* () {
        const { story, ports } = cairnStory();

        yield* Effect.all([
          story(
            asDevice,
            Story.given(p1, p1Added, boundTo(T1, Option.none())),
            Story.given(t1, ...launchedHistory(requestLaunch(T1))),
            Story.given(Thread.ref(T3), ...launchedHistory(requestLaunch(T3))),
            Story.when(forkingRefresh(T3)),
            Story.rejected(
              new ProjectThreadConflict({
                reason: "replaces_mismatch",
                current: Option.some(T1),
              })
            ),
            committed(t1),
            committed(t2),
            committed(p1)
          ),
          story(
            asDevice,
            Story.given(p1, p1Added, boundTo(T1, Option.none())),
            Story.given(t1, launchRequestedBy(requestLaunch(T1))),
            Story.when(forkingRefresh()),
            Story.rejected(new ForkSourceNotLaunched({ threadId: T1 })),
            committed(t1),
            committed(t2),
            committed(p1)
          ),
          story(
            asDevice,
            Story.given(p1, p1Added, boundTo(T1, Option.none())),
            Story.when(forkingRefresh()),
            Story.rejected(new ForkSourceNotLaunched({ threadId: T1 })),
            committed(t2),
            committed(p1)
          ),
        ]).pipe(withFrozenClock);

        expect(ports.callsOf("Fork")).toStrictEqual([]);
      })
  );

  it.effect("forks once when the launch is started again", () =>
    Effect.gen(function* () {
      const { story, ports } = cairnStory();

      yield* story(
        asDevice,
        Story.given(p1, p1Added, boundTo(T1, Option.none())),
        Story.given(t1, ...launchedHistory(requestLaunch(T1))),
        Story.when(forkingRefresh()),
        committed(t1, ...archivedT1),
        committed(
          t2,
          t2ForkedLaunch,
          new ThreadLaunched({ workspace: launchSpec().workspace })
        ),
        committed(p1, boundTo(T2, Option.some(T1))),
        committed(settings, new LastUsedModelRecorded({ model: SONNET })),
        Story.start(LaunchThread, firstLaunchKeyOf(T2), {
          threadId: Option.some(T2),
          projectId: P1,
          lineage: Option.none(),
          origin: Option.none(),
          model: Option.some(SONNET),
          workspace: launchSpec().workspace,
          permissions: launchSpec().permissions,
          requestId: RequestId.make("Thread/t-2:1:first-turn"),
          forkFrom: Option.some(FROM_T1),
        }),
        committed(t2)
      ).pipe(withFrozenClock);

      expect(ports.callsOf("Fork").map((call) => call.from)).toStrictEqual([
        FROM_T1,
      ]);
    })
  );

  it.effect(
    "says why a fork that fails left the thread without a conversation, and forks again from the same entry on Try again",
    () =>
      Effect.gen(function* () {
        const { story, ports } = cairnStory({ failingForks: [T2] });

        yield* story(
          asDevice,
          Story.given(p1, p1Added, boundTo(T1, Option.none())),
          Story.given(t1, ...launchedHistory(requestLaunch(T1))),
          Story.when(forkingRefresh()),
          committed(t1, ...archivedT1),
          committed(t2, t2ForkedLaunch, failedFork(T2, FORK_FAILURE)),
          committed(p1, boundTo(T2, Option.some(T1))),
          committed(settings, new LastUsedModelRecorded({ model: SONNET })),
          Story.when(new RetryLaunch({ threadId: T2 })),
          committed(t2, new LaunchRetried({}), failedFork(T2, FORK_FAILURE))
        ).pipe(withFrozenClock);

        expect({
          forks: ports
            .callsOf("Fork")
            .map((call) => [call.from, call.spec.threadId]),
          opens: ports.callsOf("Open").length,
          released: ports.callsOf("Release").map((call) => call.threadId),
        }).toStrictEqual({
          forks: [
            [FROM_T1, T2],
            [FROM_T1, T2],
          ],
          opens: 0,
          released: [T2, T2],
        });
      })
  );

  it.effect("opens a refreshed thread without forkFrom as before", () =>
    Effect.gen(function* () {
      const { story, ports } = cairnStory();

      yield* story(
        asDevice,
        Story.given(p1, p1Added, boundTo(T1, Option.none())),
        Story.given(t1, launchFailed(T1, "unknown")),
        Story.when(
          new RefreshProjectThread({
            projectId: P1,
            replaces: T1,
            threadId: T2,
            launch: launchSpec(),
          })
        ),
        committed(t1),
        committed(
          t2,
          launchRequestedBy(requestLaunch(T2)),
          new ThreadLaunched({ workspace: launchSpec().workspace })
        ),
        committed(p1, boundTo(T2, Option.some(T1))),
        committed(settings, new LastUsedModelRecorded({ model: SONNET }))
      ).pipe(withFrozenClock);

      expect([
        ports.callsOf("Fork").length,
        ports.callsOf("Open").map((call) => call.spec.threadId),
      ]).toStrictEqual([0, [T2]]);
    })
  );
});

describe("data kept before a refresh could fork", () => {
  it("reads a launch and a thread kept without forkFrom as opening a new conversation", () => {
    const thread: ThreadRecord = {
      _tag: "Thread",
      projectId: P1,
      lineage: Option.none(),
      title: Option.none(),
      titleSource: Option.none(),
      model: Option.some(SONNET),
      workspace: launchSpec().workspace,
      origin: Option.none(),
      modeCeiling: "full-access",
      permissions: { mode: "full-access", allow: [] },
      budget: launchSpec().budget,
      spent: NOTHING_SPENT,
      run: {
        activity: "idle",
        runId: Option.none(),
        errorClass: Option.none(),
        errorDetail: Option.none(),
        startedAt: Option.none(),
        endedAt: Option.none(),
      },
      launched: true,
      stopRequested: false,
      wakeHeld: false,
      archived: false,
      deleted: false,
      requestedAt: CLOCK_START,
      doneWhen: Option.none(),
      autoWakes: Option.none(),
      stop: Option.none(),
      forkFrom: Option.some(FROM_T1),
      heldByPlanMode: Option.none(),
      limitResume: Option.none(),
      toolSwitches: { disabledSkills: [] },
    };

    expect([
      readWithout(LaunchRequested, t2ForkedLaunch, "forkFrom"),
      readWithout(ThreadState, thread, "forkFrom"),
    ]).toStrictEqual([
      launchRequestedBy(requestLaunch(T2)),
      { ...thread, forkFrom: Option.none() },
    ]);
  });
});
