import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const ParkedRemoved0015 = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`
    UPDATE threads
    SET shell_json = json_set(shell_json, '$.activity', 'idle')
    WHERE json_extract(shell_json, '$.activity') = 'parked'
  `;
  yield* sql`
    UPDATE threads
    SET shell_json = json_remove(shell_json, '$.parkedTaskIds')
    WHERE json_type(shell_json, '$.parkedTaskIds') IS NOT NULL
  `;
});
