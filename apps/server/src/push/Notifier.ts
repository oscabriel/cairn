import {
  hasPendingRequest,
  NO_PAGE,
  needsYouCount,
} from "@cairn/client-logic/Badge";
import type { ThreadId } from "@cairn/protocol/Ids";
import type { ApprovalRecord } from "@cairn/protocol/Policy";
import type { PushSubscriptionInput } from "@cairn/protocol/Push";
import type { ThreadShell } from "@cairn/protocol/Shell";
import { MAX_SUBAGENT_DEPTH } from "@cairn/protocol/Subagents";
import {
  Clock,
  Context,
  DateTime,
  Duration,
  Effect,
  FiberSet,
  Layer,
  Option,
  Schedule,
  Schema,
  Stream,
} from "effect";
import { SqlClient } from "effect/sql";

import { Projects } from "../projects/Projects.ts";
import { EventStore } from "../shell/EventStore.ts";
import type { StoredShellEvent } from "../shell/EventStore.ts";
import { ReconciledEnds } from "../shell/ReconciledEnds.ts";
import { isLiveThread, ThreadRows } from "../shell/ThreadRows.ts";
import { Presence } from "./Presence.ts";
import { endpointHost, PushSubscriptions } from "./PushSubscriptions.ts";
import type { PushStoreError } from "./PushSubscriptions.ts";
import {
  followUpDue,
  lateKey,
  newestRequest,
  remindKey,
  requestBody,
  requestKey,
  requestsToPush,
  requestTag,
} from "./RequestPush.ts";
import type { Claim, FollowUp, RequestPush } from "./RequestPush.ts";
import { RequestRecords } from "./RequestRecords.ts";
import { WebPush } from "./WebPush.ts";
import type { PushResponse, SendOptions, WebPushError } from "./WebPush.ts";

export const PushMessage = Schema.Struct({
  title: Schema.String,
  body: Schema.String,
  tag: Schema.String,
  url: Schema.String,
  badge: Schema.Int,
});

export type PushMessage = typeof PushMessage.Type;

const encodeMessage = Schema.encodeEffect(Schema.fromJsonString(PushMessage));

export interface NotifierSettings {
  readonly minRunDuration: Duration.Duration;
  readonly staleAfter: Duration.Duration;
  readonly retryBase: Duration.Duration;
  readonly retries: number;
  readonly ttl: Duration.Duration;
  readonly claimRetention: Duration.Duration;
  readonly lateAfter: Duration.Duration;
  readonly remindAfter: Duration.Duration;
  readonly sweepEvery: Duration.Duration;
}

export const NotifierSettings = Context.Reference<NotifierSettings>(
  "cairn/server/push/Notifier/NotifierSettings",
  {
    defaultValue: () => ({
      minRunDuration: Duration.seconds(20),
      staleAfter: Duration.minutes(10),
      retryBase: Duration.seconds(1),
      retries: 2,
      ttl: Duration.hours(6),
      claimRetention: Duration.days(30),
      lateAfter: Duration.seconds(60),
      remindAfter: Duration.minutes(15),
      sweepEvery: Duration.seconds(30),
    }),
  }
);

export const MAX_MESSAGE_BYTES = 3500;

const TITLE_LIMIT = 80;

const BODY_LIMIT = 240;

export const cutText = (text: string, max: number): string => {
  const line = text.replaceAll(/\s+/gu, " ").trim();

  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};

export const formatRunDuration = (millis: number): string => {
  const seconds = Math.max(0, Math.round(millis / 1000));

  if (seconds < 60) {
    return `${String(seconds)}s`;
  }

  const minutes = Math.floor(seconds / 60);

  if (minutes < 60) {
    return `${String(minutes)}m ${String(seconds % 60)}s`;
  }

  return `${String(Math.floor(minutes / 60))}h ${String(minutes % 60)}m`;
};

export interface RunEnd {
  readonly key: string;
  readonly threadId: ThreadId;
  readonly failed: boolean;
  readonly durationMillis: Option.Option<number>;
  readonly endedAt: DateTime.Utc;
}

