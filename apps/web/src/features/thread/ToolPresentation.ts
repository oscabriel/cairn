import { Array as Arr, Option, Predicate } from "effect";
import type { Schema } from "effect";

import type { IconName } from "../../kit/Icons.ts";
import { recentCache } from "./RecentCache.ts";
import { formatElapsed } from "./TimeFormat.ts";

export type ToolKind =
  | "read"
  | "edit"
  | "command"
  | "search"
  | "web"
  | "agent"
  | "code"
  | "tool"
  | "thinking";

const KIND_BY_NAME: Readonly<Record<string, ToolKind>> = {
  read_file: "read",
  read: "read",
  view: "read",
  notebookread: "read",
  ls: "read",
  write_file: "edit",
  edit_file: "edit",
  write: "edit",
  edit: "edit",
  multiedit: "edit",
  notebookedit: "edit",
  apply_patch: "edit",
  bash: "command",
  shell: "command",
  exec: "command",
  bashoutput: "command",
  killshell: "command",
  glob: "search",
  grep: "search",
  find: "search",
  search: "search",
  toolsearch: "search",
  websearch: "web",
  webfetch: "web",
  web_search: "web",
  web_fetch: "web",
  fetch: "web",
  spawn_subagent: "agent",
  subagent: "agent",
  agent: "agent",
  task: "agent",
  codemode: "code",
  workflow_plan: "code",
  html_preview: "read",
  html_render: "tool",
};

export const toolKindOf = (name: string): ToolKind => {
  const lowered = name.toLowerCase();
  const known = KIND_BY_NAME[lowered];

  if (known !== undefined) {
    return known;
  }

  const tail = lowered.split("__").at(-1) ?? lowered;

  if (/read|get|list|view|open/u.test(tail)) {
    return "read";
  }

  if (/write|edit|update|create|patch|delete/u.test(tail)) {
    return "edit";
  }

  if (/search|grep|find|query/u.test(tail)) {
    return "search";
  }

  return /fetch|browse|http|url|web/u.test(tail) ? "web" : "tool";
};

export const TOOL_ICON: Readonly<Record<ToolKind, IconName>> = {
  read: "Eye",
  edit: "FilePen",
  command: "SquareTerminal",
  search: "Search",
  web: "Globe",
  agent: "Bot",
  code: "Code2",
  tool: "Wrench",
  thinking: "Lightbulb",
};

export const KIND_NOUN: Readonly<Record<ToolKind, readonly [string, string]>> =
  {
    read: ["read", "reads"],
    edit: ["edit", "edits"],
    command: ["command", "commands"],
    search: ["search", "searches"],
    web: ["web call", "web calls"],
    agent: ["agent", "agents"],
    code: ["script", "scripts"],
    tool: ["tool call", "tool calls"],
    thinking: ["thought", "thoughts"],
  };

const TALLY_ORDER: ReadonlyArray<ToolKind> = [
  "edit",
  "read",
  "command",
  "search",
  "web",
  "agent",
  "code",
  "tool",
];

interface JsonRecord {
  readonly [key: string]: Schema.Json;
}

const isJsonRecord = (value: Schema.Json): value is JsonRecord =>
  Predicate.isObject(value) && !Arr.isArray(value);

const recordOf = (args: Schema.Json): JsonRecord =>
  isJsonRecord(args) ? args : {};

export const stringArg = (
  args: Schema.Json,
  ...names: ReadonlyArray<string>
): Option.Option<string> => {
  const record = recordOf(args);

  for (const name of names) {
    const value = record[name];

    if (Predicate.isString(value) && value !== "") {
      return Option.some(value);
    }
  }

  return Option.none();
};

export const numberArg = (
  args: Schema.Json,
  ...names: ReadonlyArray<string>
): Option.Option<number> => {
  const record = recordOf(args);

  for (const name of names) {
    const value = record[name];

    if (Predicate.isNumber(value) && Number.isFinite(value)) {
      return Option.some(value);
    }
  }

  return Option.none();
};

export const PATH_ARGS: ReadonlyArray<string> = [
  "path",
  "file_path",
  "filePath",
  "notebook_path",
  "file",
];

export interface DiffStat {
  readonly additions: number;
  readonly deletions: number;
}

export type DiffLineKind = "context" | "added" | "removed";

export interface DiffLine {
  readonly kind: DiffLineKind;
  readonly text: string;
  readonly oldLine: Option.Option<number>;
  readonly newLine: Option.Option<number>;
}

export const DIFF_CELL_LIMIT = 4_000_000;

