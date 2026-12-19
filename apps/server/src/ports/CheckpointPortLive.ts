import path from "node:path";

import {
  ChangedFile,
  checkpointRefOf,
  CommitId,
  MAX_CHECKPOINT_FILES,
} from "@cairn/domain/aggregates/Checkpoint";
import type { CheckpointRef } from "@cairn/domain/aggregates/Checkpoint";
import type { ThreadId } from "@cairn/domain/Ids";
import { CheckpointPort } from "@cairn/domain/Ports";
import type { CheckpointOutcome, CheckpointRequest } from "@cairn/domain/Ports";
import { DisplayText } from "@cairn/domain/Types";
import { sanitizedEnvironment } from "@cairn/harness/tools/CodingTools";
import {
  Clock,
  Context,
  Duration,
  Effect,
  FileSystem,
  Layer,
  Option,
  Random,
  Schema,
} from "effect";
import type { ChildProcessSpawner } from "effect/process";

import { ThreadFolders } from "../workspace/ThreadFolders.ts";
import { failureLine, firstLine, GIT_ENV, runGit as runGitIn } from "./Git.ts";
import type { GitEnvironment } from "./Git.ts";
import { PeerPlacements } from "./PeerDelegationPortLive.ts";

export const CHECKPOINT_TIMEOUT = Duration.minutes(2);

export const SCRATCH_INDEX_PREFIX = "cairn-checkpoint-index-";

export const STALE_SCRATCH_AGE = Duration.hours(1);

export class CheckpointTimeout extends Context.Reference<Duration.Duration>(
  "cairn/server/ports/CheckpointTimeout",
  { defaultValue: () => CHECKPOINT_TIMEOUT }
) {}

const REPOSITORY_LOCAL_ENV: ReadonlySet<string> = new Set([
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_CONFIG",
  "GIT_CONFIG_PARAMETERS",
  "GIT_CONFIG_COUNT",
  "GIT_OBJECT_DIRECTORY",
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_IMPLICIT_WORK_TREE",
  "GIT_GRAFT_FILE",
  "GIT_INDEX_FILE",
  "GIT_NO_REPLACE_OBJECTS",
  "GIT_REPLACE_REF_BASE",
  "GIT_PREFIX",
  "GIT_SHALLOW_FILE",
  "GIT_COMMON_DIR",
]);

const userGitEnvironment = (
  source: Readonly<Record<string, string | undefined>>
): Readonly<Record<string, string>> =>
  Object.fromEntries(
    Object.entries(sanitizedEnvironment(source)).filter(
      ([name]) => !REPOSITORY_LOCAL_ENV.has(name)
    )
  );

export class CheckpointEnvironment extends Context.Reference<
  Readonly<Record<string, string>>
>("cairn/server/ports/CheckpointEnvironment", {
  defaultValue: () => userGitEnvironment(process.env),
}) {}

export class CheckpointGitFailed extends Schema.TaggedError<CheckpointGitFailed>()(
  "CheckpointGitFailed",
  {
    operation: Schema.String,
    cwd: Schema.String,
    detail: Schema.String,
  }
) {}

const CHECKPOINT_IDENTITY = {
  GIT_AUTHOR_NAME: "Cairn",
  GIT_AUTHOR_EMAIL: "cairn@localhost",
  GIT_COMMITTER_NAME: "Cairn",
  GIT_COMMITTER_EMAIL: "cairn@localhost",
};

const INDEX_CONFIG: ReadonlyArray<string> = [
  "-c",
  "core.fsmonitor=false",
  "-c",
  "core.splitIndex=false",
  "-c",
  "core.untrackedCache=false",
];

const SPECIAL_INDEX_FLAG = /^[a-zS]/u;

const decodeCommit = Schema.decodeOption(CommitId);

const decodeChangedFile = Schema.decodeOption(ChangedFile);

export const checkpointGitEnvironment = Effect.fnUntraced(function* (
  env: Readonly<Record<string, string>>
) {
  const user = yield* CheckpointEnvironment;

  return {
    env: { ...user, ...GIT_ENV, LC_ALL: "C", ...env },
    extendEnv: false,
  } satisfies GitEnvironment;
});

const operationOf = (args: ReadonlyArray<string>): string =>
  args.find((arg) => !arg.startsWith("-")) ?? "git";

const runGit = Effect.fnUntraced(
  function* (
    cwd: string,
    args: ReadonlyArray<string>,
    env: Readonly<Record<string, string>>
  ) {
    return yield* runGitIn(
      cwd,
      [...INDEX_CONFIG, ...args],
      yield* checkpointGitEnvironment(env)
    );
  },
  (effect, cwd, args) =>
    effect.pipe(
      Effect.catchTag("PlatformError", (cause) =>
        Effect.fail(
          new CheckpointGitFailed({
            operation: operationOf(args),
            cwd,
            detail: cause.message,
          })
        )
      )
    )
);

