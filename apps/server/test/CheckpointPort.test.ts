import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { checkpointRefOf } from "@cairn/domain/aggregates/Checkpoint";
import type { CommitId } from "@cairn/domain/aggregates/Checkpoint";
import { BrainId, ProjectId, RunId, ThreadId } from "@cairn/domain/Ids";
import { CheckpointPort } from "@cairn/domain/Ports";
import type { CheckpointOutcome, CheckpointRequest } from "@cairn/domain/Ports";
import type { LocalWorkspace } from "@cairn/domain/Types";
import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { Clock, Context, Duration, Effect, Layer, Option } from "effect";

import {
  CHECKPOINT_TIMEOUT,
  CheckpointEnvironment,
  CheckpointPortLive,
  CheckpointTimeout,
  SCRATCH_INDEX_PREFIX,
  scratchIndexName,
} from "../src/ports/CheckpointPortLive.ts";
import { PeerPlacements } from "../src/ports/PeerDelegationPortLive.ts";
import { ThreadFolders } from "../src/workspace/ThreadFolders.ts";
import { tempDir, testLimit } from "./TestKit.ts";

const CAPTURE_LIMIT = testLimit(30_000);

const PROJECT = ProjectId.make("p-checkpoint");

const THREAD = ThreadId.make("t-checkpoint");

const PEER_THREAD = ThreadId.make("subagent-on-peer");

const INDEX_SECOND = 1_700_000_000;

const checkoutAt = (root: string): LocalWorkspace => ({
  _tag: "ProjectCheckout",
  branch: Option.none(),
  path: Option.some(root),
});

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

const noOtherFolder = Layer.succeed(
  ThreadFolders,
  ThreadFolders.of({ folderOf: () => Effect.succeedNone })
);

const checkpointPort = Effect.fnUntraced(function* (
  timeout: Duration.Duration = CHECKPOINT_TIMEOUT,
  environment: Option.Option<Readonly<Record<string, string>>> = Option.none()
) {
  const context = yield* Effect.orDie(
    Layer.build(
      CheckpointPortLive.pipe(
        Layer.provide(
          Layer.mergeAll(
            peerPlacements,
            noOtherFolder,
            Layer.succeed(CheckpointTimeout, timeout),
            Option.match(environment, {
              onNone: () => Layer.empty,
              onSome: (env) => Layer.succeed(CheckpointEnvironment, env),
            }),
            NodeServices.layer
          )
        )
      )
    )
  );

  return Context.get(context, CheckpointPort);
});

const requestFor = (
  root: string,
  turn: number,
  previous: Option.Option<CommitId>,
  overrides: Partial<CheckpointRequest> = {}
): CheckpointRequest => ({
  threadId: THREAD,
  projectId: PROJECT,
  workspace: checkoutAt(root),
  turn,
  runId: turn === 0 ? Option.none() : Option.some(RunId.make(`r-${turn}`)),
  previous,
  ...overrides,
});

const scratchIndexes = (root: string) =>
  readdirSync(path.join(root, ".git")).filter((name) =>
    name.startsWith(SCRATCH_INDEX_PREFIX)
  );

