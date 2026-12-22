import { retentionWindows } from "@alchemy.run/domain/DurableObjects";
import type { Retention } from "@alchemy.run/domain/DurableObjects";
import type { ListOptions, ObjectStorage } from "alchemy/Workers/ObjectHost";
import type { CallbackStorage } from "alchemy/Workers/StorageCallbacks";
import {
  Array as Arr,
  Clock,
  Context,
  Effect,
  Option,
  Predicate,
} from "effect";
import { SqlError } from "effect/sql";
import type { SqlClient, Statement } from "effect/sql";

type Sql = SqlClient.SqlClient;

const CANCELLED = JSON.stringify("cancelled");
const PUT_BATCH = 256;
const SWEEP_BATCH = 1000;
const ALARM_BATCH = 64;
const LEASES = ["outbox-lease", "inbox-lease", "drain-lease", "bf:q-lease"];
const FIRING = -1;
const JOB_PREFIX = "cb:";
const DRAINED_QUEUES = ["outbox", "inbox"];
const VIEW_HISTORY = ["entry:", "in:"];

export const InAlarmPass = Context.Reference<boolean>(
  "cairn/domain-sqlite/SqliteObjectStorage/InAlarmPass",
  { defaultValue: () => false }
);

const encode = (value: unknown) => JSON.stringify(value) ?? "null";

const decode = (text: string): unknown => JSON.parse(text);

const dieOnSql = <A, E, R>(
  effect: Effect.Effect<A, E | SqlError.SqlError, R>
) => Effect.catchIf(effect, SqlError.isSqlError, Effect.die);

export const migrate = (sql: Sql) =>
  Effect.gen(function* () {
    yield* sql`CREATE TABLE IF NOT EXISTS alchemy_domain_objects (
      object TEXT NOT NULL,
      key TEXT NOT NULL,
      value TEXT NOT NULL,
      at INTEGER,
      PRIMARY KEY (object, key)
    )`;
    yield* sql`CREATE INDEX IF NOT EXISTS alchemy_domain_objects_at ON alchemy_domain_objects (at)`;
    yield* sql`CREATE TABLE IF NOT EXISTS alchemy_object_alarms (
      object TEXT PRIMARY KEY,
      due INTEGER NOT NULL
    )`;
  }).pipe(Effect.orDie);

export const releaseLeases = (sql: Sql) =>
  sql`DELETE FROM alchemy_domain_objects WHERE ${sql.in("key", LEASES)}`.pipe(
    Effect.asVoid,
    Effect.orDie
  );

const LAST_CODE_POINT = 0x10_ff_ff;
const LAST_BEFORE_SURROGATES = 0xd7_ff;
const FIRST_AFTER_SURROGATES = 0xe0_00;

const followingCodePoint = (point: number) =>
  point === LAST_BEFORE_SURROGATES ? FIRST_AFTER_SURROGATES : point + 1;

export const prefixUpperBound = (prefix: string): string | undefined => {
  const points = Array.from(prefix, (char) => char.codePointAt(0) ?? 0);
  const last = points.findLastIndex((point) => point < LAST_CODE_POINT);
  return last === -1
    ? undefined
    : String.fromCodePoint(
        ...points
          .slice(0, last + 1)
          .map((point, index) =>
            index === last ? followingCodePoint(point) : point
          )
      );
};

const underPrefix = (sql: Sql, prefix: string) => {
  const upper = prefixUpperBound(prefix);
  return upper === undefined
    ? sql`key >= ${prefix}`
    : sql.and([sql`key >= ${prefix}`, sql`key < ${upper}`]);
};

const classOfObject = "substr(object, 1, instr(object, '/') - 1)";

