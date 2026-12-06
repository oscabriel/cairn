import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const ModelHealthReset0013 = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`ALTER TABLE model_health ADD COLUMN reset_at INTEGER`;
});
