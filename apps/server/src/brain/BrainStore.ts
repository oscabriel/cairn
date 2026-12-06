import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

import type { Storage } from "@earendil-works/pi-durable";
import { CURRENT_SQLITE_SCHEMA_VERSION } from "@earendil-works/pi-durable/storage/sqlite";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { Context, DateTime, Effect, Layer, Option, Schema } from "effect";

import { startRollingCopy } from "../db/RollingCopy.ts";
import { BrainConfig } from "./BrainConfig.ts";
import { errorText } from "./Durable.ts";

export class BrainStoreError extends Schema.TaggedError<BrainStoreError>()(
  "BrainStoreError",
  {
    message: Schema.String,
    operation: Schema.Literals(["version", "sidecar", "backup", "open"]),
    path: Schema.String,
    cause: Schema.Defect(),
  }
) {}

const Sidecar = Schema.Struct({
  piDurableVersion: Schema.String,
  sqliteSchemaVersion: Schema.Int,
});

type Sidecar = typeof Sidecar.Type;

const decodeSidecar = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Sidecar)
);

const PackageVersion = Schema.Struct({ version: Schema.String });

const decodePackageVersion = Schema.decodeUnknownEffect(
  Schema.fromJsonString(PackageVersion)
);

export const STORE_FILE = "brain.sqlite";

export const SIDECAR_FILE = "brain.meta.json";

const ONE_STEP_PAGES = 1_000_000_000;

const DAILY_PREFIX = "brain-daily-";

const fail =
  (operation: BrainStoreError["operation"], file: string) => (cause: unknown) =>
    new BrainStoreError({
      message: `The brain store's ${operation} step failed at ${file}: ${errorText(cause)}`,
      operation,
      path: file,
      cause,
    });

const installedVersion = Effect.gen(function* () {
  const entry = fileURLToPath(
    import.meta.resolve("@earendil-works/pi-durable")
  );

  const manifest = path.join(path.dirname(path.dirname(entry)), "package.json");

  const text = yield* Effect.tryPromise({
    try: async () => await readFile(manifest, "utf-8"),
    catch: fail("version", manifest),
  });

  const decoded = yield* decodePackageVersion(text).pipe(
    Effect.mapError(fail("version", manifest))
  );

  return decoded.version;
});

const exists = (file: string) =>
  Effect.tryPromise({
    try: async () => {
      await stat(file);

      return true;
    },
    catch: fail("open", file),
  }).pipe(Effect.orElseSucceed(() => false));

const stamp = (now: DateTime.Utc) =>
  DateTime.formatIso(now)
    .replaceAll(":", "-")
    .replace(/\.\d+Z$/u, "Z");

const copyStore = (source: string, target: string) =>
  Effect.gen(function* () {
    yield* Effect.acquireUseRelease(
      Effect.try({
        try: () => new DatabaseSync(source, { readOnly: true, timeout: 5000 }),
        catch: fail("backup", source),
      }),
      (database) =>
        Effect.tryPromise({
          try: async () =>
            await backup(database, target, { rate: ONE_STEP_PAGES }),
          catch: fail("backup", target),
        }),
      (database) =>
        Effect.sync(() => {
          database.close();
        })
    );

    yield* Effect.try({
      try: () => {
        const copy = new DatabaseSync(target);

        copy.exec("PRAGMA journal_mode = DELETE");
        copy.close();
      },
      catch: fail("backup", target),
    });
  });

export class BrainStore extends Context.Service<
  BrainStore,
  {
    readonly path: string;
    readonly previous: Option.Option<Sidecar>;
    readonly open: Effect.Effect<Storage, BrainStoreError>;
    backup(label: string): Effect.Effect<string, BrainStoreError>;
  }
>()("cairn/server/brain/BrainStore") {
  static readonly layerNoDeps = Layer.effect(
    BrainStore,
    Effect.gen(function* () {
      const { dataDir, backupCopyDir } = yield* BrainConfig;
      const storePath = path.join(dataDir, STORE_FILE);
      const sidecarPath = path.join(dataDir, SIDECAR_FILE);
      const backups = path.join(dataDir, "backups");

      yield* Effect.tryPromise({
        try: async () => await mkdir(backups, { recursive: true }),
        catch: fail("backup", backups),
      });

      const backupTo = Effect.fn("BrainStore.backup")(function* (
        label: string
      ) {
        const now = yield* DateTime.now;
        const target = path.join(backups, `${label}-${stamp(now)}.sqlite`);

        yield* copyStore(storePath, target);
        yield* Effect.logInfo("brain store copied").pipe(
          Effect.annotateLogs({ target })
        );

        return target;
      });

      const installed: Sidecar = {
        piDurableVersion: yield* installedVersion,
        sqliteSchemaVersion: CURRENT_SQLITE_SCHEMA_VERSION,
      };

      const previous = yield* Effect.tryPromise({
        try: async () => await readFile(sidecarPath, "utf-8"),
        catch: fail("sidecar", sidecarPath),
      }).pipe(
        Effect.flatMap((text) => decodeSidecar(text)),
        Effect.option
      );

      const storeExists = yield* exists(storePath);

      const changed = Option.match(previous, {
        onNone: () => true,
        onSome: (found) =>
          found.piDurableVersion !== installed.piDurableVersion ||
          found.sqliteSchemaVersion !== installed.sqliteSchemaVersion,
      });

      if (storeExists && changed) {
        const label = Option.match(previous, {
          onNone: () => "brain-unknown",
          onSome: (found) => `brain-${found.piDurableVersion}`,
        });

        yield* backupTo(label);
      }

      yield* Effect.tryPromise({
        try: async () => {
          await writeFile(sidecarPath, `${JSON.stringify(installed)}\n`);
        },
        catch: fail("sidecar", sidecarPath),
      });

      const open = Effect.tryPromise({
        try: async () => await openNodeSqliteStorage(storePath),
        catch: fail("open", storePath),
      });

      yield* startRollingCopy({
        source: storePath,
        prefix: DAILY_PREFIX,
        directory: backups,
        copyDir: backupCopyDir,
        copy: (target) => copyStore(storePath, target),
      });

      return BrainStore.of({
        path: storePath,
        previous,
        open,
        backup: backupTo,
      });
    })
  );

  static readonly layer = this.layerNoDeps;
}