export const makeObjectStorage = (sql: Sql, object: string): ObjectStorage => {
  const putBatches = (entries: ReadonlyArray<readonly [string, unknown]>) =>
    Effect.gen(function* () {
      const at = yield* Clock.currentTimeMillis;
      for (const batch of Arr.chunksOf(entries, PUT_BATCH)) {
        const rows = Arr.map(batch, ([key, value]) => ({
          object,
          key,
          value: encode(value),
          at,
        }));
        yield* sql`INSERT INTO alchemy_domain_objects ${sql.insert(rows)}
          ON CONFLICT (object, key) DO UPDATE SET value = excluded.value, at = excluded.at`;
      }
    });

  const putEntries = (entries: ReadonlyArray<readonly [string, unknown]>) =>
    Effect.orDie(
      entries.length > PUT_BATCH
        ? sql.withTransaction(putBatches(entries))
        : putBatches(entries)
    );

  const deleteKeys = (keys: ReadonlyArray<string>) =>
    keys.length === 0
      ? Effect.succeed(0)
      : sql<{ readonly key: string }>`DELETE FROM alchemy_domain_objects
          WHERE object = ${object} AND ${sql.in("key", keys)} RETURNING key`.pipe(
          Effect.map((rows) => rows.length),
          Effect.orDie
        );

  const list = (options: ListOptions = {}) => {
    const clauses: Array<Statement.Fragment> = [sql`object = ${object}`];
    if (options.prefix !== undefined && options.prefix !== "") {
      clauses.push(underPrefix(sql, options.prefix));
    }
    if (options.start !== undefined) {
      clauses.push(sql`key >= ${options.start}`);
    }
    if (options.startAfter !== undefined) {
      clauses.push(sql`key > ${options.startAfter}`);
    }
    if (options.end !== undefined) {
      clauses.push(sql`key < ${options.end}`);
    }
    const order = options.reverse === true ? sql`DESC` : sql`ASC`;
    const limit =
      options.limit === undefined
        ? sql``
        : sql`LIMIT ${Math.max(0, Math.floor(options.limit))}`;
    return sql<{
      readonly key: string;
      readonly value: string;
    }>`SELECT key, value
      FROM alchemy_domain_objects WHERE ${sql.and(clauses)} ORDER BY key ${order} ${limit}`.pipe(
      Effect.map(
        (rows) =>
          new Map(rows.map((row) => [row.key, decode(row.value)] as const))
      ),
      Effect.orDie
    );
  };

  const storage = {
    get: (key: string) =>
      sql<{ readonly value: string }>`SELECT value FROM alchemy_domain_objects
        WHERE object = ${object} AND key = ${key}`.pipe(
        Effect.map((rows) =>
          rows[0] === undefined ? undefined : decode(rows[0].value)
        ),
        Effect.orDie
      ),
    put: (
      keyOrEntries: string | Readonly<Record<string, unknown>>,
      value?: unknown
    ) =>
      typeof keyOrEntries === "string"
        ? putEntries([[keyOrEntries, value]])
        : putEntries(Object.entries(keyOrEntries)),
    delete: (keys: string | ReadonlyArray<string>) =>
      typeof keys === "string"
        ? Effect.map(deleteKeys([keys]), (count) => count > 0)
        : deleteKeys(keys),
    list,
    transaction: <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      dieOnSql(sql.withTransaction(effect)),
  };
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  return storage as ObjectStorage;
};

const tokenOf = (job: unknown) =>
  Predicate.hasProperty(job, "token") && Predicate.isString(job.token)
    ? Option.some(job.token)
    : Option.none();

interface PassRead {
  readonly key: string;
  readonly token: Option.Option<string>;
}

