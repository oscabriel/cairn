import type { Budget } from "@cairn/protocol/Spend";
import { DEFAULT_BUDGET, Micros } from "@cairn/protocol/Spend";
import type { Context } from "effect";
import { Effect, Option, Result } from "effect";

import type { SettingsStore } from "../models/SettingsStore.ts";

export interface AskedBudget {
  readonly maxTokens: Option.Option<number>;
  readonly maxUsd: Option.Option<number>;
}

export const NOTHING_ASKED: AskedBudget = {
  maxTokens: Option.none(),
  maxUsd: Option.none(),
};

export const MAX_USD = 1_000_000;

export const MAX_TOKENS = 1_000_000_000_000;

export const usdOutOfRange = (usd: number) =>
  `max_usd ${String(usd)} is not a budget Cairn can keep: name between 0.000001 and ${String(MAX_USD)} dollars at list price, or leave it out for the user's default. Nothing was proposed.`;

export const tokensOutOfRange = (tokens: number) =>
  `max_tokens ${String(tokens)} is not a budget Cairn can keep: name a whole number from 1 to ${String(MAX_TOKENS)}, or leave it out for the user's default. Nothing was proposed.`;

export const microsOfUsd = (usd: number): Option.Option<Micros> => {
  const micros = Math.round(usd * 1_000_000);

  return usd <= MAX_USD && micros > 0 && Number.isSafeInteger(micros)
    ? Option.some(Micros.make(micros))
    : Option.none();
};

export const budgetAsked = (
  fallback: Budget,
  asked: AskedBudget
): Result.Result<Budget, string> => {
  const tokens = Option.getOrNull(asked.maxTokens);

  if (
    tokens !== null &&
    !(Number.isSafeInteger(tokens) && tokens >= 1 && tokens <= MAX_TOKENS)
  ) {
    return Result.fail(tokensOutOfRange(tokens));
  }

  const usd = Option.getOrNull(asked.maxUsd);
  const micros = usd === null ? Option.none() : microsOfUsd(usd);

  if (usd !== null && Option.isNone(micros)) {
    return Result.fail(usdOutOfRange(usd));
  }

  return Result.succeed({
    ...DEFAULT_BUDGET,
    warnAt: fallback.warnAt,
    maxTokens: tokens ?? fallback.maxTokens,
    maxListMicros: Option.getOrElse(micros, () => fallback.maxListMicros),
  });
};

export interface DefaultBudgetAccess {
  readonly read: () => Promise<Result.Result<Budget, string>>;
}

export const NO_DEFAULT_BUDGET: DefaultBudgetAccess = {
  read: async () => await Promise.resolve(Result.succeed(DEFAULT_BUDGET)),
};

export const fixedDefaultBudget = (budget: Budget): DefaultBudgetAccess => ({
  read: async () => await Promise.resolve(Result.succeed(budget)),
});

export const DEFAULT_UNREAD =
  "The server's default budget could not be read, so nothing was proposed. Try the same call again.";

export const defaultBudgetAccess = (
  settings: SettingsStore["Service"],
  context: Context.Context<never>
): DefaultBudgetAccess => {
  const run = Effect.runPromiseWith(context);

  return {
    read: async () =>
      await run(
        settings.get.pipe(
          Effect.map((found) => Result.succeed(found.defaultBudget)),
          Effect.catchTag("SettingsStoreError", (error) =>
            Effect.logWarning("default budget not read").pipe(
              Effect.annotateLogs({
                event: "default_budget_unread",
                error: error.message,
              }),
              Effect.as(Result.fail(DEFAULT_UNREAD))
            )
          )
        )
      ),
  };
};
