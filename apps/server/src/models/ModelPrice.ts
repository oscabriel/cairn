import type { ModelRef } from "@cairn/protocol/Models";
import type { PriceBasis } from "@cairn/protocol/Spend";
import { Micros } from "@cairn/protocol/Spend";
import type { Model, Models } from "@earendil-works/pi-ai";
import { Data, Option } from "effect";

export interface PriceRates {
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
}

export interface PriceTier extends PriceRates {
  readonly inputTokensAbove: number;
}

export type ModelPrice = Data.TaggedEnum<{
  Priced: {
    readonly basis: Exclude<PriceBasis, "unpriced">;
    readonly rates: PriceRates;
    readonly tiers: ReadonlyArray<PriceTier>;
    readonly ratesOf: ModelRef;
  };
  Unpriced: {
    readonly reason: "not_in_catalog" | "no_price_listed";
  };
}>;

export const ModelPrice = Data.taggedEnum<ModelPrice>();

export type CatalogEntry = Pick<Model<string>, "cost">;

export type CatalogLookup = (model: ModelRef) => Option.Option<CatalogEntry>;

const BRIDGE_PROVIDER = "claude-bridge";

const BRIDGE_RATES_PROVIDER = "anthropic";

const PLAN_PROVIDERS: ReadonlySet<string> = new Set([
  BRIDGE_PROVIDER,
  "opencode-go",
  "openai-codex",
  "github-copilot",
  "kimi-coding",
  "zai-coding-cn",
]);

const TOKEN_PLAN = /-token-plan(?:-|$)/u;

export const basisOf = (provider: string): Exclude<PriceBasis, "unpriced"> =>
  PLAN_PROVIDERS.has(provider) || TOKEN_PLAN.test(provider)
    ? "list_on_plan"
    : "metered";

export const catalogLookupOf =
  (models: Pick<Models, "getModel">): CatalogLookup =>
  (model) =>
    Option.fromUndefinedOr(models.getModel(model.provider, model.modelId));

const isZero = (rates: PriceRates) =>
  rates.input === 0 &&
  rates.output === 0 &&
  rates.cacheRead === 0 &&
  rates.cacheWrite === 0;

const ratesOnly = (rates: PriceRates): PriceRates => ({
  input: rates.input,
  output: rates.output,
  cacheRead: rates.cacheRead,
  cacheWrite: rates.cacheWrite,
});

export const priceOf = (model: ModelRef, lookup: CatalogLookup): ModelPrice => {
  const ratesOf =
    model.provider === BRIDGE_PROVIDER
      ? { provider: BRIDGE_RATES_PROVIDER, modelId: model.modelId }
      : model;

  const entry = lookup(ratesOf);

  if (Option.isNone(entry)) {
    return ModelPrice.Unpriced({ reason: "not_in_catalog" });
  }

  const { cost } = entry.value;

  const tiers = (cost.tiers ?? [])
    .map((tier) => ({
      ...ratesOnly(tier),
      inputTokensAbove: tier.inputTokensAbove,
    }))
    .toSorted((a, b) => a.inputTokensAbove - b.inputTokensAbove);

  if (isZero(cost) && tiers.every(isZero)) {
    return ModelPrice.Unpriced({ reason: "no_price_listed" });
  }

  return ModelPrice.Priced({
    basis: basisOf(model.provider),
    rates: ratesOnly(cost),
    tiers,
    ratesOf,
  });
};

export const priceBasisOf = (price: ModelPrice): PriceBasis =>
  ModelPrice.$match(price, {
    Priced: ({ basis }) => basis,
    Unpriced: (): PriceBasis => "unpriced",
  });

export interface TokenUse {
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
  readonly cacheWrite1h: number;
}

export type PricedModel = Data.TaggedEnum.Value<ModelPrice, "Priced">;

export const ratesFor = (
  price: PricedModel,
  inputTokens: number
): PriceRates => {
  let { rates } = price;

  for (const tier of price.tiers) {
    if (inputTokens > tier.inputTokensAbove) {
      rates = tier;
    }
  }

  return rates;
};

const microsAt = (price: PricedModel, use: TokenUse): Micros => {
  const rates = ratesFor(price, use.input + use.cacheRead + use.cacheWrite);
  const shortWrite = use.cacheWrite - use.cacheWrite1h;

  const micros =
    rates.input * use.input +
    rates.output * use.output +
    rates.cacheRead * use.cacheRead +
    rates.cacheWrite * shortWrite +
    rates.input * 2 * use.cacheWrite1h;

  return Micros.make(Math.round(micros));
};

export const listMicrosOf = (
  price: ModelPrice,
  use: TokenUse
): Option.Option<Micros> =>
  ModelPrice.$match(price, {
    Priced: (priced) => Option.some(microsAt(priced, use)),
    Unpriced: () => Option.none(),
  });

const SMALLEST_RATE = 0.0001;

const dollars = (perMtok: number) =>
  perMtok < SMALLEST_RATE
    ? `<$${SMALLEST_RATE}`
    : `$${perMtok.toFixed(4).replace(/\.?0+$/u, "")}`;

export const priceLabel = (price: ModelPrice): string =>
  ModelPrice.$match(price, {
    Priced: ({ basis, rates }) =>
      `${dollars(rates.input)} in, ${dollars(rates.output)} out per Mtok${
        basis === "list_on_plan" ? " at API list price" : ""
      }`,
    Unpriced: () => "no price listed",
  });
