import * as Domain from "@alchemy.run/domain";
import { Effect, Option, Schema } from "effect";

import {
  Approval,
  ApprovalAnswered,
  ApprovalCancelled,
  ApprovalExpired,
} from "../aggregates/Approval.ts";
import { ApprovalId, ThreadId } from "../Ids.ts";
import {
  ApprovalSignalOutcome,
  isSettledSignal,
  PiHarnessPort,
  requestIdOf,
} from "../Ports.ts";
import type { ApprovalSignal } from "../Ports.ts";
import type { ApprovalKind } from "../Types.ts";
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
      "Signal the waiting conversation once a tool gate, question, workflow launch, secret request or goal proposal settles. A delivered, duplicate or closed signal is done; an invalid or unknown one fails so the inbox delivers it again. Briefs and budget raises park no harness task, so they settle through their decisions and sagas and are never signalled.",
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

export const DeliverApprovalSignalLive = DeliverApprovalSignal.toLayer(
  Effect.gen(function* () {
    const harness = yield* PiHarnessPort;
    const approvals = yield* Approval;

    return Effect.fn("DeliverApprovalSignal.handle")(function* ({
      source,
      event,
      envelope,
    }) {
      const kind =
        event._tag === "ApprovalAnswered"
          ? Option.some(event.kind)
          : Option.map(
              Option.liftPredicate(
                yield* approvals.get(source),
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

      const outcome = yield* harness
        .signalApproval({
          threadId: event.threadId,
          approvalId: source.id,
          key: requestIdOf(envelope, "signal"),
          signal: signalOf(event),
        })
        .pipe(Effect.orDie);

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
