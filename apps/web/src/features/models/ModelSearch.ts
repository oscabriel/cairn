import { Option } from "effect";

import {
  EXACT_MATCH_SCORE,
  normalizedSearchText,
  scoreSearchTokens,
  searchTokensOf,
} from "../TokenSearch.ts";

export interface SearchableModel {
  readonly providerId: string;
  readonly providerLabel: string;
  readonly shortName: string;
  readonly modelId: string;
  readonly isFavorite: boolean;
}

export const FAVORITE_BOOST = 24;

const fieldsOf = (model: SearchableModel): ReadonlyArray<string> => [
  model.shortName,
  model.modelId,
  model.providerId,
  model.providerLabel,
];

export const scoreModelSearch = (
  model: SearchableModel,
  query: string
): Option.Option<number> => {
  const tokens = searchTokensOf(query);

  if (tokens.length === 0) {
    return Option.some(0);
  }

  const joined = tokens.join(" ");
  const boost = model.isFavorite ? FAVORITE_BOOST : 0;

  if (
    joined === normalizedSearchText(model.shortName) ||
    joined === normalizedSearchText(model.modelId)
  ) {
    return Option.some(EXACT_MATCH_SCORE - boost);
  }

  return Option.map(
    scoreSearchTokens(fieldsOf(model), tokens, "any"),
    (score) => score - boost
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
