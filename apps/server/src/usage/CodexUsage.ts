import { PROBE_EVERY, STALE_PROBE } from "@cairn/bridge/ClaudeUsage";
import type {
  PlanWindow,
  ProviderUsage,
  UsageReading,
} from "@cairn/protocol/Usage";
import {
  Clock,
  Context,
  DateTime,
  Deferred,
  Duration,
  Effect,
  Layer,
  Option,
  Ref,
  Result,
  Schema,
  Stream,
  SubscriptionRef,
} from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";

import { CodexAccess } from "../models/CodexAccess.ts";
import type { CodexCredential } from "../models/CodexAccess.ts";
import { CODEX_PROVIDER } from "../models/CredentialStore.ts";
import { UNSTATED_LIMIT_MS } from "../models/ModelHealth.ts";

export const CODEX_USAGE_URL = "https://chatgpt.com/backend-api/wham/usage";

export const READ_TIMEOUT = Duration.seconds(10);

export const MAX_BODY_BYTES = 1024 * 1024;

export const USER_AGENT = "cairn";

const MAX_WINDOW_SECONDS = 366 * 24 * 60 * 60;

const MAX_RESET_SECONDS = 10_000_000_000;

const SESSION_MINS = 5 * 60;

const WEEK_MINS = 7 * 24 * 60;

const WhamWindow = Schema.Struct({
  used_percent: Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0)),
  limit_window_seconds: Schema.Int.check(
    Schema.isGreaterThan(0),
    Schema.isLessThanOrEqualTo(MAX_WINDOW_SECONDS),
    Schema.isMultipleOf(60)
  ),
  reset_at: Schema.optionalKey(
    Schema.NullOr(
      Schema.Int.check(
        Schema.isGreaterThan(0),
        Schema.isLessThan(MAX_RESET_SECONDS)
      )
    )
  ),
});

const WhamUsage = Schema.Struct({
  rate_limit: Schema.NullOr(
    Schema.Struct({
      limit_reached: Schema.optionalKey(Schema.Boolean),
      primary_window: Schema.optionalKey(Schema.NullOr(WhamWindow)),
      secondary_window: Schema.optionalKey(Schema.NullOr(WhamWindow)),
    })
  ),
});

const decodeWhamUsage = Schema.decodeOption(Schema.fromJsonString(WhamUsage));

export interface CodexWindow {
  readonly id: string;
  readonly label: string;
  readonly windowMinutes: number;
  readonly usedPercent: number;
  readonly resetsAt: Option.Option<number>;
  readonly exhausted: boolean;
}

interface WindowName {
  readonly id: string;
  readonly label: string;
}

const windowName = (minutes: number): WindowName => {
  if (minutes === SESSION_MINS) {
    return { id: "five_hour", label: "Session" } satisfies WindowName;
  }

  if (minutes === WEEK_MINS) {
    return { id: "seven_day", label: "Weekly" } satisfies WindowName;
  }

  if (minutes % (24 * 60) === 0) {
    const days = minutes / (24 * 60);

    return { id: `${days}_day`, label: `${days}-day` } satisfies WindowName;
  }

  if (minutes % 60 === 0) {
    const hours = minutes / 60;

    return {
      id: `${hours}_hour`,
      label: `${hours}-hour`,
    } satisfies WindowName;
  }

  return {
    id: `${minutes}_minute`,
    label: `${minutes}-minute`,
  } satisfies WindowName;
};

const fullestIndex = (
  windows: ReadonlyArray<{ readonly usedPercent: number }>
) => {
  let best = 0;

  for (const [index, window] of windows.entries()) {
    if (window.usedPercent > (windows[best]?.usedPercent ?? -1)) {
      best = index;
    }
  }

  return best;
};

export const readUsageBody = (
  body: string
): Option.Option<ReadonlyArray<CodexWindow>> => {
  if (body.length > MAX_BODY_BYTES) {
    return Option.none();
  }

  return Option.flatMap(decodeWhamUsage(body), ({ rate_limit: limits }) => {
    if (limits === null) {
      return Option.some([]);
    }

    const raw = [limits.primary_window, limits.secondary_window].flatMap(
      (window) => (window === undefined || window === null ? [] : [window])
    );

    const lengths = new Set(raw.map((window) => window.limit_window_seconds));

    if (lengths.size !== raw.length) {
      return Option.none();
    }

    if (raw.length === 0) {
      return limits.primary_window === null && limits.secondary_window === null
        ? Option.some([])
        : Option.none();
    }

    const windows = raw
      .map((window) => {
        const minutes = window.limit_window_seconds / 60;
        const usedPercent = Math.min(window.used_percent, 100);

        return {
          ...windowName(minutes),
          windowMinutes: minutes,
          usedPercent,
          resetsAt: Option.map(
            Option.fromNullishOr(window.reset_at),
            (seconds) => seconds * 1000
          ),
          exhausted: usedPercent >= 100,
        };
      })
      .toSorted((a, b) => a.windowMinutes - b.windowMinutes);

    if (limits.limit_reached !== true) {
      return Option.some(windows);
    }

    const spent = fullestIndex(windows);

    return Option.some(
      windows.map((window, index) =>
        index === spent ? { ...window, exhausted: true } : window
      )
    );
  });
};

