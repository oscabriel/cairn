import { Equal, Option } from "effect";

import type { TurnDiffFile } from "./DiffTree.ts";
import type { FoldTallyPart } from "./FoldTally.ts";
import type { FoldTraceSegment } from "./FoldTrace.ts";
import type {
  Timeline,
  TimelineEntry,
  TimelineMessage,
  TimelineTurn,
  WorkEntry,
} from "./TimelineEntries.ts";
import {
  computeMessageDurationStart,
  deriveTurnFolds,
  terminalAssistantMessageIds,
} from "./TimelineFolds.ts";
import type { TurnFold } from "./TimelineFolds.ts";
import type { ToolGroupSummaryKind } from "./ToolSummary.ts";
import {
  singleToolCallLabel,
  summarizeToolGroup,
  toolGroupSummaryKind,
  workEntryIndicatesToolFailure,
  workEntryIndicatesToolSuccess,
  workEntryIsToolLike,
  workEntryIsVisibleInGroup,
} from "./ToolSummary.ts";

export const LIVE_ACTIVITY_ROW_ID = "live-activity-row";

export const WORKING_ROW_ID = "working-indicator-row";

type RowContent =
  | {
      readonly kind: "work";
      readonly id: string;
      readonly createdAt: number;
      readonly groupedEntries: ReadonlyArray<WorkEntry>;
      readonly isExpandedToolGroup: boolean;
      readonly displayLabel: Option.Option<string>;
    }
  | {
      readonly kind: "work-live";
      readonly id: string;
      readonly createdAt: number;
      readonly entry: WorkEntry;
      readonly groupedEntries: ReadonlyArray<WorkEntry>;
      readonly groupId: string;
      readonly expanded: boolean;
      readonly active: boolean;
      readonly thought: Option.Option<WorkEntry>;
    }
  | {
      readonly kind: "working";
      readonly id: string;
      readonly createdAt: Option.Option<number>;
    }
  | {
      readonly kind: "thinking";
      readonly id: string;
      readonly createdAt: Option.Option<number>;
      readonly groupId: Option.Option<string>;
      readonly expanded: boolean;
    }
  | {
      readonly kind: "work-toggle";
      readonly id: string;
      readonly createdAt: number;
      readonly turnId: string;
      readonly groupId: string;
      readonly hiddenCount: number;
      readonly expanded: boolean;
      readonly summary: string;
      readonly summaryKind: ToolGroupSummaryKind;
      readonly hasFailure: boolean;
    }
  | {
      readonly kind: "turn-fold";
      readonly id: string;
      readonly createdAt: number;
      readonly turnId: string;
      readonly label: string;
      readonly tally: ReadonlyArray<FoldTallyPart>;
      readonly trace: ReadonlyArray<FoldTraceSegment>;
      readonly expanded: boolean;
    }
  | {
      readonly kind: "context-compaction";
      readonly id: string;
      readonly createdAt: number;
      readonly label: string;
    }
  | {
      readonly kind: "error";
      readonly id: string;
      readonly createdAt: number;
      readonly entry: WorkEntry;
      readonly retryable: boolean;
    }
  | {
      readonly kind: "brain-input";
      readonly id: string;
      readonly createdAt: number;
      readonly message: TimelineMessage;
    }
  | {
      readonly kind: "message";
      readonly id: string;
      readonly createdAt: number;
      readonly message: TimelineMessage;
      readonly durationStart: number;
      readonly showAssistantMeta: boolean;
      readonly showAssistantCopyButton: boolean;
      readonly assistantCopyStreaming: boolean;
    }
  | {
      readonly kind: "changed-files";
      readonly id: string;
      readonly createdAt: number;
      readonly turn: number;
      readonly files: ReadonlyArray<TurnDiffFile>;
      readonly moreFiles: number;
    }
  | {
      readonly kind: "assistant-meta";
      readonly id: string;
      readonly createdAt: number;
      readonly message: TimelineMessage;
      readonly showAssistantCopyButton: boolean;
      readonly assistantCopyStreaming: boolean;
    };

