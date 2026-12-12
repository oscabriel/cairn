import * as Domain from "@alchemy.run/domain";
import { Context, DateTime, Effect, Option } from "effect";

import {
  CompactWhenIdle,
  endsTurn,
  IdleCompactionDue,
  RunSettled,
  Thread,
} from "../aggregates/Thread.ts";
import type { ThreadId } from "../Ids.ts";
import { PiHarnessPort } from "../Ports.ts";
import type { ModelSpec } from "../Types.ts";
import { policyRetry } from "./PolicyRetry.ts";

export const BRIDGE_MODEL_PREFIX = "claude-bridge/";

export const IdleCompactionEnabled = Context.Reference<boolean>(
  "cairn/domain/policies/IdleCompactionEnabled",
  { defaultValue: () => false }
);

export const idleCompactionCommandId = (threadId: ThreadId): string =>
  `idle-compaction:${threadId}`;

export const isBridgeModel = (model: Option.Option<ModelSpec>): boolean =>
  Option.exists(model, (spec) => spec.startsWith(BRIDGE_MODEL_PREFIX));

export class ScheduleIdleCompaction extends Domain.Policy(
  "ScheduleIdleCompaction",
  { from: Thread, on: [RunSettled] },
  {
    description:
      "When idle compaction is on and a thread on the bridge completes a turn, schedule one compaction for shortly before the prompt cache of its last request expires, if the harness finds that request large enough to be worth it. A later turn replaces the scheduled compaction.",
  }
) {}

export class RunIdleCompaction extends Domain.Policy(
  "RunIdleCompaction",
  { from: Thread, on: [IdleCompactionDue] },
  {
    description:
      "Compact a thread that stayed idle until its scheduled idle compaction came due; the harness compacts only a large context whose prompt cache has not expired yet, and notes in the transcript that the brain did it.",
  }
) {}

export const ScheduleIdleCompactionLive = ScheduleIdleCompaction.toLayer(
  Effect.gen(function* () {
    const enabled = yield* IdleCompactionEnabled;
    const threads = yield* Thread;
    const harness = yield* PiHarnessPort;

    return Effect.fn("ScheduleIdleCompaction.handle")(function* ({
      source,
      event,
    }) {
      if (!enabled || event.outcome !== "completed" || !endsTurn(event)) {
        return;
      }

      const thread = yield* threads.get(source).pipe(Effect.orDie);

      if (
        thread._tag !== "Thread" ||
        thread.archived ||
        !isBridgeModel(thread.model)
      ) {
        return;
      }

      const due = yield* harness.idleCompactionAt(source.id);

      if (Option.isNone(due)) {
        return;
      }

      const now = yield* DateTime.now;

      yield* threads.schedule(
        new CompactWhenIdle({ threadId: source.id, afterRunId: event.runId }),
        {
          at: DateTime.max(due.value, now),
          commandId: idleCompactionCommandId(source.id),
        }
      );
    });
  }),
  { retry: policyRetry }
);

export const RunIdleCompactionLive = RunIdleCompaction.toLayer(
  Effect.gen(function* () {
    const harness = yield* PiHarnessPort;

    return Effect.fn("RunIdleCompaction.handle")(function* ({ source }) {
      yield* harness.compactIdle(source.id).pipe(
        Effect.catchTag("HarnessFailed", (failure) =>
          Effect.logWarning("idle compaction failed").pipe(
            Effect.annotateLogs({
              threadId: source.id,
              failureClass: failure.failureClass,
            })
          )
        )
      );
    });
  })
);
