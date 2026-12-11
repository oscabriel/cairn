import { Equal, Schema } from "effect";

import { QueuedRow } from "./TranscriptQueue.ts";

export const QueueState = Schema.Struct({
  items: Schema.Array(QueuedRow),
  held: Schema.Boolean,
});

export type QueueState = typeof QueueState.Type;

export const EMPTY_QUEUE: QueueState = { items: [], held: false };

export const queueStateOf = (
  items: ReadonlyArray<QueuedRow>,
  runLive: boolean
): QueueState => ({ items, held: !runLive && items.length > 0 });

export const sameQueueState = (left: QueueState, right: QueueState): boolean =>
  left.held === right.held && Equal.equals(left.items, right.items);
