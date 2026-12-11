import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { ProjectId, ThreadId } from "@cairn/domain/Ids";
import { WorkspacePort } from "@cairn/domain/Ports";
import { BranchName } from "@cairn/domain/Types";
import type { Workspace } from "@cairn/domain/Types";
import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { Context, Duration, Effect, Exit, Layer, Option } from "effect";
import { SecureRandom } from "effect/crypto";

import { BrainConfig } from "../src/config/BrainConfig.ts";
import { ProjectRoots } from "../src/ports/ProjectRoots.ts";
import { WorkspacePortLive } from "../src/ports/WorkspacePortLive.ts";
import { WorktreeSetupTimeout } from "../src/ports/WorktreePrep.ts";
import { worktreeBaseOf } from "../src/rim/SubagentOperationsLive.ts";
import { tempDir, testConfigInput, testLimit } from "./TestKit.ts";

const PREP_LIMIT = testLimit(30_000);

const PROJECT = ProjectId.make("p-prep");

const PARENT = ThreadId.make("t-prep-parent");

const CHILD = ThreadId.make("subagent-prep-child");

const SETUP_SCRIPT = path.join(".cairn", "worktree-setup");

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

const commitFile = (root: string, name: string, text: string) => {
  writeFileSync(path.join(root, name), text);
  git(root, "add", name);
  git(root, "commit", "--quiet", "-m", `add ${name}`);
};

const gitRepo = (dir: string, name: string): string => {
  const root = path.join(dir, name);

  mkdirSync(root, { recursive: true });
  git(root, "init", "--quiet", "--initial-branch", "main");
  commitFile(root, "README", "hello\n");

  return root;
};

const writeScript = (root: string, body: string, executable = true) => {
  const script = path.join(root, SETUP_SCRIPT);

  mkdirSync(path.dirname(script), { recursive: true });
  writeFileSync(script, `#!/bin/sh\n${body}\n`);
  chmodSync(script, executable ? 0o755 : 0o644);
};

const worktreeOf = (baseRef: string): Workspace => ({
  _tag: "GitWorktree",
  baseRef: BranchName.make(baseRef),
  branch: Option.none(),
  path: Option.none(),
});

const workspacePort = Effect.fnUntraced(function* (
  dir: string,
  root: string,
  setupTimeout: Duration.Duration = Duration.minutes(10)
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
      WorkspacePortLive.pipe(
        Layer.provide(
          Layer.mergeAll(
            BrainConfig.layerFrom(testConfigInput(path.join(dir, "brain"))),
            roots,
            Layer.succeed(WorktreeSetupTimeout, setupTimeout)
          ).pipe(
            Layer.provideMerge(
              Layer.mergeAll(NodeServices.layer, SecureRandom.layerWebCrypto)
            )
          )
        )
      )
    )
  );

  return Context.get(context, WorkspacePort);
});

const prepareWorktree = Effect.fnUntraced(function* (
  dir: string,
  root: string,
  baseRef: string,
  setupTimeout?: Duration.Duration
) {
  const port = yield* workspacePort(dir, root, setupTimeout);

  return yield* port.prepare({
    threadId: CHILD,
    projectId: PROJECT,
    workspace: worktreeOf(baseRef),
  });
});

const pathOf = (workspace: Workspace): string =>
  Option.getOrThrow(workspace.path);

const allowFileSubmodules = Effect.acquireRelease(
  Effect.sync(() => {
    const before = {
      count: process.env.GIT_CONFIG_COUNT,
      key: process.env.GIT_CONFIG_KEY_0,
      value: process.env.GIT_CONFIG_VALUE_0,
    };

    process.env.GIT_CONFIG_COUNT = "1";
    process.env.GIT_CONFIG_KEY_0 = "protocol.file.allow";
    process.env.GIT_CONFIG_VALUE_0 = "always";

    return before;
  }),
  (before) =>
    Effect.sync(() => {
      for (const [name, value] of [
        ["GIT_CONFIG_COUNT", before.count],
        ["GIT_CONFIG_KEY_0", before.key],
        ["GIT_CONFIG_VALUE_0", before.value],
      ] as const) {
        if (value === undefined) {
          Reflect.deleteProperty(process.env, name);
        } else {
          process.env[name] = value;
        }
      }
    })
);

describe("worktree base", () => {
  it.live(
    "cuts a worktree from a detached checkout's exact commit",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-prep-detached-");
        const root = gitRepo(dir, "repo");
        const detachedAt = git(root, "rev-parse", "HEAD");

        commitFile(root, "LATER", "after the detach point\n");
        git(root, "checkout", "--quiet", "--detach", detachedAt);

        const base = yield* worktreeBaseOf(PARENT, Option.some(root)).pipe(
          Effect.provide(NodeServices.layer)
        );
        const workspace = yield* prepareWorktree(dir, root, base);

        expect({
          base,
          head: git(pathOf(workspace), "rev-parse", "HEAD"),
          later: existsSync(path.join(pathOf(workspace), "LATER")),
        }).toStrictEqual({ base: detachedAt, head: detachedAt, later: false });
      }).pipe(Effect.scoped),
    PREP_LIMIT
  );

  it.live(
    "keeps the branch name when the checkout is on a branch",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-prep-branch-");
        const root = gitRepo(dir, "repo");

        const base = yield* worktreeBaseOf(PARENT, Option.some(root)).pipe(
          Effect.provide(NodeServices.layer)
        );

        expect(base).toBe("main");
      }).pipe(Effect.scoped),
    PREP_LIMIT
  );

  it.live(
    "refuses a checkout with no commit yet",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-prep-unborn-");
        const root = path.join(dir, "unborn");

        mkdirSync(root, { recursive: true });
        git(root, "init", "--quiet", "--initial-branch", "main");

        const refused = yield* Effect.flip(
          worktreeBaseOf(PARENT, Option.some(root)).pipe(
            Effect.provide(NodeServices.layer)
          )
        );

        expect(refused).toMatchObject({
          _tag: "SubagentWorktreeUnavailable",
          reason: "no_base_branch",
        });
      }).pipe(Effect.scoped),
    PREP_LIMIT
  );
});

