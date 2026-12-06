import { Micros } from "@cairn/protocol/Spend";
import type {
  Budget,
  BudgetState,
  ModelSpend,
  Spend,
  SpendSummary,
} from "@cairn/protocol/Spend";
import type { PlanWindow, UsageSnapshot } from "@cairn/protocol/Usage";
import { Array, Match, Option, Order, Result } from "effect";
import type { Record } from "effect";

export type MeterTone = "neutral" | "working" | "waiting" | "failed" | "done";

export const BRIDGE_PROVIDER = "claude-bridge";

export const CODEX_PROVIDER = "openai-codex";

export const OPENCODE_GO_PROVIDER = "opencode-go";

export const PLAN_PROVIDERS: ReadonlyArray<readonly [string, string]> = [
  [BRIDGE_PROVIDER, "Claude (Claude Code plan)"],
  [CODEX_PROVIDER, "Codex (ChatGPT plan)"],
  [OPENCODE_GO_PROVIDER, "OpenCode Go"],
];

export const dollarsText = (micros: number): string => {
  if (micros > 0 && micros < 10_000) {
    return "under $0.01";
  }

  return `$${(micros / 1_000_000).toFixed(2)}`;
};

const trimmed = (value: number, digits: number): string =>
  value.toFixed(digits).replace(/\.0+$/u, "");

export const tokensShort = (tokens: number): string => {
  if (tokens < 1000) {
    return String(tokens);
  }

  if (tokens < 1_000_000) {
    return `${trimmed(tokens / 1000, tokens < 100_000 ? 1 : 0)}k`;
  }

  return `${trimmed(tokens / 1_000_000, 1)}M`;
};

export const tokensText = (tokens: number): string =>
  tokens === 1 ? "1 token" : `${tokensShort(tokens)} tokens`;

export const totalTokensOf = (tokens: Spend["tokens"]): number =>
  tokens.input + tokens.output + tokens.cacheRead + tokens.cacheWrite;

export interface SpendFigure {
  readonly dollars: Option.Option<string>;
  readonly unpriced: Option.Option<string>;
  readonly text: string;
  readonly spent: boolean;
}

export const spendFigure = (input: {
  readonly totalTokens: number;
  readonly listMicros: number;
  readonly unpricedTokens: number;
}): SpendFigure => {
  if (input.totalTokens === 0 && input.listMicros === 0) {
    return {
      dollars: Option.none(),
      unpriced: Option.none(),
      text: "Nothing spent yet",
      spent: false,
    };
  }

  const pricedTokens = Math.max(0, input.totalTokens - input.unpricedTokens);

  const dollars =
    pricedTokens > 0 || input.listMicros > 0
      ? Option.some(`${dollarsText(input.listMicros)} at list price`)
      : Option.none();

  const unpriced =
    input.unpricedTokens > 0
      ? Option.some(`${tokensText(input.unpricedTokens)} with no price`)
      : Option.none();

  const text = Option.match(dollars, {
    onNone: () =>
      `No price: ${tokensText(input.unpricedTokens)} with no list price`,
    onSome: (figure) =>
      Option.match(unpriced, {
        onNone: () => figure,
        onSome: (tokens) => `${figure}, plus ${tokens}`,
      }),
  });

  return { dollars, unpriced, text, spent: true };
};

export const spendFigureOf = (spend: Spend): SpendFigure =>
  spendFigure({
    totalTokens: totalTokensOf(spend.tokens),
    listMicros: spend.listMicros,
    unpricedTokens: spend.unpricedTokens,
  });

export const summaryFigureOf = (summary: SpendSummary): SpendFigure =>
  spendFigure({
    totalTokens: summary.totalTokens,
    listMicros: summary.listMicros,
    unpricedTokens: summary.unpricedTokens,
  });

export interface ModelLine {
  readonly model: string;
  readonly tokens: string;
  readonly price: string;
  readonly priced: boolean;
}

const basisWords = (spend: ModelSpend): string =>
  spend.basis === "list_on_plan"
    ? "at API list price (plan, not billed)"
    : "billed at list price";

export const modelLineOf = (model: string, spend: ModelSpend): ModelLine => {
  const price =
    spend.basis === "unpriced" ? Option.none<number>() : spend.listMicros;

  return {
    model,
    tokens: tokensText(totalTokensOf(spend.tokens)),
    price: Option.match(price, {
      onNone: () => "No price",
      onSome: (micros) => `${dollarsText(micros)} ${basisWords(spend)}`,
    }),
    priced: Option.isSome(price),
  };
};

const byMostTokens = Order.mapInput(
  Order.flip(Order.Number),
  ([, spend]: readonly [string, ModelSpend]) => totalTokensOf(spend.tokens)
);

export const modelLinesOf = (spend: Spend): ReadonlyArray<ModelLine> =>
  Array.sort(Object.entries(spend.byModel), byMostTokens).map(([model, each]) =>
    modelLineOf(model, each)
  );

export interface BudgetWord {
  readonly word: string;
  readonly tone: MeterTone;
}

const BUDGET_WORDS: Readonly<Record<BudgetState, Option.Option<BudgetWord>>> = {
  none: Option.none(),
  within: Option.some({ word: "Within budget", tone: "working" }),
  warned: Option.some({ word: "Past its warning line", tone: "waiting" }),
  exhausted: Option.some({
    word: "Budget reached: new work stopped",
    tone: "failed",
  }),
};

export const budgetWordOf = (state: BudgetState): Option.Option<BudgetWord> =>
  BUDGET_WORDS[state];