export const runEndToPush = (
  thread: ThreadShell,
  now: DateTime.Utc,
  settings: Pick<NotifierSettings, "minRunDuration" | "staleAfter">,
  datedByReconcile: boolean
): Option.Option<RunEnd> => {
  if (Option.isSome(thread.activeRunId) || Option.isSome(thread.lineage)) {
    return Option.none();
  }

  if (
    Option.isNone(thread.latestRunStartedAt) ||
    Option.isNone(thread.latestRunCompletedAt)
  ) {
    return Option.none();
  }

  const started = DateTime.toEpochMillis(thread.latestRunStartedAt.value);
  const ended = DateTime.toEpochMillis(thread.latestRunCompletedAt.value);

  if (ended < started) {
    return Option.none();
  }

  if (
    DateTime.toEpochMillis(now) - ended >
    Duration.toMillis(settings.staleAfter)
  ) {
    return Option.none();
  }

  const failed =
    thread.activity === "failed" || Option.isSome(thread.lastErrorClass);

  const durationMillis = datedByReconcile
    ? Option.none<number>()
    : Option.some(ended - started);

  if (
    !failed &&
    Option.exists(
      durationMillis,
      (millis) => millis <= Duration.toMillis(settings.minRunDuration)
    )
  ) {
    return Option.none();
  }

  return Option.some({
    key: `run:${thread.id}:${String(ended)}`,
    threadId: thread.id,
    failed,
    durationMillis,
    endedAt: thread.latestRunCompletedAt.value,
  });
};

export const runMessage = (
  thread: ThreadShell,
  end: RunEnd,
  badge: number
): PushMessage => {
  const after = Option.match(end.durationMillis, {
    onNone: () => "",
    onSome: (millis) => ` after ${formatRunDuration(millis)}`,
  });

  const preview = Option.match(thread.latestVisibleMessage, {
    onNone: () => "",
    onSome: (message) => (message.role === "assistant" ? message.text : ""),
  });

  const body = end.failed
    ? `Failed${after}. ${Option.getOrElse(thread.lastError, () => "The run did not finish.")}`
    : `Finished${after}.${preview === "" ? "" : ` ${preview}`}`;

  return {
    title: cutText(thread.title, TITLE_LIMIT),
    body: cutText(body, BODY_LIMIT),
    tag: `thread:${thread.id}`,
    url: `/t/${thread.id}`,
    badge,
  };
};

const ANCESTOR_HOPS = MAX_SUBAGENT_DEPTH + 2;

export const watchedTree =
  <E, R>(
    isWatched: (threadId: ThreadId) => Effect.Effect<boolean, E, R>,
    parentOf: (
      threadId: ThreadId
    ) => Effect.Effect<Option.Option<ThreadId>, E, R>
  ) =>
  (threadId: ThreadId): Effect.Effect<boolean, E, R> =>
    Effect.gen(function* () {
      const seen = new Set<ThreadId>();
      let current = Option.some(threadId);

      while (
        Option.isSome(current) &&
        !seen.has(current.value) &&
        seen.size <= ANCESTOR_HOPS
      ) {
        if (yield* isWatched(current.value)) {
          return true;
        }

        seen.add(current.value);
        current = yield* parentOf(current.value);
      }

      return false;
    });

export const executorSignInMessage = (badge: number): PushMessage => ({
  title: "Executor needs sign-in",
  body: "Executor refused Cairn's grant, so its tools are off. Sign in again from Settings.",
  tag: "executor-sign-in",
  url: "/",
  badge,
});

export const EXECUTOR_SIGN_IN_KEY = "executor-sign-in";

export const requestMessage = (
  push: RequestPush,
  badge: number
): PushMessage => ({
  title: cutText(push.thread.title, TITLE_LIMIT),
  body: cutText(requestBody(push), BODY_LIMIT),
  tag: requestTag(push.thread.id),
  url: `/t/${push.thread.id}`,
  badge,
});

const requestSignature = (thread: ThreadShell): string =>
  `${Option.match(thread.pendingRuntimeRequest, {
    onNone: () => "",
    onSome: (request) => request.id,
  })}/${String(thread.pendingCount)}`;

const followUpKey = (
  request: ApprovalRecord,
  due: FollowUp,
  claims: ReadonlyMap<string, Claim>
): string => {
  if (due === "remind") {
    return remindKey(request.id);
  }

  return claims.has(requestKey(request.id))
    ? lateKey(request.id)
    : requestKey(request.id);
};

const RUN_EVENT = "thread.activity-updated";

