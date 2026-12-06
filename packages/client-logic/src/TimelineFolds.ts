import { Option } from "effect";

import { foldTally } from "./FoldTally.ts";
import type { FoldTallyPart } from "./FoldTally.ts";
import { foldTrace } from "./FoldTrace.ts";
import type { FoldTraceSegment } from "./FoldTrace.ts";
import { formatDuration } from "./Time.ts";
import type {
  TimelineEntry,
  TimelineMessage,
  TimelineTurn,
} from "./TimelineEntries.ts";
import { turnElapsedMs } from "./TimelineEntries.ts";
import { workEntryIndicatesToolFailure } from "./ToolSummary.ts";

export const computeMessageDurationStart = (
  messages: ReadonlyArray<TimelineMessage>
): ReadonlyMap<string, number> => {
  const result = new Map<string, number>();
  let lastBoundary: Option.Option<number> = Option.none();

  for (const message of messages) {
    if (message.role === "user") {
      lastBoundary = Option.some(message.createdAt);
    }

    result.set(
      message.id,
      Option.getOrElse(lastBoundary, () => message.createdAt)
    );

    if (message.role === "assistant" && !message.streaming) {
      lastBoundary = Option.some(message.updatedAt);
    }
  }

  return result;
};

export const terminalAssistantMessageIds = (
  entries: ReadonlyArray<TimelineEntry>
): ReadonlySet<string> => {
  const lastByTurn = new Map<string, string>();

  for (const entry of entries) {
    if (entry.kind === "message" && entry.message.role === "assistant") {
      lastByTurn.set(entry.message.turnId, entry.message.id);
    }
  }

  return new Set(lastByTurn.values());
};

export const entryFoldTurnId = (
  entry: TimelineEntry
): Option.Option<string> => {
  if (entry.kind === "message") {
    return entry.message.role === "assistant"
      ? Option.some(entry.message.turnId)
      : Option.none();
  }

  return entry.kind === "work"
    ? Option.some(entry.entry.turnId)
    : Option.none();
};

export interface TurnFold {
  readonly turnId: string;
  readonly anchorEntryId: string;
  readonly createdAt: number;
  readonly hiddenEntryIds: ReadonlySet<string>;
  readonly label: string;
  readonly tally: ReadonlyArray<FoldTallyPart>;
  readonly trace: ReadonlyArray<FoldTraceSegment>;
}

interface TurnGroup {
  readonly entries: Array<TimelineEntry>;
  terminalEntryId: Option.Option<string>;
  hasStreamingMessage: boolean;
  readonly startBoundary: Option.Option<number>;
  readonly anchorEntryId: string;
}

export interface TurnFoldInput {
  readonly entries: ReadonlyArray<TimelineEntry>;
  readonly turns: ReadonlyArray<TimelineTurn>;
  readonly unfoldedTurnIds: ReadonlySet<string>;
}

export const foldLabel = (turn: Option.Option<TimelineTurn>): string => {
  const duration = Option.map(
    Option.flatMap(turn, turnElapsedMs),
    formatDuration
  );

  const interrupted = Option.exists(
    turn,
    (found) => found.status === "interrupted"
  );

  if (interrupted) {
    return Option.match(duration, {
      onNone: () => "You stopped this response",
      onSome: (text) => `You stopped after ${text}`,
    });
  }

  return Option.match(duration, {
    onNone: () => "Worked",
    onSome: (text) => `Worked for ${text}`,
  });
};

const isCompactionEntry = (entry: TimelineEntry): boolean =>
  entry.kind === "work" && entry.entry.kind === "compaction";

const groupTurns = (
  entries: ReadonlyArray<TimelineEntry>
): ReadonlyMap<string, TurnGroup> => {
  const terminalIds = terminalAssistantMessageIds(entries);
  const groups = new Map<string, TurnGroup>();

  let pendingBoundary: Option.Option<{
    readonly createdAt: number;
    readonly anchorEntryId: string;
  }> = Option.none();

  const startGroup = (entry: TimelineEntry): TurnGroup => {
    const group: TurnGroup = {
      entries: [],
      terminalEntryId: Option.none(),
      hasStreamingMessage: false,
      startBoundary: Option.map(
        pendingBoundary,
        (boundary) => boundary.createdAt
      ),
      anchorEntryId: Option.match(pendingBoundary, {
        onNone: () => entry.id,
        onSome: (boundary) => boundary.anchorEntryId,
      }),
    };

    pendingBoundary = Option.none();

    return group;
  };

  for (const [index, entry] of entries.entries()) {
    if (entry.kind === "message" && entry.message.role === "user") {
      pendingBoundary = Option.map(
        Option.fromUndefinedOr(entries[index + 1]),
        (next) => ({
          createdAt: entry.createdAt,
          anchorEntryId: next.id,
        })
      );
      continue;
    }

    const turnId = entryFoldTurnId(entry);

    if (Option.isNone(turnId)) {
      continue;
    }

    const group = groups.get(turnId.value) ?? startGroup(entry);

    groups.set(turnId.value, group);
    group.entries.push(entry);

    if (entry.kind === "message") {
      if (terminalIds.has(entry.message.id)) {
        group.terminalEntryId = Option.some(entry.id);
      }

      group.hasStreamingMessage ||= entry.message.streaming;
    }
  }

  return groups;
};

const hiddenEntryIdsOf = (group: TurnGroup): ReadonlySet<string> => {
  const terminalIndex = Option.match(group.terminalEntryId, {
    onNone: () => group.entries.length,
    onSome: (id) => group.entries.findIndex((entry) => entry.id === id),
  });

  const hidden = new Set<string>();

  for (const [index, entry] of group.entries.entries()) {
    const isFoldableTrailingActivity =
      entry.kind === "work" &&
      entry.entry.status !== "inProgress" &&
      !workEntryIndicatesToolFailure(entry.entry);

    const hides =
      !Option.contains(group.terminalEntryId, entry.id) &&
      (isCompactionEntry(entry) ||
        index < terminalIndex ||
        isFoldableTrailingActivity);

    if (hides) {
      hidden.add(entry.id);
    }
  }

  return hidden;
};

export const deriveTurnFolds = (
  input: TurnFoldInput
): ReadonlyMap<string, TurnFold> => {
  const turnsById = new Map(
    input.turns.map((turn) => [turn.id, turn] as const)
  );

  const folds = new Map<string, TurnFold>();

  for (const [turnId, group] of groupTurns(input.entries)) {
    const turn = turnsById.get(turnId);

    const settled =
      turn !== undefined &&
      turn.status !== "running" &&
      !input.unfoldedTurnIds.has(turnId) &&
      !group.hasStreamingMessage;

    const hidden = settled ? hiddenEntryIdsOf(group) : new Set<string>();

    const hidesNonCompactionWork = group.entries.some(
      (entry) => hidden.has(entry.id) && !isCompactionEntry(entry)
    );

    const [first] = group.entries;

    if (turn === undefined || !hidesNonCompactionWork || first === undefined) {
      continue;
    }

    const hiddenWork = group.entries.flatMap((entry) =>
      entry.kind === "work" && hidden.has(entry.id) ? [entry.entry] : []
    );

    folds.set(group.anchorEntryId, {
      turnId,
      anchorEntryId: group.anchorEntryId,
      createdAt: Option.getOrElse(group.startBoundary, () => first.createdAt),
      hiddenEntryIds: hidden,
      label: foldLabel(Option.some(turn)),
      tally: foldTally(hiddenWork),
      trace: foldTrace(hiddenWork),
    });
  }

  return folds;
};
