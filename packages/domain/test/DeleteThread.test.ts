import { Story } from "@alchemy.run/domain/Story";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Option, Predicate, Schema } from "effect";

import {
  Project,
  ProjectAdded,
  ProjectThreadBound,
  ProjectThreadConflict,
} from "../src/aggregates/Project.ts";
import {
  RecordRunState,
  SetModel,
  StopRequested,
  Thread,
  ThreadArchived,
  ThreadDeleted,
  ThreadNotFound,
  ThreadRecord,
  WakeHeld,
} from "../src/aggregates/Thread.ts";
import { CurrentActor } from "../src/Auth.ts";
import {
  CannotDeleteThread,
  DeleteThread,
} from "../src/decisions/DeleteThread.ts";
import { UnarchiveProjectThread } from "../src/decisions/UnarchiveProjectThread.ts";
import { BRAIN_KEY } from "../src/Ids.ts";
import type { RunId, ThreadId } from "../src/Ids.ts";
import type { RunOutcome } from "../src/Types.ts";
import { EarlierThreadsQuery } from "../src/views/EarlierThreadsQuery.ts";
import { ShellSidebarView } from "../src/views/ShellSidebarView.ts";
import type { ShellSidebar } from "../src/views/ShellSidebarView.ts";
import { ThreadDetailView } from "../src/views/ThreadDetailView.ts";
import {
  CHILD,
  CHILD2,
  deviceActor,
  HAIKU,
  launchedHistory,
  launchSpec,
  NO_SPEND,
  P1,
  R1,
  R2,
  requestLaunch,
  runSettled,
  runStarted,
  SCRATCH,
  scratchDir,
  STORY_START,
  subagentOf,
  T1,
  T2,
  T3,
} from "./Fixtures.ts";
import { cairnStory, committed, withFrozenClock } from "./TestPorts.ts";

const asDevice = Story.provide(CurrentActor, deviceActor);

const scratchAdded = new ProjectAdded({
  title: "Scratch",
  root: "/srv/scratch",
  isScratch: true,
});

const folderAdded = new ProjectAdded({
  title: "Cairn",
  root: "/srv/cairn",
  isScratch: false,
});

const bound = (
  threadId: ThreadId,
  replaces: Option.Option<ThreadId> = Option.none()
) => new ProjectThreadBound({ threadId, replaces });

const scratchThread = (threadId: ThreadId) =>
  launchedHistory(
    requestLaunch(threadId, SCRATCH, launchSpec({ workspace: scratchDir }))
  );

const childOf = (
  threadId: ThreadId,
  parent: ThreadId,
  projectId = SCRATCH,
  relation: "subagent" | "workflow_node" = "subagent"
) =>
  launchedHistory(
    requestLaunch(
      threadId,
      projectId,
      launchSpec({ workspace: scratchDir }),
      Option.some({ ...subagentOf(parent), relation })
    )
  );

const sidebarThreadIds = (sidebar: ShellSidebar): ReadonlyArray<ThreadId> =>
  sidebar.threads.map((thread) => thread.threadId).toSorted();

const settle = (threadId: ThreadId, runId: RunId, outcome: RunOutcome) =>
  new RecordRunState({
    threadId,
    runId,
    report: {
      _tag: "Settled",
      at: STORY_START,
      outcome,
      errorClass: Option.none(),
      receipt: NO_SPEND,
      continuedBy: Option.none(),
    },
  });

const stopped = [
  new StopRequested({ subagents: "stop" }),
  new WakeHeld({}),
] as const;