export type TimelineRow = RowContent & {
  readonly continuesWorkLog: boolean;
};

type Row = RowContent;

export interface TimelineRowsInput {
  readonly timeline: Timeline;
  readonly expandedTurnIds: ReadonlySet<string>;
  readonly expandedWorkGroupIds: ReadonlySet<string>;
  readonly workspaceRoot: Option.Option<string>;
}

export const workGroupId = (entryId: string): string => `work-group:${entryId}`;

const expandedWorkGroupRow = (
  groupId: string,
  createdAt: number,
  groupedEntries: ReadonlyArray<WorkEntry>
): Row => ({
  kind: "work",
  id: `${groupId}:details`,
  createdAt,
  groupedEntries,
  isExpandedToolGroup: true,
  displayLabel: Option.none(),
});

export interface AssistantCopyState {
  readonly text: Option.Option<string>;
  readonly visible: boolean;
}

export const resolveAssistantMessageCopyState = (input: {
  readonly text: string;
  readonly showCopyButton: boolean;
  readonly streaming: boolean;
}): AssistantCopyState => {
  const hasText = input.text.trim().length > 0;

  return {
    text: hasText ? Option.some(input.text) : Option.none(),
    visible: input.showCopyButton && hasText && !input.streaming,
  };
};

const isUserMessage = (entry: TimelineEntry | undefined): boolean =>
  entry?.kind === "message" && entry.message.role === "user";

const isGroupableWork = (
  entry: TimelineEntry | undefined
): entry is Extract<TimelineEntry, { readonly kind: "work" }> =>
  entry?.kind === "work" &&
  entry.entry.kind !== "error" &&
  entry.entry.kind !== "compaction";

const rowTime = (row: Row): Option.Option<number> =>
  row.kind === "working" || row.kind === "thinking"
    ? row.createdAt
    : Option.some(row.createdAt);

const startsMessage = (row: Row): boolean =>
  row.kind === "message" || row.kind === "brain-input";

const moveMetaBelowTrailingWork = (
  rows: ReadonlyArray<Row>
): ReadonlyArray<Row> => {
  const withoutMeta = new Set<string>();
  const metaAfterIndex = new Map<number, Row>();

  for (const [messageIndex, row] of rows.entries()) {
    if (
      row.kind !== "message" ||
      row.message.role !== "assistant" ||
      !row.showAssistantMeta
    ) {
      continue;
    }

    let lastTrailingWorkIndex = -1;
    let hasTrailingToolGroup = false;

    for (let index = messageIndex + 1; index < rows.length; index += 1) {
      const candidate = rows[index];

      if (candidate === undefined || startsMessage(candidate)) {
        break;
      }

      if (
        candidate.kind === "work-toggle" &&
        candidate.turnId === row.message.turnId
      ) {
        hasTrailingToolGroup = true;
        lastTrailingWorkIndex = index;
        continue;
      }

      if (
        candidate.kind === "work" &&
        candidate.groupedEntries.some(
          (entry) => entry.turnId === row.message.turnId
        )
      ) {
        if (
          !candidate.isExpandedToolGroup &&
          candidate.groupedEntries.some(workEntryIsToolLike)
        ) {
          hasTrailingToolGroup = true;
        }

        if (hasTrailingToolGroup) {
          lastTrailingWorkIndex = index;
        }
      }
    }

    if (lastTrailingWorkIndex < 0) {
      continue;
    }

    withoutMeta.add(row.id);
    metaAfterIndex.set(lastTrailingWorkIndex, {
      kind: "assistant-meta",
      id: `assistant-meta:${row.message.id}`,
      createdAt: Option.getOrElse(
        Option.flatMap(
          Option.fromUndefinedOr(rows[lastTrailingWorkIndex]),
          rowTime
        ),
        () => row.message.updatedAt
      ),
      message: row.message,
      showAssistantCopyButton: row.showAssistantCopyButton,
      assistantCopyStreaming: row.assistantCopyStreaming,
    });
  }

  const result: Array<Row> = [];

  for (const [index, row] of rows.entries()) {
    result.push(
      row.kind === "message" && withoutMeta.has(row.id)
        ? { ...row, showAssistantMeta: false, showAssistantCopyButton: false }
        : row
    );

    const meta = metaAfterIndex.get(index);

    if (meta !== undefined) {
      result.push(meta);
    }
  }

  return result;
};

