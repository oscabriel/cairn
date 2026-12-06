import type { ThreadId } from "@cairn/protocol/Ids";
import type { RuntimeMode } from "@cairn/protocol/Policy";
import type { ThreadShell } from "@cairn/protocol/Shell";
import { Option } from "effect";

export const RUNTIME_MODE_ORDER: ReadonlyArray<RuntimeMode> = [
  "approval-required",
  "auto-accept-edits",
  "auto",
  "full-access",
];

const RANK: Readonly<Record<RuntimeMode, number>> = {
  "approval-required": 0,
  "auto-accept-edits": 1,
  auto: 2,
  "full-access": 3,
};

export const narrowerMode = (
  left: RuntimeMode,
  right: RuntimeMode
): RuntimeMode => (RANK[right] < RANK[left] ? right : left);

export const isWiderThan = (mode: RuntimeMode, limit: RuntimeMode): boolean =>
  RANK[mode] > RANK[limit];

export type ModeRow = Pick<ThreadShell, "id" | "runtimeMode" | "lineage">;

export const effectiveMode = (
  thread: ModeRow,
  lookup: (threadId: ThreadId) => Option.Option<ModeRow>
): RuntimeMode => {
  const seen = new Set<ThreadId>([thread.id]);
  let mode = thread.runtimeMode;
  let parent = Option.map(thread.lineage, (lineage) => lineage.parentThreadId);

  while (Option.isSome(parent) && !seen.has(parent.value)) {
    seen.add(parent.value);

    const row = lookup(parent.value);

    if (Option.isNone(row)) {
      break;
    }

    mode = narrowerMode(mode, row.value.runtimeMode);
    parent = Option.map(row.value.lineage, (lineage) => lineage.parentThreadId);
  }

  return mode;
};

export const modeCeiling = (
  thread: ModeRow,
  lookup: (threadId: ThreadId) => Option.Option<ModeRow>
): Option.Option<RuntimeMode> =>
  Option.flatMap(thread.lineage, (lineage) =>
    Option.map(lookup(lineage.parentThreadId), (parent) =>
      effectiveMode(parent, lookup)
    )
  );

export const widensPastParent = (
  thread: ModeRow,
  next: RuntimeMode,
  lookup: (threadId: ThreadId) => Option.Option<ModeRow>
): boolean =>
  Option.exists(modeCeiling(thread, lookup), (ceiling) =>
    isWiderThan(next, ceiling)
  );

export const allowedModes = (
  thread: ModeRow,
  lookup: (threadId: ThreadId) => Option.Option<ModeRow>
): ReadonlyArray<RuntimeMode> =>
  Option.match(modeCeiling(thread, lookup), {
    onNone: () => RUNTIME_MODE_ORDER,
    onSome: (ceiling) =>
      RUNTIME_MODE_ORDER.filter((mode) => !isWiderThan(mode, ceiling)),
  });

export const lookupIn =
  (threads: ReadonlyArray<ModeRow>) =>
  (threadId: ThreadId): Option.Option<ModeRow> =>
    Option.fromUndefinedOr(threads.find((thread) => thread.id === threadId));
