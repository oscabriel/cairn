import { ThinkingLevel } from "@cairn/domain/Types";
import { Option, Schema } from "effect";

export interface ParsedModelSpec {
  readonly spec: string;
  readonly baseSpec: string;
  readonly providerId: string;
  readonly modelId: string;
  readonly shortName: string;
  readonly thinking: Option.Option<ThinkingLevel>;
}

const THINKING_SUFFIX = /:(?<level>off|minimal|low|medium|high|xhigh|max)$/u;

const THINKING_LABELS: Readonly<Record<ThinkingLevel, string>> = {
  off: "Off",
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra high",
  max: "Max",
};

export const thinkingLabel = (level: ThinkingLevel): string =>
  THINKING_LABELS[level];

const titleToken = (token: string): string => {
  const lower = token.toLowerCase();

  if (lower === "gpt") {
    return "GPT";
  }

  if (lower === "glm") {
    return "GLM";
  }

  if (lower === "minimax") {
    return "MiniMax";
  }

  if (/^\d+(?:\.\d+)?$/u.test(token)) {
    return token;
  }

  return `${token.slice(0, 1).toUpperCase()}${token.slice(1)}`;
};

export const shortModelName = (modelId: string): string => {
  const withoutVendor = modelId.replace(/^claude-/u, "");
  const parts = withoutVendor.split("-").filter((part) => part !== "");

  if (parts.length === 0) {
    return modelId;
  }

  const out: Array<string> = [];

  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i] ?? "";
    const next = parts[i + 1];

    if (
      /^\d+$/u.test(part) &&
      next !== undefined &&
      /^\d+$/u.test(next) &&
      part.length <= 2 &&
      next.length <= 2
    ) {
      out.push(`${part}.${next}`);
      i += 1;
      continue;
    }

    if (/^\d{8}$/u.test(part)) {
      continue;
    }

    out.push(titleToken(part));
  }

  return out.join(" ") || modelId;
};

const decodeThinkingLevel = Schema.decodeUnknownOption(ThinkingLevel);

export const parseModelSpec = (spec: string): ParsedModelSpec => {
  const match = THINKING_SUFFIX.exec(spec);
  const rawLevel = match?.groups?.level;
  const thinking =
    rawLevel === undefined ? Option.none() : decodeThinkingLevel(rawLevel);
  const baseSpec = match === null ? spec : spec.slice(0, match.index);
  const slash = baseSpec.indexOf("/");
  const providerId = slash === -1 ? "" : baseSpec.slice(0, slash);
  const modelId = slash === -1 ? baseSpec : baseSpec.slice(slash + 1);

  return {
    spec,
    baseSpec,
    providerId,
    modelId,
    shortName: shortModelName(modelId),
    thinking,
  };
};

export const withThinkingLevel = (
  spec: string,
  level: Option.Option<ThinkingLevel>
): string => {
  const parsed = parseModelSpec(spec);

  return Option.match(level, {
    onNone: () => parsed.baseSpec,
    onSome: (chosen) =>
      chosen === "off" ? parsed.baseSpec : `${parsed.baseSpec}:${chosen}`,
  });
};
