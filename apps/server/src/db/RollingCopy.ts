import {
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
} from "node:fs";
import { chmod, copyFile, readdir, rename, rm } from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

import {
  DateTime,
  Duration,
  Effect,
  FiberHandle,
  Option,
  Schedule,
  Schema,
} from "effect";

export class RollingCopyError extends Schema.TaggedError<RollingCopyError>()(
  "RollingCopyError",
  {
    message: Schema.String,
    operation: Schema.Literals([
      "list",
      "fold",
      "rename",
      "prune",
      "second-folder",
    ]),
    path: Schema.String,
    cause: Schema.Defect(),
  }
) {}

export const COPY_EVERY = Duration.hours(24);

export const COPY_TICK = Duration.hours(1);

export const COPIES_KEPT = 3;

const DUE_AFTER = Duration.subtract(
  COPY_EVERY,
  Duration.divideUnsafe(COPY_TICK, 2)
);

const SUFFIX = ".sqlite";

const PART = ".part";

const OWNER_ONLY = 0o600;

const stampAtEnd =
  /(?<date>\d{4}-\d{2}-\d{2})T(?<hours>\d{2})-(?<minutes>\d{2})-(?<seconds>\d{2})Z\.sqlite$/u;

const stamp = (now: DateTime.Utc) =>
  DateTime.formatIso(now)
    .replaceAll(":", "-")
    .replace(/\.\d+Z$/u, "Z");

interface Copy {
  readonly name: string;
  readonly madeAt: DateTime.Utc;
}

const copiesIn = (
  names: ReadonlyArray<string>,
  prefix: string,
  now: DateTime.Utc
): ReadonlyArray<Copy> => {
  const copies = names
    .flatMap((name): ReadonlyArray<Copy> => {
      if (!name.startsWith(prefix) || !name.endsWith(SUFFIX)) {
        return [];
      }

      const groups = stampAtEnd.exec(name)?.groups;

      if (groups === undefined) {
        return [];
      }

      return Option.match(
        DateTime.make(
          `${groups.date ?? ""}T${groups.hours ?? ""}:${groups.minutes ?? ""}:${groups.seconds ?? ""}Z`
        ),
        {
          onNone: () => [],
          onSome: (madeAt) => [{ name, madeAt: DateTime.toUtc(madeAt) }],
        }
      );
    })
    .toSorted((a, b) => DateTime.Order(b.madeAt, a.madeAt));

  const ahead = copies.filter((copy) =>
    DateTime.isGreaterThan(copy.madeAt, now)
  );

  return [
    ...copies.filter((copy) => !DateTime.isGreaterThan(copy.madeAt, now)),
    ...ahead,
  ];
};

const isDue = (copies: ReadonlyArray<Copy>, now: DateTime.Utc) =>
  Option.match(Option.fromNullishOr(copies[0]), {
    onNone: () => true,
    onSome: (copy) =>
      DateTime.isGreaterThan(copy.madeAt, now) ||
      Duration.isGreaterThanOrEqualTo(
        Duration.millis(
          DateTime.toEpochMillis(now) - DateTime.toEpochMillis(copy.madeAt)
        ),
        DUE_AFTER
      ),
  });

export interface RollingCopyOptions<E extends { readonly message: string }> {
  readonly source: string;
  readonly prefix: string;
  readonly directory: string;
  readonly copyDir: Option.Option<string>;
  copy(target: string): Effect.Effect<void, E>;
}

const syncStep = <A>(
  operation: RollingCopyError["operation"],
  file: string,
  run: () => A
) =>
  Effect.try({
    try: run,
    catch: (cause) =>
      new RollingCopyError({
        message: `The rolling copy's ${operation} step failed at ${file}: ${String(cause)}`,
        operation,
        path: file,
        cause,
      }),
  });

const secondFolderStep = <A>(file: string, run: () => Promise<A>) =>
  Effect.tryPromise({
    try: run,
    catch: (cause) =>
      new RollingCopyError({
        message: `The rolling copy's second-folder step failed at ${file}: ${String(cause)}`,
        operation: "second-folder",
        path: file,
        cause,
      }),
  });

export const foldIntoOneFile = (file: string) =>
  syncStep("fold", file, () => {
    const copy = new DatabaseSync(file);

    copy.exec("PRAGMA journal_mode = DELETE");
    copy.close();
  });

const namesInBackups = (directory: string) =>
  syncStep("list", directory, () => {
    mkdirSync(directory, { recursive: true });

    return readdirSync(directory);
  });