const isRunEvent = (event: StoredShellEvent) =>
  event.type === RUN_EVENT && event.aggregateKind === "thread";

const CursorRows = Schema.Array(Schema.Struct({ sequence: Schema.Int }));

const decodeCursor = Schema.decodeUnknownEffect(CursorRows);

const ChangeRows = Schema.Array(Schema.Struct({ changed: Schema.Int }));

const decodeChanges = Schema.decodeUnknownEffect(ChangeRows);

const ClaimRows = Schema.Array(
  Schema.Struct({
    key: Schema.String,
    outcome: Schema.Literals(["sent", "suppressed"]),
    created_at: Schema.Int,
  })
);

const decodeClaims = Schema.decodeUnknownEffect(ClaimRows);

const logStoreFailure = (failure: PushStoreError) =>
  Effect.logWarning("push store failed").pipe(
    Effect.annotateLogs({
      event: "push_store_failed",
      operation: failure.operation,
    })
  );

export type DeliveryOutcome = "delivered" | "removed" | "failed";

export class Notifier extends Context.Service<
  Notifier,
  {
    sendToAll(
      message: PushMessage
    ): Effect.Effect<ReadonlyArray<DeliveryOutcome>>;
    handleEvent(event: StoredShellEvent): Effect.Effect<void>;
    readonly sweep: Effect.Effect<void>;
    readonly executorNeedsSignIn: Effect.Effect<void>;
    readonly executorSignedIn: Effect.Effect<void>;
    readonly settle: Effect.Effect<void>;
    readonly badge: Effect.Effect<number>;
  }
