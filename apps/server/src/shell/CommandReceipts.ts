import { Context, DateTime, Effect, Layer, Option, Schema } from "effect";
import { SqlClient } from "effect/sql";

import { AggregateKind, ShellCommandRejection } from "./ShellCommands.ts";
import { shellStoreFailure } from "./ShellStoreError.ts";
import type { ShellStoreError } from "./ShellStoreError.ts";

export interface CommandReceipt {
  readonly commandId: string;
  readonly commandType: string;
  readonly aggregateKind: typeof AggregateKind.Type;
  readonly aggregateId: string;
  readonly acceptedAt: DateTime.Utc;
  readonly resultSequence: number;
  readonly rejection: Option.Option<ShellCommandRejection>;
}

const StoredReceipt = Schema.Struct({
  command_id: Schema.String,
  command_type: Schema.String,
  aggregate_kind: AggregateKind,
  aggregate_id: Schema.String,
  accepted_at: Schema.DateTimeUtcFromMillis,
  result_sequence: Schema.Int,
  error_json: Schema.OptionFromNullOr(
    Schema.fromJsonString(Schema.toCodecJson(ShellCommandRejection))
  ),
});

const decodeRows = Schema.decodeUnknownEffect(Schema.Array(StoredReceipt));

const encodeRejection = Schema.encodeEffect(
  Schema.fromJsonString(Schema.toCodecJson(ShellCommandRejection))
);

export class CommandReceipts extends Context.Service<
  CommandReceipts,
  {
    find(
      commandId: string
    ): Effect.Effect<Option.Option<CommandReceipt>, ShellStoreError>;
    write(receipt: CommandReceipt): Effect.Effect<void, ShellStoreError>;
  }
>()("cairn/server/shell/CommandReceipts") {
  static readonly layerNoDeps = Layer.effect(
    CommandReceipts,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;

      const find = Effect.fn("CommandReceipts.find")(function* (
        commandId: string
      ) {
        const rows = yield* sql`
            SELECT command_id, command_type, aggregate_kind, aggregate_id, accepted_at,
              result_sequence, error_json
            FROM command_receipts WHERE command_id = ${commandId}
          `.pipe(Effect.flatMap(decodeRows));

        return Option.map(
          Option.fromNullishOr(rows[0]),
          (row): CommandReceipt => ({
            commandId: row.command_id,
            commandType: row.command_type,
            aggregateKind: row.aggregate_kind,
            aggregateId: row.aggregate_id,
            acceptedAt: row.accepted_at,
            resultSequence: row.result_sequence,
            rejection: row.error_json,
          })
        );
      }, shellStoreFailure("CommandReceipts.find"));

      const write = Effect.fn("CommandReceipts.write")(function* (
        receipt: CommandReceipt
      ) {
        const errorJson = Option.isSome(receipt.rejection)
          ? yield* encodeRejection(receipt.rejection.value)
          : null;

        yield* sql`
            INSERT INTO command_receipts (
              command_id, command_type, aggregate_kind, aggregate_id, accepted_at,
              result_sequence, status, error_json
            )
            VALUES (
              ${receipt.commandId},
              ${receipt.commandType},
              ${receipt.aggregateKind},
              ${receipt.aggregateId},
              ${DateTime.toEpochMillis(receipt.acceptedAt)},
              ${receipt.resultSequence},
              ${Option.isSome(receipt.rejection) ? "rejected" : "accepted"},
              ${errorJson}
            )
          `;
      }, shellStoreFailure("CommandReceipts.write"));

      return CommandReceipts.of({ find, write });
    })
  );
}
