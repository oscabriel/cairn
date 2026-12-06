import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const Artifacts0010 = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE artifacts (
      id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL,
      project_slug TEXT NOT NULL,
      name TEXT NOT NULL,
      kind TEXT CHECK (kind IS NULL OR kind IN ('file', 'folder')),
      url TEXT,
      hash TEXT,
      bytes INTEGER,
      claimed_at INTEGER NOT NULL,
      published_at INTEGER,
      updated_at INTEGER NOT NULL,
      revoked_at INTEGER,
      UNIQUE (project_slug, name)
    )
  `;
  yield* sql`CREATE INDEX artifacts_thread ON artifacts (thread_id)`;
});