describe("worktree preparation", () => {
  it.live(
    "initialises the project's submodules in a new worktree",
    () =>
      Effect.gen(function* () {
        yield* allowFileSubmodules;

        const dir = yield* tempDir("cairn-prep-submodule-");
        const library = gitRepo(dir, "library");
        const root = gitRepo(dir, "repo");

        commitFile(library, "LIBRARY", "from the submodule\n");
        git(
          root,
          "-c",
          "protocol.file.allow=always",
          "submodule",
          "add",
          "--quiet",
          library,
          "vendor/library"
        );
        git(root, "commit", "--quiet", "-m", "add the library");

        const workspace = yield* prepareWorktree(dir, root, "main");

        expect(
          readFileSync(
            path.join(pathOf(workspace), "vendor", "library", "LIBRARY"),
            "utf-8"
          )
        ).toBe("from the submodule\n");
      }).pipe(Effect.scoped),
    PREP_LIMIT
  );

  it.live(
    "runs the project's setup script in the new worktree",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-prep-setup-");
        const root = gitRepo(dir, "repo");

        writeScript(
          root,
          'printf "%s\\n%s\\n%s\\n" "$(pwd -P)" "$CAIRN_WORKTREE" "$CAIRN_PROJECT_ROOT" > setup-ran.txt'
        );

        const workspace = yield* prepareWorktree(dir, root, "main");
        const target = pathOf(workspace);

        expect(
          readFileSync(path.join(target, "setup-ran.txt"), "utf-8").split("\n")
        ).toStrictEqual([realpathSync(target), target, root, ""]);
      }).pipe(Effect.scoped),
    PREP_LIMIT
  );

  it.live(
    "fails the launch with the tail of a setup script that exits 1",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-prep-setup-fails-");
        const root = gitRepo(dir, "repo");

        writeScript(
          root,
          [
            "echo installing dependencies",
            "echo 'ERR_PNPM_NO_LOCKFILE no lockfile here' >&2",
            "exit 1",
          ].join("\n")
        );

        const failed = yield* Effect.flip(prepareWorktree(dir, root, "main"));

        expect({
          tag: failed._tag,
          reason: failed.reason,
          threadId: failed.threadId,
          detail: Option.map(failed.detail, (detail) => [
            detail.includes("exited with code 1"),
            detail.includes("installing dependencies"),
            detail.includes("ERR_PNPM_NO_LOCKFILE no lockfile here"),
          ]),
        }).toStrictEqual({
          tag: "WorkspaceFailed",
          reason: "setup_failed",
          threadId: CHILD,
          detail: Option.some([true, true, true]),
        });
      }).pipe(Effect.scoped),
    PREP_LIMIT
  );

  it.live(
    "stops a setup script that runs past its time and fails the launch",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-prep-setup-slow-");
        const root = gitRepo(dir, "repo");

        writeScript(root, "echo started the slow part\nsleep 30");

        const failed = yield* Effect.flip(
          prepareWorktree(dir, root, "main", Duration.seconds(1))
        );

        expect({
          reason: failed.reason,
          detail: Option.map(failed.detail, (detail) => [
            detail.includes("ran past"),
            detail.includes("started the slow part"),
          ]),
        }).toStrictEqual({
          reason: "setup_failed",
          detail: Option.some([true, true]),
        });
      }).pipe(Effect.scoped),
    PREP_LIMIT
  );

  it.live(
    "changes nothing in a worktree when the project has no runnable setup script",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-prep-plain-");
        const root = gitRepo(dir, "repo");
        const unexecutable = gitRepo(dir, "unexecutable");

        writeScript(unexecutable, "touch setup-ran.txt", false);

        const plain = yield* prepareWorktree(dir, root, "main");
        const skipped = yield* Effect.exit(
          prepareWorktree(path.join(dir, "second"), unexecutable, "main")
        );

        expect({
          plain: git(pathOf(plain), "status", "--porcelain"),
          skipped: Exit.match(skipped, {
            onFailure: () => "failed",
            onSuccess: (workspace) =>
              existsSync(path.join(pathOf(workspace), "setup-ran.txt"))
                ? "ran"
                : "skipped",
          }),
        }).toStrictEqual({ plain: "", skipped: "skipped" });
      }).pipe(Effect.scoped),
    PREP_LIMIT
  );
});