export const makeCallbackStorage = (
  sql: Sql,
  storage: ObjectStorage,
  object: string
) => {
  let lastRead = Option.none<PassRead>();

  const forget = () => {
    lastRead = Option.none();
  };

  const takeRead = (key: string) => {
    const read = Option.filter(lastRead, (entry) => entry.key === key);
    forget();
    return read;
  };

  const stillHolds = (token: Option.Option<string>) =>
    Option.match(token, {
      onNone: () => sql`json_extract(value, '$.token') IS NULL`,
      onSome: (value) => sql`json_extract(value, '$.token') = ${value}`,
    });

  const putIfStill = Effect.fnUntraced(function* (
    key: string,
    job: unknown,
    token: Option.Option<string>
  ) {
    const at = yield* Clock.currentTimeMillis;
    yield* sql`UPDATE alchemy_domain_objects SET value = ${encode(job)}, at = ${at}
      WHERE object = ${object} AND key = ${key} AND ${stillHolds(token)}`;
  }, Effect.orDie);

  const deleteIfStill = (key: string, token: Option.Option<string>) =>
    sql<{ readonly key: string }>`DELETE FROM alchemy_domain_objects
      WHERE object = ${object} AND key = ${key} AND ${stillHolds(token)}
      RETURNING key`.pipe(
      Effect.map((rows) => rows.length > 0),
      Effect.orDie
    );

  const callbackStorage: CallbackStorage = {
    get: <T>(key: string) =>
      Effect.tap(storage.get<T>(key), (job) =>
        Effect.gen(function* () {
          if (yield* InAlarmPass) {
            lastRead = Option.some({ key, token: tokenOf(job) });
          }
        })
      ),
    put: Effect.fnUntraced(function* (key: string, job: unknown) {
      if (!(yield* InAlarmPass)) {
        return yield* storage.put(key, job);
      }
      const token = Option.match(takeRead(key), {
        onNone: () => tokenOf(job),
        onSome: (read) => read.token,
      });
      return yield* putIfStill(key, job, token);
    }),
    delete: Effect.fnUntraced(function* (key: string) {
      if (!(yield* InAlarmPass)) {
        return yield* storage.delete(key);
      }
      const token = Option.flatMap(takeRead(key), (read) => read.token);
      return yield* deleteIfStill(key, token);
    }),
    list: <T>(options: { readonly prefix: string }) =>
      Effect.gen(function* () {
        if (yield* InAlarmPass) {
          forget();
        }
        return yield* storage.list<T>(options);
      }),
  };

  return {
    storage: callbackStorage,
    alarmPass: <A, E, R>(pass: Effect.Effect<A, E, R>) =>
      pass.pipe(
        Effect.provideService(InAlarmPass, true),
        Effect.ensuring(Effect.sync(forget))
      ),
  };
};

const drainJob = (queue: string) =>
  `${JOB_PREFIX}${encodeURIComponent(`domain:${queue}`)}:drain`;

export const countUndrainedObjects = (sql: Sql) => {
  const undrained = (key: string) => sql`NOT EXISTS (
    SELECT 1 FROM alchemy_domain_objects AS job
    WHERE job.object = staged.object AND job.key = ${key}
  )`;
  const queues = DRAINED_QUEUES.map((queue) =>
    sql.and([underPrefix(sql, `${queue}:`), undrained(drainJob(queue))])
  );
  const projection = sql.and([
    sql`key = 'meta'`,
    sql`json_extract(value, '$.key') IS NOT NULL`,
    sql`json_extract(value, '$.processed') < json_extract(value, '$.accepted')`,
    undrained(drainJob("projection")),
  ]);
  return sql<{
    readonly objects: number;
  }>`SELECT count(DISTINCT object) AS objects
    FROM alchemy_domain_objects AS staged
    WHERE ${sql.or([...queues, projection])}`.pipe(
    Effect.map((rows) => rows[0]?.objects ?? 0),
    Effect.orDie
  );
};

