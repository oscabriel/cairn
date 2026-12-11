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
import {
  Context,
  Duration,
  Effect,
  FileSystem,
  Layer,
  Option,
  Random,
  Schema,
  Stream,
} from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { failureLine, firstLine } from "./Git.ts";
import type { GitResult } from "./Git.ts";
import { PeerPlacements } from "./PeerDelegationPortLive.ts";
import { ProjectRoots } from "./ProjectRoots.ts";

export const CHECKPOINT_TIMEOUT = Duration.minutes(2);

export const SCRATCH_INDEX_PREFIX = "cairn-checkpoint-index-";

export class CheckpointTimeout extends Context.Reference<Duration.Duration>(
  "cairn/server/ports/CheckpointTimeout",
  { defaultValue: () => CHECKPOINT_TIMEOUT }
) {}

export class CheckpointGitFailed extends Schema.TaggedError<CheckpointGitFailed>()(
  "CheckpointGitFailed",
  {
    operation: Schema.String,
    cwd: Schema.String,
    detail: Schema.String,
  }
) {}

const GIT_ENV = { GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" };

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

const runGit = Effect.fnUntraced(
  function* (
    cwd: string,
    args: ReadonlyArray<string>,
    env: Readonly<Record<string, string>>
  ) {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const handle = yield* spawner.spawn(
      ChildProcess.make("git", [...INDEX_CONFIG, ...args], {
        cwd,
        env: { ...GIT_ENV, ...env },
        extendEnv: false,
        stdin: "ignore",
      })
    );
    const [stdout, stderr] = yield* Effect.all(
      [
        handle.stdout.pipe(Stream.decodeText(), Stream.mkString),
        handle.stderr.pipe(Stream.decodeText(), Stream.mkString),
      ],
      { concurrency: 2 }
    );
    const exitCode = yield* handle.exitCode;

    return { exitCode: Number(exitCode), stdout, stderr } satisfies GitResult;
  },
  Effect.scoped,
  (effect, cwd, args) =>
    effect.pipe(
      Effect.catchTag("PlatformError", (cause) =>
        Effect.fail(
          new CheckpointGitFailed({
            operation: args.find((arg) => !arg.startsWith("-")) ?? "git",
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

const splitNul = (output: string): ReadonlyArray<string> =>
  output.split("\0").filter((record) => record !== "");

const BINARY_COUNT = "-";

const lineCount = (text: string): number | null =>
  text === BINARY_COUNT ? null : Number(text);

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
      added: lineCount(added),
      removed: lineCount(removed),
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

const seedScratchIndex = Effect.fnUntraced(function* (
  cwd: string,
  realIndex: string,
  scratch: string,
  head: Option.Option<CommitId>
) {
  const fs = yield* FileSystem.FileSystem;
  const env = { GIT_INDEX_FILE: scratch };
  const copied = yield* fs.copyFile(realIndex, scratch).pipe(
    Effect.as(true),
    Effect.catchTag("PlatformError", () => Effect.succeed(false))
  );

  if (copied) {
    const flags = yield* gitOutput(cwd, "ls-files", ["-v", "-z"], env);

    if (!splitNul(flags).some((record) => SPECIAL_INDEX_FLAG.test(record))) {
      return;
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
  }

  if (Option.isSome(head)) {
    yield* gitOutput(cwd, "read-tree", [head.value], env);
  }
});

export const captureFolder = Effect.fn("CheckpointPort.captureFolder")(
  function* (cwd: string, request: CheckpointRequest) {
    if (!(yield* isRepository(cwd))) {
      return {
        _tag: "Unavailable",
        reason: "not_a_repository",
      } satisfies CheckpointOutcome;
    }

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

    const suffix = (yield* Random.nextIntBetween(
      0,
      Number.MAX_SAFE_INTEGER
    )).toString(36);
    const scratch = path.join(gitDir, `${SCRATCH_INDEX_PREFIX}${suffix}`);
    const env = { ...CHECKPOINT_IDENTITY, GIT_INDEX_FILE: scratch };
    const ref = checkpointRefOf(request.threadId, request.turn);
    const removeScratch = Effect.forEach(
      [scratch, `${scratch}.lock`],
      (file) => fs.remove(file, { force: true }).pipe(Effect.ignore),
      { discard: true }
    );

    return yield* Effect.gen(function* () {
      const head = yield* headOf(cwd);

      yield* seedScratchIndex(cwd, realIndex, scratch, head);
      yield* gitOutput(cwd, "add", ["-A", "--", "."], env);

      const tree = yield* commitFrom(
        cwd,
        "write-tree",
        yield* gitOutput(cwd, "write-tree", [], env)
      );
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
    }).pipe(Effect.ensuring(removeScratch));
  }
);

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
    const roots = yield* ProjectRoots;
    const placements = yield* PeerPlacements;
    const services = yield* Effect.context<
      ChildProcessSpawner.ChildProcessSpawner | FileSystem.FileSystem
    >();

    const folderOf = (request: CheckpointRequest) => {
      if (Option.isSome(request.workspace.path)) {
        return Effect.succeedSome<string>(request.workspace.path.value);
      }

      return request.workspace._tag === "ProjectCheckout"
        ? roots.lookup(request.projectId)
        : Effect.succeedNone;
    };

    const capture = Effect.fn("CheckpointPort.capture")(function* (
      request: CheckpointRequest
    ) {
      if (Option.isSome(yield* placements.placementOf(request.threadId))) {
        return {
          _tag: "Unavailable",
          reason: "on_peer",
        } satisfies CheckpointOutcome;
      }

      const folder = yield* folderOf(request);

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
