import { Effect } from "effect";
import { SqlClient } from "effect/sql";

export const CommandReceiptAge0014 = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  yield* sql`CREATE INDEX command_receipts_accepted_at ON command_receipts (accepted_at)`;
});
