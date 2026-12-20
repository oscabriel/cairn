import { shownHandTitle } from "@cairn/domain/HandStatus";
import { PROPOSE_PLAN_TOOL, TODO_WRITE_TOOL } from "@cairn/domain/PlanTools";
import {
  ASK_PARENT_TOOL,
  ASK_USER_TOOL,
  MODELS_TOOL,
  REPORT_TOOL,
  SUBAGENT_LOCATIONS_TOOL,
  SUBAGENT_REPLY_TOOL,
  SUBAGENT_SEND_TOOL,
  SUBAGENT_SPAWN_TOOL,
  SUBAGENT_STATUS_TOOL,
  SUBAGENT_STOP_TOOL,
} from "@cairn/domain/SubagentTools";
import type {
  AskParentStatus,
  AskUserStatus,
  SendDelivery,
  SubagentHandSide,
} from "@cairn/domain/SubagentTools";
import { HAND_COMMAND_TOOL, HAND_EDIT_TOOL } from "@cairn/domain/Types";
import type { ReportStatus } from "@cairn/domain/Types";
import { Array as Arr, Option, Predicate } from "effect";
import type { Schema } from "effect";

import type { IconName } from "../../kit/Icons.ts";
import { sideStandingOf } from "../HandStanding.ts";
import { machineTitleOr } from "../machines/MachinePlace.ts";
import { proposedPlanOf, todoItemsOf, todoTally } from "./PlanArtifacts.ts";
import { recentCache } from "./RecentCache.ts";
import { formatElapsed } from "./TimeFormat.ts";
import type { DelegationDetails } from "./TranscriptParse.ts";
import { searchResultsOf } from "./WebSearchResults.ts";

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
  [HAND_COMMAND_TOOL]: "command",
  [HAND_EDIT_TOOL]: "edit",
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
  [SUBAGENT_SPAWN_TOOL]: "agent",
  [SUBAGENT_SEND_TOOL]: "tool",
  [SUBAGENT_STATUS_TOOL]: "tool",
  [SUBAGENT_STOP_TOOL]: "tool",
  [SUBAGENT_REPLY_TOOL]: "tool",
  [SUBAGENT_LOCATIONS_TOOL]: "tool",
  [MODELS_TOOL]: "tool",
  [ASK_PARENT_TOOL]: "tool",
  [REPORT_TOOL]: "tool",
  subagent: "agent",
  agent: "agent",
  task: "agent",
  codemode: "code",
  workflow_plan: "code",
  html_preview: "read",
  html_render: "tool",
  [PROPOSE_PLAN_TOOL]: "tool",
  [TODO_WRITE_TOOL]: "tool",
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
  readonly delegation: Option.Option<DelegationDetails>;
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

export type ChildTitles = (threadId: string) => Option.Option<string>;

export const NO_CHILD_TITLES: ChildTitles = () => Option.none();

type Summarizer = (
  args: Schema.Json,
  settled: Option.Option<ToolSettlement>,
  running: boolean,
  childTitles: ChildTitles
) => string;

const pathOf = (args: Schema.Json): string =>
  Option.getOrElse(stringArg(args, ...PATH_ARGS), () => "a file");

const readSummary: Summarizer = (args) =>
  `Read ${pathOf(args)}${readRange(args)}`;

const writeSummary: Summarizer = (args) => `Wrote ${pathOf(args)}`;

const editSummary: Summarizer = (args) => `Edited ${pathOf(args)}`;

const handEditSummary: Summarizer = (args, settled, running) =>
  `${verb(phaseOf(settled, running), { running: "Proposed edit to", done: "Edited", attempted: "Did not edit" })} ${pathOf(args)}`;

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

type CallPhase = "running" | "done" | "attempted";

const phaseOf = (
  settled: Option.Option<ToolSettlement>,
  running: boolean
): CallPhase => {
  if (running) {
    return "running";
  }

  return Option.exists(settled, (shown) => !shown.isError)
    ? "done"
    : "attempted";
};