const isWorkLogRow = (row: Row | undefined): boolean =>
  row !== undefined &&
  (row.kind === "work" ||
    row.kind === "work-toggle" ||
    row.kind === "work-live" ||
    row.kind === "thinking");

interface RowsStep {
  readonly rows: ReadonlyArray<Row>;
  readonly next: number;
}

interface CollectedGroup {
  readonly grouped: ReadonlyArray<WorkEntry>;
  readonly next: number;
}

type WorkTimelineEntry = Extract<TimelineEntry, { readonly kind: "work" }>;

type LiveRow = Extract<Row, { readonly kind: "work-live" }>;

interface ActiveTail {
  readonly entries: ReadonlyArray<WorkTimelineEntry>;
  readonly visible: ReadonlyArray<WorkTimelineEntry>;
  readonly anchor: Option.Option<WorkTimelineEntry>;
  readonly row: Option.Option<LiveRow>;
  readonly latestFailed: boolean;
  readonly placementId: Option.Option<string>;
}

interface RowContext {
  readonly input: TimelineRowsInput;
  readonly entries: ReadonlyArray<TimelineEntry>;
  readonly isWorking: boolean;
  readonly folds: ReadonlyMap<string, TurnFold>;
  readonly collapsed: ReadonlySet<string>;
  readonly terminalIds: ReadonlySet<string>;
  readonly durationStart: ReadonlyMap<string, number>;
  readonly latestTurn: Option.Option<TimelineTurn>;
  readonly brainTurnIds: ReadonlySet<string>;
  readonly headerIndex: number;
  readonly tail: ActiveTail;
  readonly hiddenByTail: ReadonlySet<string>;
}

const isActiveTurn = (input: TimelineRowsInput, turnId: string): boolean =>
  Option.contains(input.timeline.activeTurnId, turnId);

const isInActiveRun = (input: TimelineRowsInput, entry: WorkEntry): boolean =>
  input.timeline.isWorking &&
  entry.status === "inProgress" &&
  isActiveTurn(input, entry.turnId);

const isThoughtWithText = (entry: WorkTimelineEntry): boolean =>
  entry.entry.kind === "reasoning" &&
  Option.exists(entry.entry.detail, (detail) => detail.trim() !== "");

const trailingActiveWork = (
  input: TimelineRowsInput,
  entries: ReadonlyArray<TimelineEntry>,
  headerIndex: number,
  hidden: (entryId: string) => boolean
): ReadonlyArray<WorkTimelineEntry> => {
  const tail: Array<WorkTimelineEntry> = [];

  if (!input.timeline.isWorking || Option.isNone(input.timeline.activeTurnId)) {
    return tail;
  }

  for (let index = entries.length - 1; index >= headerIndex; index -= 1) {
    const entry = entries[index];

    if (
      !isGroupableWork(entry) ||
      !isActiveTurn(input, entry.entry.turnId) ||
      hidden(entry.id)
    ) {
      break;
    }

    tail.push(entry);
  }

  return tail.toReversed();
};