export type CodexUsageState =
  | "signed_out"
  | "read"
  | "unsupported"
  | "unreadable"
  | "failed";

export interface CodexUsageReading {
  readonly state: CodexUsageState;
  readonly windows: ReadonlyArray<CodexWindow>;
  readonly checkedAt: Option.Option<number>;
  readonly reason: Option.Option<string>;
  readonly limit: Option.Option<{
    readonly resetsAt: Option.Option<number>;
    readonly until: number;
    readonly account: Option.Option<string>;
  }>;
}

export const INITIAL_READING: CodexUsageReading = {
  state: "signed_out",
  windows: [],
  checkedAt: Option.none(),
  reason: Option.none(),
  limit: Option.none(),
};

type ReadOutcome =
  | { readonly kind: "signed_out" }
  | { readonly kind: "body"; readonly body: string }
  | { readonly kind: "too_long" }
  | { readonly kind: "failed"; readonly reason: string };

const limitedIndex = (
  windows: ReadonlyArray<CodexWindow>,
  resetsAt: Option.Option<number>
) => {
  if (Option.isNone(resetsAt)) {
    return fullestIndex(windows);
  }

  const until = resetsAt.value;
  let nearest = Option.none<{ index: number; distance: number }>();

  for (const [index, window] of windows.entries()) {
    if (Option.isSome(window.resetsAt)) {
      const distance = Math.abs(window.resetsAt.value - until);

      if (!Option.exists(nearest, (best) => best.distance <= distance)) {
        nearest = Option.some({ index, distance });
      }
    }
  }

  return Option.match(nearest, {
    onNone: () => fullestIndex(windows),
    onSome: (best) => best.index,
  });
};

const markLimited = (
  windows: ReadonlyArray<CodexWindow>,
  limit: CodexUsageReading["limit"]
): ReadonlyArray<CodexWindow> =>
  Option.match(limit, {
    onNone: () => windows,
    onSome: ({ resetsAt }) => {
      const spent = limitedIndex(windows, resetsAt);

      return windows.map((window, index) =>
        index === spent ? { ...window, exhausted: true } : window
      );
    },
  });

const applyOutcome = (
  current: CodexUsageReading,
  outcome: ReadOutcome,
  now: number,
  account: Option.Option<string>
): CodexUsageReading => {
  if (outcome.kind === "signed_out") {
    return INITIAL_READING;
  }

  const unreadable = (
    state: "unreadable" | "failed",
    reason: string
  ): CodexUsageReading => ({
    ...current,
    state,
    windows: [],
    checkedAt: Option.some(now),
    reason: Option.some(reason),
  });

  if (outcome.kind === "failed") {
    return unreadable("failed", outcome.reason);
  }

  if (outcome.kind === "too_long") {
    return unreadable(
      "unreadable",
      `the usage answer is longer than ${MAX_BODY_BYTES} bytes`
    );
  }

  return Option.match(readUsageBody(outcome.body), {
    onNone: () =>
      unreadable(
        "unreadable",
        "the usage answer has a shape this reader does not know"
      ),
    onSome: (windows): CodexUsageReading => {
      if (windows.length === 0) {
        return {
          state: "unsupported",
          windows: [],
          checkedAt: Option.some(now),
          reason: Option.none(),
          limit: Option.none(),
        };
      }

      const agrees = windows.some((window) => window.exhausted);

      const limit = Option.map(
        Option.filter(
          current.limit,
          (held) =>
            !agrees &&
            now < held.until &&
            !Option.exists(held.account, (owner) =>
              Option.exists(account, (reader) => reader !== owner)
            )
        ),
        (held) => ({
          ...held,
          account: Option.orElse(held.account, () => account),
        })
      );

      return {
        state: "read",
        windows: markLimited(windows, limit),
        checkedAt: Option.some(now),
        reason: Option.none(),
        limit,
      };
    },
  });
};

