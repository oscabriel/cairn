import { Story } from "@alchemy.run/domain/Story";
import { describe, expect, it } from "@effect/vitest";
import { DateTime, Option } from "effect";

import { Approval } from "../src/aggregates/Approval.ts";
import {
  Project,
  ProjectAdded,
  ProjectThreadBound,
} from "../src/aggregates/Project.ts";
import {
  RunSettled,
  RunStarted,
  Thread,
  ThreadArchived,
  ThreadUnarchived,
} from "../src/aggregates/Thread.ts";
import {
  ThreadMarkedUnread,
  ThreadVisit,
  ThreadVisited,
} from "../src/aggregates/ThreadVisit.ts";
import { CurrentActor, Forbidden } from "../src/Auth.ts";
import {
  CannotMarkUnread,
  MarkThreadUnread,
} from "../src/decisions/MarkThreadUnread.ts";
import { MarkThreadVisited } from "../src/decisions/MarkThreadVisited.ts";
import { BRAIN_KEY } from "../src/Ids.ts";
import type { ProjectId, RunId, ThreadId } from "../src/Ids.ts";
import { NOTHING_SPENT } from "../src/Types.ts";
import type { RunFailureClass, RunOutcome } from "../src/Types.ts";
import { ShellSidebarView } from "../src/views/ShellSidebarView.ts";
import type {
  ProjectRow,
  ShellSidebar,
  ThreadRow,
} from "../src/views/ShellSidebarView.ts";
import {
  A1,
  A2,
  approvalRequestedBy,
  CHILD,
  CHILD2,
  deviceActor,
  launchedHistory,
  launchSpec,
  NO_SPEND,
  P1,
  P2,
  peerActor,
  question,
  R1,
  R2,
  requestApproval,
  requestLaunch,
  SCRATCH,
  scratchDir,
  STORY_START,
  subagentOf,
  T1,
  T2,
  T3,
  T4,
  toolGate,
} from "./Fixtures.ts";
import { cairnStory, committed, withFrozenClock } from "./TestPorts.ts";

const { story } = cairnStory();

const asDevice = Story.provide(CurrentActor, deviceActor);

const minutesIn = (minutes: number) => DateTime.add(STORY_START, { minutes });

const added = (title: string, isScratch = false) =>
  new ProjectAdded({ title, root: `/srv/${title.toLowerCase()}`, isScratch });

const bound = (threadId: ThreadId) =>
  new ProjectThreadBound({ threadId, replaces: Option.none() });

const projectThreadIn = (threadId: ThreadId, projectId: ProjectId = P1) =>
  launchedHistory(requestLaunch(threadId, projectId));

const scratchThread = (threadId: ThreadId) =>
  launchedHistory(
    requestLaunch(threadId, SCRATCH, launchSpec({ workspace: scratchDir }))
  );

const subagentIn = (threadId: ThreadId, parent: ThreadId) =>
  launchedHistory(
    requestLaunch(threadId, P1, launchSpec(), Option.some(subagentOf(parent)))
  );

const startedAt = (runId: RunId, minutes: number) =>
  new RunStarted({ runId, at: minutesIn(minutes) });

const settledAt = (
  runId: RunId,
  minutes: number,
  outcome: RunOutcome = "completed",
  errorClass: Option.Option<RunFailureClass> = Option.none()
) =>
  new RunSettled({
    runId,
    at: minutesIn(minutes),
    outcome,
    errorClass,
    receipt: NO_SPEND,
    spentAfter: NOTHING_SPENT,
    continuedBy: Option.none(),
  });

const rowOf = (sidebar: ShellSidebar, projectId: ProjectId = P1) =>
  sidebar.rows.find((row) => row.projectId === projectId);

const projectThreadRow = (
  row: ProjectRow | undefined
): Option.Option<ThreadRow> =>
  Option.flatMap(Option.fromUndefinedOr(row), (found) => found.projectThread);

