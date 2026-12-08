import * as Domain from "@alchemy.run/domain";

import { Approval, ApprovalState } from "../aggregates/Approval.ts";

const evolveApproval = Approval.definition.evolve;

export class ApprovalIndexView extends Domain.View(
  "ApprovalIndexView",
  {
    from: [Approval],
    key: Approval,
    state: ApprovalState,
    initial: { _tag: "Absent" },
    evolve: {
      ApprovalRequested: (approval, event, { envelope, source }) =>
        evolveApproval.ApprovalRequested(approval, event, {
          ...envelope,
          id: source.id,
        }),
      ApprovalEscalated: (approval, event, { envelope, source }) =>
        evolveApproval.ApprovalEscalated(approval, event, {
          ...envelope,
          id: source.id,
        }),
      ApprovalAnswered: (approval, event, { envelope, source }) =>
        evolveApproval.ApprovalAnswered(approval, event, {
          ...envelope,
          id: source.id,
        }),
      ApprovalCancelled: (approval, event, { envelope, source }) =>
        evolveApproval.ApprovalCancelled(approval, event, {
          ...envelope,
          id: source.id,
        }),
      ApprovalExpired: (approval, event, { envelope, source }) =>
        evolveApproval.ApprovalExpired(approval, event, {
          ...envelope,
          id: source.id,
        }),
    },
  },
  {
    description:
      "One approval's record, folded from its events, for the views and policies that route it to its thread, parent and root.",
  }
) {}
