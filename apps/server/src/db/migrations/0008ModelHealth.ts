import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const ModelHealth0008 = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE model_health (
      provider_id TEXT PRIMARY KEY,
      last_ok INTEGER,
      last_fail INTEGER,
      last_auth INTEGER,
      transient_json TEXT NOT NULL,
      limited_at INTEGER,
      limited_until INTEGER,
      error TEXT,
      updated_at INTEGER NOT NULL
    )
  `;
});
