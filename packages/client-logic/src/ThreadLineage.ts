import type { ThreadId } from "@cairn/protocol/Ids";
import type { ThreadShell } from "@cairn/protocol/Shell";
import type { SettlementOutcome } from "@cairn/protocol/Subagents";
import { DateTime, Option } from "effect";
import type { Schema } from "effect";

import { pendingSubagentRequests } from "./SubagentRollup.ts";
import type { SubagentRequest } from "./SubagentRollup.ts";
import type { SubagentLabel, SubagentState } from "./SubagentRuntime.ts";
import {
  isTerminalSubagentState,
  registryChildrenOf,
  SUBAGENT_LABELS,
} from "./SubagentRuntime.ts";
import { STATE_LOOKS, threadStatus } from "./ThreadState.ts";

export const LINEAGE_FIRST_PAGE = 6;

export const LINEAGE_PAGE = 12;

export interface LineageWindow<Row> {
  readonly visibleRows: ReadonlyArray<Row>;
  readonly hiddenCount: number;
}

export const lineageWindow = <Row>(
  rows: ReadonlyArray<Row>,
  visibleCount: number
): LineageWindow<Row> => {
  const visibleRows = rows.slice(0, Math.max(0, visibleCount));

  return { visibleRows, hiddenCount: rows.length - visibleRows.length };
};

export const showMoreCount = (hiddenCount: number): number =>
  Math.min(hiddenCount, LINEAGE_PAGE);

export type ChildStatus = SubagentState | "idle";

export const CHILD_LABELS: Readonly<Record<ChildStatus, SubagentLabel>> = {
  ...SUBAGENT_LABELS,
  idle: STATE_LOOKS.idle,
};

export const isRestingChildStatus = (status: ChildStatus): boolean =>
  status === "idle" || isTerminalSubagentState(status);

const STOPPABLE: ReadonlySet<ChildStatus> = new Set<ChildStatus>([
  "working",
  "approval",
  "input",
  "asking-parent",
]);

export const isStoppableChildStatus = (status: ChildStatus): boolean =>
  STOPPABLE.has(status);

const SETTLED: Readonly<Record<SettlementOutcome, ChildStatus>> = {
  completed: "done",
  failed: "failed",
  stopped: "stopped",
};

export const childStatusOf = (
  child: ThreadShell,
  request: Option.Option<SubagentRequest>,
  settled: Option.Option<SettlementOutcome>
): ChildStatus => {
  const status = threadStatus(child, request);

  if (status !== "ready") {
    return status;
  }

  if (Option.isSome(settled)) {
    return SETTLED[settled.value];
  }

  if (Option.isSome(child.latestRunCompletedAt)) {
    return "done";
  }

  return Option.isSome(child.latestRunStartedAt) ? "stopped" : "idle";
};

export interface LineageAncestor {
  readonly threadId: ThreadId;
  readonly thread: Option.Option<ThreadShell>;
}

export interface LineageChild {
  readonly thread: ThreadShell;
  readonly status: ChildStatus;
  readonly label: SubagentLabel;
}

export interface Lineage {
  readonly ancestors: ReadonlyArray<LineageAncestor>;
  readonly active: ReadonlyArray<LineageChild>;
  readonly previous: ReadonlyArray<LineageChild>;
}

const byIdOf = (
  threads: ReadonlyArray<ThreadShell>
): ReadonlyMap<ThreadId, ThreadShell> => {
  const byId = new Map<ThreadId, ThreadShell>();

  for (const thread of threads) {
    if (!byId.has(thread.id)) {
      byId.set(thread.id, thread);
    }
  }

  return byId;
};

export const ancestorsOf = (
  threadId: ThreadId,
  threads: ReadonlyArray<ThreadShell>
): ReadonlyArray<LineageAncestor> => {
  const byId = byIdOf(threads);
  const seen = new Set<ThreadId>([threadId]);
  const ancestors: Array<LineageAncestor> = [];

  let parent = Option.flatMap(
    Option.fromUndefinedOr(byId.get(threadId)),
    (thread) => Option.map(thread.lineage, (lineage) => lineage.parentThreadId)
  );

  while (Option.isSome(parent) && !seen.has(parent.value)) {
    const id = parent.value;
    const thread = Option.fromUndefinedOr(byId.get(id));

    seen.add(id);
    ancestors.push({ threadId: id, thread });
    parent = Option.flatMap(thread, (found) =>
      Option.map(found.lineage, (lineage) => lineage.parentThreadId)
    );
  }

  return ancestors;
};

const createdAtOf = (thread: ThreadShell): number =>
  DateTime.toEpochMillis(thread.createdAt);

const newestFirst = (a: ThreadShell, b: ThreadShell): number =>
  createdAtOf(b) - createdAtOf(a) || a.id.localeCompare(b.id);

export const lineageOf = (
  threadId: ThreadId,
  threads: ReadonlyArray<ThreadShell>,
  settled: ReadonlyMap<ThreadId, SettlementOutcome>
): Lineage => {
  const requests = pendingSubagentRequests(threads);

  const children = [...byIdOf(threads).values()]
    .filter((thread) =>
      Option.exists(
        thread.lineage,
        (lineage) =>
          lineage.parentThreadId === threadId && thread.id !== threadId
      )
    )
    .toSorted(newestFirst)
    .map((thread): LineageChild => {
      const status = childStatusOf(
        thread,
        Option.fromUndefinedOr(requests.get(thread.id)),
        Option.fromUndefinedOr(settled.get(thread.id))
      );

      return { thread, status, label: CHILD_LABELS[status] };
    });

  return {
    ancestors: ancestorsOf(threadId, threads),
    active: children.filter((child) => !isRestingChildStatus(child.status)),
    previous: children.filter((child) => isRestingChildStatus(child.status)),
  };
};

export const hasLineage = (lineage: Lineage): boolean =>
  lineage.ancestors.length > 0 ||
  lineage.active.length > 0 ||
  lineage.previous.length > 0;

export const settledOutcomesOf = (
  document: Schema.Json | undefined
): ReadonlyMap<ThreadId, SettlementOutcome> =>
  new Map(
    [...registryChildrenOf(document).values()].flatMap((child) => {
      const latest = child.settlements.at(-1);

      return latest === undefined
        ? []
        : [[child.threadId, latest.outcome] as const];
    })
  );
