import { createHash } from "node:crypto";
import path from "node:path";

import type { Branch, BranchesResult } from "@cairn/protocol/Projects";
import {
  Context,
  Duration,
  Effect,
  FileSystem,
  Layer,
  Option,
  Random,
  Schema,
} from "effect";

import { Git, GIT_DEFAULTS } from "../git/Git.ts";
import type { GitError } from "../git/Git.ts";

export const WORKTREE_BRANCH_PREFIX = "cairn";

const WORKTREE_ADD_TIMEOUT = Duration.minutes(10);

const FETCH_TIMEOUT = Duration.minutes(2);

const TEMPORARY_BRANCH = new RegExp(
  `^${WORKTREE_BRANCH_PREFIX}[-/][0-9a-f]{8}$`,
  "u"
);

export const sanitizeBranchFragment = (raw: string) => {
  const normalized = raw
    .trim()
    .toLowerCase()
    .replaceAll(/['"`]/gu, "")
    .replaceAll(/^[./\s_-]+|[./\s_-]+$/gu, "");

  const fragment = normalized
    .replaceAll(/[^a-z0-9/_-]+/gu, "-")
    .replaceAll(/\/+/gu, "/")
    .replaceAll(/-+/gu, "-")
    .replaceAll(/^[./_-]+|[./_-]+$/gu, "")
    .slice(0, 64)
    .replace(/[./_-]+$/u, "");

  return fragment.length > 0 ? fragment : "update";
};

export const buildTemporaryWorktreeBranchName = (hex: string) =>
  `${WORKTREE_BRANCH_PREFIX}/${hex
    .toLowerCase()
    .replaceAll(/[^0-9a-f]/gu, "")
    .slice(0, 8)}`;

export const flattenTemporaryWorktreeBranchName = (refName: string) => {
  const normalized = refName.trim().toLowerCase();
  const tokenStart = normalized.search(/[-/]/u) + 1;

  return `${WORKTREE_BRANCH_PREFIX}-${normalized.slice(tokenStart, tokenStart + 8)}`;
};

export const isTemporaryWorktreeBranch = (refName: string) =>
  TEMPORARY_BRANCH.test(refName.trim().toLowerCase());

export const worktreeRepoKey = (repoRoot: string) => {
  const resolved = path.resolve(repoRoot);
  const hash = createHash("sha256").update(resolved).digest("hex").slice(0, 8);

  return `${path.basename(resolved)}-${hash}`;
};

export const worktreePathFor = (
  worktreesDir: string,
  repoName: string,
  branch: string
) => path.join(worktreesDir, repoName, branch.replaceAll("/", "-"));

export class WorktreeError extends Schema.TaggedError<WorktreeError>()(
  "WorktreeError",
  {
    message: Schema.String,
    operation: Schema.String,
    reason: Schema.Literals([
      "base_not_found",
      "invalid_branch",
      "not_a_worktree",
      "no_free_branch",
      "git_failed",
    ]),
    cause: Schema.optional(Schema.Defect()),
  }
) {}

export interface WorktreeEntry {
  readonly path: string;
  readonly branch: Option.Option<string>;
}

export interface CreateWorktree {
  readonly repoRoot: string;
  readonly worktreesDir: string;
  readonly baseRef: string;
  readonly startFromOrigin: boolean;
  readonly branch: string;
}

export interface CreatedWorktree {
  readonly worktreePath: string;
  readonly branch: string;
  readonly created: boolean;
  readonly branchCreated: boolean;
}

const gitFailed = (operation: string) => (cause: GitError) =>
  new WorktreeError({
    message: cause.message,
    operation,
    reason: "git_failed",
    cause,
  });

const parseWorktreeList = (porcelain: string): ReadonlyArray<WorktreeEntry> =>
  porcelain
    .split("\0\0")
    .map((block) => block.split("\0"))
    .flatMap((lines) => {
      const worktree = lines.find((line) => line.startsWith("worktree "));

      if (worktree === undefined) {
        return [];
      }

      const branch = lines.find((line) => line.startsWith("branch "));

      return [
        {
          path: worktree.slice("worktree ".length),
          branch: Option.map(Option.fromNullishOr(branch), (line) =>
            line.slice("branch ".length).replace(/^refs\/heads\//u, "")
          ),
        },
      ];
    });

const aheadOf = (track: string) =>
  Option.map(
    Option.fromNullishOr(/ahead (?<count>\d+)/u.exec(track)?.groups?.count),
    Number
  );

export class Worktrees extends Context.Service<
  Worktrees,
  {
    isRepository(cwd: string): Effect.Effect<boolean>;
    currentBranch(cwd: string): Effect.Effect<Option.Option<string>>;
    branchExists(
      cwd: string,
      name: string
    ): Effect.Effect<boolean, WorktreeError>;
    availableBranchName(
      cwd: string,
      desired: string
    ): Effect.Effect<string, WorktreeError>;
    temporaryBranchName(cwd: string): Effect.Effect<string, WorktreeError>;
    create(
      input: CreateWorktree
    ): Effect.Effect<CreatedWorktree, WorktreeError>;
    remove(
      repoRoot: string,
      worktreePath: string,
      deleteBranch: Option.Option<string>
    ): Effect.Effect<void, WorktreeError>;
    renameBranch(
      cwd: string,
      from: string,
      desired: string
    ): Effect.Effect<string, WorktreeError>;
    list(
      repoRoot: string
    ): Effect.Effect<ReadonlyArray<WorktreeEntry>, WorktreeError>;
    isWorktreeOf(
      repoRoot: string,
      worktreePath: string
    ): Effect.Effect<boolean>;
    branches(cwd: string): Effect.Effect<BranchesResult, WorktreeError>;
  }
>()("cairn/server/projects/Worktrees") {
  static readonly layerNoDeps = Layer.effect(
    Worktrees,
    Effect.gen(function* () {
      const git = yield* Git;
      const fs = yield* FileSystem.FileSystem;

      const isRepository = (cwd: string) =>
        git
          .run("Worktrees.isRepository", cwd, [
            "rev-parse",
            "--is-inside-work-tree",
          ])
          .pipe(
            Effect.map(
              (result) =>
                result.exitCode === 0 && result.stdout.trim() === "true"
            ),
            Effect.orElseSucceed(() => false)
          );

      const currentBranch = (cwd: string) =>
        git
          .stdout("Worktrees.currentBranch", cwd, ["branch", "--show-current"])
          .pipe(
            Effect.map((out) =>
              Option.filter(Option.some(out.trim()), (name) => name !== "")
            ),
            Effect.orElseSucceed(() => Option.none<string>())
          );

      const branchExists = (cwd: string, name: string) =>
        git
          .run("Worktrees.branchExists", cwd, [
            "show-ref",
            "--verify",
            "--quiet",
            `refs/heads/${name}`,
          ])
          .pipe(
            Effect.map((result) => result.exitCode === 0),
            Effect.mapError(gitFailed("Worktrees.branchExists"))
          );

      const availableBranchName = Effect.fn("Worktrees.availableBranchName")(
        function* (cwd: string, desired: string) {
          for (let suffix = 0; suffix <= 100; suffix += 1) {
            const candidate =
              suffix === 0 ? desired : `${desired}-${String(suffix)}`;

            if (!(yield* branchExists(cwd, candidate))) {
              return candidate;
            }
          }

          return yield* new WorktreeError({
            message: `Worktrees could not find a free branch name for ${desired}: it and ${desired}-1 to ${desired}-100 are all taken.`,
            operation: "Worktrees.availableBranchName",
            reason: "no_free_branch",
          });
        }
      );

      const randomHex = Effect.gen(function* () {
        const high = yield* Random.nextIntBetween(0, 0xff_ff);
        const low = yield* Random.nextIntBetween(0, 0xff_ff);

        return (
          high.toString(16).padStart(4, "0") + low.toString(16).padStart(4, "0")
        );
      });

      const temporaryBranchName = Effect.fn("Worktrees.temporaryBranchName")(
        function* (cwd: string) {
          const flat = yield* branchExists(cwd, WORKTREE_BRANCH_PREFIX);

          for (let attempt = 0; attempt < 16; attempt += 1) {
            const name = buildTemporaryWorktreeBranchName(yield* randomHex);

            const candidate = flat
              ? flattenTemporaryWorktreeBranchName(name)
              : name;

            if (!(yield* branchExists(cwd, candidate))) {
              return candidate;
            }
          }

          return yield* new WorktreeError({
            message:
              "Worktrees drew 16 temporary branch names that were all taken. Retry the launch.",
            operation: "Worktrees.temporaryBranchName",
            reason: "no_free_branch",
          });
        }
      );

      const list = Effect.fn("Worktrees.list")(function* (repoRoot: string) {
        const out = yield* git
          .stdout("Worktrees.list", repoRoot, [
            "worktree",
            "list",
            "--porcelain",
            "-z",
          ])
          .pipe(Effect.mapError(gitFailed("Worktrees.list")));

        return parseWorktreeList(out);
      });

      const commonDir = (cwd: string) =>
        git
          .stdout("Worktrees.commonDir", cwd, [
            "rev-parse",
            "--path-format=absolute",
            "--git-common-dir",
          ])
          .pipe(
            Effect.map((out) => Option.some(path.resolve(out.trim()))),
            Effect.orElseSucceed(() => Option.none<string>())
          );

      const isWorktreeOf = Effect.fn("Worktrees.isWorktreeOf")(function* (
        repoRoot: string,
        worktreePath: string
      ) {
        const [own, other] = yield* Effect.all([
          commonDir(repoRoot),
          commonDir(worktreePath),
        ]);

        return (
          Option.isSome(own) &&
          Option.isSome(other) &&
          own.value === other.value
        );
      });

      const checkBranchName = Effect.fn("Worktrees.checkBranchName")(function* (
        cwd: string,
        name: string
      ) {
        const result = yield* git
          .run("Worktrees.checkBranchName", cwd, [
            "check-ref-format",
            "--branch",
            name,
          ])
          .pipe(Effect.mapError(gitFailed("Worktrees.checkBranchName")));

        if (result.exitCode !== 0 || name.startsWith("-")) {
          return yield* new WorktreeError({
            message: `${name} is not a branch name git accepts. Pick another name.`,
            operation: "Worktrees.checkBranchName",
            reason: "invalid_branch",
          });
        }

        return name;
      });

      const create = Effect.fn("Worktrees.create")(function* (
        input: CreateWorktree
      ) {
        const { repoRoot } = input;

        const plannedPath = worktreePathFor(
          input.worktreesDir,
          worktreeRepoKey(repoRoot),
          input.branch
        );

        yield* checkBranchName(repoRoot, input.branch);

        const worktrees = yield* list(repoRoot);
        const ownDir = `${path.resolve(input.worktreesDir)}${path.sep}`;

        const existing =
          worktrees.find((entry) => path.resolve(entry.path) === plannedPath) ??
          worktrees.find(
            (entry) =>
              path.resolve(entry.path).startsWith(ownDir) &&
              Option.contains(entry.branch, input.branch)
          );

        const worktreePath =
          existing === undefined ? plannedPath : path.resolve(existing.path);

        if (existing !== undefined) {
          if (!Option.contains(existing.branch, input.branch)) {
            return yield* new WorktreeError({
              message: `${worktreePath} is already a worktree of another branch. Remove it or pick another branch.`,
              operation: "Worktrees.create",
              reason: "not_a_worktree",
            });
          }

          return {
            worktreePath,
            branch: input.branch,
            created: false,
            branchCreated: false,
          };
        }

        if (input.startFromOrigin) {
          yield* git
            .stdoutWith(
              "Worktrees.create",
              repoRoot,
              ["fetch", "--quiet", "origin", "--", input.baseRef],
              { ...GIT_DEFAULTS, timeout: FETCH_TIMEOUT }
            )
            .pipe(Effect.mapError(gitFailed("Worktrees.create")));
        }

        const startRef = input.startFromOrigin
          ? `origin/${input.baseRef}`
          : input.baseRef;

        const base = yield* git
          .run("Worktrees.create", repoRoot, [
            "rev-parse",
            "--verify",
            "--quiet",
            "--end-of-options",
            `${startRef}^{commit}`,
          ])
          .pipe(Effect.mapError(gitFailed("Worktrees.create")));

        if (base.exitCode !== 0) {
          return yield* new WorktreeError({
            message: `The base ${startRef} is not a commit in ${repoRoot}. Pick a branch that exists${input.startFromOrigin ? " on origin" : ""}.`,
            operation: "Worktrees.create",
            reason: "base_not_found",
          });
        }

        const branchCreated = !(yield* branchExists(repoRoot, input.branch));

        const workers = yield* git
          .run("Worktrees.create", repoRoot, [
            "config",
            "--get",
            "checkout.workers",
          ])
          .pipe(
            Effect.map((result) =>
              result.exitCode === 0 && result.stdout.trim() !== ""
                ? result.stdout.trim()
                : "0"
            ),
            Effect.mapError(gitFailed("Worktrees.create"))
          );

        yield* fs
          .makeDirectory(path.dirname(worktreePath), { recursive: true })
          .pipe(
            Effect.mapError(
              (cause) =>
                new WorktreeError({
                  message: `Worktrees could not create ${path.dirname(worktreePath)}: ${cause.message}. Check the data folder's permissions and free space.`,
                  operation: "Worktrees.create",
                  reason: "git_failed",
                  cause,
                })
            )
          );

        const args = branchCreated
          ? [
              "worktree",
              "add",
              "-b",
              input.branch,
              "--",
              worktreePath,
              startRef,
            ]
          : ["worktree", "add", "--", worktreePath, input.branch];

        yield* git
          .stdoutWith(
            "Worktrees.create",
            repoRoot,
            ["-c", `checkout.workers=${workers}`, ...args],
            { ...GIT_DEFAULTS, timeout: WORKTREE_ADD_TIMEOUT }
          )
          .pipe(Effect.mapError(gitFailed("Worktrees.create")));

        return {
          worktreePath,
          branch: input.branch,
          created: true,
          branchCreated,
        };
      });

      const remove = Effect.fn("Worktrees.remove")(function* (
        repoRoot: string,
        worktreePath: string,
        deleteBranch: Option.Option<string>
      ) {
        const known = (yield* list(repoRoot)).some(
          (entry) => path.resolve(entry.path) === path.resolve(worktreePath)
        );

        if (known) {
          yield* git
            .stdout("Worktrees.remove", repoRoot, [
              "worktree",
              "remove",
              "--force",
              "--force",
              "--",
              worktreePath,
            ])
            .pipe(Effect.mapError(gitFailed("Worktrees.remove")));
        }

        if (known) {
          yield* fs
            .remove(worktreePath, { recursive: true, force: true })
            .pipe(Effect.ignore);
        }

        yield* git
          .run("Worktrees.remove", repoRoot, ["worktree", "prune"])
          .pipe(Effect.ignore);

        if (Option.isSome(deleteBranch)) {
          yield* git
            .run("Worktrees.remove", repoRoot, [
              "branch",
              "-D",
              "--",
              deleteBranch.value,
            ])
            .pipe(Effect.mapError(gitFailed("Worktrees.remove")));
        }
      });

      const renameBranch = Effect.fn("Worktrees.renameBranch")(function* (
        cwd: string,
        from: string,
        desired: string
      ) {
        yield* checkBranchName(cwd, desired);

        const target = yield* availableBranchName(cwd, desired);

        yield* git
          .stdout("Worktrees.renameBranch", cwd, [
            "branch",
            "-m",
            "--",
            from,
            target,
          ])
          .pipe(Effect.mapError(gitFailed("Worktrees.renameBranch")));

        return target;
      });

      const defaultBranch = Effect.fnUntraced(function* (cwd: string) {
        const head = yield* git
          .run("Worktrees.branches", cwd, [
            "symbolic-ref",
            "--quiet",
            "--short",
            "refs/remotes/origin/HEAD",
          ])
          .pipe(Effect.mapError(gitFailed("Worktrees.branches")));

        if (head.exitCode === 0 && head.stdout.trim() !== "") {
          return Option.some(head.stdout.trim().replace(/^origin\//u, ""));
        }

        for (const candidate of ["main", "master"]) {
          if (yield* branchExists(cwd, candidate)) {
            return Option.some(candidate);
          }
        }

        return Option.none<string>();
      });

      const branches = Effect.fn("Worktrees.branches")(function* (cwd: string) {
        if (!(yield* isRepository(cwd))) {
          return { current: Option.none<string>(), branches: [] };
        }

        const out = yield* git
          .stdout("Worktrees.branches", cwd, [
            "for-each-ref",
            "--format=%(refname)%00%(refname:short)%00%(upstream:track)",
            "refs/heads",
            "refs/remotes",
          ])
          .pipe(Effect.mapError(gitFailed("Worktrees.branches")));

        const fallback = yield* defaultBranch(cwd);

        const found: Array<Branch> = out
          .split("\n")
          .filter((line) => line !== "")
          .flatMap((line) => {
            const [ref = "", name = "", track = ""] = line.split("\0");
            const isRemote = ref.startsWith("refs/remotes/");

            if (name === "" || (isRemote && ref.endsWith("/HEAD"))) {
              return [];
            }

            const local = isRemote ? name.replace(/^[^/]+\//u, "") : name;

            return [
              {
                name,
                isRemote,
                isDefault: Option.contains(fallback, local),
                ahead: aheadOf(track),
              },
            ];
          });

        return {
          current: yield* currentBranch(cwd),
          branches: [
            ...found.filter((branch) => !branch.isRemote),
            ...found.filter((branch) => branch.isRemote),
          ],
        };
      });

      return Worktrees.of({
        isRepository,
        currentBranch,
        branchExists,
        availableBranchName,
        temporaryBranchName,
        create,
        remove,
        renameBranch,
        list,
        isWorktreeOf,
        branches,
      });
    })
  );
}