const splitText = (text: string): ReadonlyArray<string> =>
  text === "" ? [] : text.replace(/\n$/u, "").split("\n");

const commonEdges = (
  before: ReadonlyArray<string>,
  after: ReadonlyArray<string>
): { readonly head: number; readonly tail: number } => {
  let head = 0;

  while (
    head < before.length &&
    head < after.length &&
    before[head] === after[head]
  ) {
    head += 1;
  }

  let tail = 0;

  while (
    tail < before.length - head &&
    tail < after.length - head &&
    before[before.length - 1 - tail] === after[after.length - 1 - tail]
  ) {
    tail += 1;
  }

  return { head, tail };
};

const lcsDiff = (
  before: ReadonlyArray<string>,
  after: ReadonlyArray<string>
): ReadonlyArray<DiffLineKind> => {
  const rows = before.length;
  const cols = after.length;

  if (rows * cols > DIFF_CELL_LIMIT) {
    return [
      ...before.map((): DiffLineKind => "removed"),
      ...after.map((): DiffLineKind => "added"),
    ];
  }

  const table: Array<Uint32Array> = Array.from(
    { length: rows + 1 },
    () => new Uint32Array(cols + 1)
  );

  for (let row = rows - 1; row >= 0; row -= 1) {
    const current = table[row] ?? new Uint32Array(cols + 1);
    const below = table[row + 1] ?? new Uint32Array(cols + 1);

    for (let col = cols - 1; col >= 0; col -= 1) {
      current[col] =
        before[row] === after[col]
          ? (below[col + 1] ?? 0) + 1
          : Math.max(below[col] ?? 0, current[col + 1] ?? 0);
    }
  }

  const kinds: Array<DiffLineKind> = [];
  let row = 0;
  let col = 0;

  while (row < rows && col < cols) {
    if (before[row] === after[col]) {
      kinds.push("context");
      row += 1;
      col += 1;
    } else if ((table[row + 1]?.[col] ?? 0) >= (table[row]?.[col + 1] ?? 0)) {
      kinds.push("removed");
      row += 1;
    } else {
      kinds.push("added");
      col += 1;
    }
  }

  while (row < rows) {
    kinds.push("removed");
    row += 1;
  }

  while (col < cols) {
    kinds.push("added");
    col += 1;
  }

  return kinds;
};

export const diffLines = (
  oldText: string,
  newText: string
): ReadonlyArray<DiffLine> => {
  const before = splitText(oldText);
  const after = splitText(newText);
  const { head, tail } = commonEdges(before, after);
  const middle = lcsDiff(
    before.slice(head, before.length - tail),
    after.slice(head, after.length - tail)
  );
  const kinds: ReadonlyArray<DiffLineKind> = [
    ...Array.from({ length: head }, (): DiffLineKind => "context"),
    ...middle,
    ...Array.from({ length: tail }, (): DiffLineKind => "context"),
  ];
  const lines: Array<DiffLine> = [];
  let oldIndex = 0;
  let newIndex = 0;

  for (const kind of kinds) {
    if (kind === "removed") {
      lines.push({
        kind,
        text: before[oldIndex] ?? "",
        oldLine: Option.some(oldIndex + 1),
        newLine: Option.none(),
      });
      oldIndex += 1;
    } else if (kind === "added") {
      lines.push({
        kind,
        text: after[newIndex] ?? "",
        oldLine: Option.none(),
        newLine: Option.some(newIndex + 1),
      });
      newIndex += 1;
    } else {
      lines.push({
        kind,
        text: after[newIndex] ?? "",
        oldLine: Option.some(oldIndex + 1),
        newLine: Option.some(newIndex + 1),
      });
      oldIndex += 1;
      newIndex += 1;
    }
  }

  return lines;
};

export const diffStatOf = (oldText: string, newText: string): DiffStat => {
  let additions = 0;
  let deletions = 0;

  for (const line of diffLines(oldText, newText)) {
    if (line.kind === "added") {
      additions += 1;
    } else if (line.kind === "removed") {
      deletions += 1;
    }
  }

  return { additions, deletions };
};

export const DIFF_STAT_CACHE_LIMIT = 300;

const diffStatCache = recentCache<DiffStat>(DIFF_STAT_CACHE_LIMIT);

export const diffStatCacheSize = (): number => diffStatCache.size();

const cachedDiffStat = (oldText: string, newText: string): DiffStat =>
  diffStatCache.get(`${oldText}\u0000${newText}`, () =>
    diffStatOf(oldText, newText)
  );

