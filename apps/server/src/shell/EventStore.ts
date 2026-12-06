import { ProjectId, ThreadId } from "@cairn/protocol/Ids";
import { SHELL_COMMAND_RESEND_WINDOW } from "@cairn/protocol/ShellCommands";
import {
  Array as Arr,
  Context,
  DateTime,
  Duration,
  Effect,
  Layer,
  Option,
  PubSub,
  Schema,
  Stream,
} from "effect";
import type { Scope } from "effect";
import { SqlClient } from "effect/sql";

import {
  DEFAULT_LIVE_STREAM_LIMITS,
  replayAndBufferProjectedLiveEvents,
} from "./LiveStreamBudget.ts";
import type { LiveStreamBufferError } from "./LiveStreamBudget.ts";
import { ShellEventType } from "./ShellCommands.ts";
import type { PlannedShellEvent } from "./ShellCommands.ts";
import { shellStoreFailure } from "./ShellStoreError.ts";
import type { ShellStoreError } from "./ShellStoreError.ts";

export const READ_PAGE_SIZE = 500;

export const SHELL_EVENT_RETENTION = 5000;

export const COMMAND_RECEIPT_RETENTION = Duration.times(
  SHELL_COMMAND_RESEND_WINDOW,
  4
);

const RECEIPT_PRUNE_BATCH = 100;

export type StoredShellEvent = PlannedShellEvent & {
  readonly sequence: number;
  readonly occurredAt: DateTime.Utc;
  readonly commandId: string;
};

const StoredRowFields = {
  sequence: Schema.Int,
  event_type: Schema.String,
  occurred_at: Schema.DateTimeUtcFromMillis,
  command_id: Schema.String,
};

const StoredRow = Schema.Union([
  Schema.Struct({
    ...StoredRowFields,
    aggregate_kind: Schema.Literal("project"),
    aggregate_id: ProjectId,
  }),
  Schema.Struct({
    ...StoredRowFields,
    aggregate_kind: Schema.Literal("thread"),
    aggregate_id: ThreadId,
  }),
]);

const decodeRows = Schema.decodeUnknownEffect(Schema.Array(StoredRow));

const decodeSequences = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ value: Schema.NullOr(Schema.Int) }))
);

const decodeStats = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ events: Schema.Int, bytes: Schema.Int }))
);

const isKnownType = Schema.is(ShellEventType);

const toEvent = (
  row: typeof StoredRow.Type
): Option.Option<StoredShellEvent> => {
  const type = row.event_type;

  if (!isKnownType(type)) {
    return Option.none();
  }

  const common = {
    type,
    sequence: row.sequence,
    occurredAt: row.occurred_at,
    commandId: row.command_id,
  };

  return Option.some(
    row.aggregate_kind === "project"
      ? { ...common, aggregateKind: "project", aggregateId: row.aggregate_id }
      : { ...common, aggregateKind: "thread", aggregateId: row.aggregate_id }
  );
};

export interface ReplayStats {
  readonly events: number;
  readonly payloadBytes: number;
}

export class EventStore extends Context.Service<
  EventStore,
  {
    append(input: {
      readonly commandId: string;
      readonly occurredAt: DateTime.Utc;
      readonly events: Arr.NonEmptyReadonlyArray<PlannedShellEvent>;
      readonly payloadJson: string;
    }): Effect.Effect<
      Arr.NonEmptyReadonlyArray<StoredShellEvent>,
      ShellStoreError
    >;
    readonly prune: Effect.Effect<void, ShellStoreError>;
    readonly latestSequence: Effect.Effect<number, ShellStoreError>;
    readonly earliestRetainedSequence: Effect.Effect<
      Option.Option<number>,
      ShellStoreError
    >;
    readRange(input: {
      readonly afterSequence: number;
      readonly throughSequence: number;
    }): Stream.Stream<StoredShellEvent, ShellStoreError>;
    replayStats(input: {
      readonly afterSequence: number;
      readonly throughSequence: number;
    }): Effect.Effect<ReplayStats, ShellStoreError>;
    publish(events: ReadonlyArray<StoredShellEvent>): Effect.Effect<void>;
    readonly subscribe: Effect.Effect<
      PubSub.Subscription<StoredShellEvent>,
      never,
      Scope.Scope
    >;
    eventsAfter(
      afterSequence: number,
      filter: (event: StoredShellEvent) => boolean
    ): Stream.Stream<StoredShellEvent, ShellStoreError | LiveStreamBufferError>;
  }
