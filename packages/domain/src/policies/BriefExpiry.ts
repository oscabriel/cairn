import * as Domain from "@alchemy.run/domain";
import { Duration, Effect } from "effect";

import {
  Approval,
  ApprovalRequested,
  ExpireApproval,
} from "../aggregates/Approval.ts";

export const BRIEF_EXPIRY = Duration.days(7);

export class BriefExpiry extends Domain.Policy(
  "BriefExpiry",
  { from: Approval, on: [ApprovalRequested] },
  {
    description:
      "Expire a subagent brief nobody answered within seven days; answering it first leaves the scheduled expiry with nothing to do.",
  }
) {}

export const BriefExpiryLive = BriefExpiry.toLayer(
  Effect.gen(function* () {
    const approvals = yield* Approval;

    return Effect.fn("BriefExpiry.handle")(function* ({ source, event }) {
      if (event.kind !== "subagent_brief") {
        return;
      }

      yield* approvals.schedule(new ExpireApproval({ approvalId: source.id }), {
        after: BRIEF_EXPIRY,
        commandId: `brief-expiry:${source.id}`,
      });
    });
  })
);
