import { Story } from "@alchemy.run/domain/Story";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Option } from "effect";

import {
  Checkpoint,
  CheckpointRecorded,
  checkpointRefOf,
  CommitId,
  RecordCheckpoint,
} from "../src/aggregates/Checkpoint.ts";
import type {
  ChangedFile,
  CheckpointCapture,
} from "../src/aggregates/Checkpoint.ts";
import {
  MarkLaunched,
  RecordRunState,
  Thread,
  ThreadLaunched,
} from "../src/aggregates/Thread.ts";
import { ThreadId } from "../src/Ids.ts";
import type { RunId } from "../src/Ids.ts";
import type { LocalWorkspace } from "../src/Types.ts";
import { ChangedFilesView } from "../src/views/ChangedFilesView.ts";
import {
  checkout,
  launchedHistory,
  launchRequestedBy,
  launchSpec,
  R1,
  R2,
  receiptOf,
  requestLaunch,
  runSettled,
  runStarted,
  scratchDir,
  STORY_START,
  T1,
  worktree,
} from "./Fixtures.ts";
import {
  cairnStory,
  committed,
  fakeCommitOf,
  withFrozenClock,
} from "./TestPorts.ts";

const t1 = Thread.ref(T1);

const t1Checkpoints = Checkpoint.ref(T1);

const EDITED: ChangedFile = {
  path: "src/app.ts",
  added: Option.some(3),
  removed: Option.some(1),
};

const ADDED: ChangedFile = {
  path: "notes.md",
  added: Option.some(4),
  removed: Option.some(0),
};

const COMMIT_0 = CommitId.make("a".repeat(40));

const COMMIT_1 = CommitId.make("b".repeat(40));

const fakeCommit = (turn: number): CommitId => fakeCommitOf(T1, turn);

const preparedWorktree: LocalWorkspace = {
  ...worktree,
  path: Option.some("/srv/cairn/worktrees/t-1"),
};

const captured = (
  turn: number,
  commit: CommitId,
  since: Option.Option<CommitId>,
  files: ReadonlyArray<ChangedFile> = []
): CheckpointCapture => ({
  _tag: "Captured",
  ref: checkpointRefOf(T1, turn),
  commit,
  since,
  files,
  omittedFiles: 0,
});

const recorded = (
  turn: number,
  runId: Option.Option<RunId>,
  capture: CheckpointCapture
) => new CheckpointRecorded({ turn, runId, capture });

const launchCheckpoint = recorded(
  0,
  Option.none(),
  captured(0, COMMIT_0, Option.none())
);

const settle = (
  runId: RunId,
  continuedBy: Option.Option<RunId> = Option.none()
) =>
  new RecordRunState({
    threadId: T1,
    runId,
    report: {
      _tag: "Settled",
      at: STORY_START,
      outcome: "completed",
      errorClass: Option.none(),
      errorDetail: Option.none(),
      receipt: receiptOf(0, 0),
      continuedBy,
    },
  });

const settled = (
  runId: RunId,
  continuedBy: Option.Option<RunId> = Option.none()
) =>
  runSettled(
    runId,
    "completed",
    receiptOf(0, 0),
    undefined,
    Option.none(),
    continuedBy
  );

const t1Launched = launchedHistory(requestLaunch(T1));

const repository = { repositories: [T1], checkpointFiles: [EDITED, ADDED] };

describe("checkpoint refs", () => {
  it("names a thread's turn under refs/cairn/checkpoints", () => {
    expect([
      checkpointRefOf(T1, 0),
      checkpointRefOf(ThreadId.make("subagent-abc:1"), 3),
      checkpointRefOf(ThreadId.make("w1234.c2"), 1),
      checkpointRefOf(ThreadId.make("odd..id"), 2),
      checkpointRefOf(ThreadId.make("held.lock"), 2),
    ]).toStrictEqual([
      "refs/cairn/checkpoints/t-1/turn/0",
      "refs/cairn/checkpoints/subagent-abc%3A1/turn/3",
      "refs/cairn/checkpoints/w1234.c2/turn/1",
      "refs/cairn/checkpoints/odd%2E%2Eid/turn/2",
      "refs/cairn/checkpoints/held%2Elock/turn/2",
    ]);
  });
});

