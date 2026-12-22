import { CommitId } from "@cairn/domain/aggregates/Checkpoint";
import type { ThreadId } from "@cairn/domain/Ids";
import type { ReviewSource } from "@cairn/domain/wire/Changes";
import { Option, Schema } from "effect";

export const BranchPins = Schema.Struct({ from: CommitId, to: CommitId });

export type BranchPins = typeof BranchPins.Type;

export const ReviewTarget = Schema.Union([
  Schema.TaggedStruct("Branch", { pins: Schema.Option(BranchPins) }),
  Schema.TaggedStruct("Commit", { sha: CommitId }),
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
