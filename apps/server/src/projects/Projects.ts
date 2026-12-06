import type { ProjectId } from "@cairn/protocol/Ids";
import { ProjectShell } from "@cairn/protocol/Shell";
import { Context, DateTime, Effect, Layer, Option, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { shellStoreFailure } from "../shell/ShellStoreError.ts";
import type { ShellStoreError } from "../shell/ShellStoreError.ts";

export interface ProjectRow {
  readonly shell: ProjectShell;
  readonly deletedAt: Option.Option<DateTime.Utc>;
}

const StoredProject = Schema.Struct({
  deleted_at: Schema.OptionFromNullOr(Schema.DateTimeUtcFromMillis),
  shell_json: Schema.fromJsonString(Schema.toCodecJson(ProjectShell)),
});

const decodeRows = Schema.decodeUnknownEffect(Schema.Array(StoredProject));

const encodeShell = Schema.encodeEffect(
  Schema.fromJsonString(Schema.toCodecJson(ProjectShell))
);

const toRow = (stored: typeof StoredProject.Type): ProjectRow => ({
  shell: stored.shell_json,
  deletedAt: stored.deleted_at,
});

export const isActiveProject = (row: ProjectRow) =>
  Option.isNone(row.deletedAt);

export class Projects extends Context.Service<
  Projects,
  {
    get(
      projectId: ProjectId
    ): Effect.Effect<Option.Option<ProjectRow>, ShellStoreError>;
    activeByWorkspaceRoot(
      workspaceRoot: string
    ): Effect.Effect<Option.Option<ProjectRow>, ShellStoreError>;
    readonly listActive: Effect.Effect<
      ReadonlyArray<ProjectShell>,
      ShellStoreError
    >;
    write(row: ProjectRow): Effect.Effect<void, ShellStoreError>;
  }
>()("cairn/server/projects/Projects") {
  static readonly layerNoDeps = Layer.effect(
    Projects,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;

      const get = Effect.fn("Projects.get")(function* (projectId: ProjectId) {
        const rows = yield* sql`
            SELECT deleted_at, shell_json FROM projects WHERE id = ${projectId}
          `.pipe(Effect.flatMap(decodeRows));

        return Option.map(Option.fromNullishOr(rows[0]), toRow);
      }, shellStoreFailure("Projects.get"));

      const activeByWorkspaceRoot = Effect.fn("Projects.activeByWorkspaceRoot")(
        function* (workspaceRoot: string) {
          const rows = yield* sql`
            SELECT deleted_at, shell_json FROM projects
            WHERE workspace_root = ${workspaceRoot} AND deleted_at IS NULL
          `.pipe(Effect.flatMap(decodeRows));

          return Option.map(Option.fromNullishOr(rows[0]), toRow);
        },
        shellStoreFailure("Projects.activeByWorkspaceRoot")
      );

      const listActive = sql`
        SELECT deleted_at, shell_json FROM projects
        WHERE deleted_at IS NULL ORDER BY created_at, id
      `.pipe(
        Effect.flatMap(decodeRows),
        Effect.map((rows) => rows.map((row) => row.shell_json)),
        shellStoreFailure("Projects.listActive"),
        Effect.withSpan("Projects.listActive")
      );

      const write = Effect.fn("Projects.write")(function* (row: ProjectRow) {
        const shellJson = yield* encodeShell(row.shell);

        const deletedAt = Option.match(row.deletedAt, {
          onNone: () => null,
          onSome: DateTime.toEpochMillis,
        });

        yield* sql`
            INSERT INTO projects (id, workspace_root, created_at, deleted_at, shell_json)
            VALUES (
              ${row.shell.id},
              ${row.shell.workspaceRoot},
              ${DateTime.toEpochMillis(row.shell.createdAt)},
              ${deletedAt},
              ${shellJson}
            )
            ON CONFLICT (id) DO UPDATE SET
              workspace_root = excluded.workspace_root,
              deleted_at = excluded.deleted_at,
              shell_json = excluded.shell_json
          `;
      }, shellStoreFailure("Projects.write"));

      return Projects.of({ get, activeByWorkspaceRoot, listActive, write });
    })
  );
}