const verb = (
  phase: CallPhase,
  forms: Readonly<Record<CallPhase, string>>
): string => forms[phase];

const delegationOfSettled = (
  settled: Option.Option<ToolSettlement>
): Option.Option<DelegationDetails> =>
  Option.flatMap(settled, (shown) =>
    shown.isError ? Option.none() : shown.delegation
  );

const quoted = (title: string): string => `"${firstLine(title)}"`;

const childNameOf = (...known: ReadonlyArray<Option.Option<string>>): string =>
  Option.match(Option.firstSomeOf(known), {
    onNone: () => "a subagent",
    onSome: (title) => `subagent ${quoted(title)}`,
  });

const modelShortName = (spec: string): string =>
  spec.split("/").slice(1).join("/") || spec;

const spawnSummary: Summarizer = (args, settled, running) => {
  const delegated = Option.flatMap(delegationOfSettled(settled), (shown) =>
    shown._tag === "Spawn" ? Option.some(shown.details) : Option.none()
  );
  const title = Option.orElse(
    Option.map(delegated, (details) => details.title),
    () => stringArg(args, "title")
  );
  const named = Option.map(stringArg(args, "model"), (spec) =>
    Option.getOrElse(
      Option.flatMap(
        delegated,
        (details): Option.Option<string> => details.model
      ),
      () => spec
    )
  );
  const hand = Option.flatMap(delegated, (details): Option.Option<string> =>
    Option.orElse(
      Option.filter(
        Option.map(details.handTitle, shownHandTitle),
        (shown) => shown !== ""
      ),
      () => Option.map(details.place, (place) => place.hand)
    )
  );
  const onAMachine = Option.isSome(stringArg(args, "hand"));
  const phase = phaseOf(settled, running);
  const head = Option.match(title, {
    onNone: () =>
      verb(phase, {
        running: "Starting a subagent",
        done: "Started a subagent",
        attempted: "Start a subagent",
      }),
    onSome: (shown) =>
      `${verb(phase, { running: "Starting", done: "Started", attempted: "Start" })} subagent ${quoted(shown)}`,
  });

  return Option.match(
    Option.orElse(hand, () =>
      onAMachine ? Option.none() : Option.map(named, modelShortName)
    ),
    {
      onNone: () => head,
      onSome: (where) => `${head} on ${where}`,
    }
  );
};

const SEND_DELIVERY: Readonly<Record<SendDelivery, string>> = {
  started: "",
  queued: " · queued",
  steered: " · steered",
  restarted: " · restarted",
};

const sideNameOf = ({ hand, title }: SubagentHandSide): string =>
  machineTitleOr(hand, title);

const onSide = (side: Option.Option<SubagentHandSide>): string =>
  Option.match(side, {
    onNone: () => "",
    onSome: (known) => ` on ${sideNameOf(known)}`,
  });

const sideWord = (side: Option.Option<SubagentHandSide>): string =>
  Option.match(Option.flatMap(side, sideStandingOf), {
    onNone: () => "",
    onSome: ({ word }) => ` · ${word.toLowerCase()}`,
  });

const sendSummary: Summarizer = (args, settled, running, childTitles) => {
  const delegated = Option.flatMap(delegationOfSettled(settled), (shown) =>
    shown._tag === "Send" ? Option.some(shown.details) : Option.none()
  );
  const childId = Option.orElse(
    Option.map(delegated, (details): string => details.childThreadId),
    () => stringArg(args, "thread_id")
  );
  const name = childNameOf(
    Option.flatMap(delegated, (details) => details.title),
    Option.flatMap(childId, childTitles)
  );
  const head = verb(phaseOf(settled, running), {
    running: "Messaging",
    done: "Messaged",
    attempted: "Message",
  });
  const delivery = Option.match(delegated, {
    onNone: () => "",
    onSome: (details) => SEND_DELIVERY[details.delivery],
  });
  const side = Option.flatMap(delegated, ({ onHand }) => onHand);

  return `${head} ${name}${onSide(side)}${delivery}${sideWord(side)}`;
};

