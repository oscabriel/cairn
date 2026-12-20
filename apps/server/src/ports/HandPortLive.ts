import type { ThreadId } from "@cairn/domain/Ids";
import { HandFailed, HandPort, NO_RUN_OUTCOME } from "@cairn/domain/Ports";
import type { ApprovalSignal } from "@cairn/domain/Ports";
import type { HandLedgerError } from "@cairn/harness/hands/HandLedger";
import type { AskAnswer } from "@cairn/harness/hands/HandRun";
import { Effect, Layer } from "effect";

import { Hands } from "../hand/Hands.ts";
import type { HandSending } from "../hand/Hands.ts";

const failedWith =
  (threadId: ThreadId, operation: HandFailed["operation"]) =>
  (cause: HandLedgerError) =>
    new HandFailed({
      threadId,
      operation,
      detail:
        cause._tag === "ThreadNotOpen"
          ? "This thread has no conversation on this brain yet."
          : cause.message,
      retryable: cause._tag === "PiDurableError",
    });

const askAnswerOf = (signal: ApprovalSignal): AskAnswer => {
  if (signal._tag !== "Answered") {
    return "lapsed";
  }

  return signal.answer._tag === "tool_gate" &&
    signal.answer.decision !== "decline"
    ? "accepted"
    : "declined";
};

const refusedBeginning = (
  outcome: Exclude<HandSending["outcome"], "admitted" | "known">
): string => {
  switch (outcome) {
    case "read_only": {
      return "The thread is read only by now, and a hand cannot hold an agent to that.";
    }
    case "removed": {
      return "The hand was removed from this brain, so nothing was sent there.";
    }
    case "busy": {
      return "The thread's last run on the hand has not ended.";
    }
    default: {
      return outcome satisfies never;
    }
  }
};

export const HandPortLive = Layer.effect(
  HandPort,
  Effect.gen(function* () {
    const hands = yield* Hands;

    return HandPort.of({
      open: (opening) =>
        Effect.mapError(
          hands.open(opening),
          failedWith(opening.threadId, "open")
        ),
      begin: (assignment) =>
        hands.send({ ...assignment, from: "brain" }).pipe(
          Effect.mapError(failedWith(assignment.threadId, "begin")),
          Effect.flatMap((admission) =>
            admission.outcome === "admitted" || admission.outcome === "known"
              ? Effect.void
              : Effect.fail(
                  new HandFailed({
                    threadId: assignment.threadId,
                    operation: "begin",
                    detail: refusedBeginning(admission.outcome),
                    retryable: false,
                  })
                )
          )
        ),
      stop: (threadId) =>
        hands.stop(threadId).pipe(
          Effect.catchTag("ThreadNotOpen", () =>
            Effect.logDebug(
              "the thread is not open yet; its launch sees the stop"
            ).pipe(Effect.annotateLogs({ threadId }))
          ),
          Effect.mapError(failedWith(threadId, "stop"))
        ),
      setPermissions: (choice) =>
        Effect.mapError(
          hands.setPermissions(choice),
          failedWith(choice.threadId, "permissions")
        ),
      answer: (request) =>
        Effect.mapError(
          hands.decide(
            request.threadId,
            request.approvalId,
            askAnswerOf(request.signal)
          ),
          failedWith(request.threadId, "answer")
        ),
      readOutcome: (threadId, runId) =>
        hands.outcomeOf(threadId, runId).pipe(
          Effect.catchTag(["NotOnHand", "ThreadNotOpen"], () =>
            Effect.succeed(NO_RUN_OUTCOME)
          ),
          Effect.orDie
        ),
    });
  })
);
