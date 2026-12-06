import { ThreadId } from "@cairn/protocol/Ids";
import { ServerSettings } from "@cairn/protocol/Settings";
import { Budget, Spend } from "@cairn/protocol/Spend";
import { Schema } from "effect";
import { UiSchema } from "effect/ui";

import { BudgetTarget } from "./Model.ts";

export const MetersSection = Schema.Literals(["spend", "server"]);

export type MetersSection = typeof MetersSection.Type;

export const Message = UiSchema.TaggedEnum({
  ChangedContext: {},
  ReceivedSpend: { epoch: Schema.Int, spend: Spend },
  ReceivedServerSettings: { epoch: Schema.Int, settings: ServerSettings },
  FailedLoad: {
    epoch: Schema.Int,
    section: MetersSection,
    message: Schema.String,
  },
  ClickedRetry: {},
  ClickedEditBudget: { target: BudgetTarget },
  ReceivedThreadBudget: {
    threadId: ThreadId,
    budget: Schema.Option(Budget),
  },
  FailedThreadBudget: { threadId: ThreadId, message: Schema.String },
  ChangedBudgetDollars: { value: Schema.String },
  ChangedBudgetTokens: { value: Schema.String },
  ClickedSaveBudget: {},
  ClickedCancelBudget: {},
  SavedBudget: {
    target: BudgetTarget,
    budget: Budget,
    settings: Schema.Option(ServerSettings),
  },
  FailedSaveBudget: { target: BudgetTarget, message: Schema.String },
});

export type Message = typeof Message.Type;
