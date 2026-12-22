import type { QueueState, QueuedRow } from "@cairn/domain/wire/Transcript";
import { Equal } from "effect";

export const queueStateOf = (
  items: ReadonlyArray<QueuedRow>,
  runLive: boolean
): QueueState => ({ items, held: !runLive && items.length > 0 });

export const sameQueueState = (left: QueueState, right: QueueState): boolean =>
  left.held === right.held && Equal.equals(left.items, right.items);