const limitText = <A>(value: A | null, text: (found: A) => string): string =>
  value === null ? "No limit" : text(value);

export const budgetLinesOf = (
  budget: Budget
): ReadonlyArray<readonly [string, string]> => [
  [
    "Dollars",
    limitText(
      budget.maxListMicros,
      (micros) => `${dollarsText(micros)} at list price`
    ),
  ],
  ["Tokens", limitText(budget.maxTokens, tokensText)],
  ["Warns at", `${String(Math.round(budget.warnAt * 100))}% of a limit`],
];

export interface BudgetDraft {
  readonly dollars: string;
  readonly tokens: string;
}

const dollarsDraftOf = (micros: number): string => {
  const whole = Math.floor(micros / 1_000_000);

  const fraction = String(micros % 1_000_000)
    .padStart(6, "0")
    .replace(/0{1,4}$/u, "");

  return `${String(whole)}.${fraction}`;
};

export const budgetDraftOf = (budget: Budget): BudgetDraft => ({
  dollars:
    budget.maxListMicros === null ? "" : dollarsDraftOf(budget.maxListMicros),
  tokens: budget.maxTokens === null ? "" : String(budget.maxTokens),
});

const dollarsOfDraft = (text: string): Result.Result<number | null, string> => {
  const plain = text.trim().replace(/^\$/u, "").replaceAll(",", "").trim();

  if (plain === "") {
    return Result.succeed(null);
  }

  const dollars = /^\d+(?:\.\d+)?$/u.test(plain) ? Number(plain) : Number.NaN;
  const micros = Math.round(dollars * 1_000_000);

  return Number.isSafeInteger(micros) && micros > 0
    ? Result.succeed(micros)
    : Result.fail(
        "Dollars must be an amount above zero and under $9,000,000,000, like 2.50, or empty for no dollar limit."
      );
};

const tokensOfDraft = (text: string): Result.Result<number | null, string> => {
  const plain = text.trim().replaceAll(/[,_\s]/gu, "");

  if (plain === "") {
    return Result.succeed(null);
  }

  const tokens = /^\d+$/u.test(plain) ? Number(plain) : Number.NaN;

  return Number.isSafeInteger(tokens) && tokens > 0
    ? Result.succeed(tokens)
    : Result.fail(
        "Tokens must be a whole number above zero, like 200000, or empty for no token limit."
      );
};

export const budgetOfDraft = (
  base: Budget,
  draft: BudgetDraft
): Result.Result<Budget, string> =>
  Result.flatMap(dollarsOfDraft(draft.dollars), (micros) =>
    Result.map(tokensOfDraft(draft.tokens), (tokens) => ({
      ...base,
      maxListMicros: micros === null ? null : Micros.make(micros),
      maxTokens: tokens,
    }))
  );

export const budgetEditOf = (
  proposed: Budget,
  draft: Option.Option<BudgetDraft>
): Result.Result<Option.Option<Budget>, string> =>
  Option.match(draft, {
    onNone: () => Result.succeed(Option.none()),
    onSome: (typed) =>
      Result.map(budgetOfDraft(proposed, typed), (edited) =>
        edited.maxListMicros === proposed.maxListMicros &&
        edited.maxTokens === proposed.maxTokens
          ? Option.none()
          : Option.some(edited)
      ),
  });

export const windowPercentOf = (window: PlanWindow): Option.Option<number> =>
  window.exhausted
    ? Option.some(100)
    : Option.map(window.used, (used) => Math.round(used * 100));

export type PlanState =
  | { readonly kind: "waiting" }
  | { readonly kind: "absent"; readonly why: string }
  | { readonly kind: "unreadable" }
  | { readonly kind: "unsupported" }
  | { readonly kind: "read"; readonly windows: ReadonlyArray<PlanWindow> };

const ABSENT_WHY: Readonly<Record<string, string>> = {
  [BRIDGE_PROVIDER]:
    "The Claude bridge is off or not signed in, so its windows are not read.",
  [CODEX_PROVIDER]:
    "Not signed in: there is no Codex subscription, so Cairn reads no Codex windows.",
  [OPENCODE_GO_PROVIDER]: "OpenCode Go is not set up on this machine.",
};

export const planStateOf = (
  usage: Option.Option<UsageSnapshot>,
  provider: string
): PlanState =>
  Option.match(usage, {
    onNone: (): PlanState => ({ kind: "waiting" }),
    onSome: (snapshot): PlanState =>
      Option.match(
        Array.findFirst(snapshot.providers, (row) => row.provider === provider),
        {
          onNone: (): PlanState => ({
            kind: "absent",
            why:
              ABSENT_WHY[provider] ??
              "The brain holds no reading for this provider.",
          }),
          onSome: (row): PlanState =>
            Match.value(row.reading).pipe(
              Match.when("read", (): PlanState => ({
                kind: "read",
                windows: row.windows,
              })),
              Match.when("unreadable", (): PlanState => ({
                kind: "unreadable",
              })),
              Match.when("unsupported", (): PlanState => ({
                kind: "unsupported",
              })),
              Match.exhaustive
            ),
        }
      ),
  });

export const otherPlanProviders = (
  usage: Option.Option<UsageSnapshot>
): ReadonlyArray<string> =>
  Option.match(usage, {
    onNone: () => [],
    onSome: (snapshot) =>
      snapshot.providers
        .map((row) => row.provider)
        .filter((id) => !PLAN_PROVIDERS.some(([fixed]) => fixed === id)),
  });
