import { PROVIDER_ID as BRIDGE_PROVIDER } from "@cairn/bridge/ClaudeModels";
import type { AssistantMessage, Usage } from "@earendil-works/pi-ai";
import { defineDoc, InboxDoc, LiveDoc } from "@earendil-works/pi-durable";
import type {
  CompactionResult,
  Conversation,
  EntryRecord,
  Harness,
  JsonObject,
  TaskId,
} from "@earendil-works/pi-durable";
import { DateTime, Duration, Effect, Option } from "effect";

import { BackgroundDoc } from "../tools/BackgroundCommands.ts";
import { NOTICE_ENTRY_KIND } from "../transcript/TranscriptProjection.ts";
import { responseTokensOf } from "./ContextUsage.ts";
import { durable } from "./Durable.ts";
import type { PiDurableError } from "./Durable.ts";

export const IDLE_COMPACTION_MIN_TOKENS = 200_000;

export const IDLE_COMPACTION_LEAD = Duration.minutes(2);

export const LONG_PROMPT_CACHE = Duration.hours(1);

export const SHORT_PROMPT_CACHE = Duration.minutes(5);

export const IDLE_COMPACTION_NOTICE =
  "The brain compacted this idle thread before its prompt cache expired, so the next message reads a short summary instead of the whole conversation uncached.";

export interface IdleCompactionWindow {
  readonly usedTokens: number;
  readonly startsAt: DateTime.Utc;
  readonly endsAt: DateTime.Utc;
}

export type IdleCompactionOutcome =
  | {
      readonly _tag: "Started";
      readonly window: IdleCompactionWindow;
      readonly taskId: TaskId<CompactionResult>;
    }
  | {
      readonly _tag: "Skipped";
      readonly reason: "no_window" | "expired" | "busy";
    };

export const promptCacheLifetimeOf = (
  usage: Usage
): Option.Option<Duration.Duration> => {
  if ((usage.cacheWrite1h ?? 0) > 0) {
    return Option.some(LONG_PROMPT_CACHE);
  }

  return usage.cacheWrite > 0 ? Option.some(SHORT_PROMPT_CACHE) : Option.none();
};

const assistantOf = (entry: EntryRecord): Option.Option<AssistantMessage> =>
  Option.fromUndefinedOr(
    (entry.model ?? []).find(
      (message): message is AssistantMessage => message.role === "assistant"
    )
  );

const latestMeasured = (
  entries: ReadonlyArray<EntryRecord>
): Option.Option<EntryRecord> => {
  const marker = entries.findLast((entry) => entry.head !== undefined);
  const since =
    marker === undefined
      ? entries
      : entries.filter((entry) => entry.id > marker.id);

  return Option.fromUndefinedOr(
    since.findLast((entry) => Option.isSome(responseTokensOf(entry)))
  );
};

export const idleCompactionWindowOf = (
  entries: ReadonlyArray<EntryRecord>,
  minTokens: number
): Option.Option<IdleCompactionWindow> =>
  Option.flatMap(latestMeasured(entries), (entry) =>
    Option.flatMap(
      Option.all({
        usedTokens: Option.filter(
          responseTokensOf(entry),
          (tokens) => tokens >= minTokens
        ),
        message: Option.filter(
          assistantOf(entry),
          (message) => message.provider === BRIDGE_PROVIDER
        ),
      }),
      ({ usedTokens, message }) =>
        Option.map(promptCacheLifetimeOf(message.usage), (lifetime) => {
          const endsAt = DateTime.addDuration(
            DateTime.makeUnsafe(message.timestamp),
            lifetime
          );

          return {
            usedTokens,
            startsAt: DateTime.subtractDuration(endsAt, IDLE_COMPACTION_LEAD),
            endsAt,
          };
        })
    )
  );

