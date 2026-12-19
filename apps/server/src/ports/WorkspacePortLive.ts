import { createHash } from "node:crypto";
import path from "node:path";

import type { ThreadId } from "@cairn/domain/Ids";
import { WorkspaceFailed, WorkspacePort } from "@cairn/domain/Ports";
import type { PreparedWorkspace } from "@cairn/domain/Ports";
import { BranchName, WorkspacePath } from "@cairn/domain/Types";
import type { Workspace } from "@cairn/domain/Types";
import { Context, Effect, FileSystem, Layer, Option } from "effect";
import type { ChildProcessSpawner } from "effect/process";

import { BrainConfig } from "../config/BrainConfig.ts";
import { firstLine, git, gitOk } from "./Git.ts";
import { ProjectRoots } from "./ProjectRoots.ts";
import {
  prepareWorktreeCheckout,
  WorktreeSetupTimeout,
} from "./WorktreePrep.ts";

export const BRANCH_PREFIX = "cairn";

export const branchHashOf = (threadId: string): string =>
  createHash("sha256").update(threadId).digest("hex").slice(0, 8);

export const branchNameFor = (threadId: string, prefixTaken: boolean): string =>
  prefixTaken
    ? `${BRANCH_PREFIX}-${branchHashOf(threadId)}`
    : `${BRANCH_PREFIX}/${branchHashOf(threadId)}`;

export interface ScratchRepair {
  readonly removed: ReadonlyArray<string>;
  readonly kept: ReadonlyArray<string>;
}

const failure =
  (threadId: ThreadId, reason: WorkspaceFailed["reason"], retryable: boolean) =>
  () =>
    new WorkspaceFailed({ threadId, reason, retryable });

export class WorkspaceAdmin extends Context.Service<
  WorkspaceAdmin,
  {
    worktreePathOf(threadId: ThreadId): string;
    scratchPathOf(threadId: ThreadId): string;
    repairOrphanedScratch(
      activeThreadIds: ReadonlyArray<ThreadId>
    ): Effect.Effect<ScratchRepair>;
  }
>()("cairn/server/ports/WorkspaceAdmin") {}

