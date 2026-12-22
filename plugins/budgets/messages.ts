import { budgetsPlugin } from "./plugin.ts";

export const messages = budgetsPlugin.messages({
  en: {
    kindTitle: "Budget",
    tickRead: "See",
    tickEdit: "Change",
    dollars: "Dollars, at list price",
    tokens: "Tokens",
    noLimit: "No limit",
    save: "Save",
    badDollars: "Enter an amount above 0, or leave it empty for no limit.",
    badTokens: "Enter a whole number above 0, or leave it empty for no limit.",
    note: "Each session under this place gets this much for all its agents. At the limit they stop and you are asked for more. A plan you pay by the month is counted at list price too.",
    hiddenLine: "No budget here.",
    spend: (spent: string) => `Spent ${spent}`,
    ofLine: (spent: string, line: string) => `${spent} of ${line}`,
    tokensUsed: (count: string) => `${count} tokens`,
    limitTo: (amount: string) => `Limit to ${amount}`,
    removeLimit: "Remove the limit",
    requestTitle: "Raise this budget?",
    raiseTo: (line: string) => `Raise it to ${line}`,
    stop: "Stop here",
    spentOf: (spent: string, line: string) =>
      `This session spent ${spent} of its ${line}.`,
    failed: "That did not go through. Try again.",
  },
});
