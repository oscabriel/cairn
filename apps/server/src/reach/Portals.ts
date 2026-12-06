import path from "node:path";

import type { ThreadId } from "@cairn/protocol/Ids";
import {
  DEFAULT_PORTAL_TTL_HOURS,
  MAX_OPEN_PORTALS,
  PortalRow,
} from "@cairn/protocol/Reach";
import type { PortalId, PortalStopReason } from "@cairn/protocol/Reach";
import {
  Clock,
  Context,
  DateTime,
  Duration,
  Effect,
  FiberSet,
  FileSystem,
  Layer,
  Option,
  Predicate,
  Random,
  Schedule,
  Schema,
} from "effect";
import { SqlClient } from "effect/sql";
import type { SqlError } from "effect/sql";

import { threadProcessEnv } from "../brain/Arms.ts";
import { PorchClient } from "./PorchClient.ts";
import type { PorchError } from "./PorchClient.ts";
import { PortalUnits } from "./PortalUnits.ts";
import type { PortalUnitError } from "./PortalUnits.ts";
import {
  isPorchNotSetUp,
  ReachStatus,
  unlessPorchNotSetUp,
} from "./ReachStatus.ts";

export interface PortalConfig {
  readonly unitPrefix: string;
  readonly firstPort: number;
  readonly lastPort: number;
  readonly openingGrace: Duration.Duration;
  readonly sweepEvery: Duration.Duration;
  readonly probeEvery: Duration.Duration;
  readonly env: Readonly<Record<string, string>>;
}

const INHERITED = ["PATH", "LANG", "LC_ALL", "LC_CTYPE", "TZ"] as const;

export const MAX_READY_TIMEOUT = Duration.minutes(2);

const DEFAULT_PORTAL_CONFIG: PortalConfig = {
  unitPrefix: "cairn-portal-",
  firstPort: 3100,
  lastPort: 3699,
  openingGrace: Duration.sum(MAX_READY_TIMEOUT, Duration.minutes(1)),
  sweepEvery: Duration.minutes(1),
  probeEvery: Duration.millis(250),
  env: {},
};

export const PortalSettings = Context.Reference<PortalConfig>(
  "cairn/server/reach/PortalSettings",
  { defaultValue: () => DEFAULT_PORTAL_CONFIG }
);

export const portalSettingsLayer = (
  source: Readonly<Record<string, string | undefined>>
) => {
  const allowed = threadProcessEnv(source);

  return Layer.succeed(PortalSettings, {
    ...DEFAULT_PORTAL_CONFIG,
    env: Object.fromEntries(
      INHERITED.flatMap((name) =>
        allowed[name] === undefined ? [] : [[name, allowed[name]]]
      )
    ),
  });
};

export const PortalStep = Schema.Literals([
  "row",
  "porch",
  "unit",
  "probe",
  "open",
  "close-row",
  "close-unit",
  "close-porch",
]);

export type PortalStep = typeof PortalStep.Type;

export interface PortalFaultHooks {
  after(step: PortalStep): Effect.Effect<void>;
}

export const PortalFaults = Context.Reference<PortalFaultHooks>(
  "cairn/server/reach/PortalFaults",
  { defaultValue: () => ({ after: () => Effect.void }) }
);

const decodeStep = Schema.decodeUnknownOption(PortalStep);

export const portalFaultStep = (spec: string): Option.Option<PortalStep> =>
  spec.startsWith("portal:after-")
    ? decodeStep(spec.slice("portal:after-".length))
    : Option.none();

export const judgePortalFaults = (spec: string, marker: string) =>
  Layer.effect(
    PortalFaults,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;

      return Option.match(portalFaultStep(spec), {
        onNone: (): PortalFaultHooks => ({ after: () => Effect.void }),
        onSome: (target): PortalFaultHooks => ({
          after: (step) =>
            Effect.gen(function* () {
              if (
                step !== target ||
                (yield* fs
                  .exists(marker)
                  .pipe(Effect.orElseSucceed(() => true)))
              ) {
                return;
              }

              const written = yield* fs.writeFileString(marker, step).pipe(
                Effect.as(true),
                Effect.catchTag("PlatformError", (cause) =>
                  Effect.logError("judge fault marker not written").pipe(
                    Effect.annotateLogs({
                      event: "judge_fault_skipped",
                      fault: spec,
                      marker,
                      cause: cause.message,
                    }),
                    Effect.as(false)
                  )
                )
              );

              if (!written) {
                return;
              }

              yield* Effect.logWarning("judge fault fired").pipe(
                Effect.annotateLogs({ event: "judge_fault", fault: spec })
              );
              yield* Effect.sync(() => {
                process.kill(process.pid, "SIGKILL");
              });
            }),
        }),
      });
    })
  );

