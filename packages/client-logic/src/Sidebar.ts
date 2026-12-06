import type { ProjectId } from "@cairn/protocol/Ids";
import type { ThreadShell } from "@cairn/protocol/Shell";
import { Array, DateTime, Option, Order } from "effect";

import { isSubagentThread } from "./SubagentRollup.ts";
import { effectiveSnoozed } from "./ThreadSettled.ts";
import {
  sortActiveThreadsByOrderKey,
  sortPinnedThreadsByOrderKey,
  sortSettledThreads,
} from "./ThreadSort.ts";
import type { ThreadCategory } from "./ThreadState.ts";

export type SidebarSection = "pinned" | "active" | "snoozed" | "settled";

export const resolveSidebarThreadSection = (input: {
  readonly snoozed: boolean;
  readonly settled: boolean;
  readonly pinned: boolean;
}): SidebarSection => {
  if (input.snoozed) {
    return "snoozed";
  }

  if (input.settled) {
    return "settled";
  }

  return input.pinned ? "pinned" : "active";
};

export interface SidebarPartition<T> {
  readonly pinned: ReadonlyArray<T>;
  readonly active: ReadonlyArray<T>;
  readonly snoozed: ReadonlyArray<T>;
  readonly settled: ReadonlyArray<T>;
}

export const sectionOf = (
  thread: ThreadShell,
  now: DateTime.Utc
): SidebarSection =>
  resolveSidebarThreadSection({
    snoozed: effectiveSnoozed(thread, now),
    settled: Option.contains(thread.settledOverride, "settled"),
    pinned: Option.isSome(thread.pinnedAt),
  });

export const partitionSidebarThreads = <T extends ThreadShell>(
  threads: ReadonlyArray<T>,
  now: DateTime.Utc,
  projectFilter: Option.Option<ProjectId> = Option.none()
): SidebarPartition<T> => {
  const shelves: Record<SidebarSection, Array<T>> = {
    pinned: [],
    active: [],
    snoozed: [],
    settled: [],
  };

  for (const thread of threads) {
    if (
      Option.isNone(thread.archivedAt) &&
      !isSubagentThread(thread) &&
      Option.match(projectFilter, {
        onNone: () => true,
        onSome: (projectId) => thread.projectId === projectId,
      })
    ) {
      shelves[sectionOf(thread, now)].push(thread);
    }
  }

  const wakeMs = (thread: T) =>
    Option.match(thread.snoozedUntil, {
      onNone: () => 0,
      onSome: DateTime.toEpochMillis,
    });

  return {
    pinned: sortPinnedThreadsByOrderKey(shelves.pinned),
    active: sortActiveThreadsByOrderKey(shelves.active),
    snoozed: Array.sort(
      shelves.snoozed,
      Order.combine(
        Order.mapInput(Order.Number, wakeMs),
        Order.mapInput(Order.String, (thread: T) => thread.id)
      )
    ),
    settled: sortSettledThreads(shelves.settled),
  };
};

export type ThreadTraversalDirection = "previous" | "next";

export const resolveAdjacentThreadId = <T>(input: {
  readonly threadIds: ReadonlyArray<T>;
  readonly currentThreadId: Option.Option<T>;
  readonly direction: ThreadTraversalDirection;
}): Option.Option<T> => {
  const { threadIds, currentThreadId, direction } = input;

  return Option.match(currentThreadId, {
    onNone: () =>
      direction === "previous" ? Array.last(threadIds) : Array.head(threadIds),
    onSome: (current) => {
      const index = threadIds.indexOf(current);

      if (index === -1) {
        return Option.none();
      }

      return Array.get(
        threadIds,
        direction === "previous" ? index - 1 : index + 1
      );
    },
  });
};

export interface ManagedGroups<Row> {
  readonly live: ReadonlyArray<Row>;
  readonly resting: ReadonlyArray<Row>;
}

export const managedGroupsOf = <Row>(
  rows: ReadonlyArray<Row>,
  categoryOf: (row: Row) => ThreadCategory
): ManagedGroups<Row> => {
  const isResting = (row: Row) => {
    const category = categoryOf(row);

    return category === "resting" || category === "failed";
  };

  const live = rows.filter((row) => !isResting(row));

  return {
    live: [
      ...live.filter((row) => categoryOf(row) === "waiting-on-you"),
      ...live.filter((row) => categoryOf(row) !== "waiting-on-you"),
    ],
    resting: rows.filter(isResting),
  };
};
