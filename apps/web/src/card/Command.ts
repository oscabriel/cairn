import { COMPOSER_TYPING_IDLE_MS } from "@cairn/client-logic/ComposerTypingGuard";
import { ApprovalId, ThreadId } from "@cairn/protocol/Ids";
import { ApprovalDecision, LaunchEdits } from "@cairn/protocol/Policy";
import { Duration, Effect, Layer, Schema } from "effect";
import { Command } from "effect/ui";

import { CairnConnection, withBoundary } from "../connection/Connection.ts";
import { callFailureText } from "../connection/Failure.ts";
import { RequestCardMessage } from "./Message.ts";
import { CardAnswer } from "./Model.ts";

export const ADVANCE_MS = 200;

export const UNDO_MS = 3000;

export const RespondToRequestArgs = Schema.Struct({
  threadId: ThreadId,
  approvalId: ApprovalId,
  decision: ApprovalDecision,
  reason: Schema.Option(Schema.String),
  answers: Schema.Option(Schema.Array(CardAnswer)),
  launch: Schema.Option(LaunchEdits),
});

export class RespondToRequest extends Command.Service<RespondToRequest>()(
  "cairn/card/RespondToRequest",
  {
    args: RespondToRequestArgs,
    success: RequestCardMessage,
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const connection = yield* CairnConnection;

      return (input) =>
        withBoundary(
          Effect.flatMap(connection.get, (client) =>
            client["thread.respond"](input)
          )
        ).pipe(
          Effect.match({
            onSuccess: () =>
              RequestCardMessage.SucceededRespondToRequest({
                approvalId: input.approvalId,
              }),
            onFailure: (failure) =>
              RequestCardMessage.FailedRespondToRequest({
                approvalId: input.approvalId,
                message: callFailureText(failure, {
                  reconnecting:
                    "Cairn is reconnecting. Answer again once it is back.",
                  cutOff:
                    "The connection dropped before Cairn answered. Answer again once it is back.",
                  fallback: "The answer did not reach Cairn. Try again.",
                }),
              }),
          })
        );
    })
  );
}

export class CheckModels extends Command.Service<CheckModels>()(
  "cairn/card/CheckModels",
  {
    args: {
      approvalId: ApprovalId,
      generation: Schema.Int,
      specs: Schema.Array(Schema.String),
    },
    success: RequestCardMessage,
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const connection = yield* CairnConnection;

      return ({ approvalId, generation, specs }) =>
        withBoundary(
          Effect.flatMap(connection.get, (client) =>
            client["models.check"]({ specs })
          )
        ).pipe(
          Effect.match({
            onSuccess: (checks) =>
              RequestCardMessage.SucceededCheckModels({
                approvalId,
                generation,
                checks,
              }),
            onFailure: (failure) =>
              RequestCardMessage.FailedCheckModels({
                approvalId,
                generation,
                message: callFailureText(failure, {
                  reconnecting: "Cairn is reconnecting.",
                  cutOff: "The connection dropped before Cairn answered.",
                  fallback: "The models could not be checked.",
                }),
              }),
          })
        );
    })
  );
}

export const WaitToAdvanceArgs = Schema.Struct({
  approvalId: ApprovalId,
  index: Schema.Int,
  timer: Schema.Int,
});

export const WaitToAdvance = Command.make(
  "WaitToAdvance",
  { args: WaitToAdvanceArgs, mode: "switch" },
  (input) =>
    Effect.as(
      Effect.sleep(Duration.millis(ADVANCE_MS)),
      RequestCardMessage.CompletedWaitToAdvance(input)
    )
);

export const WaitToSend = Command.make(
  "WaitToSend",
  { args: { approvalId: ApprovalId, timer: Schema.Int }, mode: "switch" },
  (input) =>
    Effect.as(
      Effect.sleep(Duration.millis(UNDO_MS)),
      RequestCardMessage.CompletedWaitToSend(input)
    )
);

export const WaitTypingPauseArgs = Schema.Struct({ timer: Schema.Int });

export const WaitTypingPause = Command.make(
  "WaitTypingPause",
  { args: WaitTypingPauseArgs, mode: "switch" },
  (input) =>
    Effect.as(
      Effect.sleep(Duration.millis(COMPOSER_TYPING_IDLE_MS)),
      RequestCardMessage.CompletedWaitTypingPause(input)
    )
);

export type RequestCardCommands = RespondToRequest | CheckModels;

export const requestCardCommandLayers: Layer.Layer<
  RequestCardCommands,
  never,
  CairnConnection
> = Layer.mergeAll(RespondToRequest.layer, CheckModels.layer);
