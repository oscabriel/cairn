import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const Spend0009 = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE spend_totals (
      conversation_id INTEGER NOT NULL,
      model_key TEXT NOT NULL,
      thread_id TEXT,
      input INTEGER NOT NULL,
      output INTEGER NOT NULL,
      cache_read INTEGER NOT NULL,
      cache_write INTEGER NOT NULL,
      reasoning INTEGER,
      list_micros INTEGER,
      basis TEXT NOT NULL,
      unpriced_tokens INTEGER NOT NULL,
      updated_seq INTEGER NOT NULL,
      PRIMARY KEY (conversation_id, model_key)
    )
  `;
  yield* sql`CREATE INDEX spend_totals_thread ON spend_totals (thread_id)`;

  yield* sql`
    CREATE TABLE spend_events (
      source TEXT NOT NULL,
      key TEXT NOT NULL,
      model_key TEXT NOT NULL,
      thread_id TEXT,
      input INTEGER NOT NULL,
      output INTEGER NOT NULL,
      cache_read INTEGER NOT NULL,
      cache_write INTEGER NOT NULL,
      reasoning INTEGER,
      list_micros INTEGER,
      basis TEXT NOT NULL,
      unpriced_tokens INTEGER NOT NULL,
      at INTEGER NOT NULL,
      PRIMARY KEY (source, key, model_key)
    )
  `;
  yield* sql`CREATE INDEX spend_events_thread ON spend_events (thread_id)`;
});
