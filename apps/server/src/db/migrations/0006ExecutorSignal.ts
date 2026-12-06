import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const ExecutorSignal0006 = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`DROP TABLE IF EXISTS executor_sign_in_needed`;
});
