import { ApprovalId, ThreadId } from "@cairn/protocol/Ids";
import { ModelCheck } from "@cairn/protocol/ModelSpecs";
import { Schema } from "effect";
import { UiSchema } from "effect/ui";

export const Decision = Schema.Literals([
  "accept",
  "accept_for_thread",
  "accept_sample",
]);

export type Decision = typeof Decision.Type;

export const RequestCardMessage = UiSchema.TaggedEnum({
  PickedOption: {
    approvalId: ApprovalId,
    index: Schema.Int,
    label: Schema.String,
  },
  ChangedCustom: {
    approvalId: ApprovalId,
    index: Schema.Int,
    value: Schema.String,
  },
  CompletedWaitToAdvance: {
    approvalId: ApprovalId,
    index: Schema.Int,
    timer: Schema.Int,
  },
  ClickedNext: { approvalId: ApprovalId },
  ClickedBack: { approvalId: ApprovalId },
  ClickedSend: { approvalId: ApprovalId },
  ClickedUndo: {},
  CompletedWaitToSend: { approvalId: ApprovalId, timer: Schema.Int },
  ClickedAccept: { approvalId: ApprovalId, decision: Decision },
  ClickedDecline: { approvalId: ApprovalId },
  ChangedReason: { approvalId: ApprovalId, value: Schema.String },
  ClickedCancelDecline: {},
  ClickedConfirmDecline: { approvalId: ApprovalId },
  ClickedSendBack: { approvalId: ApprovalId },
  ChangedNotes: { approvalId: ApprovalId, value: Schema.String },
  ClickedCancelSendBack: {},
  ClickedConfirmSendBack: { approvalId: ApprovalId },
  ClickedChangeBudget: { approvalId: ApprovalId },
  ChangedBudgetDollars: { approvalId: ApprovalId, value: Schema.String },
  ChangedBudgetTokens: { approvalId: ApprovalId, value: Schema.String },
  ClickedKeepBudget: { approvalId: ApprovalId },
  ClickedCheckModels: { approvalId: ApprovalId },
  SucceededCheckModels: {
    approvalId: ApprovalId,
    generation: Schema.Int,
    checks: Schema.Array(ModelCheck),
  },
  FailedCheckModels: {
    approvalId: ApprovalId,
    generation: Schema.Int,
    message: Schema.String,
  },
  SucceededRespondToRequest: { approvalId: ApprovalId },
  FailedRespondToRequest: { approvalId: ApprovalId, message: Schema.String },
  DismissedClosed: {},
  CompletedWaitTypingPause: { timer: Schema.Int },
  ChangedContext: {},
  ChangedComposer: {},
});

export type RequestCardMessage = typeof RequestCardMessage.Type;

export const RequestCardEvents = UiSchema.TaggedEnum({
  CarriedTypedWords: { threadId: ThreadId, text: Schema.String },
});

export type RequestCardEvents = typeof RequestCardEvents.Type;
