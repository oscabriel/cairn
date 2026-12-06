import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const OAuthCredentials0007 = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    CREATE TABLE oauth_credentials (
      provider_id TEXT PRIMARY KEY,
      credential_json TEXT NOT NULL,
      signed_in_at INTEGER NOT NULL,
      refreshed_at INTEGER,
      updated_at INTEGER NOT NULL
    )
  `;
});
