import {
  Internal,
  InvalidInput,
  NotFound,
  Unavailable,
} from "@cairn/protocol/Errors";
import { CairnRpcs } from "@cairn/protocol/Rpc";
import { Effect, Layer, Match, Option } from "effect";

import { publicText } from "../rpc/PublicText.ts";
import { GoalBook } from "./GoalBook.ts";
import type { GoalError } from "./GoalBook.ts";

export const goalErrorOf = (error: GoalError, requestId: string) =>
  Match.value(error.reason).pipe(
    Match.when(
      "thread_not_found",
      () =>
        new NotFound({
          message: publicText(error.message),
          resource: "thread",
          id: error.threadId,
          requestId: Option.some(requestId),
        })
    ),
    Match.when(
      "criterion_not_found",
      () =>
        new InvalidInput({
          message: publicText(error.message),
          field: Option.some("criterionId"),
          requestId: Option.some(requestId),
        })
    ),
    Match.when(
      "invalid_input",
      () =>
        new InvalidInput({
          message: publicText(error.message),
          field: error.field,
          requestId: Option.some(requestId),
        })
    ),
    Match.when(
      "unavailable",
      () =>
        new Unavailable({
          message: publicText(error.message),
          requestId: Option.some(requestId),
        })
    ),
    Match.when(
      "store_failed",
      () =>
        new Internal({
          message: publicText(error.message),
          requestId: Option.some(requestId),
        })
    ),
    Match.exhaustive
  );

export const GoalHandlers = Layer.mergeAll(
  CairnRpcs.toLayerHandler(
    "goal.setCriteria",
    Effect.gen(function* () {
      const goals = yield* GoalBook;

      return (input, { requestId }) =>
        goals
          .setCriteria(input)
          .pipe(
            Effect.mapError((failed) => goalErrorOf(failed, String(requestId)))
          );
    })
  ),
  CairnRpcs.toLayerHandler(
    "goal.mark",
    Effect.gen(function* () {
      const goals = yield* GoalBook;

      return (input, { requestId }) =>
        goals.mark(input).pipe(
          Effect.asVoid,
          Effect.mapError((failed) => goalErrorOf(failed, String(requestId)))
        );
    })
  )
);