describe("checkpoint capture", () => {
  it.effect("records turn 0 when a thread is launched", () =>
    Effect.gen(function* () {
      const { story, ports } = cairnStory(repository);

      yield* story(
        Story.given(t1, launchRequestedBy(requestLaunch(T1))),
        Story.when(new MarkLaunched({ threadId: T1, workspace: checkout })),
        committed(t1, new ThreadLaunched({ workspace: checkout })),
        committed(
          t1Checkpoints,
          recorded(0, Option.none(), captured(0, fakeCommit(0), Option.none()))
        )
      ).pipe(withFrozenClock);

      expect(
        ports
          .callsOf("Checkpoint")
          .map(({ request }) => [request.turn, request.runId, request.previous])
      ).toStrictEqual([[0, Option.none(), Option.none()]]);
    })
  );

  it.effect(
    "records the next turn when each run ends, diffed from the last checkpoint",
    () =>
      Effect.gen(function* () {
        const { story, ports } = cairnStory(repository);

        yield* story(
          Story.given(t1, ...t1Launched, runStarted(R1)),
          Story.given(t1Checkpoints, launchCheckpoint),
          Story.when(settle(R1)),
          committed(t1, settled(R1)),
          committed(
            t1Checkpoints,
            recorded(
              1,
              Option.some(R1),
              captured(1, fakeCommit(1), Option.some(COMMIT_0), [EDITED, ADDED])
            )
          ),
          Story.when(
            new RecordRunState({
              threadId: T1,
              runId: R2,
              report: { _tag: "Started", at: STORY_START },
            })
          ),
          committed(t1, runStarted(R2)),
          Story.when(settle(R2)),
          committed(t1, settled(R2)),
          committed(
            t1Checkpoints,
            recorded(
              2,
              Option.some(R2),
              captured(2, fakeCommit(2), Option.some(fakeCommit(1)), [
                EDITED,
                ADDED,
              ])
            )
          ),
          Story.view(ChangedFilesView, t1, (view) => {
            expect({
              baseline: view.baseline,
              turns: view.turns.map((line) => [line.turn, line.runId]),
            }).toStrictEqual({
              baseline: Option.some({
                turn: 0,
                ref: checkpointRefOf(T1, 0),
                commit: COMMIT_0,
              }),
              turns: [
                [0, Option.none()],
                [1, Option.some(R1)],
                [2, Option.some(R2)],
              ],
            });
          })
        ).pipe(withFrozenClock);

        expect(
          ports
            .callsOf("Checkpoint")
            .map(({ request }) => [request.turn, request.runId])
        ).toStrictEqual([
          [1, Option.some(R1)],
          [2, Option.some(R2)],
        ]);
      })
  );

  it.effect("records nothing for a run handed to a successor", () =>
    Effect.gen(function* () {
      const { story, ports } = cairnStory(repository);

      yield* story(
        Story.given(t1, ...t1Launched, runStarted(R1)),
        Story.given(t1Checkpoints, launchCheckpoint),
        Story.when(settle(R1, Option.some(R2))),
        committed(t1, settled(R1, Option.some(R2))),
        committed(t1Checkpoints)
      ).pipe(withFrozenClock);

      expect(ports.callsOf("Checkpoint")).toStrictEqual([]);
    })
  );

  it.effect("records no checkpoint for a scratch thread", () =>
    Effect.gen(function* () {
      const { story, ports } = cairnStory(repository);
      const scratch = requestLaunch(
        T1,
        undefined,
        launchSpec({ workspace: scratchDir })
      );

      yield* story(
        Story.given(t1, launchRequestedBy(scratch)),
        Story.when(new MarkLaunched({ threadId: T1, workspace: scratchDir })),
        committed(t1, new ThreadLaunched({ workspace: scratchDir })),
        committed(t1Checkpoints),
        Story.when(
          new RecordRunState({
            threadId: T1,
            runId: R1,
            report: { _tag: "Started", at: STORY_START },
          })
        ),
        committed(t1, runStarted(R1)),
        Story.when(settle(R1)),
        committed(t1, settled(R1)),
        committed(t1Checkpoints)
      ).pipe(withFrozenClock);

      expect(ports.callsOf("Checkpoint")).toStrictEqual([]);
    })
  );

  it.effect(
    "records a run's checkpoint once when its settlement comes again",
    () =>
      Effect.gen(function* () {
        const { story, ports } = cairnStory(repository);
        const runOneCheckpoint = recorded(
          1,
          Option.some(R1),
          captured(1, COMMIT_1, Option.some(COMMIT_0), [EDITED])
        );

        yield* story(
          Story.given(t1, ...t1Launched, runStarted(R1), settled(R1)),
          Story.given(t1Checkpoints, launchCheckpoint, runOneCheckpoint),
          Story.given(t1, runStarted(R2)),
          Story.when(settle(R1)),
          committed(t1, settled(R1)),
          committed(t1Checkpoints),
          Story.when(
            new RecordCheckpoint({
              threadId: T1,
              turn: 1,
              runId: Option.some(R1),
              capture: captured(1, COMMIT_1, Option.some(COMMIT_0), [EDITED]),
            })
          ),
          committed(t1Checkpoints)
        ).pipe(withFrozenClock);

        expect(ports.callsOf("Checkpoint")).toStrictEqual([]);
      })
  );

  it.effect(
    "records an older run's checkpoint once when its settlement comes after a newer run's",
    () =>
      Effect.gen(function* () {
        const { story, ports } = cairnStory(repository);
        const runOneCapture = captured(1, COMMIT_1, Option.some(COMMIT_0), [
          EDITED,
        ]);

        yield* story(
          Story.given(
            t1,
            ...t1Launched,
            runStarted(R1),
            settled(R1),
            runStarted(R2),
            settled(R2)
          ),
          Story.given(
            t1Checkpoints,
            launchCheckpoint,
            recorded(1, Option.some(R1), runOneCapture),
            recorded(
              2,
              Option.some(R2),
              captured(2, fakeCommit(2), Option.some(COMMIT_1))
            )
          ),
          Story.when(settle(R1)),
          committed(t1, settled(R1)),
          committed(t1Checkpoints),
          Story.when(
            new RecordCheckpoint({
              threadId: T1,
              turn: 3,
              runId: Option.some(R1),
              capture: runOneCapture,
            })
          ),
          committed(t1Checkpoints)
        ).pipe(withFrozenClock);

        expect(ports.callsOf("Checkpoint")).toStrictEqual([]);
      })
  );

  it.effect(
    "records a failed capture and diffs the next turn from the last captured commit",
    () =>
      Effect.gen(function* () {
        const { story, ports } = cairnStory({
          ...repository,
          failingCheckpoints: [T1],
        });

        yield* story(
          Story.given(
            t1,
            launchRequestedBy(
              requestLaunch(T1, undefined, launchSpec({ workspace: worktree }))
            ),
            new ThreadLaunched({ workspace: preparedWorktree }),
            runStarted(R1)
          ),
          Story.given(t1Checkpoints, launchCheckpoint),
          Story.when(settle(R1)),
          committed(t1, settled(R1)),
          committed(
            t1Checkpoints,
            recorded(1, Option.some(R1), {
              _tag: "Failed",
              reason: "git_failed",
              detail: Option.none(),
            })
          ),
          Story.state(t1Checkpoints, (state) => {
            expect(state.lastCommit).toStrictEqual(Option.some(COMMIT_0));
          })
        ).pipe(withFrozenClock);

        expect(
          ports
            .callsOf("Checkpoint")
            .map(({ request }) => [request.workspace, request.previous])
        ).toStrictEqual([[preparedWorktree, Option.some(COMMIT_0)]]);
      })
  );

  it.effect("records nothing for a folder outside a git repository", () =>
    Effect.gen(function* () {
      const { story, ports } = cairnStory();

      yield* story(
        Story.given(t1, launchRequestedBy(requestLaunch(T1))),
        Story.when(new MarkLaunched({ threadId: T1, workspace: checkout })),
        committed(t1, new ThreadLaunched({ workspace: checkout })),
        committed(t1Checkpoints)
      ).pipe(withFrozenClock);

      expect(ports.callsOf("Checkpoint")).toHaveLength(1);
    })
  );
});
