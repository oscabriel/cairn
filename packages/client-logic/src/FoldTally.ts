import { Option } from "effect";

import type { ToolAction, WorkEntry } from "./TimelineEntries.ts";

export interface FoldTallyPart {
  readonly count: number;
  readonly word: string;
}

export type FoldTallyKind =
  | "edit"
  | "read"
  | "search"
  | "command"
  | "agent"
  | "tool";

const ORDER: ReadonlyArray<FoldTallyKind> = [
  "edit",
  "read",
  "search",
  "command",
  "agent",
  "tool",
];

const WORDS: Readonly<
  Record<FoldTallyKind, readonly [one: string, many: string]>
> = {
  edit: ["edit", "edits"],
  read: ["read", "reads"],
  search: ["search", "searches"],
  command: ["command", "commands"],
  agent: ["agent", "agents"],
  tool: ["tool", "tools"],
};

const KIND_OF_ACTION: Readonly<Record<ToolAction, FoldTallyKind>> = {
  edit: "edit",
  read: "read",
  "code-search": "search",
  search: "search",
  command: "command",
  other: "tool",
};

const SPAWN_TOOL = "subagent_spawn";

export const foldKindOf = (entry: WorkEntry): FoldTallyKind | undefined => {
  if (entry.kind !== "tool") {
    return undefined;
  }

  if (Option.contains(entry.toolName, SPAWN_TOOL)) {
    return "agent";
  }

  return KIND_OF_ACTION[entry.action];
};

export const foldTally = (
  entries: Iterable<WorkEntry>
): ReadonlyArray<FoldTallyPart> => {
  const counts = new Map<FoldTallyKind, number>();

  for (const entry of entries) {
    const kind = foldKindOf(entry);

    if (kind !== undefined) {
      counts.set(kind, (counts.get(kind) ?? 0) + 1);
    }
  }

  return ORDER.flatMap((kind) => {
    const count = counts.get(kind) ?? 0;
    const [one, many] = WORDS[kind];

    return count === 0 ? [] : [{ count, word: count === 1 ? one : many }];
  });
};

export const foldTallyText = (parts: ReadonlyArray<FoldTallyPart>): string =>
  parts.map((part) => `${String(part.count)} ${part.word}`).join(" · ");
