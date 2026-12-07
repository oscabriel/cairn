import { Array, Option } from "effect";

import type { ThreadCategory } from "./ThreadState.ts";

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
