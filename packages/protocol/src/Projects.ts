import { Schema } from "effect";

import {
  DisplayText,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  TrimmedNonEmptyString,
} from "./Ids.ts";

export const BrowseInput = Schema.Struct({
  path: Schema.OptionFromNullOr(TrimmedNonEmptyString),
});

export type BrowseInput = typeof BrowseInput.Type;

export const BrowseEntry = Schema.Struct({
  name: DisplayText,
  path: TrimmedNonEmptyString,
  isGitRepo: Schema.Boolean,
});

export type BrowseEntry = typeof BrowseEntry.Type;

export const BrowseResult = Schema.Struct({
  path: TrimmedNonEmptyString,
  parent: Schema.OptionFromNullOr(TrimmedNonEmptyString),
  entries: Schema.Array(BrowseEntry),
});

export type BrowseResult = typeof BrowseResult.Type;

export const SearchEntriesInput = Schema.Struct({
  projectId: ProjectId,
  query: Schema.String.check(Schema.isMaxLength(256)),
  limit: PositiveInt.check(Schema.isLessThanOrEqualTo(200)),
});

export type SearchEntriesInput = typeof SearchEntriesInput.Type;

export const SearchEntry = Schema.Struct({
  path: TrimmedNonEmptyString,
  kind: Schema.Literals(["file", "directory"]),
});

export type SearchEntry = typeof SearchEntry.Type;

export const SearchEntriesResult = Schema.Struct({
  entries: Schema.Array(SearchEntry),
  truncated: Schema.Boolean,
});

export type SearchEntriesResult = typeof SearchEntriesResult.Type;

export const BranchesInput = Schema.Struct({
  projectId: ProjectId,
});

export type BranchesInput = typeof BranchesInput.Type;

export const Branch = Schema.Struct({
  name: TrimmedNonEmptyString,
  isRemote: Schema.Boolean,
  isDefault: Schema.Boolean,
  ahead: Schema.OptionFromNullOr(NonNegativeInt),
});

export type Branch = typeof Branch.Type;

export const BranchesResult = Schema.Struct({
  current: Schema.OptionFromNullOr(TrimmedNonEmptyString),
  branches: Schema.Array(Branch),
});

export type BranchesResult = typeof BranchesResult.Type;
