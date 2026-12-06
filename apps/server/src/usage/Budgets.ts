import type { ThreadId } from "@cairn/protocol/Ids";
import { Micros, SpendScope } from "@cairn/protocol/Spend";
import type { Budget, BudgetState, Spend } from "@cairn/protocol/Spend";
import { Context, Effect, Layer, Option, Schema } from "effect";

import { BudgetBook, DELEGATING_TOOLS, WIND_DOWN_TOOLS } from "./BudgetBook.ts";
import type {
  BudgetLimit,
  BudgetMode,
  Covering,
  ScopeLimit,
  ScopeSpent,
  ScopeStanding,
} from "./BudgetBook.ts";
import { BudgetSources } from "./BudgetSources.ts";
import type { BudgetSourceError } from "./BudgetSources.ts";
import { SpendLedger, tokenTotal } from "./SpendLedger.ts";
import type { SpendLedgerError } from "./SpendLedger.ts";

export const ESTIMATE_MIN_SAMPLES = 5;

export class BudgetExhausted extends Schema.TaggedError<BudgetExhausted>()(
  "BudgetExhausted",
  {
    message: Schema.String,
    scope: Schema.String,
    limit: Schema.Literals(["dollars", "tokens"]),
    spent: Schema.Int,
    max: Schema.Int,
  }
) {}

export const spentOf = (spend: Spend): ScopeSpent => ({
  listMicros: spend.listMicros,
  tokens: tokenTotal(spend.tokens),
  unpricedTokens: spend.unpricedTokens,
});

const fractionsOf = (budget: Budget, spent: ScopeSpent) => {
  const fractions: Array<readonly [BudgetLimit, number]> = [];

  if (budget.maxListMicros !== null) {
    fractions.push([
      "dollars",
      budget.maxListMicros === 0
        ? Number.POSITIVE_INFINITY
        : spent.listMicros / budget.maxListMicros,
    ]);
  }

  if (budget.maxTokens !== null) {
    fractions.push(["tokens", spent.tokens / budget.maxTokens]);
  }

  return fractions;
};

export const standingOf = (
  budget: Budget,
  spent: ScopeSpent
): ScopeStanding => {
  const fractions = fractionsOf(budget, spent);

  if (fractions.length === 0) {
    return { state: "none", spent, reached: Option.none() };
  }

  const reached = Option.fromUndefinedOr(
    fractions.find(([, fraction]) => fraction >= 1)?.[0]
  );

  const worst = Math.max(...fractions.map(([, fraction]) => fraction));

  if (Option.isSome(reached)) {
    return { state: "exhausted", spent, reached };
  }

  const state: BudgetState = worst >= budget.warnAt ? "warned" : "within";

  return { state, spent, reached };
};

export const dollarsOf = (micros: number): string =>
  micros > 0 && micros < 10_000
    ? "under $0.01"
    : `$${(micros / 1_000_000).toFixed(2)}`;

export const tokensOf = (tokens: number): string => {
  if (tokens < 1000) {
    return String(tokens);
  }

  return tokens < 1_000_000
    ? `${(tokens / 1000).toFixed(1).replace(/\.0$/u, "")}k`
    : `${(tokens / 1_000_000).toFixed(1).replace(/\.0$/u, "")}M`;
};

export const figureOf = (
  budget: Budget,
  spent: ScopeSpent,
  limit: BudgetLimit
): string =>
  limit === "dollars"
    ? `${dollarsOf(spent.listMicros)} of ${dollarsOf(budget.maxListMicros ?? 0)} at API list price`
    : `${tokensOf(spent.tokens)} of ${tokensOf(budget.maxTokens ?? 0)} tokens`;

export const limitText = (budget: Budget, limit: BudgetLimit): string =>
  limit === "dollars"
    ? `${dollarsOf(budget.maxListMicros ?? 0)} at API list price`
    : `${tokensOf(budget.maxTokens ?? 0)} tokens`;

const namedLimit = (budget: Budget, standing: ScopeStanding): BudgetLimit =>
  Option.getOrElse(standing.reached, () => {
    const fractions = fractionsOf(budget, standing.spent).toSorted(
      (a, b) => b[1] - a[1]
    );

    return fractions[0]?.[0] ?? "tokens";
  });

export const stoppedText = (limit: ScopeLimit, standing: ScopeStanding) => {
  const figure = figureOf(
    limit.budget,
    standing.spent,
    namedLimit(limit.budget, standing)
  );

  return limit.mode === "stop"
    ? `Budget reached: stopped at ${figure}. Running work may pass the line by up to one response per running child. Approve the raise to continue.`
    : `Budget reached at ${figure}: no new subagent work starts here; running subagents finish under their own budgets. Approve the raise to continue.`;
};

export const warningText = (limit: ScopeLimit, standing: ScopeStanding) =>
  `Budget at ${Math.round(limit.budget.warnAt * 100)} percent: ${figureOf(
    limit.budget,
    standing.spent,
    namedLimit(limit.budget, standing)
  )}.`;