const deriveActiveTail = (
  input: TimelineRowsInput,
  entries: ReadonlyArray<WorkTimelineEntry>
): ActiveTail => {
  const visible = entries.filter((entry) =>
    workEntryIsVisibleInGroup(entry.entry, true)
  );

  const anchor = Option.fromUndefinedOr(entries[0]);
  const latestVisible = Option.fromUndefinedOr(visible.at(-1));

  const latestRunning = Option.fromUndefinedOr(
    visible.findLast((entry) => entry.entry.status === "inProgress")
  );

  const keepsLive =
    Option.isSome(latestRunning) ||
    Option.exists(latestVisible, (entry) =>
      workEntryIndicatesToolSuccess(entry.entry)
    );

  const latestFailed =
    Option.isNone(latestRunning) &&
    Option.exists(latestVisible, (entry) =>
      workEntryIndicatesToolFailure(entry.entry)
    );

  const row = Option.flatMap(
    Option.all([anchor, latestVisible]),
    ([first, latest]) => {
      if (latestFailed) {
        return Option.none();
      }

      const groupId = workGroupId(first.id);

      return Option.some<LiveRow>({
        kind: "work-live",
        id: keepsLive ? LIVE_ACTIVITY_ROW_ID : `work-live:${first.id}`,
        createdAt: first.createdAt,
        entry: Option.getOrElse(latestRunning, () => latest).entry,
        groupedEntries: visible.map((entry) => entry.entry),
        groupId,
        expanded: input.expandedWorkGroupIds.has(groupId),
        active: keepsLive,
        thought: Option.map(
          Option.fromUndefinedOr(visible.findLast(isThoughtWithText)),
          (entry) => entry.entry
        ),
      });
    }
  );

  return {
    entries,
    visible,
    anchor,
    row,
    latestFailed,
    placementId: Option.map(latestVisible, (entry) => entry.id),
  };
};

const makeRowContext = (input: TimelineRowsInput): RowContext => {
  const { timeline } = input;

  const entries = timeline.entries.filter(
    (entry) => entry.kind !== "checkpoint"
  );

  const failedTurnIds = timeline.turns
    .filter((turn) => turn.status === "failed")
    .map((turn) => turn.id);

  const folds = deriveTurnFolds({
    entries,
    turns: timeline.turns,
    unfoldedTurnIds: new Set([
      ...Option.toArray(timeline.activeTurnId),
      ...failedTurnIds,
    ]),
  });

  const collapsed = new Set(
    [...folds.values()]
      .filter((fold) => !input.expandedTurnIds.has(fold.turnId))
      .flatMap((fold) => [...fold.hiddenEntryIds])
  );

  const headerIndex = timeline.isWorking
    ? entries.findLastIndex(isUserMessage) + 1
    : entries.length;

  const tail = deriveActiveTail(
    input,
    trailingActiveWork(
      input,
      entries,
      headerIndex,
      (id) => collapsed.has(id) || folds.has(id)
    )
  );

  return {
    input,
    entries,
    isWorking: timeline.isWorking,
    folds,
    collapsed,
    terminalIds: terminalAssistantMessageIds(entries),
    durationStart: computeMessageDurationStart(
      entries.flatMap((entry) =>
        entry.kind === "message" ? [entry.message] : []
      )
    ),
    latestTurn: Option.fromUndefinedOr(timeline.turns.at(-1)),
    brainTurnIds: new Set(
      entries.flatMap((entry) =>
        entry.kind === "message" &&
        entry.message.role === "user" &&
        entry.message.sender === "brain"
          ? [entry.message.turnId]
          : []
      )
    ),
    headerIndex,
    tail,
    hiddenByTail: new Set(
      Option.isSome(tail.row) || tail.latestFailed
        ? tail.entries.map((entry) => entry.id)
        : []
    ),
  };
};

const workingRow = (context: RowContext): Row => ({
  kind: "working",
  id: WORKING_ROW_ID,
  createdAt: context.input.timeline.activeTurnStartedAt,
});

const placedLiveRows = (row: LiveRow): ReadonlyArray<Row> =>
  row.expanded
    ? [
        row,
        expandedWorkGroupRow(row.groupId, row.createdAt, row.groupedEntries),
      ]
    : [row];

