import type { RunId, ThreadId } from "@cairn/protocol/Ids";
import { Context, Effect } from "effect";
import type { DateTime, Option } from "effect";

export interface RunEndReader {
  readonly endOf: (
    threadId: ThreadId,
    runId: RunId
  ) => Effect.Effect<Option.Option<DateTime.Utc>>;
}

const UNKNOWN: RunEndReader = { endOf: () => Effect.succeedNone };

export class RunEnds extends Context.Reference<RunEndReader>(
  "cairn/server/brain/RunEnds",
  { defaultValue: () => UNKNOWN }
) {}
