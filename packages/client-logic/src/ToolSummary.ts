import { Option } from "effect";

import type {
  ToolAction,
  ToolSource,
  WorkEntry,
  WorkStatus,
} from "./TimelineEntries.ts";

export type ToolGroupSummaryKind =
  | ToolAction
  | "reasoning"
  | "dynamic-tool"
  | "mixed";

export const normalizeCompactToolLabel = (value: string): string =>
  value.replace(/\s+(?:complete|completed)\s*$/iu, "").trim();

export const workEntryIsToolLike = (entry: WorkEntry): boolean =>
  entry.kind === "tool" || entry.kind === "reasoning" || entry.kind === "error";

export const workEntryIndicatesToolFailure = (entry: WorkEntry): boolean =>
  entry.kind === "error" || entry.status === "failed";

export const workEntryIndicatesToolSuccess = (entry: WorkEntry): boolean =>
  workEntryIsToolLike(entry) &&
  !workEntryIndicatesToolFailure(entry) &&
  entry.kind !== "reasoning" &&
  entry.status !== "inProgress" &&
  entry.status !== "stopped";

export const workEntryIndicatesToolNeutralStatus = (
  entry: WorkEntry
): boolean =>
  workEntryIsToolLike(entry) &&
  !workEntryIndicatesToolFailure(entry) &&
  !workEntryIndicatesToolSuccess(entry);

export const workEntryIsVisibleInGroup = (
  entry: WorkEntry,
  expandedToolGroupEntry = false
): boolean => {
  if (entry.kind === "reasoning") {
    return Option.exists(entry.detail, (detail) => detail.trim() !== "");
  }

  return (
    (expandedToolGroupEntry && entry.status === "inProgress") ||
    entry.status === "stopped" ||
    !workEntryIndicatesToolNeutralStatus(entry)
  );
};

export const toolGroupAction = (entry: WorkEntry): ToolAction => entry.action;

const toolGroupActionCount = (
  action: ToolAction,
  entries: ReadonlyArray<WorkEntry>
): number => {
  if (action !== "edit") {
    return entries.length;
  }

  const changedFiles = new Set<string>();
  let editsWithoutFileDetails = 0;

  for (const entry of entries) {
    if (entry.changedFiles.length === 0) {
      editsWithoutFileDetails += 1;
    } else {
      for (const file of entry.changedFiles) {
        changedFiles.add(file);
      }
    }
  }

  return changedFiles.size + editsWithoutFileDetails;
};

const plural = (count: number, one: string, many: string) =>
  `${count} ${count === 1 ? one : many}`;

const ACTION_LABELS: Readonly<Record<ToolAction, (count: number) => string>> = {
  read: (count) => `Read ${plural(count, "file", "files")}`,
  edit: (count) => `Changed ${plural(count, "file", "files")}`,
  command: (count) => `Ran ${plural(count, "command", "commands")}`,
  search: (count) => `Searched the web ${plural(count, "time", "times")}`,
  "code-search": (count) => `Searched code ${plural(count, "time", "times")}`,
  other: (count) => `Used ${plural(count, "tool", "tools")}`,
};

const toolGroupActionLabel = (action: ToolAction, count: number): string =>
  ACTION_LABELS[action](count);

const ACTION_PRIORITY: Readonly<Record<ToolAction, number>> = {
  command: 0,
  edit: 0,
  read: 1,
  search: 1,
  "code-search": 1,
  other: 2,
};

const summaryActionPriority = (action: ToolAction): number =>
  ACTION_PRIORITY[action];

const joinNames = (names: ReadonlyArray<string>): string => {
  if (names.length < 2) {
    return names[0] ?? "";
  }

  if (names.length === 2) {
    return names.join(" and ");
  }

  return `${names.slice(0, -1).join(", ")}, and ${names.at(-1) ?? ""}`;
};

export interface ToolGroupSummary {
  readonly summary: string;
  readonly hasFailure: boolean;
}