export const PortalErrorReason = Schema.Literals([
  "taken",
  "limit",
  "not-ready",
  "no-port",
  "not-found",
  "removed",
  "unit",
  "store",
  "bad-input",
]);

export type PortalErrorReason = typeof PortalErrorReason.Type;

export class PortalError extends Schema.TaggedError<PortalError>()(
  "PortalError",
  {
    message: Schema.String,
    operation: Schema.String,
    reason: PortalErrorReason,
    portal: Schema.String,
    retryable: Schema.Boolean,
    cause: Schema.optional(Schema.Defect()),
  }
) {}

const fail = (
  operation: string,
  reason: PortalErrorReason,
  portal: string,
  message: string,
  cause: Option.Option<unknown> = Option.none()
) =>
  new PortalError({
    message,
    operation,
    reason,
    portal,
    retryable: reason === "store" || reason === "not-ready",
    cause: Option.getOrUndefined(cause),
  });

const StoredPortal = Schema.Struct({
  id: Schema.String,
  thread_id: Schema.String,
  name: Schema.String,
  url: Schema.String,
  port: Schema.OptionFromNullOr(Schema.Int),
  command: Schema.String,
  cwd: Schema.String,
  state: Schema.Literals(["opening", "open", "stopped", "removed"]),
  arms: Schema.Literals(["host", "stone"]),
  unit: Schema.String,
  ttl_hours: Schema.Int,
  opened_at: Schema.Int,
  expires_at: Schema.Int,
  stopped_at: Schema.NullOr(Schema.Int),
  stop_reason: Schema.NullOr(
    Schema.Literals(["closed", "expired", "exited", "lost"])
  ),
  updated_at: Schema.Int,
});

type StoredPortal = typeof StoredPortal.Type;

const decodeStored = Schema.decodeUnknownEffect(Schema.Array(StoredPortal));

const decodeRow = Schema.decodeUnknownEffect(Schema.toType(PortalRow));

const at = (millis: number) => DateTime.makeUnsafe(millis);

const rowOf = (stored: StoredPortal) =>
  decodeRow({
    id: stored.id,
    threadId: stored.thread_id,
    name: stored.name,
    url: stored.url,
    port: stored.port,
    command: stored.command,
    cwd: stored.cwd,
    state: stored.state,
    arms: stored.arms,
    ttlHours: stored.ttl_hours,
    openedAt: at(stored.opened_at),
    expiresAt: at(stored.expires_at),
    stoppedAt: Option.map(Option.fromNullOr(stored.stopped_at), at),
    stopReason: Option.fromNullOr(stored.stop_reason),
  });

const PART_CHARS = 30;

const slugOf = (text: string, fallback: string) => {
  const slug = text
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/gu, "-")
    .replaceAll(/^-+|-+$/gu, "")
    .slice(0, PART_CHARS)
    .replaceAll(/-+$/gu, "");

  return slug === "" ? fallback : slug;
};

export const portalName = (label: string, project: string) =>
  `${slugOf(label, "main")}--${slugOf(project, "project")}`;