const foldRow = (context: RowContext, fold: TurnFold): Row => ({
  kind: "turn-fold",
  id: `turn-fold:${fold.turnId}`,
  createdAt: fold.createdAt,
  turnId: fold.turnId,
  label: fold.label,
  tally: fold.tally,
  trace: fold.trace,
  expanded: context.input.expandedTurnIds.has(fold.turnId),
});

const messageRow = (
  context: RowContext,
  entry: Extract<TimelineEntry, { readonly kind: "message" }>
): Row => {
  const { message } = entry;

  if (message.role === "user" && message.sender === "brain") {
    return {
      kind: "brain-input",
      id: entry.id,
      createdAt: entry.createdAt,
      message,
    };
  }

  const stillInProgress =
    message.role === "assistant" && isActiveTurn(context.input, message.turnId);

  const showAssistantMeta =
    message.role === "assistant" &&
    context.terminalIds.has(message.id) &&
    !stillInProgress;

  return {
    kind: "message",
    id: entry.id,
    createdAt: entry.createdAt,
    message,
    durationStart: context.durationStart.get(message.id) ?? message.createdAt,
    showAssistantMeta,
    showAssistantCopyButton: showAssistantMeta,
    assistantCopyStreaming: message.streaming || stillInProgress,
  };
};

const errorRow = (context: RowContext, entry: WorkTimelineEntry): Row => ({
  kind: "error",
  id: entry.id,
  createdAt: entry.createdAt,
  entry: entry.entry,
  retryable:
    !context.isWorking &&
    !context.brainTurnIds.has(entry.entry.turnId) &&
    Option.exists(
      context.latestTurn,
      (turn) => turn.id === entry.entry.turnId && turn.status === "failed"
    ),
});

const collectGroup = (
  context: RowContext,
  start: number,
  first: WorkTimelineEntry
): CollectedGroup => {
  const grouped: Array<WorkEntry> = [first.entry];
  let cursor = start + 1;

  for (; cursor < context.entries.length; cursor += 1) {
    const next = context.entries[cursor];

    const joins =
      isGroupableWork(next) &&
      !context.hiddenByTail.has(next.id) &&
      !context.collapsed.has(next.id) &&
      !context.folds.has(next.id) &&
      next.entry.turnId === first.entry.turnId;

    if (!joins) {
      break;
    }

    grouped.push(next.entry);
  }

  return { grouped, next: cursor };
};

const groupRows = (
  context: RowContext,
  first: WorkTimelineEntry,
  grouped: ReadonlyArray<WorkEntry>
): ReadonlyArray<Row> => {
  const { input } = context;

  const visible = grouped.filter((work) =>
    workEntryIsVisibleInGroup(work, isInActiveRun(input, work))
  );

  const groupId = workGroupId(first.id);
  const expanded = input.expandedWorkGroupIds.has(groupId);

  const details = expanded
    ? [expandedWorkGroupRow(groupId, first.createdAt, visible)]
    : [];

  const latestActive = visible.findLast((work) => isInActiveRun(input, work));
  const [single] = visible;

  if (single === undefined) {
    return [];
  }

  if (latestActive !== undefined) {
    return [
      {
        kind: "work-live",
        id: `work-live:${first.id}`,
        createdAt: first.createdAt,
        entry: latestActive,
        groupedEntries: visible,
        groupId,
        expanded,
        active: true,
        thought: Option.none(),
      },
      ...details,
    ];
  }

  if (visible.length === 1 && workEntryIsToolLike(single)) {
    return [
      {
        kind: "work",
        id: first.id,
        createdAt: first.createdAt,
        groupedEntries: visible,
        isExpandedToolGroup: false,
        displayLabel: Option.some(
          singleToolCallLabel(single, input.workspaceRoot)
        ),
      },
    ];
  }

  const latestTool = visible.findLast(workEntryIsToolLike);

  return [
    {
      kind: "work-toggle",
      id: `work-toggle:${first.id}`,
      createdAt: first.createdAt,
      turnId: first.entry.turnId,
      groupId,
      hiddenCount: visible.length,
      expanded,
      summary: summarizeToolGroup(visible).summary,
      summaryKind: toolGroupSummaryKind(visible),
      hasFailure:
        latestTool !== undefined && workEntryIndicatesToolFailure(latestTool),
    },
    ...details,
  ];
};