export const summarizeToolGroup = (
  entries: ReadonlyArray<WorkEntry>
): ToolGroupSummary => {
  const toolEntries = entries.filter((entry) => entry.kind !== "reasoning");

  if (entries.length > 0 && toolEntries.length === 0) {
    return {
      summary:
        entries.length === 1 ? "Thought" : `Thought (×${entries.length})`,
      hasFailure: false,
    };
  }

  const groups = new Map<ToolAction, Array<WorkEntry>>();
  const sources = new Map<string, ToolSource>();
  let sourcedCount = 0;

  for (const entry of toolEntries) {
    if (Option.isSome(entry.source)) {
      sources.set(entry.source.value.key, entry.source.value);
      sourcedCount += 1;
      continue;
    }

    const action = toolGroupAction(entry);
    const group = groups.get(action);

    if (group === undefined) {
      groups.set(action, [entry]);
    } else {
      group.push(entry);
    }
  }

  const summaries = [...groups].map(([action, group], index) => ({
    index,
    count: group.length,
    priority: summaryActionPriority(action),
    label: toolGroupActionLabel(action, toolGroupActionCount(action, group)),
    failedCount: group.filter(workEntryIndicatesToolFailure).length,
  }));

  const selected = summaries
    .toSorted((a, b) => a.priority - b.priority || a.index - b.index)
    .slice(0, 2)
    .toSorted((a, b) => a.index - b.index);

  const labels = selected.map(({ label }) => label);

  if (sources.size > 0) {
    const names = [
      ...new Set([...sources.values()].map((source) => source.name)),
    ];

    labels.unshift(
      `Used ${joinNames(names)} ${names.length === 1 ? "integration" : "integrations"}`
    );
  }

  const remainingCount =
    toolEntries.length -
    sourcedCount -
    selected.reduce((count, group) => count + group.count, 0);

  if (remainingCount > 0) {
    labels.push(
      `Performed ${remainingCount} other ${remainingCount === 1 ? "action" : "actions"}`
    );
  }

  const sentence = labels.map((label, index) =>
    index === 0 ? label : label.charAt(0).toLowerCase() + label.slice(1)
  );

  return {
    summary:
      sentence.length < 3
        ? sentence.join(" and ")
        : `${sentence.slice(0, -1).join(", ")}, and ${sentence.at(-1) ?? ""}`,
    hasFailure:
      summaries.some((group) => group.failedCount > 0) ||
      toolEntries.some(
        (entry) =>
          Option.isSome(entry.source) && workEntryIndicatesToolFailure(entry)
      ),
  };
};

export const toolGroupSummaryKind = (
  entries: ReadonlyArray<WorkEntry>
): ToolGroupSummaryKind => {
  const toolEntries = entries.filter((entry) => entry.kind !== "reasoning");

  if (entries.length > 0 && toolEntries.length === 0) {
    return "reasoning";
  }

  if (
    toolEntries.length > 0 &&
    toolEntries.every((entry) => Option.isSome(entry.source))
  ) {
    return "dynamic-tool";
  }

  const actions = new Set(toolEntries.map(toolGroupAction));
  const [only] = actions;

  return actions.size === 1 && only !== undefined ? only : "mixed";
};

const ENV_ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=\S*$/u;

const WRAPPERS: ReadonlySet<string> = new Set([
  "env",
  "sudo",
  "time",
  "command",
  "exec",
  "nohup",
]);

export const commandDisplayText = (command: string): string => {
  const lines = command
    .trim()
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");

  const [first = ""] = lines;

  return lines.length > 1 ? `${first} …` : first;
};

