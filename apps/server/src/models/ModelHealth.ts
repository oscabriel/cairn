import type { AssistantMessage } from "@earendil-works/pi-ai";
import {
  Clock,
  Context,
  Data,
  DateTime,
  Effect,
  Layer,
  Option,
  Ref,
  Schema,
  Semaphore,
} from "effect";
import { SqlClient } from "effect/sql";

import { usageLimitOf } from "../brain/RunFailure.ts";
import { Database } from "../db/Database.ts";
import { DatabaseLive } from "../db/DatabaseLive.ts";
import { migrations } from "../db/Migrations.ts";

export const STREAK = 3;

export const STREAK_WINDOW_MS = 5 * 60_000;

export const TRANSIENT_HOLD_MS = 15 * 60_000;

export const UNSTATED_LIMIT_MS = 60 * 60_000;

const KNOWN: ReadonlySet<string> = new Set([
  "invalid_grant",
  "invalid_token",
  "invalid_client",
  "invalid_request",
  "invalid_api_key",
  "unauthorized_client",
  "access_denied",
  "authentication_error",
  "permission_error",
  "insufficient_quota",
  "rate_limit_error",
  "rate_limit_exceeded",
  "usage_limit_reached",
  "usage_not_included",
  "subscription_sharing_usage_limit_exceeded",
  "subscription_sharing_workplace_individual_usage_limit_exceeded",
  "GoUsageLimitError",
  "FreeUsageLimitError",
  "overloaded_error",
  "api_error",
  "server_error",
  "not_found_error",
  "model_not_found",
  "invalid_request_error",
  "context_length_exceeded",
  "request_too_large",
  "unauthorized",
  "forbidden",
  "expired",
  "revoked",
  "overloaded",
  "timeout",
  "terminated",
  "aborted",
  "quota",
  "unavailable",
  "billing",
  "usage_limit",
  "no_api_key",
  "no_account_id",
  "refresh_failed",
  "out_of_budget",
  "ECONNREFUSED",
  "ECONNRESET",
  "ENOTFOUND",
  "ETIMEDOUT",
  "EAI_AGAIN",
]);

const PHRASES: ReadonlyArray<readonly [pattern: RegExp, word: string]> = [
  [/\bno api key for provider\b/iu, "no_api_key"],
  [/\bfailed to extract accountid\b/iu, "no_account_id"],
  [/\b(?:oauth|token) refresh failed\b/iu, "refresh_failed"],
  [/\bout of budget\b/iu, "out_of_budget"],
];

const KNOWN_LOWER: ReadonlyMap<string, string> = new Map(
  [...KNOWN].map((word) => [word.toLowerCase(), word])
);

