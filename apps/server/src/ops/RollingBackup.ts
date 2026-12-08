import path from "node:path";
import { DatabaseSync } from "node:sqlite";

import { DomainSqliteBackup } from "@cairn/domain-sqlite/DomainSqlite";
import {
  Context,
  DateTime,
  Duration,
  Effect,
  FileSystem,
  Layer,
  Option,
  Schedule,
  Schema,
} from "effect";

import { BrainConfig } from "../config/BrainConfig.ts";

export const BACKUP_STORES = ["domain", "workflows", "brain"] as const;

export type BackupStore = (typeof BACKUP_STORES)[number];

export const BACKUP_KEEP = 3;

export const BACKUP_INTERVAL = Duration.hours(24);

export const BACKUP_CHECK_EVERY = Duration.hours(1);

export const BackupStatus = Schema.Literals([
  "written",
  "fresh",
  "missing",
  "held",
  "failed",
]);

export type BackupStatus = typeof BackupStatus.Type;

export interface StoreBackup {
  readonly store: BackupStore;
  readonly status: BackupStatus;
  readonly file: Option.Option<string>;
  readonly detail: Option.Option<string>;
}

export interface BackupReport {
  readonly at: string;
  readonly stores: ReadonlyArray<StoreBackup>;
}

export class BackupFailed extends Schema.TaggedError<BackupFailed>()(
  "BackupFailed",
  { message: Schema.String, store: Schema.String }
) {}

export const backupPrefix = (store: BackupStore): string => `${store}-daily-`;

export const stampOf = (now: DateTime.Utc): string =>
  DateTime.formatIso(now).replaceAll(/[-:]/gu, "").replace(/\.\d+/u, "");

export const backupNameOf = (store: BackupStore, now: DateTime.Utc): string =>
  `${backupPrefix(store)}${stampOf(now)}.sqlite`;

export const isBackupOf = (store: BackupStore, name: string): boolean =>
  name.startsWith(backupPrefix(store)) && name.endsWith(".sqlite");

const quoted = (file: string): string => `'${file.replaceAll("'", "''")}'`;

export const vacuumInto = (source: string, target: string) =>
  Effect.try({
    try: () => {
      const db = new DatabaseSync(source, { readOnly: true });

      try {
        db.exec(`VACUUM INTO ${quoted(target)}`);
      } finally {
        db.close();
      }
    },
    catch: (cause) =>
      new BackupFailed({
        message: `Could not copy ${source}: ${String(cause)}.`,
        store: path.basename(source),
      }),
  });

export type BackupPass = "boot" | "live";

export type LiveDomainBackup = Option.Option<DomainSqliteBackup["Service"]>;

export class RollingBackup extends Context.Service<
  RollingBackup,
  {
    backupNow(domain: LiveDomainBackup): Effect.Effect<BackupReport>;
    runPass(
      pass: BackupPass,
      force: boolean,
      domain: LiveDomainBackup
    ): Effect.Effect<BackupReport>;
  }
