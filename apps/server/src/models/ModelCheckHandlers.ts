import { Unavailable } from "@cairn/protocol/Errors";
import { CairnRpcs } from "@cairn/protocol/Rpc";
import { Effect, Option } from "effect";

import { ModelSpecs } from "./ModelSpecs.ts";

export const ModelCheckHandlers = CairnRpcs.toLayerHandler(
  "models.check",
  Effect.gen(function* () {
    const specs = yield* ModelSpecs;

    return (input, { requestId }) =>
      specs.check(input.specs).pipe(
        Effect.mapError(
          (failure) =>
            new Unavailable({
              message: failure.message,
              requestId: Option.some(String(requestId)),
            })
        )
      );
  })
);