const unseenOf = (sidebar: ShellSidebar, projectId: ProjectId = P1) => ({
  unseen: Option.map(
    projectThreadRow(rowOf(sidebar, projectId)),
    (thread) => thread.unseen
  ),
  needsYou: rowOf(sidebar, projectId)?.needsYou,
  needsYouCount: sidebar.needsYouCount,
});

const expectUnseen = (
  expected: ReturnType<typeof unseenOf>,
  projectId: ProjectId = P1
) =>
  Story.view(ShellSidebarView, BRAIN_KEY, (sidebar) => {
    expect(unseenOf(sidebar, projectId)).toStrictEqual(expected);
  });

const finishedProjectThread = [
  Story.given(Project.ref(P1), added("Garden"), bound(T1)),
  Story.given(
    Thread.ref(T1),
    ...projectThreadIn(T1),
    startedAt(R1, 1),
    settledAt(R1, 5)
  ),
] as const;

describe("unseen results", () => {
  it.effect(
    "marks a project thread whose run completed after the last visit and counts it in Needs you",
    () =>
      story(
        asDevice,
        Story.given(Project.ref(P1), added("Garden"), bound(T1)),
        Story.given(Thread.ref(T1), ...projectThreadIn(T1), startedAt(R1, 1)),
        expectUnseen({
          unseen: Option.some(false),
          needsYou: false,
          needsYouCount: 0,
        }),
        Story.given(Thread.ref(T1), settledAt(R1, 5)),
        expectUnseen({
          unseen: Option.some(true),
          needsYou: true,
          needsYouCount: 1,
        })
      ).pipe(withFrozenClock)
  );

  it.effect(
    "clears the mark when the thread is visited, once per settled run",
    () =>
      story(
        asDevice,
        ...finishedProjectThread,
        Story.clock(minutesIn(7)),
        Story.when(new MarkThreadVisited({ threadId: T1 })),
        committed(
          ThreadVisit.ref(T1),
          new ThreadVisited({ runId: R1, at: minutesIn(7) })
        ),
        expectUnseen({
          unseen: Option.some(false),
          needsYou: false,
          needsYouCount: 0,
        }),
        Story.when(new MarkThreadVisited({ threadId: T1 })),
        committed(ThreadVisit.ref(T1)),
        Story.given(Thread.ref(T1), startedAt(R2, 8), settledAt(R2, 9)),
        expectUnseen({
          unseen: Option.some(true),
          needsYou: true,
          needsYouCount: 1,
        })
      ).pipe(withFrozenClock)
  );

  it.effect(
    "brings the mark back with Mark unread, just before the run ended",
    () =>
      story(
        asDevice,
        ...finishedProjectThread,
        Story.given(
          ThreadVisit.ref(T1),
          new ThreadVisited({ runId: R1, at: minutesIn(7) })
        ),
        expectUnseen({
          unseen: Option.some(false),
          needsYou: false,
          needsYouCount: 0,
        }),
        Story.when(new MarkThreadUnread({ threadId: T1 })),
        committed(
          ThreadVisit.ref(T1),
          new ThreadMarkedUnread({
            runId: R1,
            visitedAt: DateTime.makeUnsafe("2026-01-01T00:04:59.999Z"),
          })
        ),
        expectUnseen({
          unseen: Option.some(true),
          needsYou: true,
          needsYouCount: 1,
        }),
        Story.when(new MarkThreadUnread({ threadId: T1 })),
        committed(ThreadVisit.ref(T1)),
        Story.clock(minutesIn(10)),
        Story.when(new MarkThreadVisited({ threadId: T1 })),
        committed(
          ThreadVisit.ref(T1),
          new ThreadVisited({ runId: R1, at: minutesIn(10) })
        ),
        expectUnseen({
          unseen: Option.some(false),
          needsYou: false,
          needsYouCount: 0,
        })
      ).pipe(withFrozenClock)
  );

  it.effect(
    "marks a failed run but not a stopped one, and not while a run is live",
    () =>
      story(
        asDevice,
        Story.given(Project.ref(P1), added("Garden"), bound(T1)),
        Story.given(Project.ref(P2), added("Orchard"), bound(T2)),
        Story.given(
          Thread.ref(T1),
          ...projectThreadIn(T1),
          startedAt(R1, 1),
          settledAt(R1, 2, "failed", Option.some("provider_error"))
        ),
        Story.given(
          Thread.ref(T2),
          ...projectThreadIn(T2, P2),
          startedAt(R2, 1),
          settledAt(R2, 2, "stopped")
        ),
        Story.view(ShellSidebarView, BRAIN_KEY, (sidebar) => {
          expect([
            unseenOf(sidebar, P1),
            unseenOf(sidebar, P2).unseen,
          ]).toStrictEqual([
            {
              unseen: Option.some(true),
              needsYou: true,
              needsYouCount: 1,
            },
            Option.some(false),
          ]);
        }),
        Story.given(Thread.ref(T1), startedAt(R2, 3)),
        expectUnseen({
          unseen: Option.some(false),
          needsYou: false,
          needsYouCount: 0,
        })
      ).pipe(withFrozenClock)
  );

  it.effect(
    "never counts a subagent's result or an archived thread's, and counts only the newest scratch thread",
    () =>
      story(
        asDevice,
        ...finishedProjectThread,
        Story.given(
          ThreadVisit.ref(T1),
          new ThreadVisited({ runId: R1, at: minutesIn(6) })
        ),
        Story.given(
          Thread.ref(CHILD),
          ...subagentIn(CHILD, T1),
          startedAt(R2, 6),
          settledAt(R2, 8)
        ),
        Story.given(Project.ref(SCRATCH), added("Scratch", true)),
        Story.given(
          Thread.ref(T3),
          ...scratchThread(T3),
          startedAt(R1, 2),
          settledAt(R1, 3)
        ),
        Story.advance("1 minute"),
        Story.given(Thread.ref(T4), ...scratchThread(T4)),
        Story.view(ShellSidebarView, BRAIN_KEY, (sidebar) => {
          expect({
            child: rowOf(sidebar)?.managed.map((row) => [
              row.threadId,
              row.unseen,
            ]),
            scratch: rowOf(sidebar, SCRATCH)?.topLevel.map((row) => [
              row.threadId,
              row.unseen,
            ]),
            scratchNeedsYou: rowOf(sidebar, SCRATCH)?.needsYou,
            needsYouCount: sidebar.needsYouCount,
          }).toStrictEqual({
            child: [[CHILD, false]],
            scratch: [
              [T4, false],
              [T3, true],
            ],
            scratchNeedsYou: false,
            needsYouCount: 0,
          });
        }),
        Story.given(Thread.ref(T4), startedAt(R2, 4), settledAt(R2, 6)),
        Story.view(ShellSidebarView, BRAIN_KEY, (sidebar) => {
          expect([
            rowOf(sidebar, SCRATCH)?.needsYou,
            sidebar.needsYouCount,
          ]).toStrictEqual([true, 1]);
        }),
        Story.given(Thread.ref(T4), new ThreadArchived({})),
        Story.given(Thread.ref(T3), new ThreadArchived({})),
        Story.view(ShellSidebarView, BRAIN_KEY, (sidebar) => {
          expect([
            rowOf(sidebar, SCRATCH)?.needsYou,
            sidebar.needsYouCount,
          ]).toStrictEqual([false, 0]);
        })
      ).pipe(withFrozenClock)
  );

  it.effect(
    "records no visit while a thread is archived, and keeps a visit across archive and unarchive",
    () =>
      story(
        asDevice,
        ...finishedProjectThread,
        Story.given(Thread.ref(T1), new ThreadArchived({})),
        Story.clock(minutesIn(7)),
        Story.when(new MarkThreadVisited({ threadId: T1 })),
        committed(ThreadVisit.ref(T1)),
        Story.given(Thread.ref(T1), new ThreadUnarchived({})),
        expectUnseen({
          unseen: Option.some(true),
          needsYou: true,
          needsYouCount: 1,
        }),
        Story.when(new MarkThreadVisited({ threadId: T1 })),
        committed(
          ThreadVisit.ref(T1),
          new ThreadVisited({ runId: R1, at: minutesIn(7) })
        ),
        Story.given(Thread.ref(T1), new ThreadArchived({})),
        Story.given(Thread.ref(T1), new ThreadUnarchived({})),
        expectUnseen({
          unseen: Option.some(false),
          needsYou: false,
          needsYouCount: 0,
        })
      ).pipe(withFrozenClock)
  );

  it.effect(
    "refuses Mark unread on a subagent, on a thread with no settled run and from a peer that did not start it",
    () =>
      story(
        asDevice,
        Story.given(Project.ref(P1), added("Garden"), bound(T1)),
        Story.given(Thread.ref(T1), ...projectThreadIn(T1), startedAt(R1, 1)),
        Story.given(
          Thread.ref(CHILD),
          ...subagentIn(CHILD, T1),
          startedAt(R2, 1),
          settledAt(R2, 2)
        ),
        Story.when(new MarkThreadUnread({ threadId: T1 })),
        Story.rejected(
          new CannotMarkUnread({ threadId: T1, reason: "no_settled_run" })
        ),
        Story.when(new MarkThreadUnread({ threadId: CHILD })),
        Story.rejected(
          new CannotMarkUnread({ threadId: CHILD, reason: "has_parent" })
        ),
        Story.when(new MarkThreadVisited({ threadId: CHILD })),
        committed(ThreadVisit.ref(CHILD)),
        Story.given(Thread.ref(T1), settledAt(R1, 3)),
        Story.provide(CurrentActor, peerActor),
        Story.when(new MarkThreadUnread({ threadId: T1 })),
        Story.rejected(new Forbidden({ reason: "peer_scope" })),
        Story.when(new MarkThreadVisited({ threadId: T1 })),
        Story.rejected(new Forbidden({ reason: "peer_scope" }))
      ).pipe(withFrozenClock)
  );
});

