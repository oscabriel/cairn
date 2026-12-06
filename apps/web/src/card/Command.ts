// The request card's Commands: settling a request (`thread.respond`), asking what the models a
// brief or a launch names resolve to (`models.check`), and the three pauses the card waits out (a
// single pick's advance, a question card's undo window, and the composer's typing pause). The two
// calls are `Command.Service`s whose Layers capture the live connection, so the card requires only
// these Commands; the pauses need nothing beyond the clock. Every read of the client goes through
// `withBoundary` (T19).

import { COMPOSER_TYPING_IDLE_MS } from "@cairn/client-logic/ComposerTypingGuard";
import { ApprovalId, ThreadId } from "@cairn/protocol/Ids";
import { ApprovalDecision, LaunchEdits } from "@cairn/protocol/Policy";
import { Duration, Effect, Layer, Schema } from "effect";
import { Command } from "effect/ui";

import { CairnConnection, withBoundary } from "../connection/Connection.ts";
import { callFailureText } from "../connection/Failure.ts";
import { RequestCardMessage } from "./Message.ts";
import { CardAnswer } from "./Model.ts";

/** The pause after a single pick before the card moves to the next question (t3code's). */
export const ADVANCE_MS = 200;

/** How long an answer to a question card can be taken back before it is sent. */
export const UNDO_MS = 3000;

/** What settling one request sends. */
export const RespondToRequestArgs = Schema.Struct({
  threadId: ThreadId,
  approvalId: ApprovalId,
  decision: ApprovalDecision,
  reason: Schema.Option(Schema.String),
  answers: Schema.Option(Schema.Array(CardAnswer)),
  /** The budget the user set on a brief's or a launch's card, with Go (ADR 0047). */
  launch: Schema.Option(LaunchEdits),
});

/** Asks the brain to settle one request. */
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

/** Asks the brain what the models a brief or a launch names resolve to now. */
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

/**
 * The pause after a single pick. A later pick makes this pause stale (`timer`), so a new one
 * switches the earlier out.
 */
export const WaitToAdvanceArgs = Schema.Struct({
  approvalId: ApprovalId,
  index: Schema.Int,
  timer: Schema.Int,
});

/** Waits out the pause after a single pick (`WaitToAdvanceArgs`). */
export const WaitToAdvance = Command.make(
  "WaitToAdvance",
  { args: WaitToAdvanceArgs, mode: "switch" },
  (input) =>
    Effect.as(
      Effect.sleep(Duration.millis(ADVANCE_MS)),
      RequestCardMessage.CompletedWaitToAdvance(input)
    )
);

/** Waits out a question card's undo window; an Undo makes it stale, as `WaitToAdvance`. */
export const WaitToSend = Command.make(
  "WaitToSend",
  { args: { approvalId: ApprovalId, timer: Schema.Int }, mode: "switch" },
  (input) =>
    Effect.as(
      Effect.sleep(Duration.millis(UNDO_MS)),
      RequestCardMessage.CompletedWaitToSend(input)
    )
);

/** The pause after a keystroke in the composer; a later keystroke switches it out. */
export const WaitTypingPauseArgs = Schema.Struct({ timer: Schema.Int });

/** Waits out the composer's typing pause (`WaitTypingPauseArgs`). */
export const WaitTypingPause = Command.make(
  "WaitTypingPause",
  { args: WaitTypingPauseArgs, mode: "switch" },
  (input) =>
    Effect.as(
      Effect.sleep(Duration.millis(COMPOSER_TYPING_IDLE_MS)),
      RequestCardMessage.CompletedWaitTypingPause(input)
    )
);

/** Every request card Command that reaches the brain. */
export type RequestCardCommands = RespondToRequest | CheckModels;

/** The request card's Command Layers over the live connection. */
export const requestCardCommandLayers: Layer.Layer<
  RequestCardCommands,
  never,
  CairnConnection
> = Layer.mergeAll(RespondToRequest.layer, CheckModels.layer);
