// A folded turn's trace (the look brief, "The trace bar": the user, 2026-11-13): the fold's work
// as one bar, a segment per tool call, each as long as the call ran, so a reader sees where a
// turn's time went without opening it. The tally says how many of each kind; the trace says in
// what order and for how long.
//
// A call's length is its result's time less the end of the message that made it, which is when
// the harness could first start it. Calls one message made together are each measured from that
// same moment, so where they ran one after another the later ones read longer than they were.
//
// It counts what the tally counts (`foldKindOf`): a thought, an error or a compaction is no
// segment. A call whose length is not known (it never finished, or its end is before its start)
// is left out, not guessed. A trace of fewer than two segments is empty, since one segment says
// nothing the fold's label does not, and so is one in which no call took any time, since a bar of
// equal slivers would claim a shape the turn did not have.

import { Option } from "effect";

import { foldKindOf } from "./FoldTally.ts";
import type { FoldTallyKind } from "./FoldTally.ts";
import type { WorkEntry } from "./TimelineEntries.ts";

/** One call on the bar: what it was and how long it ran, in milliseconds. */
export interface FoldTraceSegment {
  readonly kind: FoldTallyKind;
  readonly ms: number;
}

const segmentOf = (entry: WorkEntry): ReadonlyArray<FoldTraceSegment> => {
  const kind = foldKindOf(entry);

  const ms = Option.map(
    entry.completedAt,
    (completedAt) => completedAt - entry.createdAt
  );

  return kind === undefined || !Option.exists(ms, (length) => length >= 0)
    ? []
    : [{ kind, ms: Option.getOrElse(ms, () => 0) }];
};

/** The trace of `entries`, in their order; empty when it would say nothing. */
export const foldTrace = (
  entries: Iterable<WorkEntry>
): ReadonlyArray<FoldTraceSegment> => {
  const segments = [...entries].flatMap(segmentOf);

  return segments.length < 2 || segments.every((segment) => segment.ms === 0)
    ? []
    : segments;
};
