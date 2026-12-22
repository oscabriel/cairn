import { BrainId, ThreadId } from "@cairn/domain/Ids";
import { NonNegativeInt } from "@cairn/domain/Types";
import {
  BackgroundCommandLine,
  EMPTY_QUEUE,
  LiveToolSlot,
  QueueState,
  TranscriptItem,
} from "@cairn/domain/wire/Transcript";
import type {
  LiveDelta,
  TranscriptEvent,
  TranscriptWindow,
} from "@cairn/domain/wire/Transcript";
import { Match, Option, Schema } from "effect";

export const TranscriptKey = Schema.Struct({
  brainId: BrainId,
  threadId: ThreadId,
});

export type TranscriptKey = typeof TranscriptKey.Type;

export const LiveRetry = Schema.Struct({
  attempt: Schema.Int,
  maxAttempts: Schema.Int,
  delayMs: Schema.Int,
});

export type LiveRetry = typeof LiveRetry.Type;

export const LiveText = Schema.Struct({
  text: Schema.String,
  thinking: Schema.String,
  toolOutput: Schema.Record(Schema.String, Schema.String),
  tools: Schema.Array(LiveToolSlot),
  compacting: Schema.Boolean,
  retry: Schema.Option(LiveRetry),
});

export type LiveText = typeof LiveText.Type;

export const ContextUsage = Schema.Struct({
  usedTokens: Schema.Int,
  windowTokens: Schema.Option(Schema.Int),
  compactAt: Schema.Option(Schema.Int),
});

export type ContextUsage = typeof ContextUsage.Type;

export const DepartedRequest = Schema.Struct({
  requestId: Schema.String,
  afterEntryId: Schema.Finite,
});

export type DepartedRequest = typeof DepartedRequest.Type;

export const TranscriptState = Schema.Struct({
  brainId: BrainId,
  threadId: ThreadId,
  entriesOffset: NonNegativeInt,
  activeEntries: NonNegativeInt,
  items: Schema.Array(TranscriptItem),
  live: LiveText,
  context: Schema.Option(ContextUsage),
  queue: QueueState,
  departed: Schema.Array(DepartedRequest),
  background: Schema.Array(BackgroundCommandLine),
});

export type TranscriptState = typeof TranscriptState.Type;

export const NO_LIVE_TEXT: LiveText = {
  text: "",
  thinking: "",
  toolOutput: {},
  tools: [],
  compacting: false,
  retry: Option.none(),
};

export const hasLiveContent = (live: LiveText): boolean =>
  live.text !== "" ||
  live.thinking !== "" ||
  Object.keys(live.toolOutput).length > 0 ||
  live.tools.some((tool) => tool.status !== "done") ||
  live.compacting ||
  Option.isSome(live.retry);

export const emptyTranscript = (key: TranscriptKey): TranscriptState => ({
  brainId: key.brainId,
  threadId: key.threadId,
  entriesOffset: 0,
  activeEntries: 0,
  items: [],
  live: NO_LIVE_TEXT,
  context: Option.none(),
  queue: EMPTY_QUEUE,
  departed: [],
  background: [],
});

export const transcriptKeyOf = (key: TranscriptKey): string =>
  JSON.stringify([key.brainId, key.threadId]);

export const hasEarlier = (state: TranscriptState): boolean =>
  state.entriesOffset > 0;

export const mergeItems = (
  held: ReadonlyArray<TranscriptItem>,
  incoming: ReadonlyArray<TranscriptItem>
): ReadonlyArray<TranscriptItem> => {
  if (incoming.length === 0) {
    return held;
  }

  const byOffset = new Map(held.map((item) => [item.offset, item]));

  for (const item of incoming) {
    byOffset.set(item.offset, item);
  }

  return [...byOffset.values()].toSorted(
    (left, right) => left.offset - right.offset
  );
};

const sameLineage = (
  held: ReadonlyArray<TranscriptItem>,
  window: TranscriptWindow
): boolean => {
  const entryIds = new Map(held.map((item) => [item.offset, item.entryId]));

  return window.items.every((item) => {
    const known = entryIds.get(item.offset);

    return known === undefined || known === item.entryId;
  });
};

const reachesWindow = (
  held: ReadonlyArray<TranscriptItem>,
  window: TranscriptWindow
): boolean => {
  const shown = new Map(
    window.items.map((item) => [item.offset, item.entryId])
  );

  return held.some((item) => shown.get(item.offset) === item.entryId);
};

const DEPARTED_KEPT = 32;

const queuedRequestIds = (queue: QueueState): ReadonlyArray<string> =>
  queue.items.flatMap((row) => Option.toArray(row.requestId));

const departedAfter = (
  state: TranscriptState,
  next: QueueState,
  items: ReadonlyArray<TranscriptItem>
): ReadonlyArray<DepartedRequest> => {
  const listed = new Set(queuedRequestIds(next));
  const afterEntryId = items.at(-1)?.entryId ?? -1;
  const left = queuedRequestIds(state.queue).filter(
    (requestId) => !listed.has(requestId)
  );

  return [
    ...state.departed.filter(
      (departed) =>
        !listed.has(departed.requestId) && !left.includes(departed.requestId)
    ),
    ...left.map((requestId) => ({ requestId, afterEntryId })),
  ].slice(-DEPARTED_KEPT);
};