const workRows = (
  context: RowContext,
  index: number,
  entry: WorkTimelineEntry
): RowsStep => {
  if (entry.entry.kind === "compaction") {
    return {
      rows: [
        {
          kind: "context-compaction",
          id: entry.id,
          createdAt: entry.createdAt,
          label: Option.getOrElse(
            entry.entry.detail,
            () => "Context compacted"
          ),
        },
      ],
      next: index + 1,
    };
  }

  if (entry.entry.kind === "error") {
    return { rows: [errorRow(context, entry)], next: index + 1 };
  }

  const { grouped, next } = collectGroup(context, index, entry);

  return { rows: groupRows(context, entry, grouped), next };
};

const thinkingRows = (context: RowContext): ReadonlyArray<Row> => {
  const { input, tail } = context;
  const failedAnchor = tail.latestFailed ? tail.anchor : Option.none();
  const groupId = Option.map(failedAnchor, (anchor) => workGroupId(anchor.id));

  const expanded = Option.exists(groupId, (id) =>
    input.expandedWorkGroupIds.has(id)
  );

  const thinking: Row = {
    kind: "thinking",
    id: LIVE_ACTIVITY_ROW_ID,
    createdAt: input.timeline.activeTurnStartedAt,
    groupId,
    expanded,
  };

  if (!expanded) {
    return [thinking];
  }

  return [
    thinking,
    ...Option.toArray(
      Option.map(Option.all([groupId, failedAnchor]), ([id, anchor]) =>
        expandedWorkGroupRow(
          id,
          anchor.createdAt,
          tail.visible.map((entry) => entry.entry)
        )
      )
    ),
  ];
};

const isActiveLiveRow = (row: Row): boolean =>
  row.kind === "work-live" && row.active;

const entryRows = (
  context: RowContext,
  index: number,
  entry: TimelineEntry
): RowsStep => {
  const before: Array<Row> = [];

  if (context.isWorking && index === context.headerIndex) {
    before.push(workingRow(context));
  }

  if (Option.contains(context.tail.placementId, entry.id)) {
    before.push(
      ...Option.match(context.tail.row, {
        onNone: () => [],
        onSome: placedLiveRows,
      })
    );
  }

  const fold = context.folds.get(entry.id);

  if (fold !== undefined) {
    before.push(foldRow(context, fold));
  }

  if (context.collapsed.has(entry.id) || context.hiddenByTail.has(entry.id)) {
    return { rows: before, next: index + 1 };
  }

  if (entry.kind === "message") {
    return { rows: [...before, messageRow(context, entry)], next: index + 1 };
  }

  if (entry.kind === "work") {
    const work = workRows(context, index, entry);

    return { rows: [...before, ...work.rows], next: work.next };
  }

  return { rows: before, next: index + 1 };
};

const changedFilesByTurn = (
  timeline: TimelineRowsInput["timeline"]
): Map<string, Array<Row>> => {
  const byTurn = new Map<string, Array<Row>>();

  for (const entry of timeline.entries) {
    if (
      entry.kind !== "checkpoint" ||
      (entry.files.length === 0 && entry.moreFiles === 0)
    ) {
      continue;
    }

    const rows = byTurn.get(entry.turnId) ?? [];

    rows.push({
      kind: "changed-files",
      id: entry.id,
      createdAt: entry.createdAt,
      turn: entry.turn,
      files: entry.files,
      moreFiles: entry.moreFiles,
    });
    byTurn.set(entry.turnId, rows);
  }

  return byTurn;
};

