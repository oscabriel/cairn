import type { ThreadId } from "@cairn/protocol/Ids";
import { Context, DateTime, Effect, Layer } from "effect";

export class ReconciledEnds extends Context.Service<
  ReconciledEnds,
  {
    record(threadId: ThreadId, endedAt: DateTime.Utc): Effect.Effect<void>;
    has(threadId: ThreadId, endedAt: DateTime.Utc): Effect.Effect<boolean>;
  }
>()("cairn/server/shell/ReconciledEnds") {
  static readonly layer = Layer.sync(ReconciledEnds, () => {
    const ends = new Map<ThreadId, number>();

    return ReconciledEnds.of({
      record: (threadId, endedAt) =>
        Effect.sync(() => {
          ends.set(threadId, DateTime.toEpochMillis(endedAt));
        }),
      has: (threadId, endedAt) =>
        Effect.sync(
          () => ends.get(threadId) === DateTime.toEpochMillis(endedAt)
        ),
    });
  });
}