>()("cairn/server/shell/EventStore") {
  static readonly layerNoDeps = Layer.effect(
    EventStore,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const pubsub = yield* PubSub.unbounded<StoredShellEvent>();

      const append = Effect.fn("EventStore.append")(function* (input: {
        readonly commandId: string;
        readonly occurredAt: DateTime.Utc;
        readonly events: Arr.NonEmptyReadonlyArray<PlannedShellEvent>;
        readonly payloadJson: string;
      }) {
        const occurredAt = DateTime.toEpochMillis(input.occurredAt);

        const stored = yield* Effect.forEach(input.events, (event) =>
          sql`
              INSERT INTO shell_events (
                aggregate_kind, aggregate_id, event_type, occurred_at, command_id, payload_json
              )
              VALUES (
                ${event.aggregateKind},
                ${event.aggregateId},
                ${event.type},
                ${occurredAt},
                ${input.commandId},
                ${input.payloadJson}
              )
              RETURNING sequence, aggregate_kind, aggregate_id, event_type, occurred_at, command_id
            `.pipe(
            Effect.flatMap(decodeRows),
            Effect.map((rows) => Arr.getSomes(rows.map(toEvent)))
          )
        );

        const events = stored.flat();

        return Arr.isReadonlyArrayNonEmpty(events)
          ? events
          : yield* Effect.die(
              "EventStore.append wrote events it could not read back"
            );
      }, shellStoreFailure("EventStore.append"));

      const latestSequence = sql`
        SELECT seq AS value FROM sqlite_sequence WHERE name = 'shell_events'
      `.pipe(
        Effect.flatMap(decodeSequences),
        Effect.map((rows) => rows[0]?.value ?? 0),
        shellStoreFailure("EventStore.latestSequence")
      );

      const earliestRetainedSequence = sql`
        SELECT MIN(sequence) AS value FROM shell_events
      `.pipe(
        Effect.flatMap(decodeSequences),
        Effect.map((rows) => Option.fromNullishOr(rows[0]?.value)),
        shellStoreFailure("EventStore.earliestRetainedSequence")
      );

      const prune = Effect.gen(function* () {
        const latest = yield* latestSequence;
        const floor = latest - SHELL_EVENT_RETENTION;

        if (floor > 0) {
          yield* sql`DELETE FROM shell_events WHERE sequence <= ${floor}`.pipe(
            shellStoreFailure("EventStore.prune")
          );
        }

        const cutoff =
          DateTime.toEpochMillis(yield* DateTime.now) -
          Duration.toMillis(COMMAND_RECEIPT_RETENTION);

        yield* sql`
          DELETE FROM command_receipts
          WHERE command_id IN (
            SELECT command_id FROM command_receipts
            WHERE accepted_at < ${cutoff}
            ORDER BY accepted_at
            LIMIT ${RECEIPT_PRUNE_BATCH}
          )
        `.pipe(shellStoreFailure("EventStore.prune"));
      }).pipe(Effect.withSpan("EventStore.prune"));

      const readPage = (afterSequence: number, throughSequence: number) =>
        sql`
          SELECT sequence, aggregate_kind, aggregate_id, event_type, occurred_at, command_id
          FROM shell_events
          WHERE sequence > ${afterSequence} AND sequence <= ${throughSequence}
          ORDER BY sequence
          LIMIT ${READ_PAGE_SIZE}
        `.pipe(
          Effect.flatMap(decodeRows),
          shellStoreFailure("EventStore.readRange")
        );

      const readRange = (input: {
        readonly afterSequence: number;
        readonly throughSequence: number;
      }) =>
        Stream.paginate(input.afterSequence, (cursor) =>
          readPage(cursor, input.throughSequence).pipe(
            Effect.map(
              (rows) =>
                [
                  Arr.getSomes(rows.map(toEvent)),
                  rows.length < READ_PAGE_SIZE
                    ? Option.none()
                    : Option.map(Arr.last(rows), (row) => row.sequence),
                ] as const
            )
          )
        );

      const replayStats = Effect.fn("EventStore.replayStats")(
        function* (input: {
          readonly afterSequence: number;
          readonly throughSequence: number;
        }) {
          const rows = yield* sql`
            SELECT COUNT(*) AS events, COALESCE(SUM(LENGTH(payload_json)), 0) AS bytes
            FROM shell_events
            WHERE sequence > ${input.afterSequence} AND sequence <= ${input.throughSequence}
          `.pipe(Effect.flatMap(decodeStats));

          const [row] = rows;

          return {
            events: row?.events ?? 0,
            payloadBytes: row?.bytes ?? 0,
          };
        },
        shellStoreFailure("EventStore.replayStats")
      );

      const publish = (events: ReadonlyArray<StoredShellEvent>) =>
        PubSub.publishAll(pubsub, events).pipe(Effect.asVoid);

      const subscribe = PubSub.subscribe(pubsub);

      const eventsAfter = (
        afterSequence: number,
        filter: (event: StoredShellEvent) => boolean
      ) =>
        replayAndBufferProjectedLiveEvents(
          {
            subscribe,
            latestSequence,
            replay: (throughSequence) =>
              readRange({ afterSequence, throughSequence }).pipe(
                Stream.filter(filter)
              ),
            afterSequence,
            filter,
            project: (event: StoredShellEvent) => event,
          },
          DEFAULT_LIVE_STREAM_LIMITS
        );

      return EventStore.of({
        append,
        prune,
        latestSequence,
        earliestRetainedSequence,
        readRange,
        replayStats,
        publish,
        subscribe,
        eventsAfter,
      });
    })
  );
}
