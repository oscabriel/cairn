import type { ThreadViewState } from "@cairn/client-logic/ThreadView";
import type {
  Timeline,
  TimelineMessage,
} from "@cairn/client-logic/TimelineEntries";
import { entriesFromPi } from "@cairn/client-logic/TimelineEntries";
import type {
  StableTimelineRows,
  TimelineRow,
  TurnRowsCache,
} from "@cairn/client-logic/TimelineRows";
import {
  computeStableTimelineRows,
  deriveTimelineRowsCached,
  EMPTY_STABLE_ROWS,
  EMPTY_TURN_ROWS,
} from "@cairn/client-logic/TimelineRows";
import { Option } from "effect";

import type { QueuedSend, ThreadUi } from "./Model.ts";
import { SAVED_THREAD_LIMIT } from "./Model.ts";
import type { ParentLinkItem, SubagentsItem } from "./Subagents.ts";

export interface HistoryItem {
  readonly kind: "history";
  readonly id: "history-control";
}

export type ChangedFilesRow = Extract<
  TimelineRow,
  { readonly kind: "changed-files" }
>;

export type MessageItem = Extract<TimelineRow, { readonly kind: "message" }> & {
  readonly changedFiles: Option.Option<ChangedFilesRow>;
};

export interface PendingItem {
  readonly kind: "pending";
  readonly id: string;
  readonly sent: boolean;
  readonly message: TimelineMessage;
}

export type ListItem =
  | Exclude<TimelineRow, { readonly kind: "message" }>
  | MessageItem
  | HistoryItem
  | PendingItem
  | SubagentsItem
  | ParentLinkItem;

export interface Transcript {
  readonly items: ReadonlyArray<ListItem>;
  readonly timeline: Timeline;
  readonly prompts: ReadonlyMap<string, TimelineMessage>;
}

const HISTORY_ITEM: HistoryItem = { kind: "history", id: "history-control" };

const EMPTY_TIMELINE: Timeline = {
  entries: [],
  turns: [],
  isWorking: false,
  activeTurnId: Option.none(),
  activeTurnStartedAt: Option.none(),
};

const EMPTY: Transcript = {
  items: [],
  timeline: EMPTY_TIMELINE,
  prompts: new Map(),
};

interface Memo {
  readonly threadId: string;
  readonly view: ThreadViewState["view"];
  readonly older: ThreadViewState["older"];
  readonly hasMoreHistory: boolean;
  readonly ui: ThreadUi;
  readonly workspaceRoot: Option.Option<string>;
  readonly transcript: Transcript;
}

const mergedRows = new WeakMap<TimelineRow, WeakMap<object, MessageItem>>();

const NO_CARD = {};

const messageItem = (
  row: Extract<TimelineRow, { readonly kind: "message" }>,
  card: Option.Option<ChangedFilesRow>
): MessageItem => {
  const byCard = mergedRows.get(row) ?? new WeakMap<object, MessageItem>();

  mergedRows.set(row, byCard);

  const key: object = Option.getOrElse(card, () => NO_CARD);
  const known = byCard.get(key);

  if (known !== undefined) {
    return known;
  }

  const item: MessageItem = { ...row, changedFiles: card };

  byCard.set(key, item);

  return item;
};

const answerIndexOf = (
  rows: ReadonlyArray<TimelineRow>,
  cardIndex: number
): Option.Option<number> => {
  for (let index = cardIndex - 1; index >= 0; index -= 1) {
    const row = rows[index];

    if (row?.kind === "brain-input") {
      return Option.none();
    }

    if (row?.kind === "message") {
      return row.message.role === "assistant"
        ? Option.some(index)
        : Option.none();
    }
  }

  return Option.none();
};

const attachCards = (
  rows: ReadonlyArray<TimelineRow>
): ReadonlyArray<ListItem> => {
  const cardByAnswer = new Map<number, ChangedFilesRow>();

  for (const [index, row] of rows.entries()) {
    if (row.kind === "changed-files") {
      Option.map(answerIndexOf(rows, index), (answer) =>
        cardByAnswer.set(answer, row)
      );
    }
  }

  const attached = new Set(cardByAnswer.values());

  return rows.flatMap((row, index): ReadonlyArray<ListItem> => {
    if (row.kind === "changed-files" && attached.has(row)) {
      return [];
    }

    if (row.kind !== "message") {
      return [row];
    }

    return [messageItem(row, Option.fromUndefinedOr(cardByAnswer.get(index)))];
  });
};

