import type { Api, Model, ThinkingLevel } from "@earendil-works/pi-ai";
import { getBuiltinModels } from "@earendil-works/pi-ai/providers/all";
import { Option } from "effect";

import type { Effort } from "./ClaudeGuards.ts";

export const PROVIDER_ID = "claude-bridge";

const TWO_HUNDRED_K = 200_000;

const ONE_M = 1_000_000;

export interface LongContextSettings {
  readonly plan: "pro" | "max";
  readonly extraUsage: boolean;
}

export const DEFAULT_LONG_CONTEXT: LongContextSettings = {
  plan: "pro",
  extraUsage: false,
};

const MEASURED_ONE_M: ReadonlySet<string> = new Set([
  "claude-fable-5",
  "claude-fable-5-1",
  "claude-opus-5-5",
  "claude-opus-5",
  "claude-opus-4-8",
  "claude-opus-4-7",
  "claude-sonnet-5",
  "claude-sonnet-5-5",
  "claude-haiku-5-5",
]);

const planGatedOneM = (
  id: string,
  settings: LongContextSettings
): Option.Option<boolean> => {
  switch (id) {
    case "claude-opus-4-6": {
      return Option.some(settings.plan === "max" || settings.extraUsage);
    }

    case "claude-sonnet-4-6": {
      return Option.some(settings.extraUsage);
    }

    default: {
      return Option.none();
    }
  }
};

export interface ServedModel {
  readonly cliModel: string;
  readonly contextWindow: number;
}

export const servedModel = (
  modelId: string,
  settings: LongContextSettings
): ServedModel => {
  const oneM = MEASURED_ONE_M.has(modelId)
    ? true
    : Option.getOrElse(planGatedOneM(modelId, settings), () => false);

  return oneM
    ? { cliModel: `${modelId}[1m]`, contextWindow: ONE_M }
    : { cliModel: modelId, contextWindow: TWO_HUNDRED_K };
};

const isDatedSnapshot = (id: string): boolean => /-20\d{6}$/u.test(id);

const FAMILY_ORDER: ReadonlyArray<string> = [
  "fable",
  "opus",
  "sonnet",
  "haiku",
];

interface VersionRank {
  readonly family: number;
  readonly major: number;
  readonly minor: number;
}

const versionRank = (id: string): VersionRank => {
  const [, family = "", major = "", minor = ""] = id.split("-");
  const familyIndex = FAMILY_ORDER.indexOf(family);

  return {
    family: familyIndex === -1 ? FAMILY_ORDER.length : familyIndex,
    major: Math.trunc(Number(major)) || 0,
    minor: Math.trunc(Number(minor)) || 0,
  };
};

const byDisplayOrder = (left: Model<Api>, right: Model<Api>): number => {
  const a = versionRank(left.id);
  const b = versionRank(right.id);

  return (
    a.family - b.family ||
    b.major - a.major ||
    b.minor - a.minor ||
    left.id.localeCompare(right.id)
  );
};

export const claudeModels = (
  settings: LongContextSettings
): ReadonlyArray<Model<Api>> =>
  getBuiltinModels("anthropic")
    .filter((model) => !isDatedSnapshot(model.id))
    .toSorted(byDisplayOrder)
    .map((model) => {
      const { contextWindow } = servedModel(model.id, settings);

      const name =
        contextWindow > TWO_HUNDRED_K && !/\b1M\b/iu.test(model.name)
          ? `${model.name} 1M`
          : model.name;

      return {
        id: model.id,
        name,
        api: PROVIDER_ID,
        provider: PROVIDER_ID,
        baseUrl: PROVIDER_ID,
        reasoning: model.reasoning,
        input: model.input,
        contextWindow,
        maxTokens: model.maxTokens,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        ...Option.match(Option.fromNullishOr(model.thinkingLevelMap), {
          onNone: () => ({}),
          onSome: (thinkingLevelMap) => ({ thinkingLevelMap }),
        }),
      };
    });

export const claudeModel = (
  id: string,
  settings: LongContextSettings
): Option.Option<Model<Api>> =>
  Option.fromNullishOr(claudeModels(settings).find((model) => model.id === id));

const genericEffort = (level: ThinkingLevel): Effort => {
  switch (level) {
    case "minimal":
    case "low": {
      return "low";
    }

    case "medium": {
      return "medium";
    }

    case "high": {
      return "high";
    }

    case "xhigh":
    case "max": {
      return "max";
    }

    default: {
      return "high";
    }
  }
};

const isEffort = (value: string): value is Effort =>
  value === "low" ||
  value === "medium" ||
  value === "high" ||
  value === "xhigh" ||
  value === "max";

export const effortFor = (
  model: Model<Api>,
  reasoning: Option.Option<ThinkingLevel>
): Option.Option<Effort> =>
  Option.flatMap(reasoning, (level) => {
    const mapped = model.thinkingLevelMap?.[level];

    if (mapped === undefined) {
      return Option.some(genericEffort(level));
    }

    return mapped !== null && isEffort(mapped)
      ? Option.some(mapped)
      : Option.none();
  });
