import type { ThreadShell } from "@cairn/protocol/Shell";
import { DateTime, Option } from "effect";

const isAfter = (left: DateTime.Utc, right: DateTime.Utc) =>
  DateTime.isGreaterThan(left, right);

export const hasUnseenCompletion = (thread: ThreadShell): boolean =>
  Option.match(thread.latestRunCompletedAt, {
    onNone: () => false,
    onSome: (completedAt) =>
      Option.match(thread.lastVisitedAt, {
        onNone: () => true,
        onSome: (visitedAt) => isAfter(completedAt, visitedAt),
      }),
  });
