import path from "node:path";

import { NodeServices } from "@effect/platform-node";
import { SqliteClient, SqliteMigrator } from "@effect/sql-sqlite-node";
import {
  Context,
  DateTime,
  Effect,
  FileSystem,
  Layer,
  Option,
  Schema,
} from "effect";
import type { SqlClient, SqlError } from "effect/sql";

import { foldIntoOneFile, startRollingCopy } from "./RollingCopy.ts";

export type MigrationRecord = Readonly<
  Record<string, Effect.Effect<void, SqlError.SqlError, SqlClient.SqlClient>>
>;

export interface DatabaseOptions {
  readonly filename: string;
  readonly migrations: MigrationRecord;
}

export class DatabaseOpenError extends Schema.TaggedError<DatabaseOpenError>()(
  "DatabaseOpenError",
  {
    message: Schema.String,
    operation: Schema.Literals(["open", "backup", "migrate"]),
    filename: Schema.String,
    cause: Schema.Defect(),
  }
) {}

const MIGRATIONS_TABLE = "effect_sql_migrations";

const decodeLatestMigration = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ id: Schema.NullOr(Schema.Int) }))
);

const migrationKey = /^(?<id>\d+)_/u;

const latestKnownMigration = (migrations: MigrationRecord) => {
  let latest = 0;

  for (const key of Object.keys(migrations)) {
    latest = Math.max(
      latest,
      Number(migrationKey.exec(key)?.groups?.id ?? "0")
    );
  }

  return latest;
};

const openError =
  (filename: string, operation: DatabaseOpenError["operation"]) =>
  (cause: Error) =>
    new DatabaseOpenError({
      message: `Cairn's database ${filename} failed during ${operation}. Nothing after the failing step ran; check the file, its folder and the disk, then restart the brain.`,
      operation,
      filename,
      cause,
    });

export class Database extends Context.Service<
  Database,
  {
    readonly filename: string;
    backup(destination: string): Effect.Effect<void, DatabaseOpenError>;
  }
>()("cairn/server/db/Database") {
  static readonly layerNoDeps = (options: DatabaseOptions) =>
    Layer.effect(
      Database,
      Effect.gen(function* () {
        const sqlite = yield* SqliteClient.SqliteClient;
        const fileSystem = yield* FileSystem.FileSystem;
        const { filename, migrations } = options;

        const backup = Effect.fn("Database.backup")(
          function* (destination: string) {
            yield* fileSystem.makeDirectory(path.dirname(destination), {
              recursive: true,
            });
            yield* sqlite.backup(destination);
          },
          Effect.mapError(openError(filename, "backup"))
        );

        const applied = yield* Effect.gen(function* () {
          yield* sqlite`PRAGMA foreign_keys = ON`;
          yield* sqlite`PRAGMA synchronous = NORMAL`;

          const ledger = yield* sqlite`
            SELECT 1 AS id FROM sqlite_master WHERE type = 'table' AND name = ${MIGRATIONS_TABLE}
          `.pipe(Effect.flatMap(decodeLatestMigration));

          if (ledger.length === 0) {
            return Option.none();
          }

          const rows = yield* sqlite`
            SELECT MAX(migration_id) AS id FROM ${sqlite(MIGRATIONS_TABLE)}
          `.pipe(Effect.flatMap(decodeLatestMigration));

          return Option.fromNullishOr(rows[0]?.id);
        }).pipe(Effect.mapError(openError(filename, "open")));

        const target = latestKnownMigration(migrations);

        if (
          filename !== ":memory:" &&
          Option.isSome(applied) &&
          applied.value < target
        ) {
          const stamp = DateTime.formatIso(yield* DateTime.now).replaceAll(
            ":",
            "-"
          );

          const destination = path.join(
            path.dirname(filename),
            "backups",
            `cairn-${stamp}-before-${String(target).padStart(4, "0")}.sqlite`
          );

          yield* backup(destination);
          yield* Effect.logInfo("cairn.sqlite backed up before migrating", {
            destination,
            from: applied.value,
            to: target,
          });
        }

        yield* SqliteMigrator.run({
          loader: SqliteMigrator.fromRecord(migrations),
          table: MIGRATIONS_TABLE,
        }).pipe(Effect.mapError(openError(filename, "migrate")));

        return Database.of({ filename, backup });
      })
    ).pipe(
      Layer.provideMerge(SqliteClient.layer({ filename: options.filename })),
      Layer.provide(
        Layer.effectDiscard(
          options.filename === ":memory:"
            ? Effect.void
            : Effect.gen(function* () {
                const fileSystem = yield* FileSystem.FileSystem;

                yield* fileSystem.makeDirectory(
                  path.dirname(options.filename),
                  {
                    recursive: true,
                  }
                );
              }).pipe(Effect.mapError(openError(options.filename, "open")))
        )
      )
    );

  static readonly layerRollingCopy = (copyDir: Option.Option<string>) =>
    Layer.effectDiscard(
      Effect.gen(function* () {
        const database = yield* Database;

        if (database.filename === ":memory:") {
          return;
        }

        yield* startRollingCopy({
          source: database.filename,
          prefix: "cairn-daily-",
          directory: path.join(path.dirname(database.filename), "backups"),
          copyDir,
          copy: (target) =>
            database
              .backup(target)
              .pipe(Effect.andThen(foldIntoOneFile(target))),
        });
      })
    );

  static readonly layer = (options: DatabaseOptions) =>
    Database.layerNoDeps(options).pipe(Layer.provide(NodeServices.layer));

  static readonly layerTest = (migrations: MigrationRecord) =>
    Database.layer({ filename: ":memory:", migrations });
}
