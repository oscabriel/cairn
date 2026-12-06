import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const ChildWorkspaces0012 = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE child_workspaces (
      child_thread_id TEXT PRIMARY KEY,
      parent_thread_id TEXT NOT NULL,
      repo_root TEXT NOT NULL,
      worktree_path TEXT NOT NULL UNIQUE,
      branch TEXT NOT NULL,
      base_sha TEXT NOT NULL,
      base_ref TEXT NOT NULL,
      state TEXT NOT NULL CHECK (state IN ('planned', 'ready', 'released')),
      worktree_created INTEGER NOT NULL DEFAULT 0,
      branch_created INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )
  `;
  yield* sql`
    CREATE INDEX child_workspaces_parent ON child_workspaces (parent_thread_id)
  `;
});