export const applySnapshot = (
  state: TranscriptState,
  window: TranscriptWindow
): TranscriptState => {
  const keepsEarlier =
    state.items.length > 0 &&
    state.entriesOffset < window.entriesOffset &&
    reachesWindow(state.items, window) &&
    sameLineage(state.items, window);
  const earlier = keepsEarlier
    ? state.items.filter((item) => item.offset < window.entriesOffset)
    : [];

  const items = mergeItems(earlier, window.items);

  return {
    ...state,
    entriesOffset: keepsEarlier ? state.entriesOffset : window.entriesOffset,
    activeEntries: window.activeEntries,
    items,
    live: NO_LIVE_TEXT,
    context: Option.none(),
    queue: EMPTY_QUEUE,
    departed: departedAfter(state, EMPTY_QUEUE, items),
  };
};

export const applyBatch = (
  state: TranscriptState,
  activeEntries: number,
  missed: ReadonlyArray<TranscriptItem>
): TranscriptState => {
  const items = mergeItems(state.items, missed);

  return {
    ...state,
    activeEntries,
    items,
    live: NO_LIVE_TEXT,
    context: Option.none(),
    queue: EMPTY_QUEUE,
    departed: departedAfter(state, EMPTY_QUEUE, items),
  };
};

export interface ResumePoint {
  readonly afterEntryId: number;
  readonly afterOffset: number;
}

export const resumePointOf = (
  state: TranscriptState
): Option.Option<ResumePoint> =>
  Option.map(Option.fromUndefinedOr(state.items.at(-1)), (item) => ({
    afterEntryId: item.entryId,
    afterOffset: item.offset,
  }));

const ToolResultCall = Schema.Array(
  Schema.Struct({ toolCallId: Schema.String })
);

const decodeToolResultCall = Schema.decodeUnknownOption(ToolResultCall);

const toolCallIdOf = (item: TranscriptItem): string =>
  Option.match(decodeToolResultCall(item.content), {
    onNone: () => "",
    onSome: (messages) => messages[0]?.toolCallId ?? "",
  });

const liveAfter = (live: LiveText, item: TranscriptItem): LiveText => {
  if (item.role === "assistant") {
    return { ...live, text: "", thinking: "" };
  }

  if (item.role === "tool_result") {
    const callId = toolCallIdOf(item);

    return {
      ...live,
      toolOutput:
        callId === ""
          ? {}
          : Object.fromEntries(
              Object.entries(live.toolOutput).filter(
                ([held]) => held !== callId
              )
            ),
      tools: live.tools.filter((tool) => tool.callId !== callId),
    };
  }

  return item.role === "compaction" ? { ...live, compacting: false } : live;
};

export const applyAppended = (
  state: TranscriptState,
  item: TranscriptItem
): TranscriptState => ({
  ...state,
  entriesOffset: Math.min(state.entriesOffset, item.offset),
  activeEntries: Math.max(state.activeEntries, item.offset + 1),
  items: mergeItems(state.items, [item]),
  live: liveAfter(state.live, item),
});

export const applyLive = (
  state: TranscriptState,
  delta: LiveDelta
): TranscriptState =>
  Match.valueTags(delta, {
    TextDelta: ({ text }) => ({
      ...state,
      live: { ...state.live, text: state.live.text + text },
    }),
    ThinkingDelta: ({ text }) => ({
      ...state,
      live: { ...state.live, thinking: state.live.thinking + text },
    }),
    ToolOutput: ({ callId, chunk }) => ({
      ...state,
      live: {
        ...state.live,
        toolOutput: {
          ...state.live.toolOutput,
          [callId]: (state.live.toolOutput[callId] ?? "") + chunk,
        },
      },
    }),
    ToolSlots: ({ tools }) => ({
      ...state,
      live: { ...state.live, tools },
    }),
    Compaction: ({ active }) => ({
      ...state,
      live: { ...state.live, compacting: active },
    }),
    Retry: ({ attempt, maxAttempts, delayMs }) => ({
      ...state,
      live: {
        ...state.live,
        retry: Option.some({ attempt, maxAttempts, delayMs }),
      },
    }),
    RetryEnded: () => ({
      ...state,
      live: { ...state.live, retry: Option.none() },
    }),
    Context: ({ usedTokens, windowTokens, compactAt }) => ({
      ...state,
      context: Option.some({
        usedTokens,
        windowTokens: Option.fromNullOr(windowTokens),
        compactAt: Option.fromNullOr(compactAt),
      }),
    }),
    Background: ({ commands }) => ({ ...state, background: commands }),
  });

export const applyEvent = (
  state: TranscriptState,
  event: TranscriptEvent
): TranscriptState =>
  Match.valueTags(event, {
    Snapshot: ({ window }) => applySnapshot(state, window),
    Batch: ({ activeEntries, items }) =>
      applyBatch(state, activeEntries, items),
    Appended: ({ item }) => applyAppended(state, item),
    Live: ({ delta }) => applyLive(state, delta),
    Queue: ({ held, items }) => ({
      ...state,
      queue: { items, held },
      departed: departedAfter(state, { items, held }, state.items),
    }),
  });

export const applyEarlier = (
  state: TranscriptState,
  window: TranscriptWindow
): TranscriptState => ({
  ...state,
  entriesOffset: Math.min(state.entriesOffset, window.entriesOffset),
  activeEntries: Math.max(state.activeEntries, window.activeEntries),
  items: mergeItems(state.items, window.items),
});
