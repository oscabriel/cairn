import type {
  CompactionResult,
  Conversation,
  Harness,
  SettledTask,
  TaskId,
} from "@earendil-works/pi-durable";
import { Option } from "effect";
import type { Effect } from "effect";

import { COMPACTION_FAILURE_ENTRY_KIND } from "../transcript/TranscriptProjection.ts";
import { durable } from "./Durable.ts";
import type { PiDurableError } from "./Durable.ts";

export const compactionFailureOf = (
  settled: SettledTask<CompactionResult>
): Option.Option<string> => {
  const { outcome } = settled.state;

  return outcome.status === "failed" || outcome.status === "faulted"
    ? Option.some(outcome.error.message)
    : Option.none();
};

export const compactionFailureRequestId = (
  taskId: TaskId<CompactionResult>
): string => `compaction-failure:${String(taskId)}`;

export const recordCompactionFailure = (
  harness: Harness,
  conversation: Conversation,
  taskId: TaskId<CompactionResult>
): Effect.Effect<boolean, PiDurableError> =>
  durable("compaction-failure", async (context) => {
    const failure = compactionFailureOf(
      await harness.waitForTask(taskId, context)
    );

    if (Option.isNone(failure)) {
      return false;
    }

    await conversation.submit(
      {
        type: "write",
        requestId: compactionFailureRequestId(taskId),
        entry: {
          kind: COMPACTION_FAILURE_ENTRY_KIND,
          data: { error: failure.value },
        },
      },
      context
    );

    return true;
  });
