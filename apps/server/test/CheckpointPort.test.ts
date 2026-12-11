import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { checkpointRefOf } from "@cairn/domain/aggregates/Checkpoint";
import type { CommitId } from "@cairn/domain/aggregates/Checkpoint";
import { BrainId, ProjectId, RunId, ThreadId } from "@cairn/domain/Ids";
import { CheckpointPort } from "@cairn/domain/Ports";
import type { CheckpointOutcome, CheckpointRequest } from "@cairn/domain/Ports";
import type { Workspace } from "@cairn/domain/Types";
import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { Context, Duration, Effect, Layer, Option } from "effect";

import {
  CHECKPOINT_TIMEOUT,
  CheckpointPortLive,
  CheckpointTimeout,
  SCRATCH_INDEX_PREFIX,
} from "../src/ports/CheckpointPortLive.ts";
import { PeerPlacements } from "../src/ports/PeerDelegationPortLive.ts";
import { ProjectRoots } from "../src/ports/ProjectRoots.ts";
import { tempDir, testLimit } from "./TestKit.ts";

const CAPTURE_LIMIT = testLimit(30_000);

const PROJECT = ProjectId.make("p-checkpoint");

const THREAD = ThreadId.make("t-checkpoint");

const PEER_THREAD = ThreadId.make("subagent-on-peer");

const checkout: Workspace = {
  _tag: "ProjectCheckout",
  branch: Option.none(),
  path: Option.none(),
};

const git = (cwd: string, ...args: ReadonlyArray<string>): string =>
  execFileSync("git", [...args], {
    cwd,
    encoding: "utf-8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Test",
      GIT_AUTHOR_EMAIL: "test@example.invalid",
      GIT_COMMITTER_NAME: "Test",
      GIT_COMMITTER_EMAIL: "test@example.invalid",
    },
  }).trim();

const write = (root: string, name: string, text: string) => {
  writeFileSync(path.join(root, name), text);
};

const lines = (count: number, word: string) =>
  Array.from(
    { length: count },
    (_, index) => `${word} ${String(index)}\n`
  ).join("");

const projectRepo = (dir: string): string => {
  const root = path.join(dir, "repo");

  mkdirSync(root, { recursive: true });
  git(root, "init", "--quiet", "--initial-branch", "main");
  write(root, ".gitignore", "*.log\n");
  write(root, "edited.txt", lines(3, "line"));
  write(root, "deleted.txt", lines(2, "gone"));
  git(root, "add", ".");
  git(root, "commit", "--quiet", "-m", "start");
  write(root, "staged.txt", "staged by the user\n");
  git(root, "add", "staged.txt");
  write(root, "untracked.txt", "not added yet\n");
  write(root, "build.log", "ignored\n");

  return root;
};

const userView = (root: string) => ({
  status: git(root, "status", "--porcelain=v1", "--untracked-files=all"),
  head: git(root, "rev-parse", "HEAD"),
  index: readFileSync(path.join(root, ".git", "index")).toString("base64"),
});

const peerPlacements = Layer.succeed(
  PeerPlacements,
  PeerPlacements.of({
    placementOf: (threadId) =>
      Effect.succeed(
        threadId === PEER_THREAD
          ? Option.some(BrainId.make("brain-peer"))
          : Option.none()
      ),
    place: () => Effect.void,
    recordRemoteCheck: () => Effect.void,
    remoteCheck: () => Effect.succeedNone,
  })
);

const checkpointPort = Effect.fnUntraced(function* (
  root: string,
  timeout: Duration.Duration = CHECKPOINT_TIMEOUT
) {
  const roots = Layer.succeed(
    ProjectRoots,
    ProjectRoots.of({
      rootOf: (projectId) =>
        projectId === PROJECT ? Option.some(root) : Option.none(),
      lookup: (projectId) =>
        Effect.succeed(
          projectId === PROJECT ? Option.some(root) : Option.none()
        ),
    })
  );
  const context = yield* Effect.orDie(
    Layer.build(
      CheckpointPortLive.pipe(
        Layer.provide(
          Layer.mergeAll(
            roots,
            peerPlacements,
            Layer.succeed(CheckpointTimeout, timeout),
            NodeServices.layer
          )
        )
      )
    )
  );

  return Context.get(context, CheckpointPort);
});

const requestFor = (
  turn: number,
  previous: Option.Option<CommitId>,
  overrides: Partial<CheckpointRequest> = {}
): CheckpointRequest => ({
  threadId: THREAD,
  projectId: PROJECT,
  workspace: checkout,
  turn,
  runId: turn === 0 ? Option.none() : Option.some(RunId.make(`r-${turn}`)),
  previous,
  ...overrides,
});

const capturedOf = (outcome: CheckpointOutcome) =>
  Option.getOrThrow(
    outcome._tag === "Captured" ? Option.some(outcome) : Option.none()
  );

