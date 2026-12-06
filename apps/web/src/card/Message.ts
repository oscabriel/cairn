// The request card's Messages, and the Events it sends its parent.

import { ApprovalId, ThreadId } from "@cairn/protocol/Ids";
import { ModelCheck } from "@cairn/protocol/ModelSpecs";
import { Schema } from "effect";
import { UiSchema } from "effect/ui";

/** The answers a click on an approval or a brief gives; `accept_sample` is Run on 1 first. */
export const Decision = Schema.Literals([
  "accept",
  "accept_for_thread",
  "accept_sample",
]);

export type Decision = typeof Decision.Type;

/** Everything the request card reacts to. */
export const RequestCardMessage = UiSchema.TaggedEnum({
  /** An option of question `index` was picked, by a click, a tap or its digit. */
  PickedOption: {
    approvalId: ApprovalId,
    index: Schema.Int,
    label: Schema.String,
  },
  /** The question's own-words field changed. */
  ChangedCustom: {
    approvalId: ApprovalId,
    index: Schema.Int,
    value: Schema.String,
  },
  /** The pause after a single pick ended; it advances if the card is still where it was. */
  CompletedWaitToAdvance: {
    approvalId: ApprovalId,
    index: Schema.Int,
    timer: Schema.Int,
  },
  ClickedNext: { approvalId: ApprovalId },
  ClickedBack: { approvalId: ApprovalId },
  /** Send the question card's answers, after the undo window. */
  ClickedSend: { approvalId: ApprovalId },
  ClickedUndo: {},
  CompletedWaitToSend: { approvalId: ApprovalId, timer: Schema.Int },
  /** Approve, Allow for this thread, Go, or Run on 1 first (with the budget field's budget). */
  ClickedAccept: { approvalId: ApprovalId, decision: Decision },
  /** Opens the Decline reason field. */
  ClickedDecline: { approvalId: ApprovalId },
  ChangedReason: { approvalId: ApprovalId, value: Schema.String },
  ClickedCancelDecline: {},
  /** Decline, with the reason typed (none when blank). */
  ClickedConfirmDecline: { approvalId: ApprovalId },
  /** Opens a brief's Send back notes field. */
  ClickedSendBack: { approvalId: ApprovalId },
  ChangedNotes: { approvalId: ApprovalId, value: Schema.String },
  ClickedCancelSendBack: {},
  /** Send back, with the notes typed (required: the parent writes a new brief from them). */
  ClickedConfirmSendBack: { approvalId: ApprovalId },
  /** Opens a brief's or a launch's budget field, starting from the proposal's budget (ADR 0047). */
  ClickedChangeBudget: { approvalId: ApprovalId },
  ChangedBudgetDollars: { approvalId: ApprovalId, value: Schema.String },
  ChangedBudgetTokens: { approvalId: ApprovalId, value: Schema.String },
  /** Closes the budget field: Go sends the proposal's budget. */
  ClickedKeepBudget: { approvalId: ApprovalId },
  /** Asks `models.check` again about the models a brief or a launch names. */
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
  /** The pause after keystroke `timer` in the composer ended (the typing guard, W-1). */
  CompletedWaitTypingPause: { timer: Schema.Int },
  /**
   * The props' thread, decision records or connection changed (`RequestCardProps`): the card takes
   * them from `$.props`, as `inform` does.
   */
  ChangedContext: {},
  /**
   * The props' composer activity changed (`ComposerActivity`): focus, a keystroke or a sent turn,
   * which the card hands its typing guard.
   */
  ChangedComposer: {},
});

/** A request card Message. */
export type RequestCardMessage = typeof RequestCardMessage.Type;

/** What the request card tells its parent. */
export const RequestCardEvents = UiSchema.TaggedEnum({
  /**
   * A request closed under the user's words (settled elsewhere, stopped or expired): put `text`, what
   * they typed on it, into the composer's draft of `threadId`, so nothing typed is lost (t3code's
   * `carryDisplacedCustomAnswerIntoPrompt`).
   */
  CarriedTypedWords: { threadId: ThreadId, text: Schema.String },
});

/** A request card Event. */
export type RequestCardEvents = typeof RequestCardEvents.Type;