const prune = (directory: string, prefix: string, now: DateTime.Utc) =>
  Effect.gen(function* () {
    const copies = copiesIn(yield* namesInBackups(directory), prefix, now);

    for (const copy of copies.slice(COPIES_KEPT)) {
      const file = path.join(directory, copy.name);

      yield* syncStep("prune", file, () => {
        rmSync(file, { force: true });
      });
    }
  });

const copyWhenDue = <E extends { readonly message: string }>(
  options: RollingCopyOptions<E>
) =>
  Effect.gen(function* () {
    const present = yield* syncStep("list", options.source, () =>
      existsSync(options.source)
    );

    if (!present) {
      return;
    }

    const now = yield* DateTime.now;
    const names = yield* namesInBackups(options.directory);

    if (!isDue(copiesIn(names, options.prefix, now), now)) {
      return;
    }

    for (const name of names) {
      if (name.startsWith(options.prefix) && name.endsWith(PART)) {
        const file = path.join(options.directory, name);

        yield* syncStep("prune", file, () => {
          rmSync(file, { force: true });
        });
      }
    }

    const target = path.join(
      options.directory,
      `${options.prefix}${stamp(now)}${SUFFIX}`
    );

    const part = `${target}${PART}`;

    yield* options.copy(part);
    yield* syncStep("rename", target, () => {
      renameSync(part, target);
    });
    yield* prune(options.directory, options.prefix, now);
    yield* Effect.logInfo("rolling copy made").pipe(
      Effect.annotateLogs({
        event: "rolling_copy",
        store: options.source,
        target,
      })
    );
  });

const copyNewestToSecondFolder = (
  directory: string,
  prefix: string,
  copyDir: string
) =>
  Effect.gen(function* () {
    const now = yield* DateTime.now;
    const [newest] = copiesIn(yield* namesInBackups(directory), prefix, now);

    if (newest === undefined) {
      return;
    }

    const present = yield* secondFolderStep(
      copyDir,
      async () => await readdir(copyDir)
    );

    if (present.includes(newest.name)) {
      return;
    }

    for (const name of present) {
      if (name.startsWith(prefix) && name.endsWith(PART)) {
        const file = path.join(copyDir, name);

        yield* secondFolderStep(file, async () => {
          await rm(file, { force: true });
        });
      }
    }

    const target = path.join(copyDir, newest.name);
    const part = `${target}${PART}`;

    yield* secondFolderStep(target, async () => {
      await copyFile(path.join(directory, newest.name), part);
      await chmod(part, OWNER_ONLY);
      await rename(part, target);
    });

    const kept = copiesIn([...present, newest.name], prefix, now);

    for (const copy of kept.slice(COPIES_KEPT)) {
      const file = path.join(copyDir, copy.name);

      yield* secondFolderStep(file, async () => {
        await rm(file, { force: true });
      });
    }

    yield* Effect.logInfo("rolling copy written to the second folder").pipe(
      Effect.annotateLogs({ event: "rolling_copy_second_folder", target })
    );
  });

export const startRollingCopy = Effect.fnUntraced(function* <
  E extends { readonly message: string },
>(options: RollingCopyOptions<E>) {
  const writing = yield* FiberHandle.make();

  const tick = Effect.gen(function* () {
    yield* copyWhenDue(options).pipe(
      Effect.catch((error) =>
        Effect.logWarning("rolling copy failed").pipe(
          Effect.annotateLogs({
            event: "rolling_copy_failed",
            store: options.source,
            error: error.message,
          })
        )
      )
    );

    if (Option.isNone(options.copyDir)) {
      return;
    }

    if (Option.isSome(yield* FiberHandle.get(writing))) {
      yield* Effect.logWarning(
        "rolling copy: the second folder's last write has not finished"
      ).pipe(
        Effect.annotateLogs({
          event: "rolling_copy_second_folder_busy",
          store: options.source,
          folder: options.copyDir.value,
        })
      );

      return;
    }

    yield* copyNewestToSecondFolder(
      options.directory,
      options.prefix,
      options.copyDir.value
    ).pipe(
      Effect.catchTag("RollingCopyError", (failure) =>
        Effect.logWarning("rolling copy not written to the second folder").pipe(
          Effect.annotateLogs({
            event: "rolling_copy_second_folder_failed",
            store: options.source,
            error: failure.message,
          })
        )
      ),
      FiberHandle.run(writing, { onlyIfMissing: true })
    );
  });

  yield* tick.pipe(
    Effect.repeat(Schedule.spaced(COPY_TICK)),
    Effect.forkScoped
  );
});
