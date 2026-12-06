import { Schema } from "effect";

import {
  NonNegativeInt,
  PositiveInt,
  ThreadId,
  TrimmedNonEmptyString,
} from "./Ids.ts";

export const Micros = NonNegativeInt.pipe(Schema.brand("Micros"));

export type Micros = typeof Micros.Type;

export const PriceBasis = Schema.Literals([
  "list_on_plan",
  "metered",
  "unpriced",
]);

export type PriceBasis = typeof PriceBasis.Type;

export const Tokens = Schema.Struct({
  input: NonNegativeInt,
  output: NonNegativeInt,
  cacheRead: NonNegativeInt,
  cacheWrite: NonNegativeInt,
  reasoning: Schema.OptionFromNullOr(NonNegativeInt),
});

export type Tokens = typeof Tokens.Type;

export const ModelSpend = Schema.Struct({
  tokens: Tokens,
  listMicros: Schema.OptionFromNullOr(Micros),
  basis: PriceBasis,
});

export type ModelSpend = typeof ModelSpend.Type;

export const Spend = Schema.Struct({
  tokens: Tokens,
  listMicros: Micros,
  unpricedTokens: NonNegativeInt,
  unpricedModels: Schema.Array(TrimmedNonEmptyString),
  byModel: Schema.Record(Schema.String, ModelSpend),
  compute: Schema.OptionFromNullOr(
    Schema.Struct({ seconds: NonNegativeInt, micros: Micros })
  ),
});

export type Spend = typeof Spend.Type;

export const BudgetState = Schema.Literals([
  "none",
  "within",
  "warned",
  "exhausted",
]);

export type BudgetState = typeof BudgetState.Type;

export const SpendSummary = Schema.Struct({
  totalTokens: NonNegativeInt,
  listMicros: Micros,
  unpricedTokens: NonNegativeInt,
  budget: BudgetState,
});

export type SpendSummary = typeof SpendSummary.Type;

export const SpendScope = Schema.Union([
  Schema.TaggedStruct("Thread", { threadId: ThreadId }),
  Schema.TaggedStruct("Goal", { threadId: ThreadId }),
  Schema.TaggedStruct("WorkflowRun", {
    threadId: ThreadId,
    workflowId: TrimmedNonEmptyString,
  }),
  Schema.TaggedStruct("All", {}),
]);

export type SpendScope = typeof SpendScope.Type;

export const SpendGetInput = Schema.Struct({
  scope: SpendScope,
});

export type SpendGetInput = typeof SpendGetInput.Type;

export const PlanGuard = Schema.Struct({
  provider: TrimmedNonEmptyString,
  windowId: TrimmedNonEmptyString,
  maxUsedFraction: Schema.Finite.check(
    Schema.isBetween({ minimum: 0, maximum: 1 })
  ),
});

export type PlanGuard = typeof PlanGuard.Type;

export const Budget = Schema.Struct({
  maxListMicros: Schema.NullOr(Micros),
  maxTokens: Schema.NullOr(PositiveInt),
  maxTurns: Schema.NullOr(PositiveInt),
  maxMinutes: Schema.NullOr(PositiveInt),
  planGuard: Schema.NullOr(PlanGuard),
  warnAt: Schema.Finite.check(Schema.isBetween({ minimum: 0, maximum: 1 })),
});

export type Budget = typeof Budget.Type;

export const DEFAULT_BUDGET: Budget = {
  maxListMicros: null,
  maxTokens: null,
  maxTurns: null,
  maxMinutes: null,
  planGuard: null,
  warnAt: 0.8,
};

export const BudgetDeclareInput = Schema.Struct({
  threadId: ThreadId,
  budget: Budget,
});

export type BudgetDeclareInput = typeof BudgetDeclareInput.Type;

export const BudgetGetInput = Schema.Struct({
  threadId: ThreadId,
});

export type BudgetGetInput = typeof BudgetGetInput.Type;

export const ThreadBudget = Schema.Struct({
  budget: Schema.OptionFromNullOr(Budget),
});

export type ThreadBudget = typeof ThreadBudget.Type;
