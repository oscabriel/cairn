import { Option } from "effect";

export type LooseGaps = "any" | "within-token-length";

export const EXACT_MATCH_SCORE = -1000;

const BOUNDARY_MARKERS: ReadonlyArray<string> = [" ", "-", "_", "/", "."];

export const normalizedSearchText = (text: string): string =>
  text.trim().toLowerCase().replaceAll(/\s+/gu, " ");

export const searchTokensOf = (query: string): ReadonlyArray<string> =>
  normalizedSearchText(query)
    .split(" ")
    .filter((token) => token !== "");

const subsequenceGaps = (
  value: string,
  query: string
): Option.Option<number> => {
  let queryIndex = 0;
  let previous = -1;
  let gaps = 0;

  for (let index = 0; index < value.length; index += 1) {
    if (value.charAt(index) !== query.charAt(queryIndex)) {
      continue;
    }

    if (previous !== -1) {
      gaps += index - previous - 1;
    }

    previous = index;
    queryIndex += 1;

    if (queryIndex === query.length) {
      return Option.some(gaps);
    }
  }

  return Option.none();
};

const isAtBoundary = (value: string, query: string): boolean =>
  BOUNDARY_MARKERS.some((marker) => value.includes(`${marker}${query}`));

const looseScore = (
  field: string,
  token: string,
  base: number,
  looseGaps: LooseGaps
): Option.Option<number> =>
  token.length >= 3
    ? Option.map(
        Option.filter(
          subsequenceGaps(field, token),
          (gaps) => looseGaps === "any" || gaps <= token.length
        ),
        (gaps) => base + 100 + gaps
      )
    : Option.none();

const tokenScore = (
  field: string,
  token: string,
  base: number,
  looseGaps: LooseGaps
): Option.Option<number> => {
  if (field === "") {
    return Option.none();
  }

  if (field === token) {
    return Option.some(base);
  }

  if (field.startsWith(token)) {
    return Option.some(base + 2);
  }

  if (isAtBoundary(field, token)) {
    return Option.some(base + 4);
  }

  if (field.includes(token)) {
    return Option.some(base + 6);
  }

  return looseScore(field, token, base, looseGaps);
};

const bestTokenScore = (
  fields: ReadonlyArray<string>,
  token: string,
  looseGaps: LooseGaps
): Option.Option<number> => {
  const scores = fields.flatMap((field, index) =>
    Option.toArray(tokenScore(field, token, index * 10, looseGaps))
  );

  return scores.length === 0 ? Option.none() : Option.some(Math.min(...scores));
};

export const scoreSearchTokens = (
  fields: ReadonlyArray<string>,
  tokens: ReadonlyArray<string>,
  looseGaps: LooseGaps
): Option.Option<number> => {
  const normalized = fields.map(normalizedSearchText);
  const searchable = [...normalized, normalized.join(" ")];

  return Option.map(
    Option.all(
      tokens.map((token) => bestTokenScore(searchable, token, looseGaps))
    ),
    (scores) => scores.reduce((sum, score) => sum + score, 0)
  );
};