const stopSummary: Summarizer = (args, settled, running, childTitles) => {
  const delegated = Option.flatMap(delegationOfSettled(settled), (shown) =>
    shown._tag === "Stop" ? Option.some(shown.details) : Option.none()
  );
  const childId = Option.orElse(
    Option.map(delegated, (details): string => details.childThreadId),
    () => stringArg(args, "thread_id")
  );
  const name = childNameOf(
    Option.flatMap(delegated, (details) => details.title),
    Option.flatMap(childId, childTitles)
  );

  const side = Option.flatMap(delegated, ({ onHand }) => onHand);

  if (Option.exists(delegated, (details) => details.alreadyStopped)) {
    return Option.match(side, {
      onNone: () =>
        `${name.charAt(0).toUpperCase()}${name.slice(1)} had already stopped`,
      onSome: () =>
        `${name.charAt(0).toUpperCase()}${name.slice(1)}${onSide(side)} was not running${sideWord(side)}`,
    });
  }

  const asked = Option.flatMap(delegated, ({ hand }) => hand);

  if (Option.isSome(asked)) {
    return `Asked ${Option.match(side, { onNone: (): string => asked.value, onSome: sideNameOf })} to stop ${name} · not confirmed yet`;
  }

  return `${verb(phaseOf(settled, running), { running: "Stopping", done: "Stopped", attempted: "Stop" })} ${name}`;
};

const replySummary: Summarizer = (_args, settled, running, childTitles) => {
  const delegated = Option.flatMap(delegationOfSettled(settled), (shown) =>
    shown._tag === "Reply" ? Option.some(shown.details) : Option.none()
  );
  const name = childNameOf(
    Option.flatMap(delegated, (details) => childTitles(details.childThreadId))
  );

  return `${verb(phaseOf(settled, running), { running: "Answering", done: "Answered", attempted: "Answer" })} ${name}`;
};

const plural = (count: number, one: string, many: string): string =>
  `${String(count)} ${count === 1 ? one : many}`;

const statusSummary: Summarizer = (args, settled, running, childTitles) => {
  const delegated = Option.flatMap(delegationOfSettled(settled), (shown) =>
    shown._tag === "Status" ? Option.some(shown.details) : Option.none()
  );
  const phase = phaseOf(settled, running);
  const head = verb(phase, {
    running: "Checking",
    done: "Checked",
    attempted: "Check",
  });
  const childId = Option.orElse(
    Option.flatMap(delegated, (details) => details.childThreadId),
    () => stringArg(args, "thread_id")
  );

  if (Option.isSome(childId)) {
    const line = Option.flatMap(delegated, ({ children }) =>
      Option.fromUndefinedOr(
        children.find((child) => child.childThreadId === childId.value)
      )
    );
    const side = Option.flatMap(line, ({ onHand }) => onHand);
    const name = childNameOf(
      Option.flatMap(line, ({ title }) => title),
      childTitles(childId.value)
    );

    return `${head} ${name}${onSide(side)}${sideWord(side)}`;
  }

  return Option.match(delegated, {
    onNone: () => `${head} subagents`,
    onSome: ({ activeCount, count }) => {
      if (count === 0) {
        return `${head} subagents · none yet`;
      }

      const working =
        activeCount > 0 ? ` · ${String(activeCount)} working` : "";

      return `${head} ${plural(count, "subagent", "subagents")}${working}`;
    },
  });
};

const modelsSummary: Summarizer = (args, settled, running) => {
  const delegated = Option.flatMap(delegationOfSettled(settled), (shown) =>
    shown._tag === "Models" ? Option.some(shown.details) : Option.none()
  );
  const filter = Option.orElse(
    Option.flatMap(delegated, (details) => details.filter),
    () => stringArg(args, "filter")
  );
  const matching = Option.match(filter, {
    onNone: () => "",
    onSome: (shown) => ` matching "${firstLine(shown)}"`,
  });

  return Option.match(delegated, {
    onNone: () =>
      `${verb(phaseOf(settled, running), { running: "Listing", done: "Listed", attempted: "List" })} models${matching}`,
    onSome: ({ count }) =>
      count === 0
        ? `No models${matching}`
        : `Listed ${plural(count, "model", "models")}${matching}`,
  });
};