const STATUS =
  /^\s*(?<lead>[45]\d\d)\b|\b(?:status|http)[\s:=(]*(?<named>[45]\d\d)\b|\((?<paren>[45]\d\d)\)/iu;

const MAX_PARTS = 5;

export const sanitizeError = (message: string): string => {
  const parts: Array<string> = [];
  const status = STATUS.exec(message)?.groups;
  const code = status?.lead ?? status?.named ?? status?.paren;

  if (code !== undefined) {
    parts.push(code);
  }

  for (const [pattern, word] of PHRASES) {
    if (pattern.test(message)) {
      parts.push(word);
    }
  }

  for (const word of message.split(/[^A-Za-z_]+/u)) {
    if (parts.length >= MAX_PARTS) {
      break;
    }

    const known = KNOWN_LOWER.get(word.toLowerCase());

    if (known !== undefined && !parts.includes(known)) {
      parts.push(known);
    }
  }

  return parts.length === 0 ? "request failed" : parts.join(" ");
};

const AUTH: ReadonlySet<string> = new Set([
  "401",
  "403",
  "invalid_grant",
  "invalid_token",
  "invalid_client",
  "invalid_api_key",
  "unauthorized_client",
  "access_denied",
  "authentication_error",
  "permission_error",
  "unauthorized",
  "forbidden",
  "expired",
  "revoked",
  "no_api_key",
  "no_account_id",
  "refresh_failed",
]);

const ACCOUNT_LIMIT: ReadonlySet<string> = new Set([
  "insufficient_quota",
  "out_of_budget",
  "billing",
]);

const CAPACITY: ReadonlySet<string> = new Set([
  "429",
  "529",
  "overloaded_error",
  "overloaded",
  "rate_limit_error",
  "rate_limit_exceeded",
  "quota",
]);

const REQUEST: ReadonlySet<string> = new Set([
  "400",
  "404",
  "413",
  "422",
  "invalid_request",
  "invalid_request_error",
  "context_length_exceeded",
  "model_not_found",
  "not_found_error",
  "request_too_large",
]);

const LIMIT_WORDS: ReadonlySet<string> = new Set([
  ...ACCOUNT_LIMIT,
  "usage_limit",
  "usage_limit_reached",
  "usage_not_included",
  "subscription_sharing_usage_limit_exceeded",
  "subscription_sharing_workplace_individual_usage_limit_exceeded",
  "GoUsageLimitError",
  "FreeUsageLimitError",
]);

export type FailureKind =
  | "limit"
  | "auth"
  | "capacity"
  | "request"
  | "transient";

export const failureKind = (message: string, at: DateTime.Utc): FailureKind => {
  if (Option.isSome(usageLimitOf(message, at))) {
    return "limit";
  }

  const parts = sanitizeError(message).split(" ");

  if (parts.some((part) => AUTH.has(part))) {
    return "auth";
  }

  if (parts.some((part) => ACCOUNT_LIMIT.has(part))) {
    return "limit";
  }

  if (parts.some((part) => CAPACITY.has(part))) {
    return "capacity";
  }

  if (parts.some((part) => REQUEST.has(part))) {
    return "request";
  }

  return "transient";
};

export interface HealthLimit {
  readonly at: number;
  readonly until: Option.Option<number>;
}

export interface HealthRecord {
  readonly lastOk: Option.Option<number>;
  readonly lastFail: Option.Option<number>;
  readonly lastAuth: Option.Option<number>;
  readonly transient: ReadonlyArray<number>;
  readonly limit: Option.Option<HealthLimit>;
  readonly error: Option.Option<string>;
  readonly resetAt: Option.Option<number>;
}

export const EMPTY_HEALTH: HealthRecord = {
  lastOk: Option.none(),
  lastFail: Option.none(),
  lastAuth: Option.none(),
  transient: [],
  limit: Option.none(),
  error: Option.none(),
  resetAt: Option.none(),
};

export type HealthOutcome = Data.TaggedEnum<{
  Succeeded: { readonly at: DateTime.Utc };
  Failed: { readonly at: DateTime.Utc; readonly message: string };
}>;

export const HealthOutcome = Data.taggedEnum<HealthOutcome>();

export type HealthState = "unknown" | "ok" | "limited" | "failing";

const newest = (a: Option.Option<number>, b: Option.Option<number>) => {
  if (Option.isNone(a)) {
    return b;
  }

  if (Option.isNone(b)) {
    return a;
  }

  return Option.some(Math.max(a.value, b.value));
};

const after = (time: number, since: Option.Option<number>) =>
  Option.isNone(since) || time > since.value;

const forAll = <A>(option: Option.Option<A>, predicate: (a: A) => boolean) =>
  Option.isNone(option) || predicate(option.value);

const errorOf = (kind: FailureKind, message: string) => {
  const words = sanitizeError(message);

  if (kind !== "limit") {
    return words;
  }

  const parts = words === "request failed" ? [] : words.split(" ");

  return parts.some((part) => LIMIT_WORDS.has(part))
    ? words
    : ["usage_limit", ...parts].slice(0, MAX_PARTS).join(" ");
};

const applyFailure = (
  record: HealthRecord,
  failedAt: DateTime.Utc,
  message: string
): HealthRecord => {
  const at = DateTime.toEpochMillis(failedAt);
  const kind = failureKind(message, failedAt);
  const isNewest = after(at, record.lastFail);

  const limit: Option.Option<HealthLimit> =
    kind === "limit" && forAll(record.limit, (current) => at >= current.at)
      ? Option.some({
          at,
          until: Option.map(
            Option.flatMap(
              usageLimitOf(message, failedAt),
              (found) => found.resetAt
            ),
            DateTime.toEpochMillis
          ),
        })
      : record.limit;

  return {
    lastOk: record.lastOk,
    lastFail: newest(record.lastFail, Option.some(at)),
    lastAuth:
      kind === "auth"
        ? newest(record.lastAuth, Option.some(at))
        : record.lastAuth,
    transient:
      kind === "transient"
        ? [...new Set([...record.transient, at])]
            .toSorted((a, b) => a - b)
            .slice(-STREAK)
        : record.transient,
    limit,
    error: isNewest ? Option.some(errorOf(kind, message)) : record.error,
    resetAt: record.resetAt,
  };
};

export const applyOutcome = (
  record: HealthRecord,
  outcome: HealthOutcome
): HealthRecord =>
  Option.exists(
    record.resetAt,
    (resetAt) => DateTime.toEpochMillis(outcome.at) < resetAt
  )
    ? record
    : HealthOutcome.$match(outcome, {
        Succeeded: (success) => ({
          ...record,
          lastOk: newest(
            record.lastOk,
            Option.some(DateTime.toEpochMillis(success.at))
          ),
        }),
        Failed: (failure) => applyFailure(record, failure.at, failure.message),
      });

export const healthState = (record: HealthRecord, now: number): HealthState => {
  if (Option.exists(record.lastAuth, (at) => after(at, record.lastOk))) {
    return "failing";
  }

  if (
    Option.exists(
      record.limit,
      (limit) =>
        after(limit.at, record.lastOk) &&
        now < Option.getOrElse(limit.until, () => limit.at + UNSTATED_LIMIT_MS)
    )
  ) {
    return "limited";
  }

  const streak = record.transient.filter((at) => after(at, record.lastOk));

  if (streak.length >= STREAK) {
    const recent = streak.slice(-STREAK);
    const first = recent[0] ?? 0;
    const last = recent.at(-1) ?? 0;

    if (last - first <= STREAK_WINDOW_MS && now < last + TRANSIENT_HOLD_MS) {
      return "failing";
    }
  }

  return Option.isSome(record.lastOk) ? "ok" : "unknown";
};

const resetHealth = (record: HealthRecord, at: number): HealthRecord => ({
  ...EMPTY_HEALTH,
  resetAt: newest(record.resetAt, Option.some(at)),
});

const heard = (record: HealthRecord) =>
  Option.isSome(record.lastOk) || Option.isSome(record.lastFail);

export const outcomeOfResponse = (
  message: Pick<
    AssistantMessage,
    "provider" | "stopReason" | "errorMessage" | "timestamp"
  >
): Option.Option<readonly [provider: string, outcome: HealthOutcome]> => {
  const at = DateTime.makeUnsafe(message.timestamp);

  if (message.stopReason === "aborted") {
    return Option.none();
  }

  if (message.stopReason === "error") {
    return Option.some([
      message.provider,
      HealthOutcome.Failed({ at, message: message.errorMessage ?? "" }),
    ]);
  }

  return Option.some([message.provider, HealthOutcome.Succeeded({ at })]);
};

export interface ProviderHealth {
  readonly provider: string;
  readonly state: HealthState;
  readonly limitedUntil: Option.Option<DateTime.Utc>;
  readonly lastOk: Option.Option<DateTime.Utc>;
  readonly error: Option.Option<string>;
}

export class ModelHealthError extends Schema.TaggedError<ModelHealthError>()(
  "ModelHealthError",
  {
    message: Schema.String,
    operation: Schema.Literals([
      "ModelHealth.load",
      "ModelHealth.record",
      "ModelHealth.reset",
    ]),
    provider: Schema.optionalKey(Schema.String),
    cause: Schema.Defect(),
  }
) {}

const Row = Schema.Struct({
  provider_id: Schema.String,
  last_ok: Schema.NullOr(Schema.Int),
  last_fail: Schema.NullOr(Schema.Int),
  last_auth: Schema.NullOr(Schema.Int),
  transient_json: Schema.fromJsonString(Schema.Array(Schema.Int)),
  limited_at: Schema.NullOr(Schema.Int),
  limited_until: Schema.NullOr(Schema.Int),
  error: Schema.NullOr(Schema.String),
  reset_at: Schema.NullOr(Schema.Int),
});

const decodeRow = Schema.decodeUnknownEffect(Row);

const encodeTransient = Schema.encodeSync(
  Schema.fromJsonString(Schema.Array(Schema.Int))
);

const recordOfRow = (row: typeof Row.Type): HealthRecord => ({
  lastOk: Option.fromNullOr(row.last_ok),
  lastFail: Option.fromNullOr(row.last_fail),
  lastAuth: Option.fromNullOr(row.last_auth),
  transient: row.transient_json.toSorted((a, b) => a - b).slice(-STREAK),
  limit: Option.map(Option.fromNullOr(row.limited_at), (at) => ({
    at,
    until: Option.fromNullOr(row.limited_until),
  })),
  error: Option.map(Option.fromNullOr(row.error), sanitizeError),
  resetAt: Option.fromNullOr(row.reset_at),
});

const reportOf = (
  provider: string,
  record: HealthRecord,
  now: number
): ProviderHealth => {
  const state = healthState(record, now);

  return {
    provider,
    state,
    limitedUntil:
      state === "limited"
        ? Option.flatMap(record.limit, (limit) =>
            Option.map(limit.until, (until) => DateTime.makeUnsafe(until))
          )
        : Option.none(),
    lastOk: Option.map(record.lastOk, (at) => DateTime.makeUnsafe(at)),
    error: record.error,
  };
};

export class ModelHealth extends Context.Service<
  ModelHealth,
  {
    record(
      provider: string,
      outcome: HealthOutcome
    ): Effect.Effect<void, ModelHealthError>;
    stateOf(provider: string): Effect.Effect<ProviderHealth>;
    readonly all: Effect.Effect<ReadonlyArray<ProviderHealth>>;
    reset(provider: string): Effect.Effect<void, ModelHealthError>;
  }
>()("cairn/server/models/ModelHealth") {
  static readonly layerNoDeps = Layer.effect(
    ModelHealth,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;

      const rows = yield* sql`SELECT * FROM model_health`.pipe(
        Effect.mapError(
          (cause) =>
            new ModelHealthError({
              message:
                "ModelHealth.load could not read the model_health table. The brain did not start; check cairn.sqlite.",
              operation: "ModelHealth.load",
              cause,
            })
        )
      );

      const loaded = new Map<string, HealthRecord>();

      for (const raw of rows) {
        const row = yield* decodeRow(raw).pipe(
          Effect.asSome,
          Effect.catchTag("SchemaError", () =>
            Effect.logWarning("stored model health no longer decodes").pipe(
              Effect.annotateLogs({ event: "model_health_reset" }),
              Effect.as(Option.none<typeof Row.Type>())
            )
          )
        );

        if (Option.isSome(row)) {
          loaded.set(row.value.provider_id, recordOfRow(row.value));
        }
      }

      const records =
        yield* Ref.make<ReadonlyMap<string, HealthRecord>>(loaded);

      const writes = yield* Semaphore.make(1);

      const store = Effect.fnUntraced(function* (
        current: ReadonlyMap<string, HealthRecord>,
        provider: string,
        next: HealthRecord,
        now: number
      ) {
        yield* sql`
          INSERT INTO model_health (
            provider_id, last_ok, last_fail, last_auth, transient_json,
            limited_at, limited_until, error, reset_at, updated_at
          ) VALUES (
            ${provider},
            ${Option.getOrNull(next.lastOk)},
            ${Option.getOrNull(next.lastFail)},
            ${Option.getOrNull(next.lastAuth)},
            ${encodeTransient(next.transient)},
            ${Option.getOrNull(Option.map(next.limit, (limit) => limit.at))},
            ${Option.getOrNull(Option.flatMap(next.limit, (limit) => limit.until))},
            ${Option.getOrNull(next.error)},
            ${Option.getOrNull(next.resetAt)},
            ${now}
          )
          ON CONFLICT (provider_id) DO UPDATE SET
            last_ok = excluded.last_ok,
            last_fail = excluded.last_fail,
            last_auth = excluded.last_auth,
            transient_json = excluded.transient_json,
            limited_at = excluded.limited_at,
            limited_until = excluded.limited_until,
            error = excluded.error,
            reset_at = excluded.reset_at,
            updated_at = excluded.updated_at
        `;

        yield* Ref.set(records, new Map(current).set(provider, next));
      });

      const record = Effect.fn("ModelHealth.record")(
        function* (provider: string, outcome: HealthOutcome) {
          yield* writes.withPermits(1)(
            Effect.gen(function* () {
              const current = yield* Ref.get(records);

              const next = applyOutcome(
                current.get(provider) ?? EMPTY_HEALTH,
                outcome
              );

              yield* store(
                current,
                provider,
                next,
                yield* Clock.currentTimeMillis
              );
            })
          );
        },
        (effect, provider) =>
          effect.pipe(
            Effect.catchTag("SqlError", (cause) =>
              Effect.fail(
                new ModelHealthError({
                  message: `ModelHealth.record could not store the health of provider ${provider}. The stored and in-memory records are unchanged; the next outcome writes again.`,
                  operation: "ModelHealth.record",
                  provider,
                  cause,
                })
              )
            )
          )
      );

      const stateOf = Effect.fn("ModelHealth.stateOf")(function* (
        provider: string
      ) {
        const now = yield* Clock.currentTimeMillis;
        const current = yield* Ref.get(records);

        return reportOf(provider, current.get(provider) ?? EMPTY_HEALTH, now);
      });

      const all = Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis;
        const current = yield* Ref.get(records);

        return [...current.entries()]
          .filter(([, health]) => heard(health))
          .toSorted(([a], [b]) => a.localeCompare(b))
          .map(([provider, health]) => reportOf(provider, health, now));
      }).pipe(Effect.withSpan("ModelHealth.all"));

      const reset = Effect.fn("ModelHealth.reset")(
        function* (provider: string) {
          yield* writes.withPermits(1)(
            Effect.gen(function* () {
              const current = yield* Ref.get(records);
              const now = yield* Clock.currentTimeMillis;

              yield* store(
                current,
                provider,
                resetHealth(current.get(provider) ?? EMPTY_HEALTH, now),
                now
              );
            })
          );
        },
        (effect, provider) =>
          effect.pipe(
            Effect.catchTag("SqlError", (cause) =>
              Effect.fail(
                new ModelHealthError({
                  message: `ModelHealth.reset could not forget the health of provider ${provider}. The stored and in-memory records are unchanged; reset again.`,
                  operation: "ModelHealth.reset",
                  provider,
                  cause,
                })
              )
            )
          )
      );

      return ModelHealth.of({ record, stateOf, all, reset });
    })
  );

  static readonly layerTest = ModelHealth.layerNoDeps.pipe(
    Layer.provide(Database.layerTest(migrations))
  );
}

export const ModelHealthLive = ModelHealth.layerNoDeps.pipe(
  Layer.provide(DatabaseLive)
);