const applyLimit = (
  current: CodexUsageReading,
  resetsAt: Option.Option<number>,
  now: number,
  account: Option.Option<string>
): CodexUsageReading => {
  const limit = Option.some({
    resetsAt,
    until: Option.getOrElse(resetsAt, () => now + UNSTATED_LIMIT_MS),
    account,
  });

  return { ...current, windows: markLimited(current.windows, limit), limit };
};

export const readingOf = (reading: CodexUsageReading): UsageReading => {
  if (reading.state === "unsupported") {
    return "unsupported";
  }

  return reading.state === "read" ? "read" : "unreadable";
};

const toPlanWindow = (window: CodexWindow): Option.Option<PlanWindow> =>
  Option.match(window.resetsAt, {
    onNone: () => Option.some(Option.none<DateTime.Utc>()),
    onSome: (at) => Option.map(DateTime.make(at), Option.some),
  }).pipe(
    Option.map((resetsAt): PlanWindow => ({
      id: window.id,
      label: window.label,
      used: Option.some(window.usedPercent / 100),
      resetsAt,
      exhausted: window.exhausted,
    }))
  );

export const toProviderUsage = (
  reading: CodexUsageReading
): ReadonlyArray<ProviderUsage> => {
  if (reading.state === "signed_out") {
    return [];
  }

  const checkedAt = Option.flatMap(reading.checkedAt, (at) =>
    DateTime.make(at)
  );

  const windows = Option.all(reading.windows.map(toPlanWindow));

  return [
    Option.match(windows, {
      onNone: (): ProviderUsage => ({
        provider: CODEX_PROVIDER,
        reading: "unreadable",
        windows: [],
        checkedAt,
      }),
      onSome: (built): ProviderUsage => ({
        provider: CODEX_PROVIDER,
        reading: readingOf(reading),
        windows: built,
        checkedAt,
      }),
    }),
  ];
};

export class CodexUsage extends Context.Service<
  CodexUsage,
  {
    readonly current: Effect.Effect<CodexUsageReading>;
    readonly changes: Stream.Stream<CodexUsageReading>;
    readonly watch: Stream.Stream<ReadonlyArray<ProviderUsage>>;
    readonly read: Effect.Effect<void>;
    observeLimit(
      resetsAt: Option.Option<number>,
      account: Option.Option<string>
    ): Effect.Effect<void>;
  }
