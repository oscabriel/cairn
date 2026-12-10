import { Option } from "effect";

export interface SearchableModel {
  readonly providerId: string;
  readonly providerLabel: string;
  readonly shortName: string;
  readonly modelId: string;
  readonly isFavorite: boolean;
}

export const FAVORITE_BOOST = 24;

const EXACT_NAME_SCORE = -1000;

const BOUNDARY_MARKERS: ReadonlyArray<string> = [" ", "-", "_", "/", "."];

const normalized = (text: string): string =>
  text.trim().toLowerCase().replaceAll(/\s+/gu, " ");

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

const tokenScore = (
  field: string,
  token: string,
  base: number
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

  return token.length >= 3
    ? Option.map(subsequenceGaps(field, token), (gaps) => base + 100 + gaps)
    : Option.none();
};

const fieldsOf = (model: SearchableModel): ReadonlyArray<string> => {
  const fields = [
    normalized(model.shortName),
    normalized(model.modelId),
    normalized(model.providerId),
    normalized(model.providerLabel),
  ];

  return [...fields, fields.join(" ")];
};

const bestTokenScore = (
  fields: ReadonlyArray<string>,
  token: string
): Option.Option<number> => {
  const scores = fields.flatMap((field, index) =>
    Option.toArray(tokenScore(field, token, index * 10))
  );

  return scores.length === 0 ? Option.none() : Option.some(Math.min(...scores));
};

export const scoreModelSearch = (
  model: SearchableModel,
  query: string
): Option.Option<number> => {
  const tokens = normalized(query)
    .split(" ")
    .filter((token) => token !== "");

  if (tokens.length === 0) {
    return Option.some(0);
  }

  const joined = tokens.join(" ");
  const boost = model.isFavorite ? FAVORITE_BOOST : 0;

  if (
    joined === normalized(model.shortName) ||
    joined === normalized(model.modelId)
  ) {
    return Option.some(EXACT_NAME_SCORE - boost);
  }

  const fields = fieldsOf(model);

  return Option.map(
    Option.all(tokens.map((token) => bestTokenScore(fields, token))),
    (scores) => scores.reduce((sum, score) => sum + score, 0) - boost
  );
};

export const rankModelSearch = <A>(
  items: ReadonlyArray<A>,
  query: string,
  searchableOf: (item: A) => SearchableModel
): ReadonlyArray<A> =>
  items
    .flatMap((item, order) => {
      const searchable = searchableOf(item);

      return Option.toArray(
        Option.map(scoreModelSearch(searchable, query), (score) => ({
          item,
          score,
          favorite: searchable.isFavorite,
          order,
        }))
      );
    })
    .toSorted(
      (left, right) =>
        left.score - right.score ||
        Number(right.favorite) - Number(left.favorite) ||
        left.order - right.order
    )
    .map((ranked) => ranked.item);
