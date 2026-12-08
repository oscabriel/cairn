import type { BrainId } from "@cairn/domain/Ids";
import { Context, Effect, Layer, Option, Schema } from "effect";

import type { BrainRequestFailed, BrainTarget } from "./BrainHttp.ts";
import { ConnectionSupervisor, isLive } from "./ConnectionSupervisor.ts";

export class BrainUnavailable extends Schema.TaggedError<BrainUnavailable>()(
  "BrainUnavailable",
  {
    brainId: Schema.String,
    reason: Schema.Literals(["unknown_brain", "not_live"]),
  }
) {}

export class BrainAccess extends Context.Service<
  BrainAccess,
  {
    targetOf(brainId: BrainId): Effect.Effect<BrainTarget, BrainUnavailable>;
    report(brainId: BrainId, failed: BrainRequestFailed): Effect.Effect<void>;
  }
>()("cairn/web/queries/BrainAccess") {
  static readonly layer = Layer.effect(
    BrainAccess,
    Effect.gen(function* () {
      const supervisor = yield* ConnectionSupervisor;

      const targetOf = Effect.fn("BrainAccess.targetOf")(function* (
        brainId: BrainId
      ) {
        const connection = yield* supervisor.get(brainId);

        if (Option.isNone(connection)) {
          return yield* new BrainUnavailable({
            brainId,
            reason: "unknown_brain",
          });
        }

        if (!isLive(connection.value)) {
          return yield* new BrainUnavailable({ brainId, reason: "not_live" });
        }

        return connection.value.target;
      });

      return BrainAccess.of({
        targetOf,
        report: (brainId, failed) => supervisor.report(brainId, failed),
      });
    })
  );
}