export const setRecent = <V>(
  map: Map<string, V>,
  threadId: string,
  value: V
): V => {
  map.delete(threadId);
  map.set(threadId, value);

  for (const key of map.keys()) {
    if (map.size <= SAVED_THREAD_LIMIT) {
      break;
    }

    map.delete(key);
  }

  return value;
};

const memo = new Map<"last", Memo>();

const stableByThread = new Map<string, StableTimelineRows>();

const turnRowsByThread = new Map<string, TurnRowsCache>();

const rootByThread = new Map<string, Option.Option<string>>();

const toggleSets = new WeakMap<ReadonlyArray<string>, ReadonlySet<string>>();

const toggleSet = (ids: ReadonlyArray<string>): ReadonlySet<string> => {
  const known = toggleSets.get(ids);

  if (known !== undefined) {
    return known;
  }

  const set = new Set(ids);

  toggleSets.set(ids, set);

  return set;
};

const promptsOf = (timeline: Timeline): ReadonlyMap<string, TimelineMessage> =>
  new Map(
    timeline.entries.flatMap((entry) =>
      entry.kind === "message" &&
      entry.message.role === "user" &&
      entry.message.sender === "user"
        ? [[entry.message.turnId, entry.message] as const]
        : []
    )
  );

const sameInputs = (
  previous: Memo,
  threadId: string,
  state: ThreadViewState,
  ui: ThreadUi,
  workspaceRoot: Option.Option<string>
): boolean =>
  previous.threadId === threadId &&
  previous.view === state.view &&
  previous.older === state.older &&
  previous.hasMoreHistory === state.hasMoreHistory &&
  previous.ui.expandedTurnIds === ui.expandedTurnIds &&
  previous.ui.expandedWorkGroupIds === ui.expandedWorkGroupIds &&
  Option.getOrUndefined(previous.workspaceRoot) ===
    Option.getOrUndefined(workspaceRoot);

export const transcriptOf = (
  threadId: string,
  state: Option.Option<ThreadViewState>,
  ui: ThreadUi,
  workspaceRoot: Option.Option<string>
): Transcript => {
  if (Option.isNone(state)) {
    return EMPTY;
  }

  const last = memo.get("last");

  if (
    last !== undefined &&
    sameInputs(last, threadId, state.value, ui, workspaceRoot)
  ) {
    return last.transcript;
  }

  const timeline = entriesFromPi(state.value.view, state.value.older);

  const derived = deriveTimelineRowsCached(
    {
      timeline,
      expandedTurnIds: toggleSet(ui.expandedTurnIds),
      expandedWorkGroupIds: toggleSet(ui.expandedWorkGroupIds),
      workspaceRoot,
    },
    turnRowsByThread.get(threadId) ?? EMPTY_TURN_ROWS
  );

  setRecent(turnRowsByThread, threadId, derived.cache);
  setRecent(rootByThread, threadId, workspaceRoot);

  const { rows } = derived;

  const stable = computeStableTimelineRows(
    rows,
    stableByThread.get(threadId) ?? EMPTY_STABLE_ROWS
  );

  setRecent(stableByThread, threadId, stable);

  const transcript: Transcript = {
    items: state.value.hasMoreHistory
      ? [HISTORY_ITEM, ...attachCards(stable.result)]
      : attachCards(stable.result),
    timeline,
    prompts: promptsOf(timeline),
  };

  memo.set("last", {
    threadId,
    view: state.value.view,
    older: state.value.older,
    hasMoreHistory: state.value.hasMoreHistory,
    ui,
    workspaceRoot,
    transcript,
  });

  return transcript;
};

const pendingItems = new Map<string, PendingItem>();

const pendingItemOf = (send: QueuedSend): PendingItem => {
  const known = pendingItems.get(send.requestId);

  if (known !== undefined && known.sent === send.sent) {
    return known;
  }

  const id = `pending:${send.requestId}`;

  const item: PendingItem = {
    kind: "pending",
    id,
    sent: send.sent,
    message: {
      id,
      role: "user",
      sender: "user",
      text: send.text,
      turnId: id,
      entryId: Option.none(),
      createdAt: 0,
      updatedAt: 0,
      streaming: false,
      attachments: [],
      attachmentNames: send.attachmentNames,
      images: [],
      skills: send.skillRefs,
    },
  };

  pendingItems.set(send.requestId, item);

  return item;
};

