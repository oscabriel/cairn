import path from "node:path";

import { makePlatform } from "@alchemy.run/domain/DurableObjects";
import type { Retention } from "@alchemy.run/domain/DurableObjects";
import { Platform } from "@alchemy.run/domain/Platform";
import { SqliteClient } from "@effect/sql-sqlite-node";
import {
  Cause,
  Context,
  Duration,
  Effect,
  Layer,
  Schedule,
  Schema,
} from "effect";
import { SecureRandom } from "effect/crypto";
import { Reactivity } from "effect/reactivity";
import type { SqlClient } from "effect/sql";
import type { WorkflowEngine } from "effect/workflow";

import { makeObjectHost } from "./SqliteObjectHost.ts";
import {
  countUndrainedObjects,
  makeAlarms,
  migrate,
  releaseLeases,
  sweep,
} from "./SqliteObjectStorage.ts";
import { layerWorkflowEngine } from "./SqliteWorkflowEngine.ts";

export type { Retention } from "@alchemy.run/domain/DurableObjects";

export interface DomainSqliteOptions {
  readonly domainPath: string;
  readonly workflowsPath: string;
  readonly retention?: Retention;
  readonly sweepInterval?: Duration.Input;
  readonly unreadViews?: ReadonlyArray<string>;
  readonly viewHistory?: Duration.Input;
}

export class DomainSqliteBackup extends Context.Service<
  DomainSqliteBackup,
  { readonly backupTo: (destination: string) => Effect.Effect<void> }
>()("cairn/domain-sqlite/DomainSqliteBackup") {}

export class DomainSqliteInUse extends Schema.TaggedError<DomainSqliteInUse>()(
  "DomainSqliteInUse",
  {
    message: Schema.String,
    domainPath: Schema.String,
    holder: Schema.Literals(["this process", "another process"]),
  }
) {}

const inUse = (domainPath: string, holder: DomainSqliteInUse["holder"]) =>
  new DomainSqliteInUse({
    message: `DomainSqlite could not open ${domainPath}: ${holder} already holds it. Close that host before opening the domain again.`,
    domainPath,
    holder,
  });

const openDomains = new Set<string>();

const claimDomain = (domainPath: string) =>
  Effect.acquireRelease(
    Effect.suspend(() => {
      const resolved = path.resolve(domainPath);
      if (openDomains.has(resolved)) {
        return Effect.die(inUse(domainPath, "this process"));
      }
      openDomains.add(resolved);
      return Effect.succeed(resolved);
    }),
    (resolved) =>
      Effect.sync(() => {
        openDomains.delete(resolved);
      })
  );

const holdExclusively = (sql: SqlClient.SqlClient) =>
  Effect.gen(function* () {
    yield* sql.unsafe("PRAGMA locking_mode = EXCLUSIVE");
    yield* sql.unsafe("BEGIN EXCLUSIVE");
    yield* sql.unsafe("COMMIT");
  });

const openDomain = (domainPath: string) =>
  Effect.gen(function* () {
    yield* claimDomain(domainPath);
    const sql = yield* SqliteClient.make({ filename: domainPath });
    yield* holdExclusively(sql);
    return sql;
  }).pipe(
    Effect.catchReason("SqlError", "LockTimeoutError", () =>
      Effect.die(inUse(domainPath, "another process"))
    ),
    Effect.orDie
  );

const layerPlatform = (options: DomainSqliteOptions) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const sql = yield* openDomain(options.domainPath);
      yield* migrate(sql);
      yield* releaseLeases(sql);
      const undrained = yield* countUndrainedObjects(sql);
      if (undrained > 0) {
        yield* Effect.logWarning(
          `Domain SQLite boot found ${undrained} objects holding staged domain outbox, policy inbox or domain projection rows with no drain job to deliver them. Each object's rows move only when it next schedules a drain: an aggregate when its next command commits, a view, policy or domain projection when its next event is delivered. An object that receives no more events, such as a domain projection of an earlier generation, keeps its rows; find them by object in alchemy_domain_objects in domain.sqlite.`
        );
      }
      const { host, started } = yield* makeObjectHost(sql, makeAlarms(sql));
      yield* sweep(sql, options.retention ?? {}, {
        unreadViews: options.unreadViews ?? [],
        keptMillis: Duration.toMillis(options.viewHistory ?? Duration.days(1)),
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning(
            "Domain SQLite retention sweep failed",
            Cause.pretty(cause)
          )
        ),
        Effect.repeat(
          Schedule.spaced(options.sweepInterval ?? Duration.hours(1))
        ),
        Effect.forkScoped
      );
      const platformLayer = Layer.effect(
        Platform,
        Effect.gen(function* () {
          const platform = yield* Platform;
          return Platform.of({
            ...platform,
            model: (hosted) =>
              Effect.map(platform.model(hosted), (modelHost) => ({
                ...modelHost,
                start: (targets, planOf, backfill) =>
                  Effect.andThen(
                    modelHost.start?.(targets, planOf, backfill) ?? Effect.void,
                    started
                  ),
              })),
          });
        })
      ).pipe(Layer.provide(makePlatform(host, { retention: false })));
      const backupLayer = Layer.succeed(DomainSqliteBackup, {
        backupTo: (destination) =>
          Effect.asVoid(sql`VACUUM INTO ${destination}`).pipe(Effect.orDie),
      });
      return Layer.merge(platformLayer, backupLayer);
    })
  );

export const layer = (
  options: DomainSqliteOptions
): Layer.Layer<
  | Platform
  | WorkflowEngine.WorkflowEngine
  | SecureRandom.SecureRandom
  | DomainSqliteBackup
> =>
  Layer.mergeAll(
    layerPlatform(options),
    layerWorkflowEngine(options.workflowsPath)
  ).pipe(
    Layer.provideMerge(SecureRandom.layerWebCrypto),
    Layer.provide(Reactivity.layer)
  );
