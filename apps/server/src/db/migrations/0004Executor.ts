import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const Executor0004 = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE executor_grant (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      server_url TEXT NOT NULL,
      oauth_state TEXT NOT NULL,
      client_redirect_url TEXT,
      pending_state TEXT,
      pending_at INTEGER,
      imported_at INTEGER,
      signed_in_at INTEGER,
      updated_at INTEGER NOT NULL
    )
  `;

  yield* sql`
    CREATE TABLE executor_sign_in_needed (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      at INTEGER NOT NULL,
      detail TEXT NOT NULL,
      notified_at INTEGER
    )
  `;
});