export const refusalText = (covering: Covering, delegating: boolean) => {
  const { limit, standing } = covering;

  const figure = figureOf(
    limit.budget,
    standing.spent,
    namedLimit(limit.budget, standing)
  );

  return delegating || limit.mode === "drain"
    ? `Budget reached for thread ${limit.threadId} (${figure}), so no new subagent work starts. Finish with what you have, or ask the user to approve the raise.`
    : `Budget reached for thread ${limit.threadId} (${figure}), so this work stops here. Hand in what you have: call submit_result if you were asked for a typed result, otherwise reply in plain text. No other tool calls run.`;
};

const raisedLine = (max: number, spent: number) =>
  Math.max(max * 2, spent + max);

export const raisedBudget = (
  budget: Budget,
  standing: Pick<ScopeStanding, "reached" | "spent">
): Budget => {
  const raises = (limit: BudgetLimit) =>
    Option.match(standing.reached, {
      onNone: () => true,
      onSome: (which) => which === limit,
    });

  return {
    ...budget,
    maxListMicros:
      budget.maxListMicros === null || !raises("dollars")
        ? budget.maxListMicros
        : Micros.make(
            Math.max(
              raisedLine(budget.maxListMicros, standing.spent.listMicros),
              10_000
            )
          ),
    maxTokens:
      budget.maxTokens === null || !raises("tokens")
        ? budget.maxTokens
        : raisedLine(budget.maxTokens, standing.spent.tokens),
  };
};

export interface EstimateSample {
  readonly listMicros: number;
  readonly tokens: number;
}

export interface ModelEstimate {
  readonly samples: number;
  readonly tokensMedian: number;
  readonly tokensHigh: number;
  readonly listMicrosMedian: number;
  readonly listMicrosHigh: number;
}

const percentile = (sorted: ReadonlyArray<number>, fraction: number) =>
  sorted[Math.max(0, Math.ceil(fraction * sorted.length) - 1)] ?? 0;

export const estimateOf = (
  samples: ReadonlyArray<EstimateSample>
): Option.Option<ModelEstimate> => {
  if (samples.length < ESTIMATE_MIN_SAMPLES) {
    return Option.none();
  }

  const tokens = samples
    .map((sample) => sample.tokens)
    .toSorted((a, b) => a - b);

  const micros = samples
    .map((sample) => sample.listMicros)
    .toSorted((a, b) => a - b);

  return Option.some({
    samples: samples.length,
    tokensMedian: percentile(tokens, 0.5),
    tokensHigh: percentile(tokens, 0.9),
    listMicrosMedian: percentile(micros, 0.5),
    listMicrosHigh: percentile(micros, 0.9),
  });
};

export interface Transition {
  readonly limit: ScopeLimit;
  readonly before: ScopeStanding;
  readonly after: ScopeStanding;
}

const exhaustedOf = (coverings: ReadonlyArray<Covering>) =>
  coverings.filter((covering) => covering.standing.state === "exhausted");

export const gateDecision = (
  tool: string,
  own: ReadonlyArray<Covering>,
  target: ReadonlyArray<Covering>
): Option.Option<string> => {
  const delegating = DELEGATING_TOOLS.has(tool);

  for (const covering of exhaustedOf(own)) {
    if (
      delegating ||
      (covering.limit.mode === "stop" && !WIND_DOWN_TOOLS.has(tool))
    ) {
      return Option.some(refusalText(covering, delegating));
    }
  }

  const [first] = delegating ? exhaustedOf(target) : [];

  return first === undefined
    ? Option.none()
    : Option.some(refusalText(first, true));
};

export class Budgets extends Context.Service<
  Budgets,
  {
    readonly load: Effect.Effect<
      ReadonlyArray<Transition>,
      BudgetSourceError | SpendLedgerError
    >;
    refresh(
      threadId: ThreadId
    ): Effect.Effect<
      ReadonlyArray<Transition>,
      BudgetSourceError | SpendLedgerError
    >;
    declare(
      threadId: ThreadId,
      budget: Budget,
      mode: BudgetMode
    ): Effect.Effect<
      ReadonlyArray<Transition>,
      BudgetSourceError | SpendLedgerError
    >;
    evaluate(
      threads: ReadonlyArray<ThreadId>
    ): Effect.Effect<ReadonlyArray<Transition>, SpendLedgerError>;
    admit(threadId: ThreadId): Effect.Effect<void, BudgetExhausted>;
    gate(
      threadId: ThreadId,
      tool: string,
      target: Option.Option<ThreadId>
    ): Effect.Effect<Option.Option<string>>;
    estimate(
      spec: string
    ): Effect.Effect<
      Option.Option<ModelEstimate>,
      BudgetSourceError | SpendLedgerError
    >;
  }
