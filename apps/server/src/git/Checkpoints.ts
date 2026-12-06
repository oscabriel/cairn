import path from "node:path";

import type { ThreadId } from "@cairn/protocol/Ids";
import { NodeServices } from "@effect/platform-node";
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

import { Git, GIT_DEFAULTS } from "./Git.ts";
import type { GitError } from "./Git.ts";

export const CHECKPOINT_REFS_ROOT = "refs/cairn/checkpoints";

export const SCRATCH_INDEX_PREFIX = "cairn-checkpoint-index-";

const scratchSuffix = Random.nextIntBetween(0, Number.MAX_SAFE_INTEGER).pipe(
  Effect.map((value) => value.toString(36))
);

export const checkpointRefsOf = (threadId: ThreadId) =>
  `${CHECKPOINT_REFS_ROOT}/${Buffer.from(threadId, "utf-8").toString("base64url")}/turn`;

export const checkpointRef = (threadId: ThreadId, turn: number) =>
  `${checkpointRefsOf(threadId)}/${String(turn)}`;

const INDEX_CONFIG: ReadonlyArray<string> = [
  "-c",
  "core.fsmonitor=false",
  "-c",
  "core.splitIndex=false",
  "-c",
  "splitIndex.sharedIndexExpire=never",
];

const DURABLE_WRITE: ReadonlyArray<string> = [
  "-c",
  "core.fsync=objects,reference",
  "-c",
  "core.fsyncMethod=fsync",
];

const AUTHOR_ENV = {
  GIT_AUTHOR_NAME: "Cairn",
  GIT_AUTHOR_EMAIL: "cairn@localhost",
  GIT_COMMITTER_NAME: "Cairn",
  GIT_COMMITTER_EMAIL: "cairn@localhost",
} satisfies Readonly<Record<string, string>>;

const RECOVERY_MAX_CANDIDATES = 64;

const RECOVERY_TIMEOUT = Duration.seconds(5);

export const CheckpointPoint = Schema.Literals(["start", "end"]);

export type CheckpointPoint = typeof CheckpointPoint.Type;

export class CheckpointError extends Schema.TaggedError<CheckpointError>()(
  "CheckpointError",
  {
    message: Schema.String,
    operation: Schema.String,
    cwd: Schema.String,
    reason: Schema.Literals([
      "not_a_repository",
      "workspace_ignored",
      "ref_missing",
      "git_failed",
      "file_failed",
    ]),
    cause: Schema.optional(Schema.Defect()),
  }
) {}

export interface CaptureInput {
  readonly cwd: string;
  readonly ref: string;
  readonly runId: string;
  readonly point: CheckpointPoint;
}

export interface CheckpointCommit {
  readonly ref: string;
  readonly turn: number;
  readonly commit: string;
  readonly headOid: Option.Option<string>;
  readonly runId: Option.Option<string>;
  readonly point: Option.Option<CheckpointPoint>;
  readonly capturedAtSeconds: number;
}

export interface CheckpointDiffInput {
  readonly cwd: string;
  readonly fromRef: string;
  readonly toRef: string;
  readonly ignoreWhitespace: boolean;
  readonly format: "patch" | "numstat";
  readonly filePaths: Option.Option<ReadonlyArray<string>>;
}

const decodePoint = Schema.decodeUnknownOption(CheckpointPoint);

const nonEmpty = (text: string) => {
  const trimmed = text.trim();

  return trimmed === "" ? Option.none() : Option.some(trimmed);
};

export const splitNul = (output: string): ReadonlyArray<string> =>
  output.split("\0").filter((record) => record !== "");

export const turnOf = (ref: string): Option.Option<number> =>
  Option.map(
    Option.fromNullishOr(/\/turn\/(?<turn>\d+)$/u.exec(ref)?.groups?.turn),
    Number
  );

const FOR_EACH_REF_FORMAT = [
  "%(refname)",
  "%(objectname)",
  "%(parent)",
  "%(committerdate:unix)",
  "%(trailers:key=Cairn-Run,valueonly=true,separator=%x2C)",
  "%(trailers:key=Cairn-Point,valueonly=true,separator=%x2C)",
].join("%09");

