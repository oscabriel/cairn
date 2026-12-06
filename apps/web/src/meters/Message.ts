// The meters' Messages: what the brain answered for each section, and the budget form's steps.

import { ThreadId } from "@cairn/protocol/Ids";
import { ServerSettings } from "@cairn/protocol/Settings";
import { Budget, Spend } from "@cairn/protocol/Spend";
import { Schema } from "effect";
import { UiSchema } from "effect/ui";

import { BudgetTarget } from "./Model.ts";

/** The sections the meters ask the brain for. */
export const MetersSection = Schema.Literals(["spend", "server"]);

export type MetersSection = typeof MetersSection.Type;

/** Everything the meters react to. */
export const Message = UiSchema.TaggedEnum({
  /** The root's context changed (a new epoch, the client, new spend on the rows). */
  ChangedContext: {},
  ReceivedSpend: { epoch: Schema.Int, spend: Spend },
  ReceivedServerSettings: { epoch: Schema.Int, settings: ServerSettings },
  /** A section's question failed; `section` names which. */
  FailedLoad: {
    epoch: Schema.Int,
    section: MetersSection,
    message: Schema.String,
  },
  /** Asks every section again after a failure. */
  ClickedRetry: {},
  /** Opens the budget form for the default or a thread (ADR 0047). */
  ClickedEditBudget: { target: BudgetTarget },
  /** `budget.get` answered: the line a thread's own scope stands at, none for no line. */
  ReceivedThreadBudget: {
    threadId: ThreadId,
    budget: Schema.Option(Budget),
  },
  /** `budget.get` failed, in the brain's words. */
  FailedThreadBudget: { threadId: ThreadId, message: Schema.String },
  ChangedBudgetDollars: { value: Schema.String },
  ChangedBudgetTokens: { value: Schema.String },
  ClickedSaveBudget: {},
  ClickedCancelBudget: {},
  /** The brain took `budget` for `target`; for the default, with the settings it now holds. */
  SavedBudget: {
    target: BudgetTarget,
    budget: Budget,
    settings: Schema.Option(ServerSettings),
  },
  FailedSaveBudget: { target: BudgetTarget, message: Schema.String },
});

/** A meters Message. */
export type Message = typeof Message.Type;