export const makeAlarms = (sql: Sql) => {
  const besides = (excluded: ReadonlyArray<string>) =>
    excluded.length === 0 ? sql`` : sql`AND object NOT IN ${sql.in(excluded)}`;
  return {
    set: (object: string, due: number) =>
      sql`INSERT INTO alchemy_object_alarms (object, due) VALUES (${object}, ${due})
        ON CONFLICT (object) DO UPDATE SET due = CASE
          WHEN alchemy_object_alarms.due = ${FIRING} THEN excluded.due
          ELSE min(alchemy_object_alarms.due, excluded.due)
        END`.pipe(Effect.asVoid, Effect.orDie),
    get: (object: string, firing: boolean) =>
      sql<{ readonly due: number }>`SELECT due FROM alchemy_object_alarms
        WHERE object = ${object}`.pipe(
        Effect.map((rows) => {
          const due = rows[0]?.due;
          return due === undefined || (firing && due === FIRING) ? null : due;
        }),
        Effect.orDie
      ),
    soonest: (
      classes: ReadonlyArray<string>,
      excluded: ReadonlyArray<string>
    ) =>
      classes.length === 0
        ? Effect.succeed([])
        : sql<{
            readonly object: string;
            readonly due: number;
          }>`SELECT object, due
            FROM alchemy_object_alarms
            WHERE ${sql.literal(classOfObject)} IN ${sql.in(classes)} ${besides(excluded)}
            ORDER BY due LIMIT ${ALARM_BATCH}`.pipe(Effect.orDie),
    startFiring: (object: string) =>
      sql`UPDATE alchemy_object_alarms SET due = ${FIRING} WHERE object = ${object}`.pipe(
        Effect.asVoid,
        Effect.orDie
      ),
    finishFiring: (object: string) =>
      sql`DELETE FROM alchemy_object_alarms WHERE object = ${object} AND due = ${FIRING}`.pipe(
        Effect.asVoid,
        Effect.orDie
      ),
    rebuild: sql
      .withTransaction(
        Effect.gen(function* () {
          yield* sql`DELETE FROM alchemy_object_alarms WHERE due = ${FIRING}`;
          yield* sql`INSERT INTO alchemy_object_alarms (object, due)
            SELECT object, min(json_extract(value, '$.due'))
            FROM alchemy_domain_objects
            WHERE ${underPrefix(sql, JOB_PREFIX)}
              AND json_extract(value, '$.due') IS NOT NULL
            GROUP BY object
            ON CONFLICT (object) DO UPDATE
              SET due = min(alchemy_object_alarms.due, excluded.due)`;
        })
      )
      .pipe(Effect.orDie),
  };
};

export type Alarms = ReturnType<typeof makeAlarms>;

export interface ViewHistory {
  readonly unreadViews: ReadonlyArray<string>;
  readonly keptMillis: number;
}

export const sweep = (
  sql: Sql,
  retention: Retention,
  { unreadViews, keptMillis }: ViewHistory
) =>
  Effect.gen(function* () {
    const windows = retentionWindows(retention);
    const now = yield* Clock.currentTimeMillis;
    const kinds = [
      { prefix: "receipt:", kept: windows.receipts, only: sql`` },
      { prefix: "decided:", kept: windows.receipts, only: sql`` },
      { prefix: "seen:", kept: windows.deliveries, only: sql`` },
      {
        prefix: "scheduled:",
        kept: windows.cancelled,
        only: sql`AND value = ${CANCELLED}`,
      },
      ...(unreadViews.length === 0
        ? []
        : VIEW_HISTORY.map((prefix) => ({
            prefix,
            kept: keptMillis,
            only: sql`AND ${sql.or(
              unreadViews.flatMap((view) => [
                sql`object GLOB ${`${view}/*`}`,
                sql`object GLOB ${`${view}V[0-9]*/*`}`,
              ])
            )}`,
          }))),
    ];
    for (const { prefix, kept, only } of kinds) {
      if (kept === undefined) {
        continue;
      }
      let deleted = SWEEP_BATCH;
      while (deleted === SWEEP_BATCH) {
        const rows = yield* sql<{
          readonly key: string;
        }>`DELETE FROM alchemy_domain_objects
          WHERE rowid IN (
            SELECT rowid FROM alchemy_domain_objects
            WHERE at < ${now - kept} AND ${underPrefix(sql, prefix)} ${only}
            LIMIT ${SWEEP_BATCH}
          ) RETURNING key`;
        deleted = rows.length;
      }
    }
  });
