import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const RolesRetired0016 = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`DELETE FROM settings WHERE key = 'roleBindings'`;
});