export const parseCheckpointLine = (
  line: string
): Option.Option<CheckpointCommit> => {
  const [ref = "", commit = "", parent = "", time = "", run = "", point = ""] =
    line.split("\t");

  const turn = turnOf(ref);

  if (Option.isNone(turn) || commit === "") {
    return Option.none();
  }

  return Option.some({
    ref,
    turn: turn.value,
    commit,
    headOid: nonEmpty(parent),
    runId: nonEmpty(run),
    point: Option.flatMap(nonEmpty(point), decodePoint),
    capturedAtSeconds: Number(time),
  });
};

const parseHeads = (output: string) => {
  const [fromLine = "", toLine = ""] = output.trimEnd().split("\n");
  const [startHead = "", capturedAt = ""] = fromLine.split(" ");
  const [endHead = ""] = toLine.split(" ");

  return { startHead, capturedAt, endHead };
};

const gitFailed =
  (operation: string, cwd: string) =>
  (cause: GitError): CheckpointError =>
    new CheckpointError({
      message: `${operation} failed in ${cwd}: ${cause.message}`,
      operation,
      cwd,
      reason: "git_failed",
      cause,
    });

export class Checkpoints extends Context.Service<
  Checkpoints,
  {
    isRepository(cwd: string): Effect.Effect<boolean>;
    commonDir(cwd: string): Effect.Effect<string, CheckpointError>;
    capture(
      input: CaptureInput
    ): Effect.Effect<CheckpointCommit, CheckpointError>;
    list(
      cwd: string,
      refsOf: string
    ): Effect.Effect<ReadonlyArray<CheckpointCommit>, CheckpointError>;
    diff(input: CheckpointDiffInput): Effect.Effect<string, CheckpointError>;
    listAuthoredPaths(
      cwd: string,
      fromRef: string,
      toRef: string
    ): Effect.Effect<Option.Option<ReadonlySet<string>>, CheckpointError>;
    deleteRefs(
      cwd: string,
      refs: ReadonlyArray<string>
    ): Effect.Effect<void, CheckpointError>;
    sweepScratch(cwd: string): Effect.Effect<number, CheckpointError>;
  }
