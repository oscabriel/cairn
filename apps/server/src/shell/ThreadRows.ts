import type { ProjectId, ThreadId } from "@cairn/protocol/Ids";
import { ThreadShell } from "@cairn/protocol/Shell";
import { Context, DateTime, Effect, Layer, Option, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { shellStoreFailure } from "./ShellStoreError.ts";
import type { ShellStoreError } from "./ShellStoreError.ts";

export interface ThreadRow {
  readonly shell: ThreadShell;
  readonly deletedAt: Option.Option<DateTime.Utc>;
}

const OptionalMillis = Schema.OptionFromNullOr(Schema.DateTimeUtcFromMillis);

const StoredThread = Schema.Struct({
  deleted_at: OptionalMillis,
  shell_json: Schema.fromJsonString(Schema.toCodecJson(ThreadShell)),
});

const decodeRows = Schema.decodeUnknownEffect(Schema.Array(StoredThread));

const encodeShell = Schema.encodeEffect(
  Schema.fromJsonString(Schema.toCodecJson(ThreadShell))
);

const toRow = (stored: typeof StoredThread.Type): ThreadRow => ({
  shell: stored.shell_json,
  deletedAt: stored.deleted_at,
});

const millisOrNull = (value: Option.Option<DateTime.Utc>) =>
  Option.match(value, { onNone: () => null, onSome: DateTime.toEpochMillis });

export const isLiveThread = (row: ThreadRow) =>
  Option.isNone(row.deletedAt) && Option.isNone(row.shell.archivedAt);

export class ThreadRows extends Context.Service<
  ThreadRows,
  {
    get(
      threadId: ThreadId
    ): Effect.Effect<Option.Option<ThreadRow>, ShellStoreError>;
    readonly listLive: Effect.Effect<ReadonlyArray<ThreadRow>, ShellStoreError>;
    listByProject(
      projectId: ProjectId
    ): Effect.Effect<ReadonlyArray<ThreadRow>, ShellStoreError>;
    listPrevious(
      projectId: ProjectId,
      after: Option.Option<{
        readonly archivedAt: DateTime.Utc;
        readonly threadId: ThreadId;
      }>,
      limit: number
    ): Effect.Effect<ReadonlyArray<ThreadRow>, ShellStoreError>;
    write(row: ThreadRow): Effect.Effect<void, ShellStoreError>;
  }
>()("cairn/server/shell/ThreadRows") {
  static readonly layerNoDeps = Layer.effect(
    ThreadRows,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;

      const get = Effect.fn("ThreadRows.get")(function* (threadId: ThreadId) {
        const rows = yield* sql`
            SELECT deleted_at, shell_json FROM threads WHERE id = ${threadId}
          `.pipe(Effect.flatMap(decodeRows));

        return Option.map(Option.fromNullishOr(rows[0]), toRow);
      }, shellStoreFailure("ThreadRows.get"));

      const listLive = sql`
        SELECT deleted_at, shell_json FROM threads
        WHERE archived_at IS NULL AND deleted_at IS NULL
        ORDER BY created_at, id
      `.pipe(
        Effect.flatMap(decodeRows),
        Effect.map((rows) => rows.map(toRow)),
        shellStoreFailure("ThreadRows.listLive"),
        Effect.withSpan("ThreadRows.listLive")
      );

      const listByProject = Effect.fn("ThreadRows.listByProject")(function* (
        projectId: ProjectId
      ) {
        const rows = yield* sql`
            SELECT deleted_at, shell_json FROM threads
            WHERE project_id = ${projectId} AND deleted_at IS NULL
            ORDER BY created_at, id
          `.pipe(Effect.flatMap(decodeRows));

        return rows.map(toRow);
      }, shellStoreFailure("ThreadRows.listByProject"));

      const listPrevious = Effect.fn("ThreadRows.listPrevious")(function* (
        projectId: ProjectId,
        after: Option.Option<{
          readonly archivedAt: DateTime.Utc;
          readonly threadId: ThreadId;
        }>,
        limit: number
      ) {
        const rows = yield* Option.match(after, {
          onNone: () => sql`
            SELECT deleted_at, shell_json FROM threads
            WHERE project_id = ${projectId} AND deleted_at IS NULL AND archived_at IS NOT NULL
              AND json_extract(shell_json, '$.lineage') IS NULL
            ORDER BY archived_at DESC, id DESC
            LIMIT ${limit}
          `,
          onSome: (cursor) => {
            const at = DateTime.toEpochMillis(cursor.archivedAt);

            return sql`
              SELECT deleted_at, shell_json FROM threads
              WHERE project_id = ${projectId} AND deleted_at IS NULL AND archived_at IS NOT NULL
                AND json_extract(shell_json, '$.lineage') IS NULL
                AND (archived_at < ${at} OR (archived_at = ${at} AND id < ${cursor.threadId}))
              ORDER BY archived_at DESC, id DESC
              LIMIT ${limit}
            `;
          },
        }).pipe(Effect.flatMap(decodeRows));

        return rows.map(toRow);
      }, shellStoreFailure("ThreadRows.listPrevious"));

      const write = Effect.fn("ThreadRows.write")(function* (row: ThreadRow) {
        const { shell } = row;
        const shellJson = yield* encodeShell(shell);

        yield* sql`
            INSERT INTO threads (
              id, project_id, created_at, updated_at, archived_at, deleted_at, shell_json
            )
            VALUES (
              ${shell.id},
              ${shell.projectId},
              ${DateTime.toEpochMillis(shell.createdAt)},
              ${DateTime.toEpochMillis(shell.updatedAt)},
              ${millisOrNull(shell.archivedAt)},
              ${millisOrNull(row.deletedAt)},
              ${shellJson}
            )
            ON CONFLICT (id) DO UPDATE SET
              project_id = excluded.project_id,
              updated_at = excluded.updated_at,
              archived_at = excluded.archived_at,
              deleted_at = excluded.deleted_at,
              shell_json = excluded.shell_json
          `;
      }, shellStoreFailure("ThreadRows.write"));

      return ThreadRows.of({
        get,
        listLive,
        listByProject,
        listPrevious,
        write,
      });
    })
  );
}