>()("cairn/server/push/Notifier") {
  static readonly layerNoDeps = Layer.effect(
    Notifier,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const events = yield* EventStore;
      const threads = yield* ThreadRows;
      const projects = yield* Projects;
      const subscriptions = yield* PushSubscriptions;
      const webPush = yield* WebPush;
      const presence = yield* Presence;
      const records = yield* RequestRecords;
      const reconciled = yield* ReconciledEnds;
      const settings = yield* NotifierSettings;
      const sends = yield* FiberSet.make<ReadonlyArray<DeliveryOutcome>>();

      const sendOptions: SendOptions = {
        ttlSeconds: Duration.toSeconds(settings.ttl),
        urgency: "high",
      };

      const attempt = (subscription: PushSubscriptionInput, json: string) =>
        webPush
          .send(subscription, json, sendOptions)
          .pipe(
            Effect.catchTag("WebPushError", (failure: WebPushError) =>
              Effect.succeed<PushResponse>({ status: 0, body: failure.message })
            )
          );

      const deliver = Effect.fn("Notifier.deliver")(function* (
        subscription: PushSubscriptionInput,
        json: string
      ) {
        const host = endpointHost(subscription.endpoint);

        for (let tries = 0; ; tries += 1) {
          const response = yield* attempt(subscription, json);
          const { status } = response;

          if (status >= 200 && status < 300) {
            yield* subscriptions
              .markDelivered(subscription.endpoint)
              .pipe(Effect.catchTag("PushStoreError", logStoreFailure));

            return "delivered" as const;
          }

          if (status === 404 || status === 410) {
            yield* subscriptions
              .removeRefused(subscription)
              .pipe(Effect.catchTag("PushStoreError", logStoreFailure));

            yield* Effect.logInfo("push subscription is gone; removed it").pipe(
              Effect.annotateLogs({
                event: "push_subscription_removed",
                host,
                status,
              })
            );

            return "removed" as const;
          }

          const retryable = status === 0 || status === 429 || status >= 500;

          if (!retryable || tries >= settings.retries) {
            yield* Effect.logWarning("push not delivered").pipe(
              Effect.annotateLogs({
                event: "push_failed",
                host,
                status,
                body: response.body,
                tries: tries + 1,
              })
            );

            return "failed" as const;
          }

          yield* Effect.sleep(Duration.times(settings.retryBase, 2 ** tries));
        }
      });

      const sendToAll = Effect.fn("Notifier.sendToAll")(function* (
        message: PushMessage
      ) {
        const json = yield* encodeMessage(message).pipe(Effect.orDie);

        if (Buffer.byteLength(json) > MAX_MESSAGE_BYTES) {
          yield* Effect.logWarning("push message too large; not sent").pipe(
            Effect.annotateLogs({ event: "push_too_large", tag: message.tag })
          );

          return [];
        }

        const targets = yield* subscriptions.list.pipe(
          Effect.catchTag("PushStoreError", (failure) =>
            logStoreFailure(failure).pipe(Effect.as([]))
          )
        );

        const outcomes = yield* Effect.forEach(
          targets,
          (subscription) => deliver(subscription, json),
          { concurrency: "unbounded" }
        );

        yield* Effect.logInfo("push sent").pipe(
          Effect.annotateLogs({
            event: "push_sent",
            tag: message.tag,
            devices: targets.length,
            delivered: outcomes.filter((outcome) => outcome === "delivered")
              .length,
          })
        );

        return outcomes;
      });

      const claim = (
        key: string,
        threadId: Option.Option<ThreadId>,
        outcome: "sent" | "suppressed"
      ) =>
        Effect.gen(function* () {
          const now = yield* Clock.currentTimeMillis;

          const rows = yield* sql`
            INSERT INTO notified_runs (key, thread_id, outcome, created_at)
            VALUES (${key}, ${Option.getOrNull(threadId)}, ${outcome}, ${now})
            ON CONFLICT (key) DO NOTHING
            RETURNING 1 AS changed
          `.pipe(Effect.flatMap(decodeChanges));

          return rows.length > 0;
        });

      const badgeCount = Effect.all({
        projects: projects.listActive,
        threads: threads.listLive,
      }).pipe(
        Effect.map((live) =>
          needsYouCount(
            {
              projects: live.projects,
              threads: live.threads.map((row) => row.shell),
            },
            NO_PAGE
          )
        ),
        Effect.orElseSucceed(() => 0)
      );

      const isWatchedTree = watchedTree(
        (threadId) => presence.isWatched(threadId),
        (threadId) =>
          threads.get(threadId).pipe(
            Effect.map(Option.flatMap((row) => row.shell.lineage)),
            Effect.map(Option.map((lineage) => lineage.parentThreadId)),
            Effect.orElseSucceed(() => Option.none<ThreadId>())
          )
      );

      const startSend = (message: PushMessage) =>
        FiberSet.run(sends, sendToAll(message)).pipe(Effect.asVoid);

      const pushRunEnd = Effect.fn("Notifier.pushRunEnd")(
        function* (event: StoredShellEvent) {
          if (!isRunEvent(event) || event.aggregateKind !== "thread") {
            return;
          }

          const threadId = event.aggregateId;
          const row = yield* threads.get(threadId);

          if (Option.isNone(row) || !isLiveThread(row.value)) {
            return;
          }

          const now = yield* DateTime.now;

          const datedByReconcile = yield* Option.match(
            row.value.shell.latestRunCompletedAt,
            {
              onNone: () => Effect.succeed(false),
              onSome: (endedAt) => reconciled.has(threadId, endedAt),
            }
          );

          const end = runEndToPush(
            row.value.shell,
            now,
            settings,
            datedByReconcile
          );

          if (Option.isNone(end)) {
            return;
          }

          if (
            (!end.value.failed && Option.isNone(end.value.durationMillis)) ||
            (yield* isWatchedTree(threadId))
          ) {
            yield* claim(end.value.key, Option.some(threadId), "suppressed");

            return;
          }

          const claimed = yield* claim(
            end.value.key,
            Option.some(threadId),
            "sent"
          );

          if (!claimed) {
            return;
          }

          yield* startSend(
            runMessage(row.value.shell, end.value, yield* badgeCount)
          );
        },
        (effect, event) =>
          effect.pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("push decision failed", cause).pipe(
                Effect.annotateLogs({
                  event: "push_decision_failed",
                  sequence: event.sequence,
                })
              )
            )
          )
      );

      const claimsOf = (keys: ReadonlyArray<string>) =>
        sql`
          SELECT key, outcome, created_at FROM notified_runs WHERE ${sql.in("key", keys)}
        `.pipe(
          Effect.flatMap(decodeClaims),
          Effect.map(
            (rows) =>
              new Map(
                rows.map((row): readonly [string, Claim] => [
                  row.key,
                  { outcome: row.outcome, at: row.created_at },
                ])
              )
          )
        );

      const requestsWatched = Effect.fnUntraced(function* (
        threadId: ThreadId,
        requests: ReadonlyArray<ApprovalRecord>
      ) {
        const homes = new Set([
          threadId,
          ...requests.flatMap((request) =>
            request.mirrorOf === null ? [] : [request.mirrorOf.threadId]
          ),
        ]);

        for (const home of homes) {
          if (yield* isWatchedTree(home)) {
            return true;
          }
        }

        return false;
      });

      const askerOf = (thread: ThreadShell, request: ApprovalRecord) =>
        Option.match(Option.fromNullOr(request.mirrorOf), {
          onNone: () =>
            Effect.succeed(Option.map(thread.lineage, () => thread.title)),
          onSome: (mirror) =>
            threads.get(mirror.threadId).pipe(
              Effect.map(Option.map((row) => row.shell.title)),
              Effect.orElseSucceed(() => Option.none<string>())
            ),
        });

      const pushHomeOf = (thread: ThreadShell) =>
        Option.match(thread.lineage, {
          onNone: () => Effect.succeed(thread),
          onSome: (lineage) =>
            threads.get(lineage.rootThreadId).pipe(
              Effect.map(
                Option.match({
                  onNone: () => thread,
                  onSome: (row) => row.shell,
                })
              ),
              Effect.orElseSucceed(() => thread)
            ),
        });

      const sendRequestPush = Effect.fnUntraced(function* (
        thread: ThreadShell,
        won: ReadonlyArray<ApprovalRecord>,
        open: ReadonlyArray<ApprovalRecord>,
        reminder: boolean
      ) {
        const request = newestRequest(won);

        if (Option.isNone(request)) {
          return;
        }

        const asker = yield* askerOf(thread, request.value);

        yield* startSend(
          requestMessage(
            {
              thread: yield* pushHomeOf(thread),
              request: request.value,
              count: open.length,
              asker,
              reminder,
            },
            yield* badgeCount
          )
        );
      });

      const readAt = new Map<ThreadId, string>();

      const spentAt = new Map<ThreadId, string>();

      const pushRequests = Effect.fn("Notifier.pushRequests")(
        function* (event: StoredShellEvent) {
          if (!isRunEvent(event) || event.aggregateKind !== "thread") {
            return;
          }

          const threadId = event.aggregateId;
          const row = yield* threads.get(threadId);

          if (
            Option.isNone(row) ||
            !isLiveThread(row.value) ||
            !hasPendingRequest(row.value.shell)
          ) {
            readAt.delete(threadId);

            return;
          }

          const thread = row.value.shell;
          const signature = requestSignature(thread);

          if (readAt.get(threadId) === signature) {
            return;
          }

          const read = yield* records.of(threadId);

          if (read.length > 0) {
            readAt.set(threadId, signature);
          }

          const open = requestsToPush(read);

          if (open.length === 0) {
            return;
          }

          if (yield* requestsWatched(threadId, open)) {
            for (const request of open) {
              yield* claim(
                requestKey(request.id),
                Option.some(threadId),
                "suppressed"
              );
            }

            return;
          }

          const won = yield* Effect.filter(open, (request) =>
            claim(requestKey(request.id), Option.some(threadId), "sent")
          );

          yield* sendRequestPush(thread, won, open, false);
        },
        (effect, event) =>
          effect.pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("request push decision failed", cause).pipe(
                Effect.annotateLogs({
                  event: "push_request_decision_failed",
                  sequence: event.sequence,
                })
              )
            )
          )
      );

      const handleEvent = (event: StoredShellEvent) =>
        pushRunEnd(event).pipe(Effect.andThen(pushRequests(event)));

      const sweepThread = Effect.fnUntraced(function* (
        thread: ThreadShell,
        now: number
      ) {
        const signature = requestSignature(thread);

        if (spentAt.get(thread.id) === signature) {
          return;
        }

        const open = requestsToPush(yield* records.of(thread.id));

        if (open.length === 0) {
          return;
        }

        const claims = yield* claimsOf(
          open.flatMap((request) => [
            requestKey(request.id),
            lateKey(request.id),
            remindKey(request.id),
          ])
        );

        const owed = open.flatMap((request) =>
          Option.toArray(
            followUpDue(
              request,
              {
                first: Option.fromUndefinedOr(
                  claims.get(requestKey(request.id))
                ),
                late: Option.fromUndefinedOr(claims.get(lateKey(request.id))),
                remind: claims.has(remindKey(request.id)),
              },
              now,
              settings
            )
          ).map((due: FollowUp) => ({ request, due }))
        );

        if (open.every((request) => claims.has(remindKey(request.id)))) {
          spentAt.set(thread.id, signature);
        }

        if (owed.length === 0 || (yield* requestsWatched(thread.id, open))) {
          return;
        }

        const won = yield* Effect.filter(owed, ({ request, due }) =>
          claim(
            followUpKey(request, due, claims),
            Option.some(thread.id),
            "sent"
          )
        );

        yield* sendRequestPush(
          thread,
          won.map(({ request }) => request),
          open,
          won.every(({ due }) => due === "remind")
        );
      });

      const sweep = Effect.gen(function* () {
        const rows = yield* threads.listLive;
        const now = yield* Clock.currentTimeMillis;

        for (const row of rows) {
          if (hasPendingRequest(row.shell)) {
            yield* sweepThread(row.shell, now);
          } else {
            spentAt.delete(row.shell.id);
          }
        }
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("request push sweep failed", cause).pipe(
            Effect.annotateLogs({ event: "push_sweep_failed" })
          )
        ),
        Effect.withSpan("Notifier.sweep")
      );

      const executorNeedsSignIn = Effect.gen(function* () {
        const claimed = yield* claim(
          EXECUTOR_SIGN_IN_KEY,
          Option.none(),
          "sent"
        );

        if (claimed) {
          yield* startSend(executorSignInMessage(yield* badgeCount));
        }
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("executor sign-in push failed", cause)
        ),
        Effect.withSpan("Notifier.executorNeedsSignIn")
      );

      const executorSignedIn =
        sql`DELETE FROM notified_runs WHERE key = ${EXECUTOR_SIGN_IN_KEY}`.pipe(
          Effect.asVoid,
          Effect.catchCause((cause) =>
            Effect.logWarning("executor sign-in claim not cleared", cause)
          ),
          Effect.withSpan("Notifier.executorSignedIn")
        );

      const readCursor =
        sql`SELECT sequence FROM push_cursor WHERE id = 1`.pipe(
          Effect.flatMap(decodeCursor),
          Effect.map((rows) => Option.fromNullishOr(rows[0]?.sequence))
        );

      const writeCursor = (sequence: number) =>
        Effect.gen(function* () {
          const now = yield* Clock.currentTimeMillis;

          yield* sql`
            INSERT INTO push_cursor (id, sequence, updated_at) VALUES (1, ${sequence}, ${now})
            ON CONFLICT (id) DO UPDATE SET
              sequence = excluded.sequence,
              updated_at = excluded.updated_at
          `;
        });

      const startCursor = Effect.gen(function* () {
        const stored = yield* readCursor;

        if (Option.isSome(stored)) {
          return stored.value;
        }

        const latest = yield* events.latestSequence;

        yield* writeCursor(latest);

        return latest;
      });

      const pruneClaims = Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis;
        const floor = now - Duration.toMillis(settings.claimRetention);

        yield* sql`
          DELETE FROM notified_runs WHERE created_at < ${floor} AND key <> ${EXECUTOR_SIGN_IN_KEY}
        `;
      });

      yield* startCursor.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("push cursor not set at start", cause)
        )
      );

      const loop = Effect.gen(function* () {
        yield* pruneClaims;

        const cursor = yield* startCursor;

        yield* events
          .eventsAfter(cursor, isRunEvent)
          .pipe(
            Stream.runForEach((event) =>
              handleEvent(event).pipe(
                Effect.andThen(writeCursor(event.sequence))
              )
            )
          );
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("push event loop stopped; restarting", cause).pipe(
            Effect.annotateLogs({ event: "push_loop_restart" })
          )
        ),
        Effect.repeat(Schedule.spaced(Duration.seconds(1)))
      );

      yield* Effect.forkScoped(loop);
      yield* Effect.forkScoped(
        sweep.pipe(Effect.repeat(Schedule.spaced(settings.sweepEvery)))
      );

      const settle = FiberSet.awaitEmpty(sends);

      return Notifier.of({
        sendToAll: (message) => sendToAll(message),
        handleEvent,
        sweep,
        executorNeedsSignIn,
        executorSignedIn,
        settle,
        badge: badgeCount,
      });
    })
  );
}
