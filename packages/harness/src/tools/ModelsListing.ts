import type { ThreadId } from "@cairn/domain/Ids";
import type { ModelSpec, ThinkingLevel } from "@cairn/domain/Types";
import { DateTime, Option } from "effect";

import { modelRefOfSpec } from "../pi/HarnessModels.ts";
import type {
  ModelChoice,
  ModelListing,
  ProviderUnavailableReason,
  UnavailableProvider,
} from "./SubagentTools.ts";

export const MODELS_PER_PROVIDER = 8;

export const THREAD_LINK_PREFIX = "cairn-thread://v1/";

const json = JSON.stringify;

const folded = (text: string): string =>
  text.normalize("NFD").replaceAll(/\p{M}/gu, "").toLowerCase();

export const queryWordsOf = (query: string): ReadonlyArray<string> =>
  folded(query)
    .split(/\s+/u)
    .filter((word) => word.length > 0);

export const providerOf = (spec: string): string => spec.split("/")[0] ?? spec;

const baseSpecOf = (spec: string): string =>
  Option.match(modelRefOfSpec(spec), {
    onNone: () => spec,
    onSome: (ref) => `${ref.provider}/${ref.modelId}`,
  });

const searchedTextsOf = (choice: ModelChoice): ReadonlyArray<string> =>
  [
    choice.spec,
    providerOf(choice.spec),
    ...Option.toArray(choice.label),
    ...Option.toArray(choice.peer),
  ].map(folded);

export const matchesQuery = (
  choice: ModelChoice,
  words: ReadonlyArray<string>
): boolean => {
  const texts = searchedTextsOf(choice);

  return words.every((word) => texts.some((text) => text.includes(word)));
};

const isPinned = (choice: ModelChoice, listing: ModelListing): boolean =>
  choice.favorite ||
  [listing.currentModel, listing.lastUsedModel].some((pinned) =>
    Option.exists(
      pinned,
      (spec) => baseSpecOf(spec) === baseSpecOf(choice.spec)
    )
  );

export interface ShortList {
  readonly listed: ReadonlyArray<ModelChoice>;
  readonly omitted: number;
}

export const shortListOf = (
  choices: ReadonlyArray<ModelChoice>,
  listing: ModelListing
): ShortList => {
  const listed = choices.filter((choice, index) => {
    const provider = providerOf(choice.spec);
    const rank = choices
      .slice(0, index)
      .filter((earlier) => providerOf(earlier.spec) === provider).length;

    return rank < MODELS_PER_PROVIDER || isPinned(choice, listing);
  });

  return { listed, omitted: choices.length - listed.length };
};

const PROVIDER_UNAVAILABLE_WORDS: Readonly<
  Record<ProviderUnavailableReason, string>
> = {
  not_connected: "disconnected in Settings",
  failing: "its last check failed",
  limited: "its plan's usage window is spent",
  no_credential: "it has no usable credential",
};

const resetText = (provider: UnavailableProvider): string =>
  provider.reason === "limited"
    ? Option.match(provider.resetsAt, {
        onNone: () => "",
        onSome: (at) =>
          ` until ${DateTime.formatIso(at).slice(0, 16).replace("T", " ")} UTC`,
      })
    : "";

export const unavailableProviderLines = (
  providers: ReadonlyArray<UnavailableProvider>
): ReadonlyArray<string> =>
  providers.length === 0
    ? []
    : [
        "Not available now; a subagent cannot run on these providers until the user fixes them:",
        ...providers.map(
          (provider) =>
            `- ${provider.label} (${provider.provider}): ${PROVIDER_UNAVAILABLE_WORDS[provider.reason]}${resetText(provider)}.`
        ),
      ];

const choiceLine = (choice: ModelChoice): string =>
  [
    `- ${choice.spec}`,
    ...Option.toArray(Option.map(choice.label, (label) => `(${label})`)),
    ...(choice.favorite ? ["· favorite"] : []),
    ...(choice.thinkingLevels.length > 0
      ? [`· levels: ${choice.thinkingLevels.join(", ")}`]
      : []),
    ...Option.toArray(
      Option.map(choice.peer, (peer) => `· runs on linked brain ${peer}`)
    ),
  ].join(" ");

const omittedText = (omitted: number, filter: Option.Option<string>): string =>
  Option.match(filter, {
    onNone: () =>
      `${String(omitted)} more; pass a filter to find a model by its name or provider.`,
    onSome: () =>
      `${String(omitted)} more match; add a word to the filter to narrow it.`,
  });

export const modelsText = (
  listing: ModelListing,
  filter: Option.Option<string>
): { readonly text: string; readonly count: number } => {
  const words = Option.map(filter, queryWordsOf);
  const chosen = Option.match(words, {
    onNone: () => listing.models,
    onSome: (wanted) =>
      listing.models.filter((choice) => matchesQuery(choice, wanted)),
  });
  const own = Option.match(listing.currentModel, {
    onNone: () => "This thread has no model of its own recorded.",
    onSome: (model) => `This thread runs on ${model}.`,
  });
  const notAvailable = unavailableProviderLines(listing.unavailable);

  if (chosen.length === 0) {
    const providers = [
      ...new Set(listing.models.map((choice) => providerOf(choice.spec))),
    ];

    return {
      count: 0,
      text: [
        [
          Option.match(filter, {
            onNone: () => "No model is available to run a subagent on now.",
            onSome: (query) => `No available model matches ${json(query)}.`,
          }),
          ...(providers.length > 0 && Option.isSome(filter)
            ? [`Providers with models: ${providers.join(", ")}.`]
            : []),
          own,
        ].join(" "),
        ...notAvailable,
      ].join("\n"),
    };
  }

  const short = shortListOf(chosen, listing);

  return {
    count: chosen.length,
    text: [
      own,
      "Models a subagent can run on; pass the spec exactly as model, adding :level for a listed thinking level:",
      ...short.listed.map(choiceLine),
      ...(short.omitted > 0 ? [omittedText(short.omitted, filter)] : []),
      ...notAvailable,
    ].join("\n"),
  };
};

export const levelRefusedText = (
  model: ModelSpec,
  level: ThinkingLevel,
  levels: ReadonlyArray<ThinkingLevel>
): string => {
  const base = baseSpecOf(model);

  return levels.length === 0
    ? `Model ${base} takes no thinking level, so ${model} cannot run and no subagent was started. Pass ${base} without :${level}.`
    : `Model ${base} has no thinking level ${json(level)}; its levels are ${levels.join(", ")}. No subagent was started. Pass ${base}:<level> with one of those, or ${base} for its default.`;
};

const linkText = (text: string): string =>
  text
    .replaceAll(/\s+/gu, " ")
    .replaceAll(/[\\[\]]/gu, (found) => `\\${found}`);

export const threadLinkOf = (
  threadId: ThreadId,
  title: Option.Option<string>
): string =>
  `[${linkText(Option.getOrElse(title, () => threadId))}](${THREAD_LINK_PREFIX}${threadId})`;

export const CITE_LINK_TEXT =
  "When you name a subagent in your reply, write its link as given, which the user sees as a link to its thread.";

export const citeText = (
  threadId: ThreadId,
  title: Option.Option<string>
): string =>
  `When you name it in your reply, write ${threadLinkOf(threadId, title)}, which the user sees as a link to its thread.`;