const gitOutput = Effect.fnUntraced(function* (
  cwd: string,
  operation: string,
  args: ReadonlyArray<string>,
  env: Readonly<Record<string, string>> = {}
) {
  const result = yield* runGit(cwd, [operation, ...args], env);

  if (result.exitCode !== 0) {
    return yield* new CheckpointGitFailed({
      operation,
      cwd,
      detail: failureLine(result),
    });
  }

  return result.stdout;
});

const commitFrom = Effect.fnUntraced(function* (
  cwd: string,
  operation: string,
  stdout: string
) {
  const commit = decodeCommit(firstLine(stdout));

  if (Option.isNone(commit)) {
    return yield* new CheckpointGitFailed({
      operation,
      cwd,
      detail: `git printed no object id: ${firstLine(stdout)}`,
    });
  }

  return commit.value;
});

export const splitNul = (output: string): ReadonlyArray<string> =>
  output.split("\0").filter((record) => record !== "");

const BINARY_COUNT = "-";

export const parseNumstat = (
  output: string
): {
  readonly files: ReadonlyArray<ChangedFile>;
  readonly omittedFiles: number;
} => {
  const parsed = splitNul(output).map((record) => {
    const [added = "", removed = "", ...rest] = record.split("\t");

    return decodeChangedFile({
      path: rest.join("\t"),
      added: added === BINARY_COUNT ? null : Number(added),
      removed: removed === BINARY_COUNT ? null : Number(removed),
    });
  });
  const files = parsed.flatMap(Option.toArray);

  return {
    files: files.slice(0, MAX_CHECKPOINT_FILES),
    omittedFiles: parsed.length - Math.min(files.length, MAX_CHECKPOINT_FILES),
  };
};

const messageOf = (request: CheckpointRequest, ref: CheckpointRef): string =>
  [
    `cairn checkpoint ${ref}`,
    "",
    `Cairn-Thread: ${request.threadId}`,
    `Cairn-Turn: ${String(request.turn)}`,
    ...Option.match(request.runId, {
      onNone: () => [],
      onSome: (runId) => [`Cairn-Run: ${runId}`],
    }),
  ].join("\n");

const isRepository = Effect.fnUntraced(function* (cwd: string) {
  const result = yield* runGit(cwd, ["rev-parse", "--is-inside-work-tree"], {});

  return result.exitCode === 0 && firstLine(result.stdout) === "true";
});

const commitExists = Effect.fnUntraced(function* (
  cwd: string,
  commit: CommitId
) {
  const result = yield* runGit(
    cwd,
    ["cat-file", "-e", `${commit}^{commit}`],
    {}
  );

  return result.exitCode === 0;
});

const stillPresent = Effect.fnUntraced(function* (
  cwd: string,
  previous: Option.Option<CommitId>
) {
  if (Option.isNone(previous)) {
    return previous;
  }

  return (yield* commitExists(cwd, previous.value))
    ? previous
    : Option.none<CommitId>();
});

const headOf = Effect.fnUntraced(function* (cwd: string) {
  const result = yield* runGit(
    cwd,
    ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"],
    {}
  );

  return result.exitCode === 0
    ? decodeCommit(firstLine(result.stdout))
    : Option.none<CommitId>();
});

const copyIndexKeepingTime = Effect.fnUntraced(function* (
  realIndex: string,
  scratch: string
) {
  const fs = yield* FileSystem.FileSystem;
  const { mtime } = yield* fs.stat(realIndex);

  if (Option.isNone(mtime)) {
    return false;
  }

  yield* fs.copyFile(realIndex, scratch);
  yield* fs.utimes(scratch, mtime.value, mtime.value);

  return true;
});

const seedScratchIndex = Effect.fnUntraced(function* (
  cwd: string,
  realIndex: string,
  scratch: string,
  head: Option.Option<CommitId>
) {
  const fs = yield* FileSystem.FileSystem;
  const env = { GIT_INDEX_FILE: scratch };
  const copied = yield* copyIndexKeepingTime(realIndex, scratch).pipe(
    Effect.catchTag("PlatformError", () => Effect.succeed(false))
  );

  if (copied) {
    const flags = yield* gitOutput(cwd, "ls-files", ["-v", "-z"], env);

    if (!splitNul(flags).some((record) => SPECIAL_INDEX_FLAG.test(record))) {
      return;
    }
  }

  yield* fs.remove(scratch, { force: true }).pipe(
    Effect.mapError(
      (cause) =>
        new CheckpointGitFailed({
          operation: "seed",
          cwd,
          detail: cause.message,
        })
    )
  );

  if (Option.isSome(head)) {
    yield* gitOutput(cwd, "read-tree", [head.value], env);
  }
});

