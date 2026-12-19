import * as Domain from "@alchemy.run/domain";
import { Effect, Option, Schema } from "effect";

import {
  Approval,
  ApprovalAnswered,
  ApprovalCancelled,
  ApprovalExpired,
} from "../aggregates/Approval.ts";
import type { ApprovalState } from "../aggregates/Approval.ts";
import { Thread } from "../aggregates/Thread.ts";
import { ApprovalId, ThreadId } from "../Ids.ts";
import {
  ApprovalSignalOutcome,
  HandPort,
  isSettledSignal,
  PiHarnessPort,
  requestIdOf,
} from "../Ports.ts";
import type { ApprovalSignal, ApprovalSignalRequest } from "../Ports.ts";
import type { ApprovalKind, QuestionPayload } from "../Types.ts";
import { policyRetry } from "./PolicyRetry.ts";

export class ApprovalSignalRefused extends Schema.TaggedError<ApprovalSignalRefused>()(
  "ApprovalSignalRefused",
  {
    approvalId: ApprovalId,
    threadId: ThreadId,
    outcome: ApprovalSignalOutcome,
  }
) {}

export class DeliverApprovalSignal extends Domain.Policy(
  "DeliverApprovalSignal",
  {
    from: Approval,
    on: [ApprovalAnswered, ApprovalExpired, ApprovalCancelled],
  },
  {
    description:
      "Signal the waiting conversation once a tool gate, question, workflow launch, secret request or goal proposal settles, or the hand whose agent waits on it when the thread runs on one. A delivered, duplicate or closed signal is done; an invalid or unknown one fails so the inbox delivers it again. Briefs and budget raises park no harness task, so they settle through their decisions and sagas and are never signalled. A question asked without blocking parks nothing either: its answer reaches the asking thread as a note that wakes it.",
  }
) {}

export const SIGNALLED_KINDS: ReadonlyArray<ApprovalKind> = [
  "tool_gate",
  "question",
  "workflow_launch",
  "secret_request",
  "goal_criteria",
];

export const parksHarnessTask = (kind: ApprovalKind): boolean =>
  SIGNALLED_KINDS.includes(kind);

const signalOf = (
  event: ApprovalAnswered | ApprovalExpired | ApprovalCancelled
): ApprovalSignal => {
  switch (event._tag) {
    case "ApprovalAnswered": {
      return { _tag: "Answered", kind: event.kind, answer: event.answer };
    }
    case "ApprovalExpired": {
      return { _tag: "Expired" };
    }
    case "ApprovalCancelled": {
      return { _tag: "Cancelled", reason: event.reason };
    }
    default: {
      return event satisfies never;
    }
  }
};

const unblockedQuestion = (
  state: ApprovalState
): Option.Option<QuestionPayload> =>
  state._tag === "Requested" &&
  state.payload._tag === "question" &&
  !state.payload.blocking
    ? Option.some(state.payload)
    : Option.none();

export const DeliverApprovalSignalLive = DeliverApprovalSignal.toLayer(
  Effect.gen(function* () {
    const harness = yield* PiHarnessPort;
    const hands = yield* HandPort;
    const approvals = yield* Approval;
    const threads = yield* Thread;

    const signal = Effect.fn("DeliverApprovalSignal.signal")(function* (
      request: ApprovalSignalRequest
    ) {
      const thread = yield* threads.get(Thread.ref(request.threadId));

      return yield* thread._tag === "Thread" &&
      thread.workspace._tag === "HandFolder"
        ? hands.answer(request)
        : harness.signalApproval(request);
    });

    return Effect.fn("DeliverApprovalSignal.handle")(function* ({
      source,
      event,
      envelope,
    }) {
      const approval = yield* approvals.get(source);
      const unblocked = unblockedQuestion(approval);

      if (Option.isSome(unblocked)) {
        if (
          event._tag !== "ApprovalAnswered" ||
          event.answer._tag !== "question"
        ) {
          yield* Effect.logInfo("question closed unanswered").pipe(
            Effect.annotateLogs({
              event: "question.closed",
              approvalId: source.id,
              threadId: event.threadId,
            })
          );
          return;
        }

        yield* harness
          .deliverNote({
            threadId: event.threadId,
            requestId: requestIdOf(envelope, "note"),
            note: {
              _tag: "QuestionAnswered",
              approvalId: source.id,
              question: unblocked.value.question,
              decision: event.answer.decision,
              text: event.answer.text,
              reason: event.answer.reason,
            },
            wake: true,
          })
          .pipe(Effect.orDie);
        yield* Effect.logInfo("question answer delivered as a note").pipe(
          Effect.annotateLogs({
            event: "question.answer_noted",
            approvalId: source.id,
            threadId: event.threadId,
          })
        );
        return;
      }

      const kind =
        event._tag === "ApprovalAnswered"
          ? Option.some(event.kind)
          : Option.map(
              Option.liftPredicate(
                approval,
                (state) => state._tag === "Requested"
              ),
              (state) => state.kind
            );

      if (!Option.exists(kind, parksHarnessTask)) {
        yield* Effect.logDebug(
          "approval settles without a harness signal"
        ).pipe(Effect.annotateLogs({ approvalId: source.id }));
        return;
      }

      const outcome = yield* signal({
        threadId: event.threadId,
        approvalId: source.id,
        key: requestIdOf(envelope, "signal"),
        signal: signalOf(event),
      }).pipe(Effect.orDie);

      yield* isSettledSignal(outcome)
        ? Effect.logDebug("approval signal settled").pipe(
            Effect.annotateLogs({ approvalId: source.id, outcome })
          )
        : Effect.die(
            new ApprovalSignalRefused({
              approvalId: source.id,
              threadId: event.threadId,
              outcome,
            })
          );
    });
  }),
  { retry: policyRetry }
);