describe("row status facts", () => {
  it.effect(
    "tells an approval from a question and counts the live subagents a thread waits on",
    () =>
      story(
        asDevice,
        Story.given(Project.ref(P1), added("Garden"), bound(T1)),
        Story.given(Thread.ref(T1), ...projectThreadIn(T1)),
        Story.given(
          Thread.ref(CHILD),
          ...subagentIn(CHILD, T1),
          startedAt(R1, 1)
        ),
        Story.advance("1 minute"),
        Story.given(
          Thread.ref(CHILD2),
          ...subagentIn(CHILD2, T1),
          startedAt(R2, 1),
          settledAt(R2, 2)
        ),
        Story.given(
          Approval.ref(A1),
          approvalRequestedBy(requestApproval(A1, T1, question()))
        ),
        Story.given(
          Approval.ref(A2),
          approvalRequestedBy(requestApproval(A2, CHILD, toolGate()))
        ),
        Story.view(ShellSidebarView, BRAIN_KEY, (sidebar) => {
          const row = rowOf(sidebar);

          expect({
            projectThread: Option.map(projectThreadRow(row), (thread) => [
              thread.requestKinds,
              thread.liveChildren,
            ]),
            managed: row?.managed.map((thread) => [
              thread.threadId,
              thread.requestKinds,
              thread.liveChildren,
            ]),
          }).toStrictEqual({
            projectThread: Option.some([["question"], 1]),
            managed: [
              [CHILD2, [], 0],
              [CHILD, ["tool_gate"], 0],
            ],
          });
        })
      ).pipe(withFrozenClock)
  );
});