const isIgnoredFolder = Effect.fnUntraced(function* (
  cwd: string,
  env: Readonly<Record<string, string>>
) {
  const result = yield* runGit(cwd, ["check-ignore", "-q", "--", "."], env);

  return result.exitCode === 0;
});

const isUnbornRepository = Effect.fnUntraced(function* (folder: string) {
  const fs = yield* FileSystem.FileSystem;
  const hasGitFolder = yield* fs
    .exists(path.join(folder, ".git"))
    .pipe(Effect.catchTag("PlatformError", () => Effect.succeed(false)));

  return hasGitFolder && Option.isNone(yield* headOf(folder));
});

const unbornRepositoryExclusions = Effect.fnUntraced(function* (
  cwd: string,
  env: Readonly<Record<string, string>>
) {
  const untracked = yield* gitOutput(
    cwd,
    "ls-files",
    ["--others", "--exclude-standard", "-z", "--", "."],
    env
  );
  const unborn = yield* Effect.filter(
    splitNul(untracked).filter((entry) => entry.endsWith("/")),
    (entry) => isUnbornRepository(path.join(cwd, entry))
  );

  return unborn.map((entry) => `:(exclude,literal)${entry}`);
});

const stageWorkingFolder = Effect.fnUntraced(function* (
  cwd: string,
  env: Readonly<Record<string, string>>
) {
  const added = yield* runGit(cwd, ["add", "-A", "--", "."], env);

  if (added.exitCode === 0) {
    return "staged" as const;
  }

  if (yield* isIgnoredFolder(cwd, env)) {
    return "ignored" as const;
  }

  const exclusions = yield* unbornRepositoryExclusions(cwd, env);

  if (exclusions.length === 0) {
    return yield* new CheckpointGitFailed({
      operation: "add",
      cwd,
      detail: failureLine(added),
    });
  }

  yield* gitOutput(cwd, "add", ["-A", "--", ".", ...exclusions], env);

  return "staged" as const;
});

const SCRATCH_CREATED_AT = new RegExp(`^${SCRATCH_INDEX_PREFIX}(\\d+)-`, "u");

export const scratchIndexName = (createdAtMillis: number, suffix: string) =>
  `${SCRATCH_INDEX_PREFIX}${String(createdAtMillis)}-${suffix}`;

const scratchCreatedAt = (name: string): Option.Option<number> =>
  Option.fromNullishOr(SCRATCH_CREATED_AT.exec(name)?.[1]).pipe(
    Option.map(Number),
    Option.filter(Number.isSafeInteger)
  );

const sweepStaleScratch = Effect.fnUntraced(
  function* (gitDir: string) {
    const fs = yield* FileSystem.FileSystem;
    const now = yield* Clock.currentTimeMillis;
    const names = yield* fs.readDirectory(gitDir);
    const stale = names.filter((name) =>
      Option.exists(
        scratchCreatedAt(name),
        (createdAt) => now - createdAt > Duration.toMillis(STALE_SCRATCH_AGE)
      )
    );

    yield* Effect.forEach(
      stale,
      (name) =>
        fs
          .remove(path.join(gitDir, name), { force: true })
          .pipe(
            Effect.catchTag("PlatformError", (cause) =>
              Effect.logDebug("a stale scratch index was not swept", cause)
            )
          ),
      { discard: true }
    );
  },
  Effect.catchTag("PlatformError", (cause) =>
    Effect.logDebug("the git folder was not swept for scratch indexes", cause)
  )
);

interface StagedFolder {
  readonly head: Option.Option<CommitId>;
  readonly tree: CommitId;
}

const stageFolderTree = Effect.fnUntraced(function* (cwd: string) {
  const fs = yield* FileSystem.FileSystem;
  const [gitDir = "", realIndex = ""] = (yield* gitOutput(cwd, "rev-parse", [
    "--path-format=absolute",
    "--git-dir",
    "--git-path",
    "index",
  ])).split("\n");

  if (!path.isAbsolute(gitDir) || !path.isAbsolute(realIndex)) {
    return yield* new CheckpointGitFailed({
      operation: "rev-parse",
      cwd,
      detail: "git named no absolute git folder for the checkout",
    });
  }

  yield* sweepStaleScratch(gitDir);

  const suffix = (yield* Random.nextIntBetween(
    0,
    Number.MAX_SAFE_INTEGER
  )).toString(36);
  const scratch = path.join(
    gitDir,
    scratchIndexName(yield* Clock.currentTimeMillis, suffix)
  );
  const env = { ...CHECKPOINT_IDENTITY, GIT_INDEX_FILE: scratch };
  const removeScratch = Effect.forEach(
    [scratch, `${scratch}.lock`],
    (file) => fs.remove(file, { force: true }).pipe(Effect.ignore),
    { discard: true }
  );

  return yield* Effect.gen(function* () {
    const head = yield* headOf(cwd);

    yield* seedScratchIndex(cwd, realIndex, scratch, head);

    if ((yield* stageWorkingFolder(cwd, env)) === "ignored") {
      return Option.none<StagedFolder>();
    }

    const tree = yield* commitFrom(
      cwd,
      "write-tree",
      yield* gitOutput(cwd, "write-tree", [], env)
    );

    return Option.some<StagedFolder>({ head, tree });
  }).pipe(Effect.ensuring(removeScratch));
});