export const commandProgramName = (command: string): Option.Option<string> => {
  let rest = command.trim();
  const cdPrefix = /^cd\s+\S+\s*&&\s*/u.exec(rest);

  if (cdPrefix !== null) {
    rest = rest.slice(cdPrefix[0].length);
  }

  const words = rest.split(/\s+/u).filter((word) => word !== "");

  for (const word of words) {
    if (
      ENV_ASSIGNMENT.test(word) ||
      WRAPPERS.has(word) ||
      word.startsWith("-")
    ) {
      continue;
    }

    const program = word.replaceAll(/^["'(]+|["');|&]+$/gu, "");
    const base = program.split("/").at(-1) ?? program;

    return base === "" ? Option.none() : Option.some(base);
  }

  return Option.none();
};

export const formatReadToolLabel = (path: string, extraCount = 0): string => {
  const trimmed = path.trim();
  const suffix = extraCount > 0 ? ` +${extraCount} more` : "";

  return trimmed === "" ? `Read file${suffix}` : `Read ${trimmed}${suffix}`;
};

export const formatWorkspaceRelativePath = (
  path: string,
  workspaceRoot: Option.Option<string>
): string =>
  Option.match(workspaceRoot, {
    onNone: () => path,
    onSome: (root) => {
      const base = root.replace(/\/+$/u, "");

      return path.startsWith(`${base}/`) ? path.slice(base.length + 1) : path;
    },
  });

const oneLine = (text: string) => text.trim().replaceAll(/\s+/gu, " ");

const capitalize = (text: string) =>
  `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

const CAIRN_TOOL_LABELS = new Map([
  ["workflow_plan", "Planned a workflow"],
  ["ask_user", "Asked you"],
  ["ask_parent", "Asked the parent"],
  ["subagent_spawn", "Proposed a subagent"],
  ["subagent_send", "Messaged a subagent"],
  ["subagent_stop", "Stopped a subagent"],
  ["subagent_reply", "Answered a subagent"],
  ["subagent_status", "Checked on subagents"],
  ["report", "Reported back"],
  ["submit_result", "Handed in the result"],
  ["goal_criteria", "Set the goal's criteria"],
  ["goal_check", "Checked a criterion"],
  ["budget_raise", "Asked to raise the budget"],
  ["models", "Listed the models"],
]);

export const workEntryDisplayLabel = (
  entry: WorkEntry,
  workspaceRoot: Option.Option<string>
): string => {
  if (entry.kind === "reasoning") {
    return Option.match(entry.detail, {
      onNone: () => "Thought",
      onSome: (detail) => oneLine(detail) || "Thought",
    });
  }

  if (entry.kind !== "tool") {
    return Option.getOrElse(entry.detail, () => "Error");
  }

  if (Option.isSome(entry.command)) {
    return commandDisplayText(entry.command.value);
  }

  const [firstRead] = entry.readPaths;

  if (entry.action === "read" && firstRead !== undefined) {
    return formatReadToolLabel(
      formatWorkspaceRelativePath(firstRead, workspaceRoot),
      entry.readPaths.length - 1
    );
  }

  const [firstChanged] = entry.changedFiles;

  if (firstChanged !== undefined) {
    const path = formatWorkspaceRelativePath(firstChanged, workspaceRoot);

    return entry.changedFiles.length === 1
      ? path
      : `${path} +${entry.changedFiles.length - 1} more`;
  }

  const name = Option.getOrElse(entry.toolName, () => "tool");

  if (entry.action === "code-search") {
    return Option.match(entry.detail, {
      onNone: () => capitalize(normalizeCompactToolLabel(name)),
      onSome: (detail) =>
        name === "ls"
          ? `Listed ${oneLine(detail)}`
          : `Searched ${oneLine(detail)}`,
    });
  }

  if (Option.isSome(entry.source)) {
    return `${capitalize(entry.source.value.name)}: ${name.replace(/^executor[_.]/u, "")}`;
  }

  if (name === "codemode") {
    return "Ran a script";
  }

  return (
    CAIRN_TOOL_LABELS.get(name) ?? capitalize(normalizeCompactToolLabel(name))
  );
};

export const singleToolCallLabel = (
  entry: WorkEntry,
  workspaceRoot: Option.Option<string>
): string =>
  entry.kind === "tool" && entry.action === "edit"
    ? summarizeToolGroup([entry]).summary
    : workEntryDisplayLabel(entry, workspaceRoot);

const SETTLED_VERBS: Readonly<Record<WorkStatus, string>> = {
  inProgress: "Running",
  completed: "Ran",
  failed: "Failed",
  stopped: "Stopped",
};

export const liveWorkEntryLabel = (
  entry: WorkEntry,
  workspaceRoot: Option.Option<string>,
  active: boolean
): string => {
  const inProgress =
    entry.status === "inProgress" ||
    (active && entry.status !== "failed" && entry.status !== "stopped");

  if (entry.kind === "reasoning") {
    return Option.match(entry.detail, {
      onNone: () => (inProgress ? "Thinking" : "Thought"),
      onSome: (detail) =>
        oneLine(detail) || (inProgress ? "Thinking" : "Thought"),
    });
  }

  if (Option.isSome(entry.command)) {
    const verb = inProgress ? "Running" : SETTLED_VERBS[entry.status];

    return `${verb} ${Option.getOrElse(commandProgramName(entry.command.value), () => "command")}`;
  }

  return workEntryDisplayLabel(entry, workspaceRoot);
};

export const liveThoughtLine = (markdown: string): string => {
  const heading = /^\s*\*\*(?<heading>[^*\r\n]+)\*\*[ \t]*\r?(?:\n|$)/u.exec(
    markdown
  )?.groups?.heading;

  const text = (heading ?? markdown)
    .replaceAll(/!?\[(?<label>[^\]]*)\]\([^)]*\)/gu, "$<label>")
    .replaceAll(/^[ \t]*(?:#{1,6}|[-*+]|\d+\.)[ \t]+/gmu, "")
    .replaceAll(/`+|\*\*|~~/gu, "")
    .replaceAll(
      /(?<before>^|[^\w*])[*_](?<inner>[^*_\n]+)[*_](?![\w*])/gu,
      "$<before>$<inner>"
    )
    .replaceAll(/\s+/gu, " ")
    .trim();

  if (heading !== undefined) {
    return text;
  }

  const end = /[.?!]["'”’)]?(?=\s)/u.exec(text);

  return end === null ? text : text.slice(0, end.index + end[0].length);
};