>()("cairn/server/usage/Budgets") {
  static readonly layerNoDeps = Layer.effect(
    Budgets,
    Effect.gen(function* () {
      const book = yield* BudgetBook;
      const sources = yield* BudgetSources;
      const ledger = yield* SpendLedger;

      const spentUnder = (threadId: ThreadId) =>
        ledger.rollup(SpendScope.members[0].make({ threadId })).pipe(
          Effect.map(spentOf),
          Effect.catchTag("SpendScopeNotFound", () =>
            Effect.succeed<ScopeSpent>({
              listMicros: 0,
              tokens: 0,
              unpricedTokens: 0,
            })
          )
        );

      const evaluateScopes = Effect.fnUntraced(function* (
        scopes: ReadonlyArray<ScopeLimit>
      ) {
        const moved: Array<Transition> = [];

        for (const limit of scopes) {
          const after = standingOf(
            limit.budget,
            yield* spentUnder(limit.threadId)
          );

          const before = yield* book.stand(limit.threadId, after);

          const unacted =
            after.state === "exhausted" &&
            !Option.contains(yield* book.actedOf(limit.threadId), limit.epoch);

          const unwarned =
            after.state === "warned" &&
            !Option.contains(yield* book.warnedOf(limit.threadId), limit.epoch);

          if (before.state !== after.state || unacted || unwarned) {
            moved.push({ limit, before, after });
          }
        }

        if (moved.length > 0) {
          yield* ledger.touch(moved.map((each) => each.limit.threadId));
        }

        return moved;
      });

      const evaluate = Effect.fn("Budgets.evaluate")(function* (
        threads: ReadonlyArray<ThreadId>
      ) {
        yield* book.setParents(yield* ledger.parents);

        const scopes = new Map<ThreadId, ScopeLimit>();

        for (const threadId of threads) {
          for (const covering of yield* book.coveringOf(threadId)) {
            scopes.set(covering.limit.threadId, covering.limit);
          }
        }

        return yield* evaluateScopes([...scopes.values()]);
      });

      const load = Effect.gen(function* () {
        const found = yield* sources.scopes;

        for (const limit of yield* book.limits) {
          yield* book.remove(limit.threadId);
        }

        for (const limit of found) {
          yield* book.set(limit);
        }

        yield* book.setParents(yield* ledger.parents);

        const moved = yield* evaluateScopes(found);

        yield* Effect.logInfo(`loaded ${found.length} budget scopes`).pipe(
          Effect.annotateLogs({
            event: "budgets_loaded",
            scopes: found.length,
            exhausted: moved.filter((each) => each.after.state === "exhausted")
              .length,
          })
        );

        return moved;
      }).pipe(Effect.withSpan("Budgets.load"));

      const refresh = Effect.fn("Budgets.refresh")(function* (
        threadId: ThreadId
      ) {
        const found = yield* sources.scopeOf(threadId);

        if (Option.isNone(found)) {
          yield* book.remove(threadId);
          yield* ledger.touch([threadId]);

          return [];
        }

        yield* book.set(found.value);
        yield* book.setParents(yield* ledger.parents);

        return yield* evaluateScopes([found.value]);
      });

      const declare = Effect.fn("Budgets.declare")(function* (
        threadId: ThreadId,
        budget: Budget,
        mode: BudgetMode
      ) {
        yield* sources.declare(threadId, budget, mode);

        return yield* refresh(threadId);
      });

      const admit = Effect.fn("Budgets.admit")(function* (threadId: ThreadId) {
        const [first] = exhaustedOf(yield* book.coveringOf(threadId));

        if (first === undefined) {
          return yield* Effect.void;
        }

        const limit = Option.getOrElse(
          first.standing.reached,
          () => "tokens" as const
        );

        return yield* new BudgetExhausted({
          message: refusalText(first, true),
          scope: first.limit.threadId,
          limit,
          spent:
            limit === "dollars"
              ? first.standing.spent.listMicros
              : first.standing.spent.tokens,
          max:
            (limit === "dollars"
              ? first.limit.budget.maxListMicros
              : first.limit.budget.maxTokens) ?? 0,
        });
      });

      const gate = Effect.fn("Budgets.gate")(function* (
        threadId: ThreadId,
        tool: string,
        target: Option.Option<ThreadId>
      ) {
        return gateDecision(
          tool,
          yield* book.coveringOf(threadId),
          Option.isSome(target) ? yield* book.coveringOf(target.value) : []
        );
      });

      const estimate = Effect.fn("Budgets.estimate")(function* (spec: string) {
        const children = (yield* sources.samples).filter(
          (sample) => sample.spec === spec
        );

        const samples: Array<{ listMicros: number; tokens: number }> = [];

        for (const child of children) {
          const spent = yield* spentUnder(child.threadId);

          samples.push({ listMicros: spent.listMicros, tokens: spent.tokens });
        }

        return estimateOf(samples);
      });

      return Budgets.of({
        load,
        refresh,
        declare,
        evaluate,
        admit,
        gate,
        estimate,
      });
    })
  );
}