export const snapshotFolder = Effect.fn("CheckpointPort.snapshotFolder")(
  function* (cwd: string) {
    if (!(yield* isRepository(cwd))) {
      return Option.none<CommitId>();
    }

    return Option.map(yield* stageFolderTree(cwd), (staged) => staged.tree);
  }
);

const captureFolder = Effect.fn("CheckpointPort.captureFolder")(function* (
  cwd: string,
  request: CheckpointRequest
) {
  if (!(yield* isRepository(cwd))) {
    return {
      _tag: "Unavailable",
      reason: "not_a_repository",
    } satisfies CheckpointOutcome;
  }

  const staged = yield* stageFolderTree(cwd);

  if (Option.isNone(staged)) {
    return {
      _tag: "Unavailable",
      reason: "workspace_ignored",
    } satisfies CheckpointOutcome;
  }

  const { head, tree } = staged.value;
  const env = CHECKPOINT_IDENTITY;
  const ref = checkpointRefOf(request.threadId, request.turn);

  const since = yield* stillPresent(cwd, request.previous);
  const parent = Option.orElse(since, () => head);
  const commit = yield* commitFrom(
    cwd,
    "commit-tree",
    yield* gitOutput(
      cwd,
      "commit-tree",
      [
        "--no-gpg-sign",
        tree,
        ...Option.match(parent, {
          onNone: () => [],
          onSome: (oid) => ["-p", oid],
        }),
        "-m",
        messageOf(request, ref),
      ],
      env
    )
  );

  yield* gitOutput(cwd, "update-ref", [ref, commit]);

  const changed = Option.isSome(since)
    ? parseNumstat(
        yield* gitOutput(cwd, "diff", [
          "--numstat",
          "-z",
          "--no-renames",
          "--no-ext-diff",
          "--no-textconv",
          since.value,
          commit,
        ])
      )
    : { files: [], omittedFiles: 0 };

  return {
    _tag: "Captured",
    ref,
    commit,
    since,
    files: changed.files,
    omittedFiles: changed.omittedFiles,
  } satisfies CheckpointOutcome;
});

const failedCapture = (
  threadId: ThreadId,
  reason: "git_failed" | "timed_out",
  detail: string
) =>
  Effect.logWarning("the checkpoint could not be captured").pipe(
    Effect.annotateLogs({
      event: "checkpoint.failed",
      threadId,
      reason,
      detail,
    }),
    Effect.as<CheckpointOutcome>({
      _tag: "Failed",
      reason,
      detail: Option.some(DisplayText.make(detail.slice(0, 4096))),
    })
  );

export const CheckpointPortLive = Layer.effect(
  CheckpointPort,
  Effect.gen(function* () {
    const timeout = yield* CheckpointTimeout;
    const environment = yield* CheckpointEnvironment;
    const placements = yield* PeerPlacements;
    const folders = yield* ThreadFolders;
    const services = Context.add(
      yield* Effect.context<
        ChildProcessSpawner.ChildProcessSpawner | FileSystem.FileSystem
      >(),
      CheckpointEnvironment,
      environment
    );

    const capture = Effect.fn("CheckpointPort.capture")(function* (
      request: CheckpointRequest
    ) {
      if (Option.isSome(yield* placements.placementOf(request.threadId))) {
        return {
          _tag: "Unavailable",
          reason: "on_peer",
        } satisfies CheckpointOutcome;
      }

      const folder = Option.isSome(request.workspace.path)
        ? request.workspace.path
        : yield* folders.folderOf(request.threadId);

      if (Option.isNone(folder)) {
        return {
          _tag: "Unavailable",
          reason: "no_folder",
        } satisfies CheckpointOutcome;
      }

      const outcome = yield* captureFolder(folder.value, request).pipe(
        Effect.provideContext(services),
        Effect.timeoutOption(timeout),
        Effect.catchTag("CheckpointGitFailed", (failure) =>
          failedCapture(
            request.threadId,
            "git_failed",
            `git ${failure.operation} failed in ${failure.cwd}: ${failure.detail}`
          ).pipe(Effect.asSome)
        )
      );

      return Option.isSome(outcome)
        ? outcome.value
        : yield* failedCapture(
            request.threadId,
            "timed_out",
            `The capture ran past ${Duration.format(timeout)} and was stopped.`
          );
    });

    return CheckpointPort.of({ capture });
  })
);
