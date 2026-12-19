import type { ThreadId } from "@cairn/domain/Ids";
import { HandFailed, HandPort, NO_RUN_OUTCOME } from "@cairn/domain/Ports";
import type { ApprovalSignal } from "@cairn/domain/Ports";
import type { HandLedgerError } from "@cairn/harness/hands/HandLedger";
import { Effect, Layer } from "effect";

import { Hands } from "../hand/Hands.ts";

const failedWith =
  (threadId: ThreadId, operation: HandFailed["operation"]) =>
  (cause: HandLedgerError) =>
    new HandFailed({
      threadId,
      operation,
      detail: cause.message,
      retryable: cause._tag === "PiDurableError",
    });

export const acceptsAsk = (signal: ApprovalSignal): boolean =>
  signal._tag === "Answered" &&
  signal.answer._tag === "tool_gate" &&
  signal.answer.decision !== "decline";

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
                    detail:
                      admission.outcome === "read_only"
                        ? "The thread is read only by now, and a hand cannot hold an agent to that."
                        : "The thread's last run on the hand has not ended.",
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
            acceptsAsk(request.signal)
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