const locationsSummary: Summarizer = (_args, settled, running) => {
  const delegated = Option.flatMap(delegationOfSettled(settled), (shown) =>
    shown._tag === "Locations" ? Option.some(shown.details) : Option.none()
  );
  const head = `${verb(phaseOf(settled, running), { running: "Checking", done: "Checked", attempted: "Check" })} where subagents can run`;

  return Option.match(delegated, {
    onNone: () => head,
    onSome: ({ hands }) =>
      hands.length === 0
        ? `${head} · only this brain`
        : `${head} · this brain and ${plural(hands.length, "machine", "machines")}`,
  });
};

const ASK_STATUS: Readonly<Record<AskParentStatus, string>> = {
  answered: " · answered",
  declined: " · declined",
  cancelled: " · cancelled",
  expired: " · expired",
};

const askParentSummary: Summarizer = (args, settled, running) => {
  const delegated = Option.flatMap(delegationOfSettled(settled), (shown) =>
    shown._tag === "AskParent" ? Option.some(shown.details) : Option.none()
  );
  const head = verb(phaseOf(settled, running), {
    running: "Asking the parent",
    done: "Asked the parent",
    attempted: "Ask the parent",
  });
  const question = Option.match(stringArg(args, "question"), {
    onNone: () => "",
    onSome: (shown) => `: ${firstLine(shown)}`,
  });
  const status = Option.match(delegated, {
    onNone: () => "",
    onSome: (details) => ASK_STATUS[details.status],
  });

  return `${head}${question}${status}`;
};

const ASK_USER_STATUS: Readonly<Record<AskUserStatus, string>> = {
  ...ASK_STATUS,
  asked: " · not waiting for the answer",
};

const askUserSummary: Summarizer = (args, settled, running) => {
  const asked = Option.flatMap(delegationOfSettled(settled), (shown) =>
    shown._tag === "AskUser" ? Option.some(shown.details) : Option.none()
  );
  const head = verb(phaseOf(settled, running), {
    running: "Asking you",
    done: "Asked you",
    attempted: "Ask you",
  });
  const question = Option.match(stringArg(args, "question"), {
    onNone: () => "",
    onSome: (shown) => `: ${firstLine(shown)}`,
  });
  const outcome = Option.match(asked, {
    onNone: () => "",
    onSome: (details) =>
      Option.match(details.answer, {
        onNone: () => ASK_USER_STATUS[details.status],
        onSome: (answer) => ` · you answered ${quoted(answer)}`,
      }),
  });

  return `${head}${question}${outcome}`;
};

const REPORT_HEAD: Readonly<Record<ReportStatus, string>> = {
  done: "Reported",
  partial: "Reported partial work",
  blocked: "Reported a blocker",
};

const reportSummary: Summarizer = (args, settled, running) => {
  const delegated = Option.flatMap(delegationOfSettled(settled), (shown) =>
    shown._tag === "Report" ? Option.some(shown.details) : Option.none()
  );
  const summary = Option.orElse(
    Option.map(delegated, (details) => details.summary),
    () => stringArg(args, "summary")
  );
  const phase = phaseOf(settled, running);
  const head = Option.match(delegated, {
    onNone: () =>
      verb(phase, {
        running: "Reporting",
        done: "Reported",
        attempted: "Report",
      }),
    onSome: (details) => REPORT_HEAD[details.status],
  });

  return Option.match(summary, {
    onNone: () => (phase === "attempted" ? `${head} to the parent` : head),
    onSome: (shown) => `${head}: ${firstLine(shown)}`,
  });
};

