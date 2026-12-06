import { Option } from "effect";

import { foldKindOf } from "./FoldTally.ts";
import type { FoldTallyKind } from "./FoldTally.ts";
import type { WorkEntry } from "./TimelineEntries.ts";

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

export const foldTrace = (
  entries: Iterable<WorkEntry>
): ReadonlyArray<FoldTraceSegment> => {
  const segments = [...entries].flatMap(segmentOf);

  return segments.length < 2 || segments.every((segment) => segment.ms === 0)
    ? []
    : segments;
};
