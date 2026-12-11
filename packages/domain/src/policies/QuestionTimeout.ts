import * as Domain from "@alchemy.run/domain";
import { Duration, Effect } from "effect";

import {
  Approval,
  ApprovalRequested,
  TimeOutQuestion,
} from "../aggregates/Approval.ts";

export const QUESTION_TIMEOUT = Duration.minutes(15);

export class QuestionTimeout extends Domain.Policy(
  "QuestionTimeout",
  { from: Approval, on: [ApprovalRequested] },
  {
    description:
      "Pass a subagent's question up to the user, as timed out, when its parent has not answered it fifteen minutes after it was asked; an answer or an earlier escalation leaves the scheduled timeout with nothing to do.",
  }
) {}

export const QuestionTimeoutLive = QuestionTimeout.toLayer(
  Effect.gen(function* () {
    const approvals = yield* Approval;

    return Effect.fn("QuestionTimeout.handle")(function* ({ source, event }) {
      if (event.kind !== "question" || event.route !== "parent") {
        return;
      }

      yield* approvals.schedule(
        new TimeOutQuestion({ approvalId: source.id }),
        {
          after: QUESTION_TIMEOUT,
          commandId: `question-timeout:${source.id}`,
        }
      );
    });
  })
);