const webResultCount = (
  args: Schema.Json,
  settled: Option.Option<ToolSettlement>
): string =>
  Option.match(
    Option.flatMap(settled, ({ isError, text }) =>
      isError ? Option.none() : searchResultsOf(args, text)
    ),
    {
      onNone: () => "",
      onSome: ({ results }) =>
        ` · ${results.length === 0 ? "no" : String(results.length)} ${results.length === 1 ? "result" : "results"}`,
    }
  );

const webSearchSummary: Summarizer = (args, settled) =>
  `Search the web for "${Option.getOrElse(stringArg(args, "query"), () => "")}"${webResultCount(args, settled)}`;

const fetchSummary: Summarizer = (args) =>
  `Fetch ${Option.getOrElse(stringArg(args, "url"), () => "a page")}`;

const htmlPreviewSummary: Summarizer = (_args, _settled, running) =>
  running ? "Previewing HTML" : "Previewed HTML";

const htmlRenderSummary: Summarizer = (args, _settled, running) => {
  const title = Option.getOrElse(stringArg(args, "title"), () => "a page");

  return `${running ? "Rendering" : "Rendered"} "${firstLine(title)}"`;
};

const proposePlanSummary: Summarizer = (args, _settled, running) =>
  Option.match(proposedPlanOf(args), {
    onNone: () => (running ? "Proposing a plan" : "Propose a plan"),
    onSome: (plan) =>
      `${running ? "Proposing" : "Proposed"} a plan: ${quoted(plan.title)}`,
  });

const todoWriteSummary: Summarizer = (args) =>
  Option.match(todoItemsOf(args), {
    onNone: () => "Update the todo list",
    onSome: todoTally,
  });

const criteriaCountOf = (args: Schema.Json): Option.Option<number> => {
  const { criteria } = recordOf(args);

  return Arr.isArray(criteria) && criteria.length > 0
    ? Option.some(criteria.length)
    : Option.none();
};

const proposeGoalSummary: Summarizer = (args, settled, running) => {
  const head = verb(phaseOf(settled, running), {
    running: "Proposing a goal",
    done: "Proposed a goal",
    attempted: "Propose a goal",
  });
  const objective = Option.match(stringArg(args, "objective"), {
    onNone: () => "",
    onSome: (shown) => `: ${firstLine(shown)}`,
  });
  const criteria = Option.match(criteriaCountOf(args), {
    onNone: () => "",
    onSome: (count) =>
      ` (${String(count)} ${count === 1 ? "criterion" : "criteria"})`,
  });

  return `${head}${objective}${criteria}`;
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
  [HAND_COMMAND_TOOL]: bashSummary,
  [HAND_EDIT_TOOL]: handEditSummary,
  glob: globSummary,
  grep: grepSummary,
  codemode: () => "Run workflow script",
  workflow_plan: () => "Plan a workflow",
  [SUBAGENT_SPAWN_TOOL]: spawnSummary,
  [SUBAGENT_SEND_TOOL]: sendSummary,
  [SUBAGENT_STATUS_TOOL]: statusSummary,
  [SUBAGENT_STOP_TOOL]: stopSummary,
  [SUBAGENT_REPLY_TOOL]: replySummary,
  [SUBAGENT_LOCATIONS_TOOL]: locationsSummary,
  [MODELS_TOOL]: modelsSummary,
  [ASK_PARENT_TOOL]: askParentSummary,
  [REPORT_TOOL]: reportSummary,
  subagent: agentSummary,
  agent: agentSummary,
  task: agentSummary,
  [ASK_USER_TOOL]: askUserSummary,
  propose_goal: proposeGoalSummary,
  [PROPOSE_PLAN_TOOL]: proposePlanSummary,
  [TODO_WRITE_TOOL]: todoWriteSummary,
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
  running: boolean,
  childTitles: ChildTitles = NO_CHILD_TITLES
): string => {
  const summarize = SUMMARIZERS[name.toLowerCase()];

  if (summarize !== undefined) {
    return summarize(args, settled, running, childTitles);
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
