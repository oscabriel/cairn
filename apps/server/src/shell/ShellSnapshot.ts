import type { ShellSnapshot as ShellSnapshotValue } from "@cairn/protocol/Shell";
import { Context, Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";

import { Projects } from "../projects/Projects.ts";
import { EventStore } from "./EventStore.ts";
import { shellStoreFailure } from "./ShellStoreError.ts";
import type { ShellStoreError } from "./ShellStoreError.ts";
import { ThreadRows } from "./ThreadRows.ts";

export class ShellSnapshot extends Context.Service<
  ShellSnapshot,
  {
    readonly load: Effect.Effect<ShellSnapshotValue, ShellStoreError>;
  }
>()("cairn/server/shell/ShellSnapshot") {
  static readonly layerNoDeps = Layer.effect(
    ShellSnapshot,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const projects = yield* Projects;
      const threads = yield* ThreadRows;
      const eventStore = yield* EventStore;

      const load = sql
        .withTransaction(
          Effect.all({
            projects: projects.listActive,
            threads: threads.listLive,
            snapshotSequence: eventStore.latestSequence,
          })
        )
        .pipe(
          Effect.catchTag("SqlError", (cause) =>
            shellStoreFailure("ShellSnapshot.load")(Effect.fail(cause))
          ),
          Effect.map((read): ShellSnapshotValue => ({
            snapshotSequence: read.snapshotSequence,
            projects: read.projects,
            threads: read.threads.map((row) => row.shell),
          })),
          Effect.withSpan("ShellSnapshot.load")
        );

      return ShellSnapshot.of({ load });
    })
  );
}
