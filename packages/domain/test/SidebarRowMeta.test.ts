import { Story } from "@alchemy.run/domain/Story";
import { describe, expect, it } from "@effect/vitest";
import { DateTime, Option } from "effect";

import {
  Project,
  ProjectAdded,
  ProjectThreadBound,
} from "../src/aggregates/Project.ts";
import {
  RunSettled,
  RunStarted,
  Thread,
  ThreadLaunched,
} from "../src/aggregates/Thread.ts";
import { CurrentActor } from "../src/Auth.ts";
import { BRAIN_KEY } from "../src/Ids.ts";
import type { RunId, ThreadId } from "../src/Ids.ts";
import { HandName, HandPath } from "../src/Types.ts";
import type { Spent, LocalWorkspace } from "../src/Types.ts";
import { ShellSidebarView } from "../src/views/ShellSidebarView.ts";
import type { ShellSidebar, ThreadRow } from "../src/views/ShellSidebarView.ts";
import {
  CHILD,
  deviceActor,
  launchedHistory,
  launchRequestedBy,
  launchSpec,
  NO_SPEND,
  P1,
  R1,
  requestLaunch,
  STORY_START,
  subagentOf,
  T1,
  worktree,
} from "./Fixtures.ts";
import { cairnStory, withFrozenClock } from "./TestPorts.ts";

const { story } = cairnStory();

const asDevice = Story.provide(CurrentActor, deviceActor);

const minutesIn = (minutes: number) => DateTime.add(STORY_START, { minutes });

const ON_MAC = HandPath.make("/Users/me/work");

const SPENT: Spent = { tokens: 4200, listMicros: 63_000, unpricedTokens: 0 };

const onBranch: LocalWorkspace = {
  _tag: "GitWorktree",
  baseRef: "main",
  branch: Option.some("cairn/seedlings"),
  path: Option.none(),
};

const projectThread = [
  Story.given(
    Project.ref(P1),
    new ProjectAdded({
      title: "Garden",
      root: "/srv/garden",
      isScratch: false,
    }),
    new ProjectThreadBound({ threadId: T1, replaces: Option.none() })
  ),
  Story.given(Thread.ref(T1), ...launchedHistory(requestLaunch(T1, P1))),
] as const;

const childOnBranch = Story.given(
  Thread.ref(CHILD),
  ...launchedHistory(
    requestLaunch(
      CHILD,
      P1,
      launchSpec({ workspace: onBranch }),
      Option.some(subagentOf(T1))
    )
  )
);

const startedAt = (runId: RunId, minutes: number) =>
  new RunStarted({ runId, at: minutesIn(minutes) });

const settledAt = (runId: RunId, minutes: number) =>
  new RunSettled({
    runId,
    at: minutesIn(minutes),
    outcome: "completed",
    errorClass: Option.none(),
    receipt: NO_SPEND,
    spentAfter: SPENT,
    continuedBy: Option.none(),
  });

const rowsOf = (sidebar: ShellSidebar): ReadonlyArray<ThreadRow> =>
  sidebar.rows.flatMap((row) => [
    ...Option.toArray(row.projectThread),
    ...row.managed,
  ]);

const metaOf = (sidebar: ShellSidebar, threadId: ThreadId) =>
  Option.map(
    Option.fromUndefinedOr(
      rowsOf(sidebar).find((row) => row.threadId === threadId)
    ),
    (row) => ({
      lastActivityAt: DateTime.formatIso(row.lastActivityAt),
      branch: row.branch,
      spent: row.spent,
    })
  );

const requestedOf = (sidebar: ShellSidebar, threadId: ThreadId) =>
  Option.map(
    Option.fromUndefinedOr(
      sidebar.threads.find((thread) => thread.threadId === threadId)
    ),
    (thread) => DateTime.formatIso(thread.requestedAt)
  );

describe("a sidebar row's last activity, branch and spend", () => {
  it.effect(
    "shows the launch time before any run, then the run's start, then its end and what it spent",
    () =>
      story(
        asDevice,
        ...projectThread,
        Story.view(ShellSidebarView, BRAIN_KEY, (sidebar) => {
          expect(metaOf(sidebar, T1)).toStrictEqual(
            Option.map(requestedOf(sidebar, T1), (requested) => ({
              lastActivityAt: requested,
              branch: Option.none(),
              spent: { tokens: 0, listMicros: 0, unpricedTokens: 0 },
            }))
          );
        }),
        Story.given(Thread.ref(T1), startedAt(R1, 3)),
        Story.view(ShellSidebarView, BRAIN_KEY, (sidebar) => {
          expect(
            Option.map(metaOf(sidebar, T1), (meta) => meta.lastActivityAt)
          ).toStrictEqual(Option.some(DateTime.formatIso(minutesIn(3))));
        }),
        Story.given(Thread.ref(T1), settledAt(R1, 9)),
        Story.view(ShellSidebarView, BRAIN_KEY, (sidebar) => {
          expect(metaOf(sidebar, T1)).toStrictEqual(
            Option.some({
              lastActivityAt: DateTime.formatIso(minutesIn(9)),
              branch: Option.none(),
              spent: SPENT,
            })
          );
        })
      ).pipe(withFrozenClock)
  );

  it.effect("names the branch of a thread that works in a worktree", () =>
    story(
      asDevice,
      ...projectThread,
      childOnBranch,
      Story.view(ShellSidebarView, BRAIN_KEY, (sidebar) => {
        expect(
          Option.map(metaOf(sidebar, CHILD), (meta) => meta.branch)
        ).toStrictEqual(Option.some(Option.some("cairn/seedlings")));
      })
    ).pipe(withFrozenClock)
  );

  it.effect(
    "takes the branch the launch settled on over the one it asked for",
    () =>
      story(
        asDevice,
        ...projectThread,
        Story.given(
          Thread.ref(CHILD),
          launchRequestedBy(
            requestLaunch(
              CHILD,
              P1,
              launchSpec({ workspace: worktree }),
              Option.some(subagentOf(T1))
            )
          ),
          new ThreadLaunched({ workspace: onBranch })
        ),
        Story.view(ShellSidebarView, BRAIN_KEY, (sidebar) => {
          expect(
            Option.map(metaOf(sidebar, CHILD), (meta) => meta.branch)
          ).toStrictEqual(Option.some(Option.some("cairn/seedlings")));
        })
      ).pipe(withFrozenClock)
  );

  it.effect(
    "shows the folder of a thread on a hand, and none for another",
    () =>
      story(
        asDevice,
        ...projectThread,
        Story.given(
          Thread.ref(CHILD),
          launchRequestedBy(
            requestLaunch(CHILD, P1, launchSpec(), Option.some(subagentOf(T1))),
            Option.none(),
            Option.none(),
            { _tag: "HandFolder", hand: HandName.make("mac"), folder: ON_MAC }
          )
        ),
        Story.view(ShellSidebarView, BRAIN_KEY, (sidebar) => {
          expect(
            rowsOf(sidebar).map(({ threadId, folder }) => [threadId, folder])
          ).toStrictEqual([
            [T1, undefined],
            [CHILD, ON_MAC],
          ]);
        })
      ).pipe(withFrozenClock)
  );
});