const placeChangedFiles = (
  timeline: TimelineRowsInput["timeline"],
  rows: ReadonlyArray<Row>
): ReadonlyArray<Row> => {
  const pending = changedFilesByTurn(timeline);

  if (pending.size === 0) {
    return rows;
  }

  const order = new Map(timeline.turns.map((turn, index) => [turn.id, index]));
  const result: Array<Row> = [];

  const flushBefore = (turnIndex: number) => {
    for (const [turnId, cards] of pending) {
      if ((order.get(turnId) ?? -1) < turnIndex) {
        result.push(...cards);
        pending.delete(turnId);
      }
    }
  };

  for (const row of rows) {
    if (
      (row.kind === "message" && row.message.role === "user") ||
      row.kind === "brain-input"
    ) {
      flushBefore(order.get(row.message.turnId) ?? Number.POSITIVE_INFINITY);
    }

    result.push(row);
  }

  flushBefore(Number.POSITIVE_INFINITY);

  return result;
};

export const deriveTimelineRows = (
  input: TimelineRowsInput
): ReadonlyArray<TimelineRow> => {
  const context = makeRowContext(input);
  const rows: Array<Row> = [];
  let index = 0;

  while (index < context.entries.length) {
    const entry = context.entries[index];

    if (entry === undefined) {
      break;
    }

    const step = entryRows(context, index, entry);

    rows.push(...step.rows);
    index = step.next;
  }

  if (context.isWorking && !rows.some((row) => row.kind === "working")) {
    rows.push(workingRow(context));
  }

  if (
    context.isWorking &&
    (!rows.some(isActiveLiveRow) || context.tail.latestFailed)
  ) {
    rows.push(...thinkingRows(context));
  }

  const result = placeChangedFiles(
    input.timeline,
    moveMetaBelowTrailingWork(rows)
  );

  return result.map((row, rowIndex) => ({
    ...row,
    continuesWorkLog: isWorkLogRow(row) && isWorkLogRow(result[rowIndex + 1]),
  }));
};

const turnIdOfEntry = (entry: TimelineEntry): string => {
  if (entry.kind === "message") {
    return entry.message.turnId;
  }

  return entry.kind === "work" ? entry.entry.turnId : entry.turnId;
};

interface CachedTurnRows {
  readonly entries: ReadonlyArray<TimelineEntry>;
  readonly turn: TimelineTurn;
  readonly input: TimelineRowsInput;
  readonly rows: ReadonlyArray<TimelineRow>;
}

export type TurnRowsCache = ReadonlyMap<string, CachedTurnRows>;

export const EMPTY_TURN_ROWS: TurnRowsCache = new Map();

export interface CachedRows {
  readonly rows: ReadonlyArray<TimelineRow>;
  readonly cache: TurnRowsCache;
}

const sameTurn = (left: TimelineTurn, right: TimelineTurn): boolean =>
  left.id === right.id &&
  left.status === right.status &&
  left.startedAt === right.startedAt &&
  Option.getOrUndefined(left.endedAt) ===
    Option.getOrUndefined(right.endedAt) &&
  Option.getOrUndefined(left.error) === Option.getOrUndefined(right.error);

const sameEntries = (
  left: ReadonlyArray<TimelineEntry>,
  right: ReadonlyArray<TimelineEntry>
): boolean =>
  left.length === right.length &&
  left.every((entry, index) => entry === right[index]);

const stillValid = (
  cached: CachedTurnRows,
  input: TimelineRowsInput,
  entries: ReadonlyArray<TimelineEntry>,
  turn: TimelineTurn
): boolean =>
  cached.input.expandedTurnIds === input.expandedTurnIds &&
  cached.input.expandedWorkGroupIds === input.expandedWorkGroupIds &&
  Option.getOrUndefined(cached.input.workspaceRoot) ===
    Option.getOrUndefined(input.workspaceRoot) &&
  sameTurn(cached.turn, turn) &&
  sameEntries(cached.entries, entries);

