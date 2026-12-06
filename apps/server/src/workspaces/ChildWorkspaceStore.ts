import { ThreadId } from "@cairn/protocol/Ids";
import { Context, DateTime, Effect, Layer, Option, Schema } from "effect";
import { SqlClient } from "effect/sql";

export const ChildWorkspaceState = Schema.Literals([
  "planned",
  "ready",
  "released",
]);

export type ChildWorkspaceState = typeof ChildWorkspaceState.Type;

export interface ChildWorkspaceRow {
  readonly child: ThreadId;
  readonly parent: ThreadId;
  readonly repoRoot: string;
  readonly worktreePath: string;
  readonly branch: string;
  readonly baseSha: string;
  readonly baseRef: string;
  readonly state: ChildWorkspaceState;
  readonly worktreeCreated: boolean;
  readonly branchCreated: boolean;
}

export class ChildWorkspaceStoreError extends Schema.TaggedError<ChildWorkspaceStoreError>()(
  "ChildWorkspaceStoreError",
  {
    message: Schema.String,
    operation: Schema.String,
    cause: Schema.Defect(),
  }
) {}

const StoredRow = Schema.Struct({
  child_thread_id: ThreadId,
  parent_thread_id: ThreadId,
  repo_root: Schema.String,
  worktree_path: Schema.String,
  branch: Schema.String,
  base_sha: Schema.String,
  base_ref: Schema.String,
  state: ChildWorkspaceState,
  worktree_created: Schema.Int,
  branch_created: Schema.Int,
});

const decodeRows = Schema.decodeUnknownEffect(Schema.Array(StoredRow));

const toRow = (stored: typeof StoredRow.Type): ChildWorkspaceRow => ({
  child: stored.child_thread_id,
  parent: stored.parent_thread_id,
  repoRoot: stored.repo_root,
  worktreePath: stored.worktree_path,
  branch: stored.branch,
  baseSha: stored.base_sha,
  baseRef: stored.base_ref,
  state: stored.state,
  worktreeCreated: stored.worktree_created !== 0,
  branchCreated: stored.branch_created !== 0,
});

const storeFailure =
  (operation: string) =>
  <A, E extends Error, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.mapError(
        (cause) =>
          new ChildWorkspaceStoreError({
            message: `${operation} could not use child_workspaces in cairn.sqlite: ${cause.message}. Retry; nothing was half-written.`,
            operation,
            cause,
          })
      )
    );

export class ChildWorkspaceStore extends Context.Service<
  ChildWorkspaceStore,
  {
    plan(
      row: ChildWorkspaceRow
    ): Effect.Effect<ChildWorkspaceRow, ChildWorkspaceStoreError>;
    get(
      child: ThreadId
    ): Effect.Effect<
      Option.Option<ChildWorkspaceRow>,
      ChildWorkspaceStoreError
    >;
    readonly listOpen: Effect.Effect<
      ReadonlyArray<ChildWorkspaceRow>,
      ChildWorkspaceStoreError
    >;
    children(
      parent: ThreadId
    ): Effect.Effect<
      ReadonlyArray<ChildWorkspaceRow>,
      ChildWorkspaceStoreError
    >;
    update(
      row: ChildWorkspaceRow
    ): Effect.Effect<void, ChildWorkspaceStoreError>;
    remove(child: ThreadId): Effect.Effect<void, ChildWorkspaceStoreError>;
  }
>()("cairn/server/workspaces/ChildWorkspaceStore") {
  static readonly layerNoDeps = Layer.effect(
    ChildWorkspaceStore,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;

      const columns = sql`
        child_thread_id, parent_thread_id, repo_root, worktree_path, branch, base_sha, base_ref,
        state, worktree_created, branch_created
      `;

      const get = Effect.fn("ChildWorkspaceStore.get")(function* (
        child: ThreadId
      ) {
        const rows = yield* sql`
          SELECT ${columns} FROM child_workspaces WHERE child_thread_id = ${child}
        `.pipe(Effect.flatMap(decodeRows));

        return Option.map(Option.fromNullishOr(rows[0]), toRow);
      }, storeFailure("ChildWorkspaceStore.get"));

      const plan = Effect.fn("ChildWorkspaceStore.plan")(function* (
        row: ChildWorkspaceRow
      ) {
        const now = DateTime.toEpochMillis(yield* DateTime.now);

        yield* sql`
            INSERT INTO child_workspaces (
              child_thread_id, parent_thread_id, repo_root, worktree_path, branch, base_sha,
              base_ref, state, worktree_created, branch_created, created_at, updated_at
            ) VALUES (
              ${row.child}, ${row.parent}, ${row.repoRoot}, ${row.worktreePath}, ${row.branch},
              ${row.baseSha}, ${row.baseRef}, ${row.state}, ${row.worktreeCreated ? 1 : 0},
              ${row.branchCreated ? 1 : 0}, ${now}, ${now}
            )
            ON CONFLICT (child_thread_id) DO NOTHING
          `;

        const stored = yield* get(row.child);

        return Option.getOrElse(stored, () => row);
      }, storeFailure("ChildWorkspaceStore.plan"));

      const listOpen = sql`
        SELECT ${columns} FROM child_workspaces
        WHERE state <> 'released'
        ORDER BY created_at, child_thread_id
      `.pipe(
        Effect.flatMap(decodeRows),
        Effect.map((rows) => rows.map(toRow)),
        storeFailure("ChildWorkspaceStore.listOpen"),
        Effect.withSpan("ChildWorkspaceStore.listOpen")
      );

      const children = Effect.fn("ChildWorkspaceStore.children")(function* (
        parent: ThreadId
      ) {
        const rows = yield* sql`
          SELECT ${columns} FROM child_workspaces
          WHERE parent_thread_id = ${parent}
          ORDER BY created_at, child_thread_id
        `.pipe(Effect.flatMap(decodeRows));

        return rows.map(toRow);
      }, storeFailure("ChildWorkspaceStore.children"));

      const update = Effect.fn("ChildWorkspaceStore.update")(function* (
        row: ChildWorkspaceRow
      ) {
        const now = DateTime.toEpochMillis(yield* DateTime.now);

        yield* sql`
          UPDATE child_workspaces SET
            state = ${row.state},
            worktree_created = ${row.worktreeCreated ? 1 : 0},
            branch_created = ${row.branchCreated ? 1 : 0},
            updated_at = ${now}
          WHERE child_thread_id = ${row.child}
        `;
      }, storeFailure("ChildWorkspaceStore.update"));

      const remove = Effect.fn("ChildWorkspaceStore.remove")(function* (
        child: ThreadId
      ) {
        yield* sql`DELETE FROM child_workspaces WHERE child_thread_id = ${child}`;
      }, storeFailure("ChildWorkspaceStore.remove"));

      return ChildWorkspaceStore.of({
        plan,
        get,
        listOpen,
        children,
        update,
        remove,
      });
    })
  );
}
