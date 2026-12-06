import { checkpointSummaryOf } from "@cairn/client-logic/DiffTree";
import type { ThreadId } from "@cairn/protocol/Ids";
import type { Entry } from "@cairn/protocol/Thread";
import { Array, Option } from "effect";

export const latestCheckpointTurn = (
  entries: ReadonlyArray<Entry>
): Option.Option<number> =>
  Array.reduce(entries, Option.none<number>(), (latest, entry) =>
    entry.kind === "cairn.checkpoint"
      ? Option.match(checkpointSummaryOf(entry.data), {
          onNone: () => latest,
          onSome: ({ turn }) =>
            Option.some(
              Math.max(
                turn,
                Option.getOrElse(latest, () => turn)
              )
            ),
        })
      : latest
  );

export interface ToggleViewInputs {
  readonly threadId: Option.Option<ThreadId>;
  readonly older: ReadonlyArray<Entry>;
  readonly entries: ReadonlyArray<Entry>;
}