const busyOf = (harness: Harness, conversation: Conversation) =>
  durable("idle-compaction-busy", async (context) => {
    const live = await harness.snapshot(LiveDoc, conversation.id, context);
    const inbox = await harness.snapshot(InboxDoc, conversation.id, context);
    const background = await harness.snapshot(
      BackgroundDoc,
      conversation.id,
      context
    );

    return (
      live?.run !== undefined ||
      (live?.compactions?.length ?? 0) > 0 ||
      (inbox?.items.length ?? 0) > 0 ||
      Object.values(background?.commands ?? {}).some(
        (command) => command.status === "running"
      )
    );
  });

export const COMPACTION_REQUESTS_DOC_KIND = "cairn.compaction-requests";

const KEPT_COMPACTION_REQUESTS = 32;

type CompactionRequestsState = JsonObject & { requestIds: Array<string> };

export const CompactionRequestsDoc = defineDoc<CompactionRequestsState>({
  kind: COMPACTION_REQUESTS_DOC_KIND,
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  initial: () => ({ requestIds: [] }),
  checkpointWhen: (_value, _ops, { deltasSinceBase }) => deltasSinceBase >= 32,
});

export const startCompaction = (
  conversation: Conversation,
  instructions: Option.Option<string>
): Effect.Effect<TaskId<CompactionResult>, PiDurableError> =>
  durable(
    "compact",
    async (context) =>
      await conversation.compact(Option.getOrUndefined(instructions), context)
  );

export const compactOncePerRequest = Effect.fnUntraced(function* (
  harness: Harness,
  conversation: Conversation,
  requestId: string,
  instructions: Option.Option<string>
): Effect.fn.Return<Option.Option<TaskId<CompactionResult>>, PiDurableError> {
  const admitted = yield* durable(
    "compaction-request-admitted",
    async (context) => {
      const requests = await harness.snapshot(
        CompactionRequestsDoc,
        conversation.id,
        context
      );

      return requests?.requestIds.includes(requestId) ?? false;
    }
  );

  if (admitted) {
    return Option.none();
  }

  const taskId = yield* startCompaction(conversation, instructions);
  yield* durable("compaction-request-record", async (context) => {
    await conversation.commit(async (tx) => {
      const requests = await tx.doc(CompactionRequestsDoc, conversation.id);

      requests.requestIds.push(requestId);
      requests.requestIds.splice(
        0,
        Math.max(0, requests.requestIds.length - KEPT_COMPACTION_REQUESTS)
      );
    }, context);
  });

  return Option.some(taskId);
});

export const compactIdleConversation = Effect.fnUntraced(function* (
  harness: Harness,
  conversation: Conversation,
  entries: ReadonlyArray<EntryRecord>,
  minTokens: number
): Effect.fn.Return<IdleCompactionOutcome, PiDurableError> {
  const window = idleCompactionWindowOf(entries, minTokens);

  if (Option.isNone(window)) {
    return { _tag: "Skipped", reason: "no_window" };
  }

  const now = yield* DateTime.now;

  if (DateTime.isGreaterThanOrEqualTo(now, window.value.endsAt)) {
    return { _tag: "Skipped", reason: "expired" };
  }

  if (yield* busyOf(harness, conversation)) {
    return { _tag: "Skipped", reason: "busy" };
  }

  const taskId = yield* startCompaction(conversation, Option.none());

  return { _tag: "Started", window: window.value, taskId };
});

export const noteIdleCompaction = (
  harness: Harness,
  conversation: Conversation,
  taskId: TaskId<CompactionResult>
): Effect.Effect<boolean, PiDurableError> =>
  durable("idle-compaction-notice", async (context) => {
    const settled = await harness.waitForTask(taskId, context);
    const { outcome } = settled.state;

    if (
      outcome.status !== "completed" ||
      (outcome.result.entryId === undefined &&
        outcome.result.submissionId === undefined)
    ) {
      return false;
    }

    await conversation.commit(async (tx) => {
      await tx.appendEntry(conversation.id, {
        kind: NOTICE_ENTRY_KIND,
        data: { reason: "idle_compaction", text: IDLE_COMPACTION_NOTICE },
      });
    }, context);

    return true;
  });
