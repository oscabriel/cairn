import type { SkillSummary } from "@cairn/protocol/Skills";
import { Array, Data, Option } from "effect";

import {
  bestScore,
  exactOnly,
  normalizeSearchQuery,
  rankSearchResults,
  scoreQueryMatch,
} from "./ModelSearch.ts";

export type SlashItem = Data.TaggedEnum<{
  Command: {
    readonly id: string;
    readonly command: string;
    readonly label: string;
    readonly description: string;
  };
  Skill: {
    readonly id: string;
    readonly skill: SkillSummary;
    readonly label: string;
    readonly description: string;
  };
}>;

export const SlashItem = Data.taggedEnum<SlashItem>();

export const skillSlashItem = (skill: SkillSummary): SlashItem =>
  SlashItem.Skill({
    id: `skill:${skill.name}`,
    skill,
    label: `/skill:${skill.name}`,
    description: skill.description,
  });

export const scoreSkill = (
  skill: SkillSummary,
  query: string
): Option.Option<number> =>
  bestScore([
    scoreQueryMatch(skill.name.toLowerCase(), query, {
      ...exactOnly(0),
      prefix: Option.some(2),
      boundary: Option.some(4),
      includes: Option.some(6),
      fuzzy: Option.some(100),
      boundaryMarkers: ["-", "_", "/"],
    }),
    scoreQueryMatch(skill.description.toLowerCase(), query, {
      ...exactOnly(20),
      prefix: Option.some(22),
      boundary: Option.some(24),
      includes: Option.some(26),
    }),
  ]);

const scoreSlashItem = (
  item: SlashItem,
  query: string
): Option.Option<number> =>
  SlashItem.$match(item, {
    Skill: ({ skill }) => {
      if (query === "skill") {
        return Option.some(0);
      }

      const skillQuery = query.startsWith("skill:")
        ? query.slice("skill:".length)
        : query;

      const score =
        skillQuery.length === 0
          ? Option.some(0)
          : scoreSkill(skill, skillQuery);

      return Option.isSome(score) || !"skill".startsWith(query)
        ? score
        : Option.some(Number.MAX_SAFE_INTEGER);
    },
    Command: ({ command, description }) =>
      bestScore([
        scoreQueryMatch(command.toLowerCase(), query, {
          ...exactOnly(0),
          prefix: Option.some(2),
          boundary: Option.some(4),
          includes: Option.some(6),
          fuzzy: Option.some(100),
          boundaryMarkers: ["-", "_", "/"],
        }),
        scoreQueryMatch(description.toLowerCase(), query, {
          ...exactOnly(20),
          prefix: Option.some(22),
          boundary: Option.some(24),
          includes: Option.some(26),
        }),
      ]),
  });

const tieBreaker = (item: SlashItem): string =>
  SlashItem.$match(item, {
    Command: ({ command }) => `0\u0000${command}`,
    Skill: ({ skill }) => `1\u0000${skill.name}`,
  });

export const searchSlashItems = (
  items: ReadonlyArray<SlashItem>,
  query: string
): ReadonlyArray<SlashItem> => {
  const normalized = normalizeSearchQuery(query, Option.some(/^\/+/u));

  if (normalized.length === 0) {
    return items;
  }

  return rankSearchResults(
    Array.getSomes(
      items.map((item) =>
        Option.map(scoreSlashItem(item, normalized), (score) => ({
          item,
          score,
          tieBreaker: tieBreaker(item),
        }))
      )
    )
  ).map((entry) => entry.item);
};

export const searchSkills = (
  skills: ReadonlyArray<SkillSummary>,
  query: string,
  limit = Number.POSITIVE_INFINITY
): ReadonlyArray<SkillSummary> => {
  const normalized = normalizeSearchQuery(query, Option.some(/^\$+/u));

  if (normalized.length === 0) {
    return skills.slice(0, limit);
  }

  return rankSearchResults(
    Array.getSomes(
      skills.map((skill) =>
        Option.map(scoreSkill(skill, normalized), (score) => ({
          item: skill,
          score,
          tieBreaker: skill.name.toLowerCase(),
        }))
      )
    ),
    limit
  ).map((entry) => entry.item);
};