export const deriveTimelineRowsCached = (
  input: TimelineRowsInput,
  cache: TurnRowsCache
): CachedRows => {
  const { timeline } = input;
  const byTurn = new Map<string, Array<TimelineEntry>>();

  for (const entry of timeline.entries) {
    const turnId = turnIdOfEntry(entry);
    const group = byTurn.get(turnId);

    if (group === undefined) {
      byTurn.set(turnId, [entry]);
    } else {
      group.push(entry);
    }
  }

  const known = new Set(timeline.turns.map((turn) => turn.id));

  if ([...byTurn.keys()].some((turnId) => !known.has(turnId))) {
    return { rows: deriveTimelineRows(input), cache: EMPTY_TURN_ROWS };
  }

  const latest = Option.fromUndefinedOr(timeline.turns.at(-1));
  const next = new Map<string, CachedTurnRows>();
  const segments: Array<ReadonlyArray<TimelineRow>> = [];

  for (const [index, turn] of timeline.turns.entries()) {
    const entries = byTurn.get(turn.id) ?? [];
    const isLast = index === timeline.turns.length - 1;

    if (isLast) {
      segments.push(
        deriveTimelineRows({
          ...input,
          timeline: { ...timeline, entries, turns: [turn] },
        })
      );
      continue;
    }

    const cached = cache.get(turn.id);

    if (cached !== undefined && stillValid(cached, input, entries, turn)) {
      next.set(turn.id, cached);
      segments.push(cached.rows);
      continue;
    }

    const rows = deriveTimelineRows({
      ...input,
      timeline: {
        entries,
        turns: [turn, ...Option.toArray(latest)],
        isWorking: false,
        activeTurnId: Option.none(),
        activeTurnStartedAt: Option.none(),
      },
    });

    next.set(turn.id, { entries, turn, input, rows });
    segments.push(rows);
  }

  return { rows: segments.flat(), cache: next };
};

export interface StableTimelineRows {
  readonly byId: ReadonlyMap<string, TimelineRow>;
  readonly result: ReadonlyArray<TimelineRow>;
}

export const EMPTY_STABLE_ROWS: StableTimelineRows = {
  byId: new Map(),
  result: [],
};

export const isRowUnchanged = (a: TimelineRow, b: TimelineRow): boolean =>
  a === b || Equal.equals(a, b);

export const computeStableTimelineRows = (
  rows: ReadonlyArray<TimelineRow>,
  previous: StableTimelineRows
): StableTimelineRows => {
  const byId = new Map<string, TimelineRow>();
  let anyChanged = rows.length !== previous.result.length;

  const result = rows.map((row, index) => {
    const before = previous.byId.get(row.id);

    const next =
      before !== undefined && isRowUnchanged(before, row) ? before : row;

    byId.set(row.id, next);

    if (!anyChanged && previous.result[index] !== next) {
      anyChanged = true;
    }

    return next;
  });

  return anyChanged ? { byId, result } : previous;
};

const MAX_COLLAPSED_USER_MESSAGE_LINES = 8;

const MAX_COLLAPSED_USER_MESSAGE_LENGTH = 600;

const MARKDOWN_LINK = /!?\[(?<label>[^\]\n]*)\]\((?:<[^>\n]*>|[^\s)]*)\)/gu;

export const shouldCollapseUserMessage = (text: string): boolean => {
  const visible = text.replaceAll(MARKDOWN_LINK, "$<label>");

  if (visible.trim().length === 0) {
    return false;
  }

  return (
    visible.length > MAX_COLLAPSED_USER_MESSAGE_LENGTH ||
    visible.split("\n").length > MAX_COLLAPSED_USER_MESSAGE_LINES
  );
};
