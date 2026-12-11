import type { ThreadId } from "@cairn/domain/Ids";
import { NonNegativeInt } from "@cairn/domain/Types";
import { Option, Schema } from "effect";

import { ChangedEntry } from "./ChangesWire.ts";

export const CommitSha = Schema.String.check(
  Schema.isPattern(/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/u)
);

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
  from: CommitSha,
  to: CommitSha,
});

export const CommitSource = Schema.TaggedStruct("Commit", {
  sha: CommitSha,
  subject: Schema.String,
  parent: Schema.OptionFromNullOr(CommitSha),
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
  sha: CommitSha,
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

export const BranchPins = Schema.Struct({ from: CommitSha, to: CommitSha });

export type BranchPins = typeof BranchPins.Type;

export const ReviewTarget = Schema.Union([
  Schema.TaggedStruct("Branch", { pins: Schema.Option(BranchPins) }),
  Schema.TaggedStruct("Commit", { sha: CommitSha }),
]);

export type ReviewTarget = typeof ReviewTarget.Type;

export const ReviewRange = Schema.Struct({
  target: ReviewTarget,
  ignoreWhitespace: Schema.Boolean,
});

export type ReviewRange = typeof ReviewRange.Type;

export const pinnedRange = (
  source: ReviewSource,
  ignoreWhitespace: boolean
): ReviewRange => ({
  target:
    source._tag === "Branch"
      ? {
          _tag: "Branch",
          pins: Option.some({ from: source.from, to: source.to }),
        }
      : { _tag: "Commit", sha: source.sha },
  ignoreWhitespace,
});

const changesOf = (threadId: ThreadId, params: URLSearchParams): string =>
  `/api/threads/${encodeURIComponent(threadId)}/changes?${params.toString()}`;

export const reviewPath = (
  threadId: ThreadId,
  range: ReviewRange,
  path: Option.Option<string>
): string => {
  const params = new URLSearchParams();
  const { target } = range;

  if (target._tag === "Branch") {
    params.set("scope", "branch");

    if (Option.isSome(target.pins)) {
      params.set("from", target.pins.value.from);
      params.set("to", target.pins.value.to);
    }
  } else {
    params.set("scope", "commit");
    params.set("sha", target.sha);
  }

  if (range.ignoreWhitespace) {
    params.set("whitespace", "ignore");
  }

  if (Option.isSome(path)) {
    params.set("path", path.value);
  }

  return changesOf(threadId, params);
};

export const commitsPath = (threadId: ThreadId): string =>
  changesOf(threadId, new URLSearchParams({ scope: "commits" }));