const makeWorkspaces = Effect.gen(function* () {
  const config = yield* BrainConfig;
  const roots = yield* ProjectRoots;
  const fs = yield* FileSystem.FileSystem;
  const setupTimeout = yield* WorktreeSetupTimeout;
  const services = yield* Effect.context<
    ChildProcessSpawner.ChildProcessSpawner | FileSystem.FileSystem
  >();

  const worktreePathOf = (threadId: ThreadId) =>
    path.join(config.paths.worktrees, threadId);

  const scratchPathOf = (threadId: ThreadId) =>
    path.join(config.paths.scratch, threadId);

  const run = (cwd: string, args: ReadonlyArray<string>) =>
    git(cwd, args).pipe(Effect.provideContext(services));

  const currentBranch = (cwd: string) =>
    run(cwd, ["rev-parse", "--abbrev-ref", "HEAD"]).pipe(
      Effect.map((result) =>
        gitOk(result)
          ? Option.filter(
              Option.some(firstLine(result.stdout)),
              (branch) => branch.length > 0 && branch !== "HEAD"
            )
          : Option.none<string>()
      )
    );

  const prepareTree = (threadId: ThreadId, root: string, target: string) =>
    prepareWorktreeCheckout({
      threadId,
      root,
      target,
      timeout: setupTimeout,
    }).pipe(
      Effect.provideContext(services),
      Effect.mapError(
        (failed) =>
          new WorkspaceFailed({
            threadId,
            reason: "setup_failed",
            retryable: failed.retryable,
            detail: Option.some(failed.detail),
          })
      )
    );

  const isEmptyDir = (dir: string) =>
    fs.readDirectory(dir).pipe(Effect.map((entries) => entries.length === 0));

  const prepareCheckout = Effect.fn("WorkspacePort.prepareCheckout")(function* (
    request: PreparedWorkspace,
    root: string
  ) {
    const branch = yield* currentBranch(root).pipe(
      Effect.mapError(failure(request.threadId, "io", true))
    );

    return {
      _tag: "ProjectCheckout",
      branch: Option.map(branch, (name) => BranchName.make(name)),
      path: Option.some(WorkspacePath.make(root)),
    } satisfies Workspace;
  });

  const prepareWorktree = Effect.fn("WorkspacePort.prepareWorktree")(function* (
    request: PreparedWorkspace,
    root: string,
    baseRef: string,
    wanted: Option.Option<string>
  ) {
    const { threadId } = request;
    const io = failure(threadId, "io", true);
    const target = worktreePathOf(threadId);
    const inRepo = yield* run(root, [
      "rev-parse",
      "--is-inside-work-tree",
    ]).pipe(Effect.mapError(io));

    if (!gitOk(inRepo)) {
      return yield* failure(threadId, "not_a_repository", false)();
    }

    if (yield* fs.exists(target).pipe(Effect.mapError(io))) {
      const existing = yield* currentBranch(target).pipe(Effect.mapError(io));

      if (Option.isNone(existing)) {
        return yield* failure(threadId, "path_exists", false)();
      }

      yield* prepareTree(threadId, root, target);

      return {
        _tag: "GitWorktree",
        baseRef: BranchName.make(baseRef),
        branch: Option.some(BranchName.make(existing.value)),
        path: Option.some(WorkspacePath.make(target)),
      } satisfies Workspace;
    }

    const base = yield* run(root, [
      "rev-parse",
      "--verify",
      "--quiet",
      `${baseRef}^{commit}`,
    ]).pipe(Effect.mapError(io));

    if (!gitOk(base)) {
      return yield* failure(threadId, "base_ref_missing", false)();
    }

    const prefixTaken = gitOk(
      yield* run(root, [
        "rev-parse",
        "--verify",
        "--quiet",
        `refs/heads/${BRANCH_PREFIX}`,
      ]).pipe(Effect.mapError(io))
    );
    const branch = Option.getOrElse(wanted, () =>
      branchNameFor(threadId, prefixTaken)
    );
    const branchExists = gitOk(
      yield* run(root, [
        "rev-parse",
        "--verify",
        "--quiet",
        `refs/heads/${branch}`,
      ]).pipe(Effect.mapError(io))
    );

    yield* fs
      .makeDirectory(config.paths.worktrees, { recursive: true })
      .pipe(Effect.mapError(io));

    const added = yield* run(
      root,
      branchExists
        ? ["worktree", "add", target, branch]
        : ["worktree", "add", "-b", branch, target, baseRef]
    ).pipe(Effect.mapError(io));

    if (!gitOk(added)) {
      yield* Effect.logWarning("git worktree add failed").pipe(
        Effect.annotateLogs({ threadId, stderr: firstLine(added.stderr) })
      );

      return yield* io();
    }

    yield* prepareTree(threadId, root, target);

    return {
      _tag: "GitWorktree",
      baseRef: BranchName.make(baseRef),
      branch: Option.some(BranchName.make(branch)),
      path: Option.some(WorkspacePath.make(target)),
    } satisfies Workspace;
  });

  const prepareScratch = Effect.fn("WorkspacePort.prepareScratch")(function* (
    request: PreparedWorkspace
  ) {
    const target = scratchPathOf(request.threadId);

    yield* fs
      .makeDirectory(target, { recursive: true })
      .pipe(Effect.mapError(failure(request.threadId, "io", true)));

    return {
      _tag: "ScratchDir",
      path: Option.some(WorkspacePath.make(target)),
    } satisfies Workspace;
  });

  const prepare = Effect.fn("WorkspacePort.prepare")(function* (
    request: PreparedWorkspace
  ) {
    const { workspace } = request;

    if (workspace._tag === "ScratchDir") {
      return yield* prepareScratch(request);
    }

    const root = yield* roots.recorded(request.projectId);

    if (Option.isNone(root)) {
      return yield* failure(request.threadId, "not_a_repository", false)();
    }

    return workspace._tag === "ProjectCheckout"
      ? yield* prepareCheckout(request, root.value)
      : yield* prepareWorktree(
          request,
          root.value,
          workspace.baseRef,
          workspace.branch
        );
  });

  const releaseWorktree = Effect.fn("WorkspacePort.releaseWorktree")(function* (
    threadId: ThreadId,
    target: string
  ) {
    const status = yield* run(target, ["status", "--porcelain"]);

    if (!gitOk(status) || status.stdout.trim().length > 0) {
      yield* Effect.logInfo("kept a worktree with uncommitted work").pipe(
        Effect.annotateLogs({ threadId, path: target })
      );

      return;
    }

    const branch = yield* currentBranch(target);
    const head = yield* run(target, ["rev-parse", "HEAD"]);
    const containing = yield* run(target, [
      "branch",
      "--contains",
      firstLine(head.stdout),
      "--format=%(refname:short)",
    ]);
    const elsewhere = containing.stdout
      .split("\n")
      .map((line) => line.trim())
      .filter(
        (line) =>
          line.length > 0 &&
          !Option.exists(branch, (current) => current === line)
      );

    if (elsewhere.length === 0) {
      yield* Effect.logInfo("kept a worktree with unmerged commits").pipe(
        Effect.annotateLogs({ threadId, path: target })
      );

      return;
    }

    const submoduleCommits = yield* run(target, [
      "submodule",
      "foreach",
      "--quiet",
      "--recursive",
      "git rev-list --max-count=1 HEAD --branches --not --remotes",
    ]);

    if (!gitOk(submoduleCommits) || submoduleCommits.stdout.trim().length > 0) {
      yield* Effect.logInfo(
        "kept a worktree with submodule commits on no remote"
      ).pipe(Effect.annotateLogs({ threadId, path: target }));

      return;
    }

    const common = yield* run(target, [
      "rev-parse",
      "--path-format=absolute",
      "--git-common-dir",
    ]);
    const repo = path.dirname(firstLine(common.stdout));
    const removed = yield* run(repo, ["worktree", "remove", "--force", target]);

    if (!gitOk(removed)) {
      yield* Effect.logWarning("could not remove a merged worktree").pipe(
        Effect.annotateLogs({
          threadId,
          path: target,
          stderr: firstLine(removed.stderr),
        })
      );

      return;
    }

    if (Option.isSome(branch)) {
      yield* run(repo, ["branch", "-d", branch.value]);
    }

    yield* Effect.logInfo("released a merged worktree").pipe(
      Effect.annotateLogs({ threadId, path: target })
    );
  });

  const release = (threadId: ThreadId): Effect.Effect<void> =>
    Effect.gen(function* () {
      const worktree = worktreePathOf(threadId);
      const scratch = scratchPathOf(threadId);

      if (yield* fs.exists(worktree)) {
        yield* releaseWorktree(threadId, worktree);
      }

      if ((yield* fs.exists(scratch)) && (yield* isEmptyDir(scratch))) {
        yield* fs.remove(scratch, { recursive: true });
      }
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("could not release a workspace", cause).pipe(
          Effect.annotateLogs({ threadId })
        )
      )
    );

  const discard = (threadId: ThreadId): Effect.Effect<void> =>
    Effect.gen(function* () {
      const worktree = worktreePathOf(threadId);
      const scratch = scratchPathOf(threadId);

      if (yield* fs.exists(worktree)) {
        yield* releaseWorktree(threadId, worktree);
      }

      if (yield* fs.exists(scratch)) {
        yield* fs.remove(scratch, { recursive: true });
        yield* Effect.logInfo("removed a deleted thread's scratch folder").pipe(
          Effect.annotateLogs({ threadId, path: scratch })
        );
      }
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("could not discard a workspace", cause).pipe(
          Effect.annotateLogs({ threadId })
        )
      )
    );

  const repairOrphanedScratch = (
    activeThreadIds: ReadonlyArray<ThreadId>
  ): Effect.Effect<ScratchRepair> =>
    Effect.gen(function* () {
      const active = new Set<string>(activeThreadIds);

      if (!(yield* fs.exists(config.paths.scratch))) {
        return { removed: [], kept: [] };
      }

      const entries = yield* fs.readDirectory(config.paths.scratch);
      const removed: Array<string> = [];
      const kept: Array<string> = [];

      for (const entry of entries.filter((name) => !active.has(name))) {
        const dir = path.join(config.paths.scratch, entry);

        if (yield* isEmptyDir(dir)) {
          yield* fs.remove(dir, { recursive: true });
          removed.push(entry);
        } else {
          kept.push(entry);
        }
      }

      return { removed, kept };
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("could not repair scratch directories", cause).pipe(
          Effect.as({ removed: [], kept: [] })
        )
      )
    );

  return {
    port: WorkspacePort.of({ prepare, release, discard }),
    admin: WorkspaceAdmin.of({
      worktreePathOf,
      scratchPathOf,
      repairOrphanedScratch,
    }),
  };
});

export const WorkspacePortLive = Layer.effectContext(
  Effect.map(makeWorkspaces, ({ port, admin }) =>
    Context.make(WorkspacePort, port).pipe(Context.add(WorkspaceAdmin, admin))
  )
);