const PORTAL_NAME =
  /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?--[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/u;

export const isPortalName = (name: string) =>
  name.length <= 63 && PORTAL_NAME.test(name);

const COMMAND_CHARS = 4096;

const MAX_TTL_HOURS = 72;

const JOURNAL_LINES = 40;

const CLAIM_ATTEMPTS = 4;

const storeFailure =
  (operation: string, portal: string) =>
  (cause: SqlError.SqlError | Schema.SchemaError) =>
    fail(
      operation,
      "store",
      portal,
      `Portals could not read or write the portals row for ${portal} during ${operation}: ${cause.message}. Nothing else changed; retry.`,
      Option.some(cause)
    );

const unitFailure =
  (operation: string, portal: string) => (cause: PortalUnitError) =>
    fail(
      operation,
      "unit",
      portal,
      `${cause.message} (portal ${portal}, ${operation}).`,
      Option.some(cause)
    );

const refuseInput = (input: OpenInput) => {
  const refuse = (message: string) =>
    Effect.fail(fail("open", "bad-input", input.name, message));

  if (!isPortalName(input.name)) {
    return refuse(
      `${input.name} is not a portal name: one DNS label of lowercase letters, digits and dashes, at most 63 characters, holding "--".`
    );
  }

  if (!path.isAbsolute(input.cwd)) {
    return refuse(`The folder ${input.cwd} is not an absolute path.`);
  }

  if (input.command.trim() === "" || input.command.length > COMMAND_CHARS) {
    return refuse(
      `A portal's command must be 1 to ${String(COMMAND_CHARS)} characters.`
    );
  }

  if (
    !Number.isInteger(input.ttlHours) ||
    input.ttlHours < 1 ||
    input.ttlHours > MAX_TTL_HOURS
  ) {
    return refuse(
      `A portal lives 1 to ${String(MAX_TTL_HOURS)} whole hours (default ${String(DEFAULT_PORTAL_TTL_HOURS)}); ${String(input.ttlHours)} is not one.`
    );
  }

  return Effect.void;
};

const query = (
  operation: string,
  portal: string,
  statement: Effect.Effect<ReadonlyArray<unknown>, SqlError.SqlError>
) =>
  statement.pipe(
    Effect.flatMap(decodeStored),
    Effect.mapError(storeFailure(operation, portal))
  );

const write = (
  operation: string,
  portal: string,
  statement: Effect.Effect<unknown, SqlError.SqlError>
) =>
  statement.pipe(
    Effect.asVoid,
    Effect.mapError(storeFailure(operation, portal))
  );

const writeIf = (
  operation: string,
  portal: string,
  statement: Effect.Effect<ReadonlyArray<unknown>, SqlError.SqlError>
) =>
  statement.pipe(
    Effect.map((rows) => rows.length > 0),
    Effect.catchTag("SqlError", (cause) =>
      Predicate.isTagged(cause.reason, "UniqueViolation")
        ? Effect.succeed(false)
        : Effect.fail(storeFailure(operation, portal)(cause))
    )
  );

const portOf = (operation: string, stored: StoredPortal) =>
  Effect.fromOption(stored.port).pipe(
    Effect.mapError(() =>
      fail(
        operation,
        "store",
        stored.name,
        `The portals row of ${stored.name} holds no port, which a host portal must. Close it and open it again.`
      )
    )
  );

const toRow = (operation: string, stored: StoredPortal) =>
  rowOf(stored).pipe(Effect.mapError(storeFailure(operation, stored.name)));

export interface OpenInput {
  readonly threadId: ThreadId;
  readonly name: string;
  readonly command: string;
  readonly cwd: string;
  readonly ttlHours: number;
  readonly readyPath: string;
  readonly readyTimeout: Duration.Duration;
}

export const DEFAULT_READY_TIMEOUT = Duration.seconds(60);

export interface PortalRepairReport {
  readonly opened: number;
  readonly stopped: number;
  readonly closed: number;
  readonly unitsStopped: number;
  readonly porchesRemoved: number;
  readonly porchesRestored: number;
}

const NO_REPAIRS: PortalRepairReport = {
  opened: 0,
  stopped: 0,
  closed: 0,
  unitsStopped: 0,
  porchesRemoved: 0,
  porchesRestored: 0,
};

type PortalFailure = PortalError | PorchError;

export class Portals extends Context.Service<
  Portals,
  {
    open(input: OpenInput): Effect.Effect<PortalRow, PortalFailure>;
    start(portalId: PortalId): Effect.Effect<PortalRow, PortalFailure>;
    close(portalId: PortalId): Effect.Effect<PortalRow, PortalFailure>;
    list(
      threadId: Option.Option<ThreadId>
    ): Effect.Effect<ReadonlyArray<PortalRow>, PortalError>;
    readonly reconcile: Effect.Effect<PortalRepairReport, PortalFailure>;
    readonly sweep: Effect.Effect<PortalRepairReport, PortalFailure>;
    readonly startSweeper: Effect.Effect<void>;
    readonly stopSweeper: Effect.Effect<void>;
  }
>()("cairn/server/reach/Portals") {
  static readonly layerNoDeps = Layer.effect(
    Portals,
    Effect.gen(function* () {
      const porch = yield* PorchClient;
      const units = yield* PortalUnits;
      const sql = yield* SqlClient.SqlClient;
      const settings = yield* PortalSettings;
      const faults = yield* PortalFaults;
      const sweeper = yield* FiberSet.make();
      const porchStatus = yield* ReachStatus;
      let sweeping = false;

      const removePorch = (name: string) =>
        porch.remove(name).pipe(
          Effect.asVoid,
          Effect.catchTag("PorchError", (failure) =>
            failure.reason === "missing" ? Effect.void : Effect.fail(failure)
          )
        );

      const byId = (operation: string, id: string) =>
        Effect.map(
          query(operation, id, sql`SELECT * FROM portals WHERE id = ${id}`),
          (rows) => Option.fromUndefinedOr(rows[0])
        );

      const liveByName = (operation: string, name: string) =>
        Effect.map(
          query(
            operation,
            name,
            sql`SELECT * FROM portals WHERE name = ${name} AND state <> 'removed'`
          ),
          (rows) => Option.fromUndefinedOr(rows[0])
        );

      const mustGet = (operation: string, id: string) =>
        Effect.gen(function* () {
          const found = yield* byId(operation, id);

          if (Option.isNone(found)) {
            return yield* fail(
              operation,
              "store",
              id,
              `The portals row ${id} vanished during ${operation}. Retry.`
            );
          }

          return found.value;
        });

      const heldPorts = (operation: string, except: string) =>
        Effect.map(
          query(
            operation,
            except,
            sql`SELECT * FROM portals WHERE state <> 'removed' AND port IS NOT NULL AND id <> ${except}`
          ),
          (rows) => new Set(rows.flatMap((row) => Option.toArray(row.port)))
        );

      const pickPort = Effect.fnUntraced(function* (
        operation: string,
        portal: string,
        except: string,
        preferred: Option.Option<number>
      ) {
        const held = yield* heldPorts(operation, except);
        const candidates: Array<number> = Option.toArray(preferred);

        for (
          let port = settings.firstPort;
          port <= settings.lastPort;
          port += 1
        ) {
          candidates.push(port);
        }

        for (const port of candidates) {
          if (!held.has(port) && (yield* units.portFree(port))) {
            return port;
          }
        }

        return yield* fail(
          operation,
          "no-port",
          portal,
          `Every port from ${String(settings.firstPort)} to ${String(settings.lastPort)} is held, so ${portal} has none. Close a portal or stop what holds those ports, then retry.`
        );
      });

      const refuseOverLimit = Effect.fnUntraced(function* (
        operation: string,
        portal: string,
        except: string
      ) {
        const live = yield* query(
          operation,
          portal,
          sql`SELECT * FROM portals WHERE state IN ('opening', 'open') AND id <> ${except} ORDER BY opened_at ASC`
        );

        const [oldest] = live;

        if (live.length >= MAX_OPEN_PORTALS && oldest !== undefined) {
          return yield* fail(
            operation,
            "limit",
            portal,
            `${String(MAX_OPEN_PORTALS)} portals are already open, the most this brain keeps. Close one first; the oldest is ${oldest.name} (${oldest.url}).`
          );
        }

        return yield* Effect.void;
      });

      const mintId = Effect.gen(function* () {
        const high = yield* Random.nextIntBetween(0, 0xff_ff_ff_ff);
        const low = yield* Random.nextIntBetween(0, 0xff_ff_ff_ff);

        return `${high.toString(16).padStart(8, "0")}${low.toString(16).padStart(8, "0")}`;
      });

      const liveCount = (except: string) =>
        sql`(SELECT COUNT(*) FROM portals WHERE state IN ('opening', 'open') AND id <> ${except})`;

      const claim = Effect.fnUntraced(function* (
        input: OpenInput,
        url: string
      ): Effect.fn.Return<
        {
          readonly stored: StoredPortal;
          readonly done: boolean;
          readonly samePort: boolean;
        },
        PortalFailure
      > {
        for (let attempt = 1; attempt <= CLAIM_ATTEMPTS; attempt += 1) {
          const held = yield* liveByName("open", input.name);
          const now = yield* Clock.currentTimeMillis;
          const expiresAt = now + input.ttlHours * 3_600_000;

          if (Option.isSome(held)) {
            const row = held.value;

            if (row.thread_id !== input.threadId) {
              return yield* fail(
                "open",
                "taken",
                input.name,
                `Another thread's portal is named ${input.name}. Pick another name, or close that portal first.`
              );
            }

            if (
              row.state === "opening" &&
              row.command === input.command &&
              row.cwd === input.cwd
            ) {
              const renewed = yield* writeIf(
                "open",
                input.name,
                sql`
                  UPDATE portals SET updated_at = ${now}
                  WHERE id = ${row.id} AND state = 'opening' AND updated_at = ${row.updated_at}
                  RETURNING id
                `
              );

              if (renewed) {
                return {
                  stored: yield* mustGet("open", row.id),
                  done: false,
                  samePort: true,
                };
              }

              continue;
            }

            if (row.state === "opening") {
              const changed = yield* writeIf(
                "open",
                input.name,
                sql`
                  UPDATE portals SET command = ${input.command}, cwd = ${input.cwd},
                    updated_at = ${now}
                  WHERE id = ${row.id} AND state = 'opening' AND updated_at = ${row.updated_at}
                  RETURNING id
                `
              );

              if (!changed) {
                continue;
              }

              yield* units
                .stop(row.unit)
                .pipe(Effect.mapError(unitFailure("open", input.name)));

              return {
                stored: yield* mustGet("open", row.id),
                done: false,
                samePort: true,
              };
            }

            if (
              row.state === "open" &&
              (yield* units
                .isActive(row.unit)
                .pipe(Effect.mapError(unitFailure("open", input.name))))
            ) {
              return { stored: row, done: true, samePort: true };
            }

            yield* refuseOverLimit("open", input.name, row.id);

            const port = yield* pickPort("open", input.name, row.id, row.port);

            if (!Option.contains(row.port, port)) {
              yield* removePorch(row.name);
            }

            const restarted = yield* writeIf(
              "open",
              input.name,
              sql`
                UPDATE portals SET
                  state = 'opening', port = ${port}, command = ${input.command}, cwd = ${input.cwd},
                  ttl_hours = ${input.ttlHours}, opened_at = ${now}, expires_at = ${expiresAt},
                  stopped_at = NULL, stop_reason = NULL, updated_at = ${now}
                WHERE id = ${row.id} AND state = ${row.state} AND updated_at = ${row.updated_at}
                  AND ${liveCount(row.id)} < ${MAX_OPEN_PORTALS}
                RETURNING id
              `
            );

            if (restarted) {
              return {
                stored: yield* mustGet("open", row.id),
                done: false,
                samePort: Option.contains(row.port, port),
              };
            }

            continue;
          }

          yield* refuseOverLimit("open", input.name, "");

          const id = yield* mintId;
          const port = yield* pickPort("open", input.name, id, Option.none());

          const inserted = yield* writeIf(
            "open",
            input.name,
            sql`
              INSERT INTO portals (
                id, thread_id, name, url, port, command, cwd, state, arms, unit, ttl_hours,
                opened_at, expires_at, updated_at
              )
              SELECT
                ${id}, ${input.threadId}, ${input.name}, ${url}, ${port}, ${input.command},
                ${input.cwd}, 'opening', 'host', ${`${settings.unitPrefix}${id}`},
                ${input.ttlHours}, ${now}, ${expiresAt}, ${now}
              WHERE ${liveCount("")} < ${MAX_OPEN_PORTALS}
              RETURNING id
            `
          );

          if (inserted) {
            return {
              stored: yield* mustGet("open", id),
              done: false,
              samePort: false,
            };
          }
        }

        return yield* fail(
          "open",
          "store",
          input.name,
          `Opening ${input.name} lost the race for a name or port ${String(CLAIM_ATTEMPTS)} times. Retry.`
        );
      });

      const register = Effect.fnUntraced(function* (
        operation: string,
        stored: StoredPortal
      ) {
        const upstream = `http://127.0.0.1:${String(yield* portOf(operation, stored))}`;

        yield* porch.add(stored.name, upstream).pipe(
          Effect.catchTag("PorchError", (failure) =>
            failure.reason === "exists"
              ? porch.remove(stored.name).pipe(
                  Effect.catchTag("PorchError", (removal) =>
                    removal.reason === "missing"
                      ? Effect.void
                      : Effect.fail(removal)
                  ),
                  Effect.andThen(porch.add(stored.name, upstream))
                )
              : Effect.fail(failure)
          )
        );
      });

      const launch = Effect.fnUntraced(function* (
        stored: StoredPortal,
        domain: string
      ) {
        const toUnit = unitFailure("open", stored.name);

        if (yield* units.isActive(stored.unit).pipe(Effect.mapError(toUnit))) {
          return;
        }

        const host = `${stored.name}.${domain}`;
        const port = yield* portOf("open", stored);

        yield* units
          .start({
            unit: stored.unit,
            cwd: stored.cwd,
            command: stored.command,
            env: {
              ...settings.env,
              PORT: String(port),
              HOST: "127.0.0.1",
              PORCH_HOST: host,
              PORCH_URL: stored.url,
              __VITE_ADDITIONAL_SERVER_ALLOWED_HOSTS: host,
            },
            lifetime: Duration.millis(
              Math.max(
                1000,
                stored.expires_at - (yield* Clock.currentTimeMillis)
              )
            ),
          })
          .pipe(Effect.mapError(toUnit));
      });

      const awaitReady = Effect.fnUntraced(function* (
        stored: StoredPortal,
        readyPath: string,
        timeout: Duration.Duration
      ) {
        const port = yield* portOf("open", stored);

        const deadline =
          (yield* Clock.currentTimeMillis) + Duration.toMillis(timeout);

        const notReady = (why: string) =>
          Effect.gen(function* () {
            const journal = yield* units.journal(stored.unit, JOURNAL_LINES);

            return yield* fail(
              "open",
              "not-ready",
              stored.name,
              `The portal ${stored.name} ${why}, so it is not open. Its row stays opening: fix the command and open it again, or close it. The unit's last lines:\n${journal === "" ? "(none)" : journal}`
            );
          });

        for (;;) {
          if (yield* units.answers(port, readyPath)) {
            return yield* Effect.void;
          }

          const running = yield* units
            .isActive(stored.unit)
            .pipe(Effect.mapError(unitFailure("open", stored.name)));

          if (!running) {
            return yield* notReady(
              `exited before it answered on port ${String(port)}`
            );
          }

          if ((yield* Clock.currentTimeMillis) >= deadline) {
            return yield* notReady(
              `did not answer on port ${String(port)} within ${Duration.format(timeout)}`
            );
          }

          yield* Effect.sleep(settings.probeEvery);
        }
      });

      const open = Effect.fn("Portals.open")(function* (input: OpenInput) {
        yield* Effect.annotateCurrentSpan({ portal: input.name });
        yield* refuseInput(input);

        const machine = yield* porch.machine;
        const url = `https://${input.name}.${machine.domain}`;

        const claimed = yield* claim(input, url);

        if (claimed.done) {
          return yield* toRow("open", claimed.stored);
        }

        const { stored } = claimed;

        yield* faults.after("row");

        const porched =
          claimed.samePort &&
          (yield* porch.list).some((row) => row.name === stored.name);

        if (!porched) {
          yield* register("open", stored);
        }

        yield* faults.after("porch");
        yield* launch(stored, machine.domain);
        yield* faults.after("unit");
        yield* awaitReady(stored, input.readyPath, input.readyTimeout);
        yield* faults.after("probe");

        const now = yield* Clock.currentTimeMillis;

        yield* write(
          "open",
          input.name,
          sql`UPDATE portals SET state = 'open', updated_at = ${now} WHERE id = ${stored.id} AND state = 'opening'`
        );

        const opened = yield* mustGet("open", stored.id);

        if (opened.state !== "open") {
          yield* units
            .stop(opened.unit)
            .pipe(Effect.mapError(unitFailure("open", input.name)));

          return yield* fail(
            "open",
            "not-ready",
            input.name,
            `The portal ${input.name} was ${opened.state} by a close or a sweep while it opened. Open it again.`
          );
        }

        yield* faults.after("open");

        yield* Effect.logInfo("portal open").pipe(
          Effect.annotateLogs({
            event: "portal_open",
            portal: opened.id,
            name: opened.name,
            port: Option.getOrNull(opened.port),
          })
        );

        return yield* toRow("open", opened);
      });

      const start = Effect.fn("Portals.start")(function* (portalId: PortalId) {
        const found = yield* byId("start", portalId);

        if (Option.isNone(found)) {
          return yield* fail(
            "start",
            "not-found",
            portalId,
            `No portal ${portalId}. Open a new one.`
          );
        }

        const row = found.value;

        if (row.state === "removed") {
          return yield* fail(
            "start",
            "removed",
            portalId,
            `The portal ${row.name} was closed for good. Open a new one.`
          );
        }

        return yield* open({
          threadId: (yield* toRow("start", row)).threadId,
          name: row.name,
          command: row.command,
          cwd: row.cwd,
          ttlHours: row.ttl_hours,
          readyPath: "/",
          readyTimeout: DEFAULT_READY_TIMEOUT,
        });
      });

      const markStopped = (
        operation: string,
        stored: StoredPortal,
        reason: PortalStopReason
      ) =>
        Effect.gen(function* () {
          const now = yield* Clock.currentTimeMillis;

          const changed = yield* writeIf(
            operation,
            stored.name,
            sql`
              UPDATE portals SET state = 'stopped', stopped_at = ${now}, stop_reason = ${reason},
                updated_at = ${now}
              WHERE id = ${stored.id} AND state = ${stored.state}
                AND updated_at = ${stored.updated_at}
              RETURNING id
            `
          );

          if (changed) {
            yield* Effect.logInfo("portal stopped").pipe(
              Effect.annotateLogs({
                event: "portal_stopped",
                portal: stored.id,
                name: stored.name,
                reason,
              })
            );
          }

          return changed;
        });

      const markOpen = (operation: string, stored: StoredPortal) =>
        Effect.gen(function* () {
          const now = yield* Clock.currentTimeMillis;

          return yield* writeIf(
            operation,
            stored.name,
            sql`
              UPDATE portals SET state = 'open', updated_at = ${now}
              WHERE id = ${stored.id} AND state = 'opening' AND updated_at = ${stored.updated_at}
              RETURNING id
            `
          );
        });

      const closeStored = (operation: string, stored: StoredPortal) =>
        Effect.gen(function* () {
          if (stored.state !== "removed") {
            const now = yield* Clock.currentTimeMillis;

            yield* write(
              operation,
              stored.name,
              sql`
                UPDATE portals SET state = 'removed', stopped_at = COALESCE(stopped_at, ${now}),
                  stop_reason = 'closed', updated_at = ${now}
                WHERE id = ${stored.id} AND state <> 'removed'
              `
            );
          }

          yield* faults.after("close-row");
          yield* units
            .stop(stored.unit)
            .pipe(Effect.mapError(unitFailure(operation, stored.name)));
          yield* faults.after("close-unit");

          if (Option.isNone(yield* liveByName(operation, stored.name))) {
            yield* removePorch(stored.name);
          }

          yield* faults.after("close-porch");

          if (stored.state !== "removed") {
            yield* Effect.logInfo("portal closed").pipe(
              Effect.annotateLogs({
                event: "portal_closed",
                portal: stored.id,
                name: stored.name,
              })
            );
          }

          return yield* toRow(operation, yield* mustGet(operation, stored.id));
        });

      const close = Effect.fn("Portals.close")(function* (portalId: PortalId) {
        const found = yield* byId("close", portalId);

        if (Option.isNone(found)) {
          return yield* fail(
            "close",
            "not-found",
            portalId,
            `No portal ${portalId}; nothing to close.`
          );
        }

        return yield* closeStored("close", found.value);
      });

      const list = Effect.fn("Portals.list")(function* (
        threadId: Option.Option<ThreadId>
      ) {
        const stored = yield* Option.match(threadId, {
          onNone: () =>
            query(
              "list",
              "*",
              sql`SELECT * FROM portals WHERE state <> 'removed' ORDER BY opened_at DESC`
            ),
          onSome: (thread) =>
            query(
              "list",
              thread,
              sql`SELECT * FROM portals WHERE thread_id = ${thread} AND state <> 'removed' ORDER BY opened_at DESC`
            ),
        });

        return yield* Effect.forEach(stored, (row) => toRow("list", row));
      });

      const answersOn = (row: StoredPortal) =>
        Option.match(row.port, {
          onNone: () => Effect.succeed(false),
          onSome: (port) => units.answers(port, "/"),
        });

      const liveRows = (operation: string) =>
        query(
          operation,
          "*",
          sql`SELECT * FROM portals WHERE state IN ('opening', 'open') ORDER BY opened_at ASC`
        );

      const reconcile = Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis;
        const grace = Duration.toMillis(settings.openingGrace);
        let opened = 0;
        let stopped = 0;

        for (const row of yield* liveRows("reconcile")) {
          const toUnit = unitFailure("reconcile", row.name);

          const active = yield* units
            .isActive(row.unit)
            .pipe(Effect.mapError(toUnit));

          const pastGrace = row.updated_at + grace <= now;

          if (row.expires_at <= now) {
            if (yield* markStopped("reconcile", row, "expired")) {
              yield* units.stop(row.unit).pipe(Effect.mapError(toUnit));
              stopped += 1;
            }
          } else if (row.state === "open") {
            if (!active && (yield* markStopped("reconcile", row, "lost"))) {
              stopped += 1;
            }
          } else if (active && (yield* answersOn(row))) {
            if (yield* markOpen("reconcile", row)) {
              opened += 1;
            }
          } else if (
            pastGrace &&
            (yield* markStopped("reconcile", row, "lost"))
          ) {
            yield* units.stop(row.unit).pipe(Effect.mapError(toUnit));
            stopped += 1;
          }
        }

        const live = new Set(
          (yield* liveRows("reconcile")).map((row) => row.unit)
        );

        const strays = (yield* units
          .list(settings.unitPrefix)
          .pipe(
            Effect.mapError(unitFailure("reconcile", settings.unitPrefix))
          )).filter((unit) => !live.has(unit));

        for (const unit of strays) {
          yield* units
            .stop(unit)
            .pipe(Effect.mapError(unitFailure("reconcile", unit)));
        }

        const kept = yield* query(
          "reconcile",
          "*",
          sql`SELECT * FROM portals WHERE state <> 'removed'`
        );

        const named = new Set(kept.map((row) => row.name));

        const listed = yield* unlessPorchNotSetUp(
          porchStatus,
          "portal reconcile",
          porch.list
        );

        if (Option.isNone(listed)) {
          const report: PortalRepairReport = {
            ...NO_REPAIRS,
            opened,
            stopped,
            unitsStopped: strays.length,
          };

          yield* Effect.logInfo("portals reconciled").pipe(
            Effect.annotateLogs({
              event: "portal_reconcile",
              porch: "not set up",
              ...report,
            })
          );

          return report;
        }

        yield* porchStatus.porchReady;

        const registered = listed.value;
        const present = new Set(registered.map((row) => row.name));

        const porches = registered.filter(
          (row) =>
            row.kind === "service" &&
            isPortalName(row.name) &&
            !named.has(row.name)
        );

        for (const row of porches) {
          yield* removePorch(row.name);
        }

        const unporched = kept.filter(
          (row) => Option.isSome(row.port) && !present.has(row.name)
        );

        for (const row of unporched) {
          yield* register("reconcile", row);
        }

        const report: PortalRepairReport = {
          ...NO_REPAIRS,
          opened,
          stopped,
          unitsStopped: strays.length,
          porchesRemoved: porches.length,
          porchesRestored: unporched.length,
        };

        yield* Effect.logInfo("portals reconciled").pipe(
          Effect.annotateLogs({ event: "portal_reconcile", ...report })
        );

        return report;
      }).pipe(Effect.withSpan("Portals.reconcile"));

      const sweep = Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis;
        const grace = Duration.toMillis(settings.openingGrace);
        let opened = 0;
        let stopped = 0;

        for (const row of yield* liveRows("sweep")) {
          const toUnit = unitFailure("sweep", row.name);

          if (row.expires_at <= now) {
            if (yield* markStopped("sweep", row, "expired")) {
              yield* units.stop(row.unit).pipe(Effect.mapError(toUnit));
              stopped += 1;
            }

            continue;
          }

          if (row.state === "opening" && row.updated_at + grace > now) {
            continue;
          }

          const active = yield* units
            .isActive(row.unit)
            .pipe(Effect.mapError(toUnit));

          if (!active) {
            if (yield* markStopped("sweep", row, "exited")) {
              stopped += 1;
            }
          } else if (row.state === "opening") {
            if (yield* answersOn(row)) {
              if (yield* markOpen("sweep", row)) {
                opened += 1;
              }
            } else if (yield* markStopped("sweep", row, "lost")) {
              yield* units.stop(row.unit).pipe(Effect.mapError(toUnit));
              stopped += 1;
            }
          }
        }

        const orphaned = yield* query(
          "sweep",
          "*",
          sql`
            SELECT portals.* FROM portals JOIN threads ON threads.id = portals.thread_id
            WHERE portals.state <> 'removed'
              AND (threads.archived_at IS NOT NULL OR threads.deleted_at IS NOT NULL)
          `
        );

        for (const row of orphaned) {
          yield* closeStored("sweep", row);
        }

        return { ...NO_REPAIRS, opened, stopped, closed: orphaned.length };
      }).pipe(Effect.withSpan("Portals.sweep"));

      const sweepLogged = sweep.pipe(
        Effect.tap((report) =>
          report.opened + report.stopped + report.closed === 0
            ? Effect.void
            : Effect.logInfo("portals swept").pipe(
                Effect.annotateLogs({ event: "portal_sweep", ...report })
              )
        ),
        Effect.catchTag("PorchError", (failure) =>
          isPorchNotSetUp(failure)
            ? porchStatus.porchNotSetUp("portal sweep", failure)
            : Effect.fail(failure)
        ),
        Effect.catchCause((cause) =>
          Effect.logWarning("portal sweep failed").pipe(
            Effect.annotateLogs({
              event: "portal_sweep_failed",
              cause: String(cause),
            })
          )
        )
      );

      const startSweeper = Effect.gen(function* () {
        if (sweeping) {
          return;
        }

        sweeping = true;

        yield* FiberSet.run(
          sweeper,
          Effect.repeat(
            Effect.sleep(settings.sweepEvery).pipe(Effect.andThen(sweepLogged)),
            Schedule.forever
          )
        );
      });

      const stopSweeper = Effect.gen(function* () {
        sweeping = false;
        yield* FiberSet.clear(sweeper);

        const left = yield* liveRows("close").pipe(
          Effect.orElseSucceed((): ReadonlyArray<StoredPortal> => [])
        );

        yield* Effect.logInfo("portal sweep stopped").pipe(
          Effect.annotateLogs({
            event: "portal_sweep_stopped",
            portalsLeftRunning: left.length,
          })
        );
      });

      return Portals.of({
        open,
        start,
        close,
        list,
        reconcile,
        sweep,
        startSweeper,
        stopSweeper,
      });
    })
  ).pipe(Layer.provideMerge(ReachStatus.layer));

  static readonly layer = this.layerNoDeps.pipe(
    Layer.provide(PorchClient.layer),
    Layer.provide(PortalUnits.layer)
  );
}
