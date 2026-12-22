export interface Limits {
  readonly dollars: number | null;
  readonly tokens: number | null;
}

export interface Spent {
  readonly dollars: number;
  readonly tokens: number;
}

export const WARN_SHARE = 0.8;

export const NOTHING_SPENT: Spent = { dollars: 0, tokens: 0 };

const shareOf = (spent: number, limit: number | null): number =>
  limit === null ? 0 : spent / limit;

export const shareSpent = (spent: Spent, line: Limits): number =>
  Math.max(
    shareOf(spent.dollars, line.dollars),
    shareOf(spent.tokens, line.tokens)
  );

export const isReached = (spent: Spent, line: Limits): boolean =>
  shareSpent(spent, line) >= 1;

const raised = (
  spent: number,
  line: number | null,
  budget: number | null
): number | null =>
  line === null || budget === null
    ? null
    : Math.max(line + budget, spent + budget);

export const raisedLine = (
  spent: Spent,
  line: Limits,
  budget: Limits
): Limits => ({
  dollars: raised(spent.dollars, line.dollars, budget.dollars),
  tokens: raised(spent.tokens, line.tokens, budget.tokens),
});

export const isSameLimits = (one: Limits, other: Limits): boolean =>
  one.dollars === other.dollars && one.tokens === other.tokens;