>()("cairn/server/git/Checkpoints") {
  static readonly layerNoDeps = Layer.effect(
    Checkpoints,
    Effect.gen(function* () {
      const git = yield* Git;
      const fs = yield* FileSystem.FileSystem;
      const active = new Set<string>();

      const stdout = (
        operation: string,
        cwd: string,
        args: ReadonlyArray<string>
      ) =>
        git
          .stdout(operation, cwd, args)
          .pipe(Effect.mapError(gitFailed(operation, cwd)));

      const stdoutWith = (
        operation: string,
        cwd: string,
        args: ReadonlyArray<string>,
        env: Readonly<Record<string, string>>
      ) =>
        git
          .stdoutWith(operation, cwd, args, { ...GIT_DEFAULTS, env })
          .pipe(Effect.mapError(gitFailed(operation, cwd)));

      const run = (
        operation: string,
        cwd: string,
        args: ReadonlyArray<string>
      ) =>
        git
          .run(operation, cwd, args)
          .pipe(Effect.mapError(gitFailed(operation, cwd)));

      const isRepository = Effect.fn("Checkpoints.isRepository")(function* (
        cwd: string
      ) {
        const result = yield* git
          .run("Checkpoints.isRepository", cwd, [
            "rev-parse",
            "--is-inside-work-tree",
          ])
          .pipe(Effect.option);

        return Option.exists(
          result,
          (found) => found.exitCode === 0 && found.stdout.trim() === "true"
        );
      });

      const commonDir = Effect.fn("Checkpoints.commonDir")(function* (
        cwd: string
      ) {
        const operation = "Checkpoints.commonDir";

        const result = yield* run(operation, cwd, [
          "rev-parse",
          "--git-common-dir",
        ]);

        if (result.exitCode !== 0) {
          return yield* new CheckpointError({
            message: `${operation}: ${cwd} is not inside a git repository, so it has no checkpoints.`,
            operation,
            cwd,
            reason: "not_a_repository",
          });
        }

        const dir = result.stdout.trim();

        if (path.isAbsolute(dir)) {
          return dir;
        }

        const physical = yield* fs
          .realPath(cwd)
          .pipe(Effect.orElseSucceed(() => cwd));

        return path.resolve(physical, dir);
      });

      const hasHead = (cwd: string) =>
        git
          .run("Checkpoints.hasHead", cwd, ["rev-parse", "--verify", "HEAD"])
          .pipe(
            Effect.map((result) => result.exitCode === 0),
            Effect.orElseSucceed(() => false)
          );

      const headOf = (cwd: string) =>
        git
          .run("Checkpoints.head", cwd, ["rev-parse", "--verify", "HEAD"])
          .pipe(
            Effect.map((result) =>
              result.exitCode === 0 ? nonEmpty(result.stdout) : Option.none()
            ),
            Effect.orElseSucceed(() => Option.none<string>())
          );

      const seedFromRealIndex = (
        operation: string,
        cwd: string,
        scratch: string,
        env: Readonly<Record<string, string>>
      ) =>
        Effect.gen(function* () {
          const indexPath = (yield* stdout(operation, cwd, [
            "rev-parse",
            "--path-format=absolute",
            "--git-path",
            "index",
          ])).trim();

          const { mtime } = yield* fs.stat(indexPath);

          if (Option.isNone(mtime)) {
            return false;
          }

          const indexTime = Math.floor((mtime.value.getTime() - 1) / 1000);

          if (indexTime <= 0) {
            return false;
          }

          yield* fs.copyFile(indexPath, scratch);
          yield* stdoutWith(
            operation,
            cwd,
            [...INDEX_CONFIG, "read-tree", "--reset", "HEAD"],
            env
          );
          yield* fs.utimes(scratch, indexTime, indexTime);

          const flags = yield* stdoutWith(
            operation,
            cwd,
            [...INDEX_CONFIG, "ls-files", "-v", "-z"],
            env
          );

          return !splitNul(flags).some((record) => /^[a-zS]/u.test(record));
        }).pipe(Effect.orElseSucceed(() => false));

      const embeddedExclusions = (
        operation: string,
        cwd: string,
        env: Readonly<Record<string, string>>
      ) =>
        Effect.gen(function* () {
          const untracked = yield* stdoutWith(
            operation,
            cwd,
            ["ls-files", "--others", "--exclude-standard", "-z", "--", "."],
            env
          );

          const candidates = splitNul(untracked).filter((entry) =>
            entry.endsWith("/")
          );

          if (candidates.length > RECOVERY_MAX_CANDIDATES) {
            return [];
          }

          const exclusions: Array<string> = [];

          for (const entry of candidates) {
            const nested = path.join(cwd, entry);

            const isRepo = yield* fs
              .exists(path.join(nested, ".git"))
              .pipe(Effect.orElseSucceed(() => false));

            if (isRepo && !(yield* hasHead(nested))) {
              exclusions.push(`:(exclude,literal)${entry}`);
            }
          }

          return exclusions;
        }).pipe(
          Effect.timeoutOrElse({
            duration: RECOVERY_TIMEOUT,
            orElse: () => Effect.succeed<ReadonlyArray<string>>([]),
          }),
          Effect.orElseSucceed((): ReadonlyArray<string> => [])
        );

      const capture = Effect.fn("Checkpoints.capture")(function* (
        input: CaptureInput
      ) {
        const operation = "Checkpoints.capture";
        const { cwd } = input;

        yield* Effect.annotateCurrentSpan({ ref: input.ref, cwd });

        const common = yield* commonDir(cwd);

        const scratch = path.join(
          common,
          `${SCRATCH_INDEX_PREFIX}${yield* scratchSuffix}`
        );

        const env = { ...AUTHOR_ENV, GIT_INDEX_FILE: scratch };

        const removeScratchFiles = Effect.forEach(
          [scratch, `${scratch}.lock`],
          (file) => fs.remove(file, { force: true }).pipe(Effect.ignore),
          { discard: true }
        );

        const removeScratch = removeScratchFiles.pipe(
          Effect.andThen(
            Effect.sync(() => {
              active.delete(scratch);
            })
          )
        );

        const ignored = yield* run(operation, cwd, [
          "check-ignore",
          "-q",
          "--",
          ".",
        ]);

        if (ignored.exitCode === 0) {
          return yield* new CheckpointError({
            message: `${operation}: ${cwd} is ignored by its own git repository, so Cairn cannot capture it. Un-ignore the folder or open its repository root as the project.`,
            operation,
            cwd,
            reason: "workspace_ignored",
          });
        }

        return yield* Effect.gen(function* () {
          active.add(scratch);
          const head = yield* headOf(cwd);

          if (Option.isSome(head)) {
            const seeded = yield* seedFromRealIndex(
              operation,
              cwd,
              scratch,
              env
            );

            if (!seeded) {
              yield* removeScratchFiles;
              yield* stdoutWith(
                operation,
                cwd,
                [...INDEX_CONFIG, "read-tree", "HEAD"],
                env
              );
            }
          }

          const stage = (exclusions: ReadonlyArray<string>) =>
            stdoutWith(
              operation,
              cwd,
              [
                ...INDEX_CONFIG,
                ...DURABLE_WRITE,
                "add",
                "-A",
                "--",
                ".",
                ...exclusions,
              ],
              env
            );

          yield* stage([]).pipe(
            Effect.catchTag("CheckpointError", (failure) =>
              Effect.gen(function* () {
                const exclusions = yield* embeddedExclusions(
                  operation,
                  cwd,
                  env
                );

                if (exclusions.length === 0) {
                  return yield* failure;
                }

                return yield* stage(exclusions);
              })
            )
          );

          const tree = (yield* stdoutWith(
            operation,
            cwd,
            [...INDEX_CONFIG, ...DURABLE_WRITE, "write-tree"],
            env
          )).trim();

          const message = [
            `cairn checkpoint ${input.ref}`,
            "",
            `Cairn-Run: ${input.runId}`,
            `Cairn-Point: ${input.point}`,
          ].join("\n");

          const commit = (yield* stdoutWith(
            operation,
            cwd,
            [
              ...DURABLE_WRITE,
              "commit-tree",
              "--no-gpg-sign",
              tree,
              ...Option.match(head, {
                onNone: () => [],
                onSome: (oid) => ["-p", oid],
              }),
              "-m",
              message,
            ],
            env
          )).trim();

          if (tree === "" || commit === "") {
            return yield* new CheckpointError({
              message: `${operation}: git printed no ${tree === "" ? "tree" : "commit"} id in ${cwd}. Retry; if it repeats, run git fsck in the repository.`,
              operation,
              cwd,
              reason: "git_failed",
            });
          }

          yield* stdout(operation, cwd, [
            ...DURABLE_WRITE,
            "update-ref",
            input.ref,
            commit,
          ]);

          const time = yield* stdout(operation, cwd, [
            "log",
            "-1",
            "--format=%ct",
            commit,
          ]);

          return {
            ref: input.ref,
            turn: Option.getOrElse(turnOf(input.ref), () => -1),
            commit,
            headOid: head,
            runId: Option.some(input.runId),
            point: Option.some(input.point),
            capturedAtSeconds: Number(time.trim()),
          } satisfies CheckpointCommit;
        }).pipe(Effect.ensuring(removeScratch));
      });

      const list = Effect.fn("Checkpoints.list")(function* (
        cwd: string,
        refsOf: string
      ) {
        const output = yield* stdout("Checkpoints.list", cwd, [
          "for-each-ref",
          `--format=${FOR_EACH_REF_FORMAT}`,
          `${refsOf}/`,
        ]);

        return output
          .split("\n")
          .flatMap((line) => Option.toArray(parseCheckpointLine(line)))
          .toSorted((left, right) => left.turn - right.turn);
      });

      const diff = Effect.fn("Checkpoints.diff")(function* (
        input: CheckpointDiffInput
      ) {
        const operation = "Checkpoints.diff";

        if (Option.exists(input.filePaths, (paths) => paths.length === 0)) {
          return "";
        }

        const formatFlags =
          input.format === "numstat" ? ["--numstat", "-z"] : ["--patch"];

        const whitespaceFlags = input.ignoreWhitespace
          ? ["--ignore-all-space"]
          : [];

        const result = yield* run(operation, input.cwd, [
          "diff",
          ...formatFlags,
          "--no-color",
          "--no-ext-diff",
          "--no-textconv",
          "--src-prefix=a/",
          "--dst-prefix=b/",
          ...whitespaceFlags,
          `${input.fromRef}^{commit}`,
          `${input.toRef}^{commit}`,
          ...Option.match(input.filePaths, {
            onNone: () => [],
            onSome: (paths) => [
              "--",
              ...paths.map((file) => `:(top,literal)${file}`),
            ],
          }),
        ]);

        if (result.exitCode !== 0) {
          return yield* new CheckpointError({
            message: `${operation}: git diff exited ${String(result.exitCode)} in ${input.cwd}; a checkpoint ref is missing or unreadable. Retry after the next turn captures again.`,
            operation,
            cwd: input.cwd,
            reason: "ref_missing",
          });
        }

        return result.stdout;
      });

      const listAuthoredPaths = Effect.fn("Checkpoints.listAuthoredPaths")(
        function* (cwd: string, fromRef: string, toRef: string) {
          const operation = "Checkpoints.listAuthoredPaths";

          const { startHead, capturedAt, endHead } = parseHeads(
            yield* stdout(operation, cwd, [
              "log",
              "--no-walk=unsorted",
              "--format=%P %ct",
              `${fromRef}^{commit}`,
              `${toRef}^{commit}`,
            ])
          );

          if (startHead === "" || endHead === "" || startHead === endHead) {
            return Option.none<ReadonlySet<string>>();
          }

          const listPaths = (args: ReadonlyArray<string>) =>
            stdout(operation, cwd, [
              ...args,
              "--name-only",
              "-z",
              "--no-renames",
              "--no-ext-diff",
            ]).pipe(Effect.map(splitNul));

          const lists = yield* Effect.all(
            [
              listPaths(["diff", startHead, `${fromRef}^{commit}`]),
              listPaths(["diff", endHead, `${toRef}^{commit}`]),
              listPaths([
                "log",
                "--format=",
                "--diff-merges=remerge",
                `${endHead}..${startHead}`,
              ]),
              listPaths([
                "log",
                "--format=",
                "--diff-merges=remerge",
                `--since=@${capturedAt}`,
                `${startHead}..${endHead}`,
              ]),
            ],
            { concurrency: "unbounded" }
          );

          return Option.some<ReadonlySet<string>>(new Set(lists.flat()));
        }
      );

      const deleteRefs = Effect.fn("Checkpoints.deleteRefs")(function* (
        cwd: string,
        refs: ReadonlyArray<string>
      ) {
        yield* Effect.forEach(
          refs,
          (ref) =>
            run("Checkpoints.deleteRefs", cwd, ["update-ref", "-d", ref]),
          { discard: true }
        );
      });

      const sweepScratch = Effect.fn("Checkpoints.sweepScratch")(function* (
        cwd: string
      ) {
        const common = yield* commonDir(cwd);

        const names = yield* fs.readDirectory(common).pipe(
          Effect.mapError(
            (cause) =>
              new CheckpointError({
                message: `Checkpoints.sweepScratch could not read ${common}: ${cause.message}`,
                operation: "Checkpoints.sweepScratch",
                cwd,
                reason: "file_failed",
                cause,
              })
          )
        );

        const stale = names
          .filter((name) => name.startsWith(SCRATCH_INDEX_PREFIX))
          .map((name) => path.join(common, name))
          .filter((file) => !active.has(file.replace(/\.lock$/u, "")));

        yield* Effect.forEach(
          stale,
          (file) => fs.remove(file, { force: true }).pipe(Effect.ignore),
          { discard: true }
        );

        return stale.length;
      });

      return Checkpoints.of({
        sweepScratch,
        isRepository,
        commonDir,
        capture,
        list,
        diff,
        listAuthoredPaths,
        deleteRefs,
      });
    })
  );

  static readonly layer = this.layerNoDeps.pipe(
    Layer.provide(Git.layerNoDeps),
    Layer.provide(NodeServices.layer)
  );
}