>()("cairn/server/ops/RollingBackup") {
  static readonly layerNoSchedule = Layer.effect(
    RollingBackup,
    Effect.gen(function* () {
      const config = yield* BrainConfig;
      const fs = yield* FileSystem.FileSystem;
      const { paths } = config;
      const sources: Readonly<Record<BackupStore, string>> = {
        domain: paths.domain,
        workflows: paths.workflows,
        brain: paths.brain,
      };

      const backupsIn = (dir: string, store: BackupStore) =>
        Effect.map(fs.readDirectory(dir), (names): ReadonlyArray<string> =>
          names.filter((name) => isBackupOf(store, name)).toSorted()
        );

      const newestAge = (store: BackupStore, now: DateTime.Utc) =>
        Effect.gen(function* () {
          const newest = (yield* backupsIn(paths.backups, store)).at(-1);

          if (newest === undefined) {
            return Option.none<number>();
          }

          const info = yield* fs.stat(path.join(paths.backups, newest));

          return Option.map(
            info.mtime,
            (mtime) => DateTime.toEpochMillis(now) - mtime.getTime()
          );
        });

      const prune = (dir: string, store: BackupStore) =>
        Effect.gen(function* () {
          const all = yield* backupsIn(dir, store);

          yield* Effect.forEach(
            all.slice(0, Math.max(0, all.length - BACKUP_KEEP)),
            (name) => fs.remove(path.join(dir, name)),
            { discard: true }
          );
        });

      const copyOut = (store: BackupStore, file: string) =>
        Option.match(config.backupCopyDir, {
          onNone: () => Effect.void,
          onSome: (dir) =>
            Effect.gen(function* () {
              yield* fs.makeDirectory(dir, { recursive: true, mode: 0o700 });
              yield* fs.copyFile(file, path.join(dir, path.basename(file)));
              yield* prune(dir, store);
            }).pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning("could not copy a backup off-box", cause)
              )
            ),
        });

      const copyInto = (
        store: BackupStore,
        pass: BackupPass,
        domain: LiveDomainBackup,
        target: string
      ): Option.Option<Effect.Effect<void, BackupFailed>> => {
        if (store !== "domain" || pass === "boot") {
          return Option.some(vacuumInto(sources[store], target));
        }

        return Option.map(domain, (live) => live.backupTo(target));
      };

      const backupStore = (
        store: BackupStore,
        pass: BackupPass,
        force: boolean,
        domain: LiveDomainBackup,
        now: DateTime.Utc
      ): Effect.Effect<StoreBackup> =>
        Effect.gen(function* () {
          const source = sources[store];

          if (!(yield* fs.exists(source))) {
            return {
              store,
              status: "missing",
              file: Option.none(),
              detail: Option.none(),
            } satisfies StoreBackup;
          }

          const target = path.join(paths.backups, backupNameOf(store, now));
          const partial = `${target}.partial`;
          const copy = copyInto(store, pass, domain, partial);

          if (Option.isNone(copy)) {
            return {
              store,
              status: "held",
              file: Option.none(),
              detail: Option.some(
                "The running brain holds an exclusive lock on the domain store and offered no live backup; it is backed up at the next boot."
              ),
            } satisfies StoreBackup;
          }

          const age = yield* newestAge(store, now);

          if (
            !force &&
            Option.exists(
              age,
              (millis) => millis < Duration.toMillis(BACKUP_INTERVAL)
            )
          ) {
            return {
              store,
              status: "fresh",
              file: Option.none(),
              detail: Option.none(),
            } satisfies StoreBackup;
          }

          if (yield* fs.exists(partial)) {
            yield* fs.remove(partial);
          }

          yield* copy.value.pipe(
            Effect.andThen(fs.rename(partial, target)),
            Effect.onError(() =>
              fs
                .remove(partial, { force: true })
                .pipe(
                  Effect.catchCause((cause) =>
                    Effect.logWarning(
                      "could not remove a failed backup's partial copy",
                      cause
                    ).pipe(Effect.annotateLogs({ store, partial }))
                  )
                )
            )
          );
          yield* fs.chmod(target, 0o600);
          yield* prune(paths.backups, store);
          yield* copyOut(store, target);

          return {
            store,
            status: "written",
            file: Option.some(target),
            detail: Option.none(),
          } satisfies StoreBackup;
        }).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("a store backup failed", cause).pipe(
              Effect.annotateLogs({ store }),
              Effect.as<StoreBackup>({
                store,
                status: "failed",
                file: Option.none(),
                detail: Option.some("The copy failed; see the brain log."),
              })
            )
          )
        );

      const runPass = (
        pass: BackupPass,
        force: boolean,
        domain: LiveDomainBackup
      ) =>
        Effect.gen(function* () {
          const now = yield* DateTime.now;

          yield* fs
            .makeDirectory(paths.backups, { recursive: true, mode: 0o700 })
            .pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning(
                  "could not create the backups directory",
                  cause
                )
              )
            );

          const stores = yield* Effect.forEach(BACKUP_STORES, (store) =>
            backupStore(store, pass, force, domain, now)
          );
          const report = { at: DateTime.formatIso(now), stores };

          yield* Effect.logInfo("backup pass finished").pipe(
            Effect.annotateLogs({
              event: "backup_pass",
              pass,
              written: stores.filter((entry) => entry.status === "written")
                .length,
            })
          );

          return report;
        });

      return RollingBackup.of({
        backupNow: (domain) => runPass("live", true, domain),
        runPass,
      });
    })
  );

  static readonly bootPass = Layer.effectDiscard(
    Effect.gen(function* () {
      const backup = yield* RollingBackup;

      yield* backup.runPass("boot", false, Option.none());
    })
  );

  static readonly schedule = Layer.effectDiscard(
    Effect.gen(function* () {
      const backup = yield* RollingBackup;
      const domain = yield* Effect.serviceOption(DomainSqliteBackup);

      yield* backup
        .runPass("live", false, domain)
        .pipe(
          Effect.repeat(Schedule.spaced(BACKUP_CHECK_EVERY)),
          Effect.delay(BACKUP_CHECK_EVERY),
          Effect.forkScoped
        );
    })
  );
}