describe("checkpoint capture on a git repository", () => {
  it.live(
    "captures the working folder without touching git status, the index or HEAD",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-checkpoint-");
        const root = projectRepo(dir);
        const port = yield* checkpointPort(root);
        const before = userView(root);

        const launch = capturedOf(
          yield* port.capture(requestFor(0, Option.none()))
        );

        expect(userView(root)).toStrictEqual(before);
        expect({
          ref: launch.ref,
          resolved: git(root, "rev-parse", launch.ref),
          parent: git(root, "rev-parse", `${launch.commit}^`),
          since: launch.since,
          files: launch.files,
          tree: git(root, "ls-tree", "-r", "--name-only", launch.commit).split(
            "\n"
          ),
          scratch: readdirSync(path.join(root, ".git")).filter((name) =>
            name.startsWith(SCRATCH_INDEX_PREFIX)
          ),
        }).toStrictEqual({
          ref: "refs/cairn/checkpoints/t-checkpoint/turn/0",
          resolved: launch.commit,
          parent: before.head,
          since: Option.none(),
          files: [],
          tree: [
            ".gitignore",
            "deleted.txt",
            "edited.txt",
            "staged.txt",
            "untracked.txt",
          ],
          scratch: [],
        });
      }).pipe(Effect.scoped),
    CAPTURE_LIMIT
  );

  it.live(
    "reports each file's added and removed lines since the previous checkpoint, chained to it",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-checkpoint-turns-");
        const root = projectRepo(dir);
        const port = yield* checkpointPort(root);
        const launch = capturedOf(
          yield* port.capture(requestFor(0, Option.none()))
        );

        write(root, "edited.txt", `line 0\nchanged\nline 2\nadded\n`);
        write(root, "added.txt", lines(3, "new"));
        rmSync(path.join(root, "deleted.txt"));
        write(root, "build.log", "still ignored, now longer\n");

        const before = userView(root);
        const turn = capturedOf(
          yield* port.capture(requestFor(1, Option.some(launch.commit)))
        );

        expect(userView(root)).toStrictEqual(before);
        expect({
          ref: turn.ref,
          since: turn.since,
          parent: git(root, "rev-parse", `${turn.commit}^`),
          files: turn.files.map((file) => [
            file.path,
            file.added,
            file.removed,
          ]),
          omitted: turn.omittedFiles,
          trailers: git(
            root,
            "log",
            "-1",
            "--format=%(trailers:key=Cairn-Turn,valueonly=true)%(trailers:key=Cairn-Run,valueonly=true)",
            turn.commit
          ),
        }).toStrictEqual({
          ref: checkpointRefOf(THREAD, 1),
          since: Option.some(launch.commit),
          parent: launch.commit,
          files: [
            ["added.txt", Option.some(3), Option.some(0)],
            ["deleted.txt", Option.some(0), Option.some(2)],
            ["edited.txt", Option.some(2), Option.some(1)],
          ],
          omitted: 0,
          trailers: "1\nr-1",
        });
      }).pipe(Effect.scoped),
    CAPTURE_LIMIT
  );

  it.live(
    "leaves a folder outside git, a missing folder and a thread on a peer uncaptured",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-checkpoint-plain-");
        const plain = path.join(dir, "plain");

        mkdirSync(plain);
        write(plain, "notes.txt", "no repository here\n");

        const port = yield* checkpointPort(plain);
        const worktreeNotReady: Workspace = {
          _tag: "GitWorktree",
          baseRef: "main",
          branch: Option.none(),
          path: Option.none(),
        };

        expect([
          yield* port.capture(requestFor(0, Option.none())),
          yield* port.capture(
            requestFor(0, Option.none(), { workspace: worktreeNotReady })
          ),
          yield* port.capture(
            requestFor(0, Option.none(), { threadId: PEER_THREAD })
          ),
        ]).toStrictEqual([
          { _tag: "Unavailable", reason: "not_a_repository" },
          { _tag: "Unavailable", reason: "no_folder" },
          { _tag: "Unavailable", reason: "on_peer" },
        ]);
      }).pipe(Effect.scoped),
    CAPTURE_LIMIT
  );

  it.live(
    "records a failed capture when git refuses, and leaves no scratch index behind",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-checkpoint-broken-");
        const root = projectRepo(dir);
        const port = yield* checkpointPort(root);

        write(root, path.join(".git", "refs", "cairn"), "not a folder\n");

        const outcome = yield* port.capture(requestFor(0, Option.none()));

        expect({
          tag: outcome._tag,
          reason: outcome._tag === "Failed" ? outcome.reason : "none",
          scratch: readdirSync(path.join(root, ".git")).filter((name) =>
            name.startsWith(SCRATCH_INDEX_PREFIX)
          ),
        }).toStrictEqual({
          tag: "Failed",
          reason: "git_failed",
          scratch: [],
        });
      }).pipe(Effect.scoped),
    CAPTURE_LIMIT
  );

  it.live(
    "records a capture that runs past its time limit as timed out, and leaves no scratch index behind",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-checkpoint-slow-");
        const root = projectRepo(dir);
        const port = yield* checkpointPort(root, Duration.millis(1));

        const outcome = yield* port.capture(requestFor(0, Option.none()));

        expect({
          tag: outcome._tag,
          reason: outcome._tag === "Failed" ? outcome.reason : "none",
          scratch: readdirSync(path.join(root, ".git")).filter((name) =>
            name.startsWith(SCRATCH_INDEX_PREFIX)
          ),
        }).toStrictEqual({ tag: "Failed", reason: "timed_out", scratch: [] });
      }).pipe(Effect.scoped),
    CAPTURE_LIMIT
  );
});
