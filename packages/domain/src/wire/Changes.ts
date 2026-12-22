import { Schema } from "effect";

import {
  ChangedFilePath,
  CheckpointTurn,
  CommitId,
} from "../aggregates/Checkpoint.ts";
import { NonNegativeInt } from "../Types.ts";

export const TreeId = Schema.String.check(
  Schema.isPattern(/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/u)
).pipe(Schema.brand("TreeId"));

export type TreeId = typeof TreeId.Type;

export const DiffEnd = Schema.Union([
  Schema.TaggedStruct("Checkpoint", { turn: CheckpointTurn }),
  Schema.TaggedStruct("WorkingTree", { tree: TreeId }),
]);

export type DiffEnd = typeof DiffEnd.Type;

export const DiffRange = Schema.Struct({ from: CheckpointTurn, to: DiffEnd });

export type DiffRange = typeof DiffRange.Type;

export const ChangeKind = Schema.Literals(["text", "binary", "generated"]);

export type ChangeKind = typeof ChangeKind.Type;

export const ChangedEntry = Schema.Struct({
  path: ChangedFilePath,
  kind: ChangeKind,
  added: Schema.OptionFromNullOr(NonNegativeInt),
  removed: Schema.OptionFromNullOr(NonNegativeInt),
});

export type ChangedEntry = typeof ChangedEntry.Type;

export const CheckpointMark = Schema.Struct({
  turn: CheckpointTurn,
  at: Schema.DateTimeUtcFromString,
  captured: Schema.Boolean,
  files: NonNegativeInt,
});

export type CheckpointMark = typeof CheckpointMark.Type;

export const ChangesSummary = Schema.Struct({
  checkpoints: Schema.Array(CheckpointMark),
  range: Schema.OptionFromNullOr(DiffRange),
  files: Schema.Array(ChangedEntry),
  omittedFiles: NonNegativeInt,
});

export type ChangesSummary = typeof ChangesSummary.Type;

export const FilePatch = Schema.Struct({
  path: ChangedFilePath,
  kind: ChangeKind,
  patch: Schema.String,
  truncated: Schema.Boolean,
});

export type FilePatch = typeof FilePatch.Type;

export const ReviewUnavailableReason = Schema.Literals([
  "no_commit",
  "detached",
  "no_base",
  "on_base",
  "unrelated",
]);

export type ReviewUnavailableReason = typeof ReviewUnavailableReason.Type;

export const ReviewUnavailable = Schema.TaggedStruct("Unavailable", {
  reason: ReviewUnavailableReason,
  branch: Schema.OptionFromNullOr(Schema.String),
  base: Schema.OptionFromNullOr(Schema.String),
});

export type ReviewUnavailable = typeof ReviewUnavailable.Type;

export const BranchSource = Schema.TaggedStruct("Branch", {
  branch: Schema.String,
  base: Schema.String,
  from: CommitId,
  to: CommitId,
});

export const CommitSource = Schema.TaggedStruct("Commit", {
  sha: CommitId,
  subject: Schema.String,
  parent: Schema.OptionFromNullOr(CommitId),
});

export const ReviewSource = Schema.Union([BranchSource, CommitSource]);

export type ReviewSource = typeof ReviewSource.Type;

export const ReviewShown = Schema.TaggedStruct("Shown", {
  source: ReviewSource,
  files: Schema.Array(ChangedEntry),
  omittedFiles: NonNegativeInt,
});

export type ReviewShown = typeof ReviewShown.Type;

export const ReviewSummary = Schema.Union([ReviewShown, ReviewUnavailable]);

export type ReviewSummary = typeof ReviewSummary.Type;

export const ReviewCommit = Schema.Struct({
  sha: CommitId,
  subject: Schema.String,
  at: Schema.DateTimeUtcFromString,
});

export type ReviewCommit = typeof ReviewCommit.Type;

export const CommitList = Schema.Union([
  Schema.TaggedStruct("Listed", {
    commits: Schema.Array(ReviewCommit),
    truncated: Schema.Boolean,
  }),
  ReviewUnavailable,
]);

export type CommitList = typeof CommitList.Type;
