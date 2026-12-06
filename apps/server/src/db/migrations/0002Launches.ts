import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const Launches0002 = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE thread_launches (
      command_id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL UNIQUE,
      project_id TEXT NOT NULL,
      phase TEXT NOT NULL CHECK (phase IN ('created', 'workspace', 'ensured')),
      input_json TEXT NOT NULL,
      from_login TEXT NOT NULL,
      cwd TEXT,
      branch TEXT,
      worktree_path TEXT,
      worktree_created INTEGER NOT NULL DEFAULT 0,
      branch_created INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    )
  `;
});
