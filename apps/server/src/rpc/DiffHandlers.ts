import { NotFound, Unavailable } from "@cairn/protocol/Errors";
import { CairnRpcs } from "@cairn/protocol/Rpc";
import { Effect, Layer, Option } from "effect";

import type { DiffError } from "../git/Diffs.ts";
import { Diffs } from "../git/Diffs.ts";

export const diffFailure = (
  failure: DiffError,
  requestId: Option.Option<string>
): NotFound | Unavailable =>
  failure.reason === "failed"
    ? new Unavailable({ message: failure.message, requestId })
    : new NotFound({
        message: failure.message,
        resource:
          failure.reason === "thread_not_found" ? "thread" : "checkpoint",
        id: failure.threadId,
        requestId,
      });

export const DiffHandlers = {
  layer: Layer.mergeAll(
    CairnRpcs.toLayerHandler(
      "diff.turn",
      Diffs.useSync(
        (diffs) =>
          (input, { requestId }) =>
            diffs
              .turn(input)
              .pipe(
                Effect.mapError((failure) =>
                  diffFailure(failure, Option.some(String(requestId)))
                )
              )
      )
    ),
    CairnRpcs.toLayerHandler(
      "diff.full",
      Diffs.useSync(
        (diffs) =>
          (input, { requestId }) =>
            diffs
              .full(input)
              .pipe(
                Effect.mapError((failure) =>
                  diffFailure(failure, Option.some(String(requestId)))
                )
              )
      )
    )
  ),
};