>()("cairn/server/usage/CodexUsage") {
  static readonly layerNoDeps = Layer.effect(
    CodexUsage,
    Effect.gen(function* () {
      const client = yield* HttpClient.HttpClient;
      const access = yield* CodexAccess;
      const scope = yield* Effect.scope;

      const ref = yield* SubscriptionRef.make(INITIAL_READING);
      const inFlight = yield* Ref.make(Option.none<Deferred.Deferred<true>>());
      const lastStartedAt = yield* Ref.make(Option.none<number>());
      const lastAccount = yield* Ref.make(Option.none<string>());
      const watchers = yield* Ref.make(0);

      const fetchBody = (credential: CodexCredential) =>
        Effect.gen(function* () {
          const request = HttpClientRequest.get(CODEX_USAGE_URL).pipe(
            HttpClientRequest.bearerToken(credential.access),
            HttpClientRequest.setHeaders({
              accept: "application/json",
              "chatgpt-account-id": credential.accountId,
              "user-agent": USER_AGENT,
            })
          );

          const response = yield* client.execute(request).pipe(
            Effect.provideService(FetchHttpClient.RequestInit, {
              redirect: "manual",
            }),
            Effect.provideService(HttpClient.TracerPropagationEnabled, false)
          );

          if (response.status !== 200) {
            return {
              kind: "failed",
              reason: `the usage endpoint answered HTTP ${response.status}`,
            } satisfies ReadOutcome;
          }

          const chunks = yield* response.stream.pipe(
            Stream.mapAccum(
              () => 0,
              (total, chunk: Uint8Array) => {
                const next = total + chunk.length;

                return [next, [{ chunk, total: next }]] as const;
              }
            ),
            Stream.takeUntil(({ total }) => total > MAX_BODY_BYTES),
            Stream.runCollect
          );

          if ((chunks.at(-1)?.total ?? 0) > MAX_BODY_BYTES) {
            return { kind: "too_long" } satisfies ReadOutcome;
          }

          const body = yield* Stream.fromIterable(
            chunks.map(({ chunk }) => chunk)
          ).pipe(Stream.decodeText, Stream.mkString);

          return { kind: "body", body } satisfies ReadOutcome;
        }).pipe(
          Effect.timeoutOption(READ_TIMEOUT),
          Effect.result,
          Effect.map((answer): ReadOutcome =>
            Result.match(answer, {
              onFailure: (error) => ({
                kind: "failed",
                reason: `the usage endpoint could not be reached (${error.reason._tag})`,
              }),
              onSuccess: (found) =>
                Option.getOrElse(found, (): ReadOutcome => ({
                  kind: "failed",
                  reason: `the usage endpoint timed out after ${Duration.toMillis(READ_TIMEOUT)} ms`,
                })),
            })
          )
        );

      const runRead = Effect.gen(function* () {
        const started = yield* Clock.currentTimeMillis;

        const outcome = yield* access.credential.pipe(
          Effect.matchEffect({
            onFailure: (error) =>
              Effect.as(Ref.set(lastStartedAt, Option.some(started)), {
                kind: "failed",
                reason: error.message,
              } satisfies ReadOutcome),
            onSuccess: Option.match({
              onNone: () => Effect.succeed<ReadOutcome>({ kind: "signed_out" }),
              onSome: (credential: CodexCredential) =>
                Ref.set(lastStartedAt, Option.some(started)).pipe(
                  Effect.andThen(
                    Ref.set(lastAccount, Option.some(credential.accountId))
                  ),
                  Effect.andThen(fetchBody(credential))
                ),
            }),
          })
        );

        const ended = yield* Clock.currentTimeMillis;
        const account = yield* Ref.get(lastAccount);

        const next = yield* SubscriptionRef.updateAndGet(ref, (current) =>
          applyOutcome(current, outcome, ended, account)
        );

        yield* Effect.logInfo("codex usage read").pipe(
          Effect.annotateLogs({
            ms: ended - started,
            state: next.state,
            reason: Option.getOrElse(next.reason, () => ""),
            windows: next.windows
              .map((window) => `${window.id}=${Math.round(window.usedPercent)}`)
              .join(" "),
          })
        );
      });

      const read = Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          const fresh = yield* Deferred.make<true>();

          const [flight, mine] = yield* Ref.modify(
            inFlight,
            (
              current
            ): readonly [
              readonly [Deferred.Deferred<true>, boolean],
              Option.Option<Deferred.Deferred<true>>,
            ] =>
              Option.isSome(current)
                ? [[current.value, false], current]
                : [[fresh, true], Option.some(fresh)]
          );

          if (mine) {
            yield* Effect.forkIn(
              runRead.pipe(
                Effect.ensuring(
                  Effect.andThen(
                    Ref.set(inFlight, Option.none()),
                    Deferred.succeed(fresh, true)
                  )
                )
              ),
              scope
            );
          }

          yield* restore(Deferred.await(flight));
        })
      );

      const readInBackground = Effect.asVoid(Effect.forkIn(read, scope));

      const stale = Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis;
        const started = yield* Ref.get(lastStartedAt);

        return Option.match(started, {
          onNone: () => true,
          onSome: (at) => now - at > Duration.toMillis(STALE_PROBE),
        });
      });

      yield* Effect.forkIn(
        Effect.forever(
          Effect.gen(function* () {
            yield* Effect.sleep(PROBE_EVERY);

            if ((yield* Ref.get(watchers)) > 0) {
              yield* read;
            }
          })
        ),
        scope
      );

      const observeLimit = Effect.fn("CodexUsage.observeLimit")(function* (
        resetsAt: Option.Option<number>,
        account: Option.Option<string>
      ) {
        const now = yield* Clock.currentTimeMillis;

        yield* SubscriptionRef.update(ref, (current) =>
          applyLimit(current, resetsAt, now, account)
        );
        yield* readInBackground;
      });

      const changes = Stream.unwrap(
        Effect.as(
          Effect.acquireRelease(
            Effect.gen(function* () {
              yield* Ref.update(watchers, (n) => n + 1);

              if (yield* stale) {
                yield* readInBackground;
              }
            }),
            () => Ref.update(watchers, (n) => n - 1)
          ),
          SubscriptionRef.changes(ref)
        )
      );

      return CodexUsage.of({
        current: SubscriptionRef.get(ref),
        changes,
        watch: changes.pipe(Stream.map(toProviderUsage), Stream.changes),
        read,
        observeLimit,
      });
    })
  );

  static readonly layer = CodexUsage.layerNoDeps.pipe(
    Layer.provide(FetchHttpClient.layer)
  );
}