const treeOf = (root: string, commit: CommitId) =>
  git(root, "ls-tree", "-r", "--name-only", commit).split("\n");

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
        const port = yield* checkpointPort();
        const before = userView(root);

        const launch = capturedOf(
          yield* port.capture(requestFor(root, 0, Option.none()))
        );

        expect(userView(root)).toStrictEqual(before);
        expect({
          ref: launch.ref,
          resolved: git(root, "rev-parse", launch.ref),
          parent: git(root, "rev-parse", `${launch.commit}^`),
          since: launch.since,
          files: launch.files,
          tree: treeOf(root, launch.commit),
          scratch: scratchIndexes(root),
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
        const port = yield* checkpointPort();
        const launch = capturedOf(
          yield* port.capture(requestFor(root, 0, Option.none()))
        );

        write(root, "edited.txt", `line 0\nchanged\nline 2\nadded\n`);
        write(root, "added.txt", lines(3, "new"));
        rmSync(path.join(root, "deleted.txt"));
        write(root, "build.log", "still ignored, now longer\n");

        const before = userView(root);
        const turn = capturedOf(
          yield* port.capture(requestFor(root, 1, Option.some(launch.commit)))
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
    "captures a same-size edit made in the second of the last index write",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-checkpoint-racy-");
        const root = projectRepo(dir);
        const file = path.join(root, "racy.txt");

        git(root, "config", "core.trustctime", "false");
        write(root, "racy.txt", "staged text\n");
        utimesSync(file, INDEX_SECOND, INDEX_SECOND);
        git(root, "add", "racy.txt");
        write(root, "racy.txt", "worked text\n");
        utimesSync(file, INDEX_SECOND, INDEX_SECOND);
        utimesSync(
          path.join(root, ".git", "index"),
          INDEX_SECOND,
          INDEX_SECOND
        );

        const port = yield* checkpointPort();
        const launch = capturedOf(
          yield* port.capture(requestFor(root, 0, Option.none()))
        );

        expect({
          userDiff: git(root, "diff", "--name-only"),
          captured: git(root, "show", `${launch.commit}:racy.txt`),
        }).toStrictEqual({ userDiff: "racy.txt", captured: "worked text" });
      }).pipe(Effect.scoped),
    CAPTURE_LIMIT
  );

  it.live(
    "leaves out a file the user's global git config ignores",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-checkpoint-home-");
        const root = projectRepo(dir);
        const home = path.join(dir, "home");

        mkdirSync(path.join(home, ".config", "git"), { recursive: true });
        write(home, path.join(".config", "git", "ignore"), "*.secret\n");
        write(root, "token.secret", "kept out of git\n");

        const port = yield* checkpointPort(
          CHECKPOINT_TIMEOUT,
          Option.some({ HOME: home })
        );
        const launch = capturedOf(
          yield* port.capture(requestFor(root, 0, Option.none()))
        );

        expect(treeOf(root, launch.commit)).toStrictEqual([
          ".gitignore",
          "deleted.txt",
          "edited.txt",
          "staged.txt",
          "untracked.txt",
        ]);
      }).pipe(Effect.scoped),
    CAPTURE_LIMIT
  );

  it.live(
    "captures a folder holding a repository with no commit yet, leaving that repository out",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-checkpoint-unborn-");
        const root = projectRepo(dir);
        const inner = path.join(root, "inner");

        mkdirSync(inner);
        git(inner, "init", "--quiet");
        write(inner, "draft.txt", "not committed anywhere\n");

        const port = yield* checkpointPort();
        const launch = capturedOf(
          yield* port.capture(requestFor(root, 0, Option.none()))
        );

        expect({
          tree: treeOf(root, launch.commit),
          scratch: scratchIndexes(root),
        }).toStrictEqual({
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
    "leaves a folder outside git, a folder its repository ignores, a workspace with no folder and a thread on a peer uncaptured",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-checkpoint-plain-");
        const plain = path.join(dir, "plain");
        const root = projectRepo(dir);
        const ignored = path.join(root, "vendor");

        mkdirSync(plain);
        write(plain, "notes.txt", "no repository here\n");
        write(root, ".gitignore", "*.log\nvendor/\n");
        mkdirSync(ignored);
        write(ignored, "lib.txt", "ignored by the repository\n");

        const port = yield* checkpointPort();
        const worktreeNotReady: LocalWorkspace = {
          _tag: "GitWorktree",
          baseRef: "main",
          branch: Option.none(),
          path: Option.none(),
        };
        const checkoutOnPeer: LocalWorkspace = {
          _tag: "ProjectCheckout",
          branch: Option.none(),
          path: Option.none(),
        };

        expect([
          yield* port.capture(requestFor(plain, 0, Option.none())),
          yield* port.capture(requestFor(ignored, 0, Option.none())),
          yield* port.capture(
            requestFor(root, 0, Option.none(), { workspace: worktreeNotReady })
          ),
          yield* port.capture(
            requestFor(root, 0, Option.none(), { workspace: checkoutOnPeer })
          ),
          yield* port.capture(
            requestFor(root, 0, Option.none(), { threadId: PEER_THREAD })
          ),
          scratchIndexes(root),
          git(root, "for-each-ref", "refs/cairn"),
        ]).toStrictEqual([
          { _tag: "Unavailable", reason: "not_a_repository" },
          { _tag: "Unavailable", reason: "workspace_ignored" },
          { _tag: "Unavailable", reason: "no_folder" },
          { _tag: "Unavailable", reason: "no_folder" },
          { _tag: "Unavailable", reason: "on_peer" },
          [],
          "",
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
        const port = yield* checkpointPort();

        write(root, path.join(".git", "refs", "cairn"), "not a folder\n");

        const outcome = yield* port.capture(requestFor(root, 0, Option.none()));

        expect({
          tag: outcome._tag,
          reason: outcome._tag === "Failed" ? outcome.reason : "none",
          scratch: scratchIndexes(root),
        }).toStrictEqual({
          tag: "Failed",
          reason: "git_failed",
          scratch: [],
        });
      }).pipe(Effect.scoped),
    CAPTURE_LIMIT
  );

  it.live(
    "records a capture that runs past its time limit as timed out",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-checkpoint-slow-");
        const root = projectRepo(dir);
        const port = yield* checkpointPort(Duration.millis(1));

        const outcome = yield* port.capture(requestFor(root, 0, Option.none()));

        expect({
          tag: outcome._tag,
          reason: outcome._tag === "Failed" ? outcome.reason : "none",
        }).toStrictEqual({ tag: "Failed", reason: "timed_out" });
      }).pipe(Effect.scoped),
    CAPTURE_LIMIT
  );

  it.live(
    "sweeps scratch indexes a killed capture left behind by the time in their name, not their age on disk",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-checkpoint-sweep-");
        const root = projectRepo(dir);
        const port = yield* checkpointPort();
        const now = yield* Clock.currentTimeMillis;
        const stale = scratchIndexName(INDEX_SECOND * 1000, "killed");
        const fresh = scratchIndexName(now, "running");
        const unnamed = `${SCRATCH_INDEX_PREFIX}older-brain`;

        for (const name of [stale, fresh, unnamed]) {
          writeFileSync(path.join(root, ".git", name), "seeded");
          utimesSync(path.join(root, ".git", name), INDEX_SECOND, INDEX_SECOND);
        }

        capturedOf(yield* port.capture(requestFor(root, 0, Option.none())));

        expect(scratchIndexes(root).toSorted()).toStrictEqual(
          [fresh, unnamed].toSorted()
        );
      }).pipe(Effect.scoped),
    CAPTURE_LIMIT
  );

  it.live(
    "keeps every overlapping capture's tree when the checkout's index is hours old",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-checkpoint-overlap-");
        const root = path.join(dir, "repo");

        mkdirSync(root, { recursive: true });
        git(root, "init", "--quiet", "--initial-branch", "main");
        write(root, ".gitignore", "*.log\n");
        for (let index = 0; index < 400; index += 1) {
          write(root, `bed-${String(index)}.txt`, lines(20, `row${index}`));
        }
        write(root, "kept.log", "tracked though ignored\n");
        git(root, "add", ".");
        git(root, "add", "-f", "kept.log");
        git(root, "commit", "--quiet", "-m", "start");
        for (const name of readdirSync(root)) {
          if (name !== ".git") {
            utimesSync(
              path.join(root, name),
              INDEX_SECOND - 100,
              INDEX_SECOND - 100
            );
          }
        }
        git(root, "status");
        utimesSync(
          path.join(root, ".git", "index"),
          INDEX_SECOND,
          INDEX_SECOND
        );

        const expected = git(root, "rev-parse", "HEAD^{tree}");
        const port = yield* checkpointPort();
        const rounds = Array.from({ length: 10 }, (_, round) => round);
        const width = Array.from({ length: 12 }, (_, index) => index);
        const trees = yield* Effect.forEach(rounds, (round) =>
          Effect.forEach(
            width,
            (index) =>
              Effect.sleep(Duration.millis(index * (2 + round))).pipe(
                Effect.andThen(
                  port.capture(
                    requestFor(root, 0, Option.none(), {
                      threadId: ThreadId.make(
                        `t-overlap-${String(round)}-${String(index)}`
                      ),
                    })
                  )
                ),
                Effect.map((outcome) =>
                  git(root, "rev-parse", `${capturedOf(outcome).commit}^{tree}`)
                )
              ),
            { concurrency: "unbounded" }
          )
        );

        expect({
          wrongTrees: trees.flat().filter((tree) => tree !== expected),
          scratch: scratchIndexes(root),
        }).toStrictEqual({ wrongTrees: [], scratch: [] });
      }).pipe(Effect.scoped),
    testLimit(120_000)
  );
});