export const editDiffStat = (
  name: string,
  args: Schema.Json
): Option.Option<DiffStat> => {
  const lowered = name.toLowerCase();

  if (lowered === "edit_file" || lowered === "edit") {
    return Option.map(stringArg(args, "oldText", "old_string"), (oldText) =>
      cachedDiffStat(
        oldText,
        Option.getOrElse(stringArg(args, "newText", "new_string"), () => "")
      )
    );
  }

  if (lowered === "write_file" || lowered === "write") {
    return Option.map(stringArg(args, "content"), (content) => ({
      additions: splitText(content).length,
      deletions: 0,
    }));
  }

  return Option.none();
};

const firstLine = (text: string): string => {
  const line = text.trim().split("\n")[0] ?? "";

  return line.length > 120 ? `${line.slice(0, 117)}...` : line;
};

export const programOf = (command: string): string => {
  const program = command
    .trim()
    .split(/\s+/u)
    .find((word) => !/^\w+=/u.test(word) && word !== "sudo" && word !== "env");

  return program?.split("/").at(-1) ?? "command";
};

const readRange = (args: Schema.Json): string =>
  Option.match(numberArg(args, "offset"), {
    onNone: () => "",
    onSome: (offset) =>
      Option.match(numberArg(args, "limit"), {
        onNone: () => ` L${String(offset)}`,
        onSome: (limit) => ` L${String(offset)}-${String(offset + limit - 1)}`,
      }),
  });

export const humanToolName = (name: string): string => {
  const tail = name.includes("__") ? (name.split("__").at(-1) ?? name) : name;
  const spaced = tail
    .replaceAll(/(?<lower>[a-z])(?<upper>[A-Z])/gu, "$<lower> $<upper>")
    .replaceAll(/[_-]+/gu, " ")
    .trim();

  return spaced === ""
    ? name
    : `${spaced.charAt(0).toUpperCase()}${spaced.slice(1)}`;
};

const primaryArgOf = (args: Schema.Json): Option.Option<string> => {
  const record = recordOf(args);

  for (const value of Object.values(record)) {
    if (Predicate.isString(value) && value.trim() !== "") {
      return Option.some(firstLine(value));
    }
  }

  return Option.none();
};

export interface ToolSettlement {
  readonly text: string;
  readonly isError: boolean;
}

const countLines = (text: string): number =>
  text.trim() === "" ? 0 : text.trim().split("\n").length;

export const isNoMatches = (text: string): boolean =>
  /^(?:No matches\.?|No files? (?:found|matched)\.?)$/u.test(text.trim());

const globCount = (settled: Option.Option<ToolSettlement>): string =>
  Option.match(settled, {
    onNone: () => "",
    onSome: ({ isError, text }) => {
      if (isError) {
        return "";
      }

      const count = isNoMatches(text) ? 0 : countLines(text);

      if (count === 0) {
        return " · no files";
      }

      return ` · ${String(count)} ${count === 1 ? "file" : "files"}`;
    },
  });

const grepCount = (settled: Option.Option<ToolSettlement>): string =>
  Option.match(settled, {
    onNone: () => "",
    onSome: ({ isError, text }) => {
      if (isError) {
        return "";
      }

      const matches = isNoMatches(text) ? 0 : countLines(text);

      return ` · ${matches === 0 ? "no" : String(matches)} ${matches === 1 ? "match" : "matches"}`;
    },
  });

type Summarizer = (
  args: Schema.Json,
  settled: Option.Option<ToolSettlement>,
  running: boolean
) => string;

const pathOf = (args: Schema.Json): string =>
  Option.getOrElse(stringArg(args, ...PATH_ARGS), () => "a file");

const readSummary: Summarizer = (args) =>
  `Read ${pathOf(args)}${readRange(args)}`;

const writeSummary: Summarizer = (args) => `Wrote ${pathOf(args)}`;

const editSummary: Summarizer = (args) => `Edited ${pathOf(args)}`;

const bashSummary: Summarizer = (args, _settled, running) => {
  const command = Option.getOrElse(stringArg(args, "command"), () => "");

  return running ? `Running ${programOf(command)}` : `$ ${firstLine(command)}`;
};

const globSummary: Summarizer = (args, settled) =>
  `Glob ${Option.getOrElse(stringArg(args, "pattern"), () => "")}${globCount(settled)}`;

const grepSummary: Summarizer = (args, settled) => {
  const pattern = Option.getOrElse(stringArg(args, "pattern"), () => "");
  const where = Option.match(stringArg(args, "path"), {
    onNone: () => "",
    onSome: (shown) => ` in ${shown}`,
  });

  return `Search "${pattern}"${where}${grepCount(settled)}`;
};