const withPending = new WeakMap<
  Transcript,
  {
    readonly sends: ReadonlyArray<QueuedSend>;
    readonly transcript: Transcript;
  }
>();

export const withPendingSends = (
  transcript: Transcript,
  sends: ReadonlyArray<QueuedSend>
): Transcript => {
  if (sends.length === 0) {
    return transcript;
  }

  const known = withPending.get(transcript);

  if (known?.sends === sends) {
    return known.transcript;
  }

  for (const requestId of pendingItems.keys()) {
    if (!sends.some((send) => send.requestId === requestId)) {
      pendingItems.delete(requestId);
    }
  }

  const pending: Transcript = {
    ...transcript,
    items: [...transcript.items, ...sends.map(pendingItemOf)],
  };

  withPending.set(transcript, { sends, transcript: pending });

  return pending;
};

export const itemKeys = (transcript: Transcript): ReadonlyArray<string> =>
  transcript.items.map((item) => item.id);

export const transcriptForKeys = (
  threadId: string,
  state: Option.Option<ThreadViewState>,
  ui: ThreadUi
): Transcript =>
  transcriptOf(
    threadId,
    state,
    ui,
    rootByThread.get(threadId) ?? Option.none()
  );

const LINE_PX = 22;

const CHARS_PER_LINE = 90;

const bucketLines = (lines: number): number =>
  2 ** Math.ceil(Math.log2(Math.max(1, lines)));

const lineCounts = new WeakMap<TimelineMessage, number>();

const textLines = (message: TimelineMessage): number => {
  const known = lineCounts.get(message);

  if (known !== undefined) {
    return known;
  }

  const lines = message.text
    .split("\n")
    .reduce(
      (total, line) =>
        total + Math.max(1, Math.ceil(line.length / CHARS_PER_LINE)),
      0
    );

  lineCounts.set(message, lines);

  return lines;
};

const cardHeight = (card: ChangedFilesRow, expanded: boolean): number =>
  expanded ? 56 + 28 * Math.min(card.files.length, 12) : 44;

const messageHeight = (message: TimelineMessage, expanded: boolean): number => {
  const lines = bucketLines(textLines(message));

  if (message.role === "user") {
    return 64 + LINE_PX * (expanded ? lines : Math.min(lines, 8));
  }

  return 24 + LINE_PX * lines;
};

const SUBAGENT_ROW_PX = 48;

const FIXED_HEIGHTS: Readonly<
  Record<
    Exclude<
      ListItem["kind"],
      "message" | "brain-input" | "pending" | "changed-files" | "subagents"
    >,
    number
  >
> = {
  history: 44,
  working: 32,
  thinking: 32,
  "work-live": 32,
  "work-toggle": 32,
  "turn-fold": 40,
  "context-compaction": 40,
  error: 72,
  "assistant-meta": 28,
  work: 32,
  "parent-link": 44,
};

export const estimatedHeightOf = (
  item: ListItem,
  expandedRows: ReadonlySet<string>
): number => {
  const expanded = expandedRows.has(item.id);

  if (item.kind === "message") {
    return (
      messageHeight(item.message, expanded) +
      Option.match(item.changedFiles, {
        onNone: () => 0,
        onSome: (card) => 16 + cardHeight(card, expanded),
      })
    );
  }

  if (item.kind === "changed-files") {
    return cardHeight(item, expanded);
  }

  if (item.kind === "pending") {
    return messageHeight(item.message, true);
  }

  if (item.kind === "brain-input") {
    const lines = bucketLines(textLines(item.message));

    return 8 + LINE_PX * (expanded ? lines : Math.min(lines, 6));
  }

  if (item.kind === "subagents") {
    const rows =
      item.links.length === 1 ? 1 : 1 + (item.expanded ? item.links.length : 0);

    return 8 + SUBAGENT_ROW_PX * rows;
  }

  if (item.kind === "work" && item.isExpandedToolGroup) {
    return 12 + 28 * item.groupedEntries.length;
  }

  return FIXED_HEIGHTS[item.kind];
};
