import type { ThinkingLevel } from "@cairn/domain/Types";
import { Option } from "effect";

import { shortModelName, thinkingLabel } from "../models/ModelSpecDisplay.ts";
import type { CompactionTokens, ParsedEntry } from "./TranscriptParse.ts";

type AssistantEntry = Extract<ParsedEntry, { readonly _tag: "Assistant" }>;

export type DividerEntry = Extract<ParsedEntry, { readonly _tag: "Divider" }>;

interface ModelMark {
  readonly base: string;
  readonly model: string;
  readonly level: Option.Option<ThinkingLevel>;
}

const UNMEASURED_STOPS: ReadonlySet<string> = new Set(["error", "aborted"]);

export const measuredTokensOf = (
  entry: AssistantEntry
): Option.Option<number> =>
  Option.exists(entry.stopReason, (reason) => UNMEASURED_STOPS.has(reason))
    ? Option.none()
    : Option.filter(
        Option.map(
          entry.usage,
          (usage) =>
            usage.input + usage.cacheRead + usage.cacheWrite + usage.output
        ),
        (tokens) => tokens > 0
      );

const tokensAround = (
  entries: ReadonlyArray<ParsedEntry>,
  entryId: number
): Option.Option<CompactionTokens> => {
  let before: Option.Option<{
    readonly entryId: number;
    readonly tokens: number;
  }> = Option.none();
  let after: Option.Option<{
    readonly entryId: number;
    readonly tokens: number;
  }> = Option.none();

  for (const entry of entries) {
    const tokens =
      entry._tag === "Assistant" ? measuredTokensOf(entry) : Option.none();

    if (Option.isSome(tokens)) {
      const found = { entryId: entry.entryId, tokens: tokens.value };

      if (
        found.entryId < entryId &&
        !Option.exists(before, (held) => held.entryId > found.entryId)
      ) {
        before = Option.some(found);
      }

      if (
        found.entryId > entryId &&
        !Option.exists(after, (held) => held.entryId < found.entryId)
      ) {
        after = Option.some(found);
      }
    }
  }

  return Option.map(
    Option.all({ before, after }),
    ({ after: next, before: last }) => ({
      before: last.tokens,
      after: next.tokens,
    })
  );
};

export const withCompactionTokens = (
  entries: ReadonlyArray<ParsedEntry>
): ReadonlyArray<ParsedEntry> => {
  if (
    !entries.some(
      (entry) =>
        entry._tag === "Divider" &&
        entry.kind === "compaction" &&
        Option.isNone(entry.failure)
    )
  ) {
    return entries;
  }

  return entries.map((entry) =>
    entry._tag === "Divider" &&
    entry.kind === "compaction" &&
    Option.isNone(entry.failure)
      ? { ...entry, tokens: tokensAround(entries, entry.entryId) }
      : entry
  );
};

const markOf = (entry: AssistantEntry): Option.Option<ModelMark> =>
  Option.map(entry.model, (model) => ({
    base: Option.match(entry.provider, {
      onNone: () => model,
      onSome: (provider) => `${provider}/${model}`,
    }),
    model,
    level: entry.thinkingLevel,
  }));

const switched = (previous: ModelMark, next: ModelMark): boolean =>
  previous.base !== next.base ||
  (Option.isSome(previous.level) &&
    Option.isSome(next.level) &&
    previous.level.value !== next.level.value);

export const modelSwitchText = (
  previous: ModelMark,
  next: ModelMark
): string => {
  const name = shortModelName(next.model);
  const level = Option.filter(
    next.level,
    (shown) => shown !== "off" || previous.base === next.base
  );

  return Option.match(level, {
    onNone: () => `Switched to ${name}`,
    onSome: (shown) => `Switched to ${name} · ${thinkingLabel(shown)}`,
  });
};

const switchDivider = (
  entry: AssistantEntry,
  previous: ModelMark,
  next: ModelMark
): DividerEntry => ({
  _tag: "Divider",
  key: `model:${String(entry.entryId)}`,
  entryId: entry.entryId,
  kind: "model",
  text: modelSwitchText(previous, next),
  tokens: Option.none(),
  failure: Option.none(),
});

export const withModelSwitches = (
  entries: ReadonlyArray<ParsedEntry>
): ReadonlyArray<ParsedEntry> => {
  const placed: Array<ParsedEntry> = [];
  let previous: Option.Option<ModelMark> = Option.none();

  for (const entry of entries) {
    const mark = entry._tag === "Assistant" ? markOf(entry) : Option.none();

    if (
      entry._tag === "Assistant" &&
      Option.isSome(mark) &&
      Option.isSome(previous) &&
      switched(previous.value, mark.value)
    ) {
      placed.push(switchDivider(entry, previous.value, mark.value));
    }

    if (Option.isSome(mark)) {
      previous = mark;
    }

    placed.push(entry);
  }

  return placed.length === entries.length ? entries : placed;
};

export const isModelSwitch = (entry: ParsedEntry): entry is DividerEntry =>
  entry._tag === "Divider" && entry.kind === "model";

export const leadingSwitchOf = (
  entries: ReadonlyArray<ParsedEntry>
): Option.Option<DividerEntry> => {
  const firstAnswer = entries.findIndex((entry) => entry._tag === "Assistant");
  const found = entries.find(
    (entry, index) =>
      isModelSwitch(entry) && (firstAnswer === -1 || index < firstAnswer)
  );

  return found !== undefined && isModelSwitch(found)
    ? Option.some(found)
    : Option.none();
};