describe(DeleteThread, () => {
  it.effect(
    "stops a working scratch thread, deletes it and its subagent, discards both folders and drops both from the sidebar",
    () =>
      Effect.gen(function* () {
        const { story, ports } = cairnStory();

        yield* story(
          asDevice,
          Story.given(Project.ref(SCRATCH), scratchAdded),
          Story.given(Thread.ref(T1), ...scratchThread(T1), runStarted(R1)),
          Story.given(Thread.ref(CHILD), ...childOf(CHILD, T1)),
          Story.given(Thread.ref(T2), ...scratchThread(T2)),
          Story.view(ShellSidebarView, BRAIN_KEY, (sidebar) => {
            expect(sidebarThreadIds(sidebar)).toStrictEqual([CHILD, T1, T2]);
          }),
          Story.when(new DeleteThread({ projectId: SCRATCH, threadId: T1 })),
          committed(Thread.ref(T1), ...stopped, new ThreadDeleted({})),
          committed(Thread.ref(CHILD), ...stopped, new ThreadDeleted({})),
          committed(Thread.ref(T2)),
          Story.view(ShellSidebarView, BRAIN_KEY, (sidebar) => {
            expect(sidebarThreadIds(sidebar)).toStrictEqual([T2]);
          }),
          Story.view(ThreadDetailView, Thread.ref(T1), (detail) => {
            expect([detail.thread._tag, detail.children]).toStrictEqual([
              "Absent",
              [],
            ]);
          })
        ).pipe(withFrozenClock);

        expect({
          discarded: ports
            .callsOf("Discard")
            .map((call) => call.threadId)
            .toSorted(),
          aborted: ports
            .callsOf("Abort")
            .map((call) => [call.threadId, call.scope]),
        }).toStrictEqual({
          discarded: [CHILD, T1],
          aborted: [
            [T1, { _tag: "Conversation", keepQueue: false }],
            [CHILD, { _tag: "Conversation", keepQueue: false }],
          ],
        });
      })
  );

  it.effect("refuses the project's current project thread", () =>
    Effect.gen(function* () {
      const { story, ports } = cairnStory();

      yield* story(
        asDevice,
        Story.given(Project.ref(P1), folderAdded, bound(T1)),
        Story.given(Thread.ref(T1), ...launchedHistory(requestLaunch(T1))),
        Story.when(new DeleteThread({ projectId: P1, threadId: T1 })),
        Story.rejected(
          new ProjectThreadConflict({
            reason: "current_project_thread",
            current: Option.some(T1),
          })
        ),
        committed(Thread.ref(T1))
      ).pipe(withFrozenClock);

      expect(ports.callsOf("Discard")).toStrictEqual([]);
    })
  );

  it.effect("refuses a workflow node, which its workflow stops instead", () =>
    cairnStory()
      .story(
        asDevice,
        Story.given(Project.ref(SCRATCH), scratchAdded),
        Story.given(Thread.ref(T1), ...scratchThread(T1)),
        Story.given(
          Thread.ref(CHILD),
          ...childOf(CHILD, T1, SCRATCH, "workflow_node")
        ),
        Story.when(new DeleteThread({ projectId: SCRATCH, threadId: CHILD })),
        Story.rejected(
          new CannotDeleteThread({
            threadId: CHILD,
            reason: "workflow_node",
          })
        ),
        committed(Thread.ref(CHILD))
      )
      .pipe(withFrozenClock)
  );

  it.effect(
    "refuses commands to a deleted thread as if it were gone, and deletes it only once",
    () =>
      cairnStory()
        .story(
          asDevice,
          Story.given(Project.ref(SCRATCH), scratchAdded),
          Story.given(Thread.ref(T1), ...scratchThread(T1)),
          Story.when(new DeleteThread({ projectId: SCRATCH, threadId: T1 })),
          committed(Thread.ref(T1), ...stopped, new ThreadDeleted({})),
          Story.when(new SetModel({ threadId: T1, model: HAIKU })),
          Story.rejected(new ThreadNotFound({ threadId: T1 })),
          Story.when(new DeleteThread({ projectId: SCRATCH, threadId: T1 })),
          committed(Thread.ref(T1))
        )
        .pipe(withFrozenClock)
  );

  it.effect(
    "deletes an earlier project thread and its archived subagent, takes it out of the Previous fold and never brings it back",
    () =>
      Effect.gen(function* () {
        const { story, ports } = cairnStory();

        yield* story(
          asDevice,
          Story.given(Project.ref(P1), folderAdded, bound(T1)),
          Story.given(Thread.ref(T1), ...launchedHistory(requestLaunch(T1))),
          Story.given(Thread.ref(CHILD), ...childOf(CHILD, T1, P1)),
          Story.given(Thread.ref(T2), ...launchedHistory(requestLaunch(T2))),
          Story.given(Project.ref(P1), bound(T2, Option.some(T1))),
          Story.given(Thread.ref(T3), ...launchedHistory(requestLaunch(T3))),
          Story.given(Project.ref(P1), bound(T3, Option.some(T2))),
          Story.given(Thread.ref(T1), ...stopped, new ThreadArchived({})),
          Story.given(Thread.ref(CHILD), ...stopped, new ThreadArchived({})),
          Story.given(Thread.ref(T2), ...stopped, new ThreadArchived({})),
          Story.when(new DeleteThread({ projectId: P1, threadId: T1 })),
          committed(Thread.ref(T1), new ThreadDeleted({})),
          committed(Thread.ref(CHILD), new ThreadDeleted({})),
          Story.when(
            new UnarchiveProjectThread({ projectId: P1, threadId: T1 })
          ),
          Story.rejected(new ThreadNotFound({ threadId: T1 })),
          Story.query(EarlierThreadsQuery, { projectId: P1 }, (page) => {
            expect(page.entries.map((thread) => thread.threadId)).toStrictEqual(
              [T2]
            );
          }),
          Story.view(ShellSidebarView, BRAIN_KEY, (sidebar) => {
            expect(sidebar.rows[0]?.earlierCount).toBe(1);
          })
        ).pipe(withFrozenClock);

        expect({
          discarded: ports
            .callsOf("Discard")
            .map((call) => call.threadId)
            .toSorted(),
          aborted: ports.callsOf("Abort"),
        }).toStrictEqual({ discarded: [CHILD, T1], aborted: [] });
      })
  );

  it.effect(
    "discards a deleted thread's folder again once its stopped run settles, and leaves a live thread's folder alone when its run settles",
    () =>
      Effect.gen(function* () {
        const { story, ports } = cairnStory();

        yield* story(
          asDevice,
          Story.given(Project.ref(SCRATCH), scratchAdded),
          Story.given(Thread.ref(T1), ...scratchThread(T1), runStarted(R1)),
          Story.given(Thread.ref(T2), ...scratchThread(T2), runStarted(R2)),
          Story.when(new DeleteThread({ projectId: SCRATCH, threadId: T1 })),
          committed(Thread.ref(T1), ...stopped, new ThreadDeleted({})),
          Story.when(settle(T1, R1, "stopped")),
          committed(Thread.ref(T1), runSettled(R1, "stopped", NO_SPEND)),
          Story.when(settle(T2, R2, "completed")),
          committed(Thread.ref(T2), runSettled(R2, "completed", NO_SPEND))
        ).pipe(withFrozenClock);

        expect(
          ports.callsOf("Discard").map((call) => call.threadId)
        ).toStrictEqual([T1, T1]);
      })
  );

  it.effect("leaves a sibling subagent of the same parent alone", () =>
    cairnStory()
      .story(
        asDevice,
        Story.given(Project.ref(SCRATCH), scratchAdded),
        Story.given(Thread.ref(T1), ...scratchThread(T1)),
        Story.given(Thread.ref(CHILD), ...childOf(CHILD, T1)),
        Story.given(Thread.ref(CHILD2), ...childOf(CHILD2, T1)),
        Story.when(new DeleteThread({ projectId: SCRATCH, threadId: CHILD })),
        committed(Thread.ref(CHILD), ...stopped, new ThreadDeleted({})),
        committed(Thread.ref(CHILD2)),
        committed(Thread.ref(T1)),
        Story.view(ThreadDetailView, Thread.ref(T1), (detail) => {
          expect(detail.children.map((child) => child.threadId)).toStrictEqual([
            CHILD2,
          ]);
        })
      )
      .pipe(withFrozenClock)
  );
});

describe("a thread kept before threads could be deleted", () => {
  it.effect("reads as not deleted", () =>
    Effect.gen(function* () {
      const kept: Array<ThreadRecord> = [];

      yield* cairnStory()
        .story(
          Story.given(Thread.ref(T1), ...launchedHistory(requestLaunch(T1))),
          Story.state(Thread.ref(T1), (thread) => {
            if (thread._tag === "Thread") {
              kept.push(thread);
            }
          })
        )
        .pipe(withFrozenClock);

      const codec = Schema.toCodecJson(ThreadRecord);
      const record = Option.getOrThrow(Option.fromNullishOr(kept[0]));
      const encoded = yield* Schema.encodeEffect(codec)(record);
      const stored = Predicate.isObject(encoded) ? Object.entries(encoded) : [];
      const decoded = yield* Schema.decodeUnknownEffect(codec)(
        Object.fromEntries(stored.filter(([key]) => key !== "deleted"))
      );

      expect([
        stored.some(([key]) => key === "deleted"),
        decoded.deleted,
      ]).toStrictEqual([true, false]);
    })
  );
});
