import { Unavailable } from "@cairn/protocol/Errors";
import { CairnRpcs } from "@cairn/protocol/Rpc";
import { Effect, Layer, Option } from "effect";

import { ExecutorLink } from "./ExecutorLink.ts";

export const ExecutorStatusHandler = CairnRpcs.toLayerHandler(
  "executor.status",
  Effect.gen(function* () {
    const link = yield* ExecutorLink;

    return () => link.status;
  })
);

export const ExecutorSignInHandler = CairnRpcs.toLayerHandler(
  "executor.signIn",
  Effect.gen(function* () {
    const link = yield* ExecutorLink;

    return (_input, { requestId }) =>
      link.signIn.pipe(
        Effect.map((authorizeUrl) => ({ authorizeUrl })),
        Effect.mapError(
          (failure) =>
            new Unavailable({
              message: failure.message.slice(0, 4096),
              requestId: Option.some(String(requestId)),
            })
        )
      );
  })
);

export const ExecutorHandlers = Layer.mergeAll(
  ExecutorStatusHandler,
  ExecutorSignInHandler
);