const agentSummary: Summarizer = (args) =>
  Option.match(
    stringArg(args, "description", "title", "name", "brief", "prompt"),
    {
      onNone: () => "Start a subagent",
      onSome: (description) => `Subagent: ${firstLine(description)}`,
    }
  );

const webSearchSummary: Summarizer = (args) =>
  `Search the web for "${Option.getOrElse(stringArg(args, "query"), () => "")}"`;

const fetchSummary: Summarizer = (args) =>
  `Fetch ${Option.getOrElse(stringArg(args, "url"), () => "a page")}`;

const htmlPreviewSummary: Summarizer = (_args, _settled, running) =>
  running ? "Previewing HTML" : "Previewed HTML";

const htmlRenderSummary: Summarizer = (args, _settled, running) => {
  const title = Option.getOrElse(stringArg(args, "title"), () => "a page");

  return `${running ? "Rendering" : "Rendered"} "${firstLine(title)}"`;
};

const SUMMARIZERS: Readonly<Record<string, Summarizer>> = {
  html_preview: htmlPreviewSummary,
  html_render: htmlRenderSummary,
  read_file: readSummary,
  read: readSummary,
  write_file: writeSummary,
  write: writeSummary,
  edit_file: editSummary,
  edit: editSummary,
  multiedit: editSummary,
  bash: bashSummary,
  shell: bashSummary,
  glob: globSummary,
  grep: grepSummary,
  codemode: () => "Run workflow script",
  workflow_plan: () => "Plan a workflow",
  spawn_subagent: agentSummary,
  subagent: agentSummary,
  agent: agentSummary,
  task: agentSummary,
  ask_user: () => "Ask you",
  propose_goal: () => "Propose a goal",
  models: () => "List models",
  websearch: webSearchSummary,
  web_search: webSearchSummary,
  webfetch: fetchSummary,
  web_fetch: fetchSummary,
  fetch: fetchSummary,
};

export const toolSummary = (
  name: string,
  args: Schema.Json,
  settled: Option.Option<ToolSettlement>,
  running: boolean
): string => {
  const summarize = SUMMARIZERS[name.toLowerCase()];

  if (summarize !== undefined) {
    return summarize(args, settled, running);
  }

  return Option.match(primaryArgOf(args), {
    onNone: () => humanToolName(name),
    onSome: (primary) => `${humanToolName(name)} ${primary}`,
  });
};

export interface WorkTallyItem {
  readonly kind: ToolKind;
  readonly durationMs: Option.Option<number>;
}

export const tallyLabel = (items: ReadonlyArray<WorkTallyItem>): string => {
  const counts = new Map<ToolKind, number>();

  for (const item of items) {
    if (item.kind !== "thinking") {
      counts.set(item.kind, (counts.get(item.kind) ?? 0) + 1);
    }
  }

  return TALLY_ORDER.flatMap((kind) => {
    const count = counts.get(kind) ?? 0;

    if (count === 0) {
      return [];
    }

    const [one, many] = KIND_NOUN[kind];

    return [`${String(count)} ${count === 1 ? one : many}`];
  }).join(" · ");
};

export const foldLabel = (
  durationMs: Option.Option<number>,
  items: ReadonlyArray<WorkTallyItem>,
  stopped: boolean
): string => {
  const head = Option.match(durationMs, {
    onNone: () => (stopped ? "You stopped this turn" : "Worked"),
    onSome: (ms) =>
      stopped
        ? `You stopped after ${formatElapsed(ms)}`
        : `Worked for ${formatElapsed(ms)}`,
  });
  const tally = tallyLabel(items);

  return tally === "" ? head : `${head} · ${tally}`;
};

export interface TraceSegment {
  readonly kind: ToolKind;
  readonly durationMs: number;
  readonly share: number;
}

export const traceSegments = (
  items: ReadonlyArray<WorkTallyItem>
): ReadonlyArray<TraceSegment> => {
  const timed = items.flatMap((item) =>
    Option.match(item.durationMs, {
      onNone: () => [],
      onSome: (durationMs) =>
        durationMs > 0 ? [{ kind: item.kind, durationMs }] : [],
    })
  );

  if (timed.length < 2) {
    return [];
  }

  const total = timed.reduce((sum, item) => sum + item.durationMs, 0);

  return timed.map((item) => ({
    kind: item.kind,
    durationMs: item.durationMs,
    share: total === 0 ? 0 : item.durationMs / total,
  }));
};
