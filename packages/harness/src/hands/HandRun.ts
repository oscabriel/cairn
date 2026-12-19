import { createHash } from "node:crypto";

import { ApprovalId, RunId } from "@cairn/domain/Ids";
import type { ThreadId } from "@cairn/domain/Ids";
import type { RunOutcomeSummary } from "@cairn/domain/Ports";
import {
  DisplayText,
  HAND_COMMAND_TOOL,
  HAND_EDIT_TOOL,
  isReadOnlyMode,
  RunFailureClass,
  SETTLEMENT_INLINE_LIMIT,
} from "@cairn/domain/Types";
import type {
  HandFolder,
  PermissionMode,
  RunOutcome,
} from "@cairn/domain/Types";
import type { EntryDraft, JsonObject } from "@earendil-works/pi-durable";
import { Option, Schema } from "effect";

import {
  BRAIN_INPUT_ENTRY_KIND,
  NOTICE_ENTRY_KIND,
  TRANSCRIPT_STRING_LIMIT_BYTES,
  USER_ENTRY_KIND,
} from "../transcript/TranscriptProjection.ts";
import type {
  AgentPolicy,
  CommandAsk,
  Concern,
  EditAsk,
  FileChange,
  HandAsk,
  HandEnded,
  HandEvent,
  JournalLine,
  TokenCounts,
} from "./HandWire.ts";

export type HandSender = "user" | "brain";

export type AskState = JsonObject & {
  ask: string;
  approvalId: string;
  tool: string;
  summary: string;
  decision: boolean | null;
  byMode: boolean;
  open: boolean;
};

export type OpenCall = JsonObject & { id: string; name: string };

export type EndingState = JsonObject & {
  outcome: string;
  failure: string | null;
  detail: string;
};

export type RunTokens = JsonObject & {
  input: number;
  cached: number;
  output: number;
  total: number;
};

export type HandRunState = JsonObject & {
  runId: string;
  requestId: string;
  text: string;
  session: string | null;
  policy: string;
  asked: boolean;
  cursor: number;
  asks: Array<AskState>;
  calls: Array<OpenCall>;
  stop: string | null;
  outage: string | null;
  ending: EndingState | null;
  confirmed: boolean;
  settled: boolean;
  model: string | null;
  lastMessage: string | null;
  changes: string | null;
  changesCut: boolean;
  elsewhere: Array<string>;
  tokens: RunTokens | null;
  tokensBefore: RunTokens | null;
};

export interface RunEnding {
  readonly outcome: RunOutcome;
  readonly failure: Option.Option<RunFailureClass>;
  readonly detail: string;
}

export const STOP_ASKED = "stop";

export const STOP_READ_ONLY = "read_only";

const KEPT_RUNS_WITH_EVIDENCE = 5;

const COMMAND_DETAIL_LIMIT = 3000;

const HIGH_SURROGATE = /[\uD800-\uDBFF]$/u;

export const cutText = (text: string, limit: number): string =>
  text.length <= limit
    ? text
    : text.slice(0, limit).replace(HIGH_SURROGATE, "");

const HAND_RUN_PREFIX = "hand-run-";

export const handRunId = (number: number): RunId =>
  RunId.make(`${HAND_RUN_PREFIX}${String(number)}`);

export const isHandRun = (runId: RunId): boolean =>
  runId.startsWith(HAND_RUN_PREFIX);

export const handApprovalId = (
  threadId: ThreadId,
  runId: string,
  ask: string
): ApprovalId =>
  ApprovalId.make(
    `hand-${createHash("sha256")
      .update(`${threadId}\n${runId}\n${ask}`)
      .digest("hex")
      .slice(0, 40)}`
  );

export const agentPolicyOf = (mode: PermissionMode): AgentPolicy =>
  mode === "full-access" ? "on-request" : "untrusted";

export const modeAccepts = (mode: PermissionMode, ask: HandAsk): boolean =>
  ask.kind === "edit" &&
  ask.changes.length > 0 &&
  ask.concerns.length === 0 &&
  Option.isNone(ask.root) &&
  !isReadOnlyMode(mode) &&
  mode !== "approval-required";

const whereLine = (
  place: HandFolder,
  cwd: Option.Option<string>,
  reason: Option.Option<string>
): string =>
  [
    `On ${place.hand}, in ${Option.getOrElse(cwd, () => place.folder)}.`,
    ...Option.toArray(
      Option.map(
        reason,
        (text) =>
          `The agent's reason: ${cutText(text.trim().replaceAll(/\s+/gu, " "), 500)}`
      )
    ),
  ].join("\n");

const HIDDEN_CHARACTERS = /[\p{Cc}\p{Cf}\u2028\u2029]/gu;

const shownPath = (text: string): string =>
  text.replaceAll(
    HIDDEN_CHARACTERS,
    (found) => `\\u{${(found.codePointAt(0) ?? 0).toString(16)}}`
  );

const pathIn = (place: HandFolder, text: string): string =>
  shownPath(
    text.startsWith(`${place.folder}/`)
      ? text.slice(place.folder.length + 1)
      : text
  );

const routeOf = (change: FileChange): string =>
  Option.match(change.to, {
    onNone: () => shownPath(change.path),
    onSome: (to) => `${shownPath(change.path)} \u2192 ${shownPath(to)}`,
  });

const changeText = (change: FileChange): string =>
  `${change.kind} ${routeOf(change)}\n${change.diff}`;

const changesInFull = (changes: ReadonlyArray<FileChange>): string =>
  changes.map(changeText).join("\n");

const fitsInThread = (text: string): boolean =>
  Buffer.byteLength(text) <= TRANSCRIPT_STRING_LIMIT_BYTES;

const CONCERN_WORDS: Readonly<Record<Concern["why"], string>> = {
  outside: "Outside the thread's folder",
  git: "Among git's own files",
  codex: "Among Codex's own settings",
  unclear:
    "Cairn cannot tell where this leads, so take it as outside the thread's folder",
};

const concernText =
  (place: HandFolder) =>
  ({ path, at, why }: Concern): string => {
    const named = path === "" ? "a path it did not name" : pathIn(place, path);
    const real = Option.match(at, {
      onNone: () => named,
      onSome: (found) => pathIn(place, found),
    });

    return `${CONCERN_WORDS[why]}: ${named}${real === named ? "" : `, which leads to ${real}`}`;
  };

const moveText =
  (place: HandFolder) =>
  (change: FileChange): ReadonlyArray<string> =>
    Option.match(change.to, {
      onNone: () => [],
      onSome: (to) => [
        `Moves ${pathIn(place, change.path)} to ${pathIn(place, to)}`,
      ],
    });

const PLAIN_PATHS_LIMIT = 400;

const ordinaryText = (
  place: HandFolder,
  ask: EditAsk
): ReadonlyArray<string> => {
  const told = new Set(ask.concerns.map(({ path }) => path));
  const rest = ask.changes.filter(
    ({ path, to }) => Option.isNone(to) && !told.has(path)
  );

  if (rest.length === 0) {
    return [];
  }

  const names = rest.map(({ path }) => pathIn(place, path)).join(", ");

  return [
    `In the thread's folder, ${String(rest.length)} ${rest.length === 1 ? "file" : "files"}: ${names.length <= PLAIN_PATHS_LIMIT ? names : `${cutText(names, PLAIN_PATHS_LIMIT)}\u2026`}`,
  ];
};

const NOT_WHOLE = "Too long to show whole, here or in the thread";

const decidingFacts = (
  place: HandFolder,
  ask: EditAsk
): ReadonlyArray<string> => [
  ...Option.toArray(
    Option.map(
      ask.root,
      (root) => `Asks to write anywhere under ${shownPath(root)}`
    )
  ),
  ...(ask.changes.length === 0
    ? ["The agent did not say what it would change"]
    : []),
  ...ask.changes.flatMap(moveText(place)),
  ...new Set(ask.concerns.map(concernText(place))),
  ...ask.replaces.map(
    (path) => `Replaces what is at ${pathIn(place, path)} now`
  ),
  ...(ask.whole && fitsInThread(changesInFull(ask.changes)) ? [] : [NOT_WHOLE]),
];

const FACTS_LIMIT = 2000;

const SUMMARY_LIMIT = 4096;

const CUT_IN_APPROVAL =
  "[Cut here. Read all of it in the thread before you accept.]";

const CUT_EVERYWHERE = "[Cut here.]";

const shown = (text: string, limit: number, whole: boolean): string => {
  const mark = whole ? CUT_IN_APPROVAL : CUT_EVERYWHERE;

  return text.length <= limit
    ? text
    : `${cutText(text, Math.max(0, limit - mark.length - 1))}\n${mark}`;
};

const commandSummary = (place: HandFolder, ask: CommandAsk): string => {
  const whole = ask.whole && fitsInThread(ask.command);
  const what = Option.match(ask.host, {
    onNone: () => (ask.input ? "Type into a running command:\n" : ""),
    onSome: (host) =>
      `Let this command reach ${cutText(shownPath(host), 200)} over the network:\n`,
  });

  return cutText(
    `${whole ? "" : `${NOT_WHOLE}.\n`}${what}${shown(ask.command, COMMAND_DETAIL_LIMIT, whole)}\n\n${whereLine(place, ask.cwd, ask.reason)}`,
    SUMMARY_LIMIT
  );
};

export const askSummary = (
  place: HandFolder,
  ask: HandAsk
): Option.Option<string> => {
  if (ask.kind === "command") {
    return Option.some(commandSummary(place, ask));
  }

  const deciding = decidingFacts(place, ask).join("\n");

  if (deciding.length > FACTS_LIMIT) {
    return Option.none();
  }

  const facts = [
    ...(deciding === "" ? [] : [deciding]),
    ...ordinaryText(place, ask),
  ].join("\n");
  const where = whereLine(place, Option.none(), ask.reason);
  const full = changesInFull(ask.changes);
  const room = SUMMARY_LIMIT - facts.length - where.length - 4;

  return Option.some(
    [
      facts,
      ...(full === ""
        ? []
        : [shown(full, room, ask.whole && fitsInThread(full))]),
      where,
    ].join("\n\n")
  );
};

const NO_USAGE = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

type AssistantContent = Extract<
  NonNullable<EntryDraft["model"]>[number],
  { role: "assistant" }
>["content"];

const assistantEntry = (
  content: AssistantContent,
  stopReason: "stop" | "toolUse",
  now: number
): EntryDraft => ({
  kind: "pi.assistant",
  model: [
    {
      role: "assistant",
      content,
      api: "hand",
      provider: "hand",
      model: "codex",
      usage: NO_USAGE,
      stopReason,
      timestamp: now,
    },
  ],
});

const callEntry = (
  id: string,
  name: string,
  args: Record<string, string>,
  now: number
): EntryDraft =>
  assistantEntry(
    [{ type: "toolCall", id, name, arguments: args }],
    "toolUse",
    now
  );

const resultEntry = (
  call: { readonly id: string; readonly name: string },
  text: string,
  isError: boolean,
  now: number
): EntryDraft => ({
  kind: "pi.tool-result",
  model: [
    {
      role: "toolResult",
      toolCallId: call.id,
      toolName: call.name,
      content: [{ type: "text", text }],
      isError,
      timestamp: now,
    },
  ],
});

export const noticeEntry = (text: string): EntryDraft => ({
  kind: NOTICE_ENTRY_KIND,
  data: { text },
});

export const messageEntry = (
  from: HandSender,
  text: string,
  requestId: string,
  now: number
): EntryDraft => ({
  kind: from === "user" ? USER_ENTRY_KIND : BRAIN_INPUT_ENTRY_KIND,
  model: [{ role: "user", content: text, timestamp: now }],
  ...(from === "user" ? { data: { from: "user", requestId } } : {}),
});

const NOT_RUN = "Declined, so it did not run.";

const outputText = (
  event: Extract<HandEvent, { readonly type: "output" }>
): string => {
  if (event.status === "declined") {
    return NOT_RUN;
  }

  const ended = Option.match(event.exitCode, {
    onNone: () => "[ended with no exit code]",
    onSome: (code) => (code === 0 ? "" : `[exit code ${String(code)}]`),
  });
  const lines = [event.text.trimEnd(), ended].filter((text) => text !== "");

  return lines.length === 0 ? "(no output)" : lines.join("\n");
};

const editText = (status: string): string => {
  if (status === "completed") {
    return "Applied.";
  }

  return status === "declined"
    ? "Declined, so nothing was changed."
    : `The edit did not complete (${status}).`;
};

const changesText = (place: HandFolder, ended: HandEnded): string => {
  const { changes } = ended;

  if (!changes.known) {
    return `What changed in ${place.folder} is not known: ${changes.reason}.`;
  }

  if (changes.files === 0) {
    return `Nothing changed in ${place.folder}.`;
  }

  return [
    `Changed in ${place.folder} (${String(changes.files)} ${changes.files === 1 ? "file" : "files"}; lines added, lines removed, file):`,
    ...changes.listed,
  ].join("\n");
};

const ENDING_WORDS: Readonly<Record<HandEnded["outcome"], string>> = {
  completed: "The run completed",
  failed: "The run failed",
  stopped: "The run stopped",
  unknown: "How the run ended is unknown",
};

const UNKNOWN_PREFIX = "Outcome unknown.";

export const unknownDetail = (detail: string): string =>
  `${UNKNOWN_PREFIX} ${detail}`;

const endingOf = (ended: HandEnded): EndingState => {
  if (ended.outcome === "unknown") {
    return {
      outcome: "failed",
      failure: "unknown",
      detail: unknownDetail(ended.detail),
    };
  }

  return {
    outcome: ended.outcome,
    failure:
      ended.outcome === "failed"
        ? Option.getOrElse(ended.failure, () => "unknown")
        : null,
    detail: ended.detail,
  };
};

const decodeFailure = Schema.decodeUnknownOption(RunFailureClass);

const decodeOutcome = Schema.decodeUnknownOption(
  Schema.Literals(["completed", "failed", "stopped"])
);

export const runEndingOf = (
  run: Readonly<HandRunState>
): Option.Option<RunEnding> =>
  Option.map(Option.fromNullOr(run.ending), (ending) => ({
    outcome: Option.getOrElse(decodeOutcome(ending.outcome), () => "failed"),
    failure: decodeFailure(ending.failure),
    detail: ending.detail,
  }));

export const newHandRun = (
  number: number,
  requestId: string,
  text: string,
  before: {
    readonly session: string | null;
    readonly tokens: RunTokens | null;
  }
): HandRunState => ({
  runId: handRunId(number),
  requestId,
  text,
  session: before.session,
  policy: "",
  asked: false,
  cursor: 0,
  asks: [],
  calls: [],
  stop: null,
  outage: null,
  ending: null,
  confirmed: false,
  settled: false,
  model: null,
  lastMessage: null,
  changes: null,
  changesCut: false,
  elsewhere: [],
  tokens: null,
  tokensBefore: before.tokens,
});

const tokensOf = (counts: TokenCounts): RunTokens => ({ ...counts });

export const runTokensOf = (
  run: Readonly<HandRunState>
): Option.Option<TokenCounts> =>
  Option.map(Option.fromNullOr(run.tokens), (now) => {
    const before = run.tokensBefore;
    const spent = (key: keyof TokenCounts): number =>
      Math.max(0, now[key] - (before?.[key] ?? 0));

    return {
      input: spent("input"),
      cached: spent("cached"),
      output: spent("output"),
      total: spent("total"),
    };
  });

interface Applying {
  readonly threadId: ThreadId;
  readonly place: HandFolder;
  readonly mode: PermissionMode;
  readonly now: number;
}

const closeAsk = (run: HandRunState, name: string): void => {
  const found = run.asks.find(({ ask }) => ask === name);

  if (found !== undefined) {
    found.open = false;
  }
};

const closeCall = (run: HandRunState, id: string): void => {
  const at = run.calls.findIndex((call) => call.id === id);

  if (at !== -1) {
    run.calls.splice(at, 1);
  }
};

const closeOpen = (run: HandRunState, now: number): Array<EntryDraft> => {
  const entries = run.calls.map((call) =>
    resultEntry(
      { id: call.id, name: call.name },
      "The run ended before this did.",
      true,
      now
    )
  );

  run.calls.splice(0);

  for (const ask of run.asks) {
    ask.open = false;
  }

  return entries;
};

const applyEnded = (
  run: HandRunState,
  ended: HandEnded,
  { place, now }: Applying
): Array<EntryDraft> => {
  const late = run.ending !== null;
  const entries = closeOpen(run, now);

  run.confirmed = true;

  if (ended.changes.known && ended.changes.files > 0) {
    run.changes = cutText(ended.changes.diff, SETTLEMENT_INLINE_LIMIT);
    run.changesCut =
      ended.changes.truncated ||
      ended.changes.diff.length > SETTLEMENT_INLINE_LIMIT;
  }

  run.ending ??= endingOf(ended);
  entries.push(
    noticeEntry(
      [
        late
          ? `${place.hand} is back and says how this run went there. ${ENDING_WORDS[ended.outcome]}: ${ended.detail}`
          : `${ENDING_WORDS[ended.outcome]} on ${place.hand}. ${ended.detail}`,
        ...(ended.began ? [changesText(place, ended)] : []),
        ...(run.elsewhere.length === 0
          ? []
          : [
              ["Its edits also moved or reached these:", ...run.elsewhere].join(
                "\n"
              ),
            ]),
      ].join("\n\n")
    )
  );

  return entries;
};

const TOO_MANY_PLACES =
  "The agent asked for an edit that touches more places than one approval can name, so it was declined. It can ask again in smaller parts.";

const applyAsk = (
  run: HandRunState,
  ask: HandAsk,
  applying: Applying
): ReadonlyArray<EntryDraft> => {
  const accepted = modeAccepts(applying.mode, ask);
  const summary = askSummary(applying.place, ask);
  const unshown = !accepted && Option.isNone(summary);

  run.asks.push({
    ask: ask.ask,
    approvalId: handApprovalId(applying.threadId, run.runId, ask.ask),
    tool: ask.kind === "command" ? HAND_COMMAND_TOOL : HAND_EDIT_TOOL,
    summary: Option.getOrElse(summary, () => ""),
    decision: accepted || unshown ? accepted : null,
    byMode: accepted || unshown,
    open: true,
  });

  return unshown ? [noticeEntry(TOO_MANY_PLACES)] : [];
};

const editCallEntry = (
  id: string,
  changes: ReadonlyArray<FileChange>,
  now: number
): EntryDraft =>
  callEntry(
    id,
    HAND_EDIT_TOOL,
    { path: changes.map(routeOf).join(", "), diff: changesInFull(changes) },
    now
  );

const ELSEWHERE_LIMIT = 100;

const editedElsewhere = (
  place: HandFolder,
  event: Extract<HandEvent, { readonly type: "edit" }>
): ReadonlyArray<string> => {
  if (event.status === "declined") {
    return [];
  }

  const unsure =
    event.status === "completed" ? "" : "Failed part way, so perhaps: ";

  return [
    ...event.changes.flatMap(moveText(place)),
    ...new Set(event.concerns.map(concernText(place))),
  ].map((text) => `${unsure}${cutText(text, 1000)}`);
};

const applyEvent = (
  run: HandRunState,
  event: HandEvent,
  applying: Applying
): ReadonlyArray<EntryDraft> => {
  const { now } = applying;

  switch (event.type) {
    case "session": {
      run.session = event.session;
      run.model = Option.getOrNull(event.model);

      return [];
    }
    case "message": {
      run.lastMessage = event.text;

      return [
        assistantEntry([{ type: "text", text: event.text }], "stop", now),
      ];
    }
    case "command": {
      run.calls.push({ id: event.id, name: HAND_COMMAND_TOOL });

      return [
        callEntry(
          event.id,
          HAND_COMMAND_TOOL,
          {
            command: event.command,
            ...Option.match(event.cwd, {
              onNone: () => ({}),
              onSome: (cwd) => ({ cwd }),
            }),
          },
          now
        ),
      ];
    }
    case "output": {
      closeCall(run, event.id);

      return [
        resultEntry(
          { id: event.id, name: HAND_COMMAND_TOOL },
          outputText(event),
          event.status !== "completed",
          now
        ),
      ];
    }
    case "change": {
      run.calls.push({ id: event.id, name: HAND_EDIT_TOOL });

      return [editCallEntry(event.id, event.changes, now)];
    }
    case "edit": {
      const proposed = run.calls.some(({ id }) => id === event.id);

      closeCall(run, event.id);
      run.elsewhere = [
        ...run.elsewhere,
        ...editedElsewhere(applying.place, event),
      ].slice(0, ELSEWHERE_LIMIT);

      return [
        ...(proposed ? [] : [editCallEntry(event.id, event.changes, now)]),
        resultEntry(
          { id: event.id, name: HAND_EDIT_TOOL },
          editText(event.status),
          event.status !== "completed",
          now
        ),
      ];
    }
    case "ask": {
      return applyAsk(run, event, applying);
    }
    case "answered":
    case "withdrawn": {
      closeAsk(run, event.ask);

      return [];
    }
    case "notice": {
      return [noticeEntry(event.text)];
    }
    case "usage": {
      run.tokens = tokensOf(event.session);

      return [];
    }
    case "ended": {
      return applyEnded(run, event, applying);
    }
    case "began":
    case "stopping": {
      return [];
    }
    default: {
      return event satisfies never;
    }
  }
};

export const applyLine = (
  run: HandRunState,
  line: JournalLine,
  applying: Applying
):
  | { readonly taken: "applied"; readonly entries: ReadonlyArray<EntryDraft> }
  | { readonly taken: "known" | "gap" } => {
  if (line.seq <= run.cursor) {
    return { taken: "known" };
  }

  if (line.seq !== run.cursor + 1) {
    return { taken: "gap" };
  }

  run.cursor = line.seq;
  run.outage = null;

  return { taken: "applied", entries: applyEvent(run, line.event, applying) };
};

export const endHere = (
  run: HandRunState,
  ending: RunEnding,
  confirmed: boolean,
  now: number
): ReadonlyArray<EntryDraft> => {
  if (run.ending !== null) {
    run.confirmed ||= confirmed;

    return [];
  }

  const entries = closeOpen(run, now);

  run.ending = {
    outcome: ending.outcome,
    failure: Option.getOrNull(ending.failure),
    detail: ending.detail,
  };
  run.confirmed = confirmed;

  return [...entries, noticeEntry(ending.detail)];
};

export const outageNotice = (
  run: Readonly<HandRunState>,
  place: HandFolder,
  detail: string
): string => {
  const why = cutText(detail.trim(), 400);

  if (run.stop !== null) {
    return `The stop is asked for but not confirmed: ${place.hand} cannot be reached (${why}). Its agent may still be working. Cairn sends the stop as soon as ${place.hand} answers.`;
  }

  return run.asked
    ? `${place.hand} cannot be reached (${why}). Its agent goes on by itself, and Cairn catches up when ${place.hand} answers.`
    : `${place.hand} cannot be reached yet (${why}), so nothing has started there. Cairn keeps trying.`;
};

export const forgetOldEvidence = (runs: Array<HandRunState>): void => {
  for (const run of runs.slice(0, -KEPT_RUNS_WITH_EVIDENCE)) {
    if (run.settled) {
      run.lastMessage = null;
      run.changes = null;
      run.elsewhere = [];
      run.asks = [];
    }
  }
};

const isDisplayText = Schema.is(DisplayText);

const detailOf = (run: Readonly<HandRunState>): Option.Option<string> =>
  Option.flatMap(Option.fromNullOr(run.ending), (ending) =>
    ending.outcome === "completed"
      ? Option.none()
      : Option.liftPredicate(cutText(ending.detail, 4096), isDisplayText)
  );

export const outcomeOfRun = (
  run: Readonly<HandRunState>
): RunOutcomeSummary => ({
  summary: Option.map(Option.fromNullOr(run.lastMessage), (text) => ({
    text: cutText(text.trim(), SETTLEMENT_INLINE_LIMIT),
    truncated: text.trim().length > SETTLEMENT_INLINE_LIMIT,
    from: "last_message" as const,
    status: Option.none(),
  })),
  errorDetail: detailOf(run),
  result: Option.none(),
  resultMissing: false,
  changes:
    run.changes === null && run.elsewhere.length === 0
      ? Option.none()
      : Option.some({
          text: run.changes ?? "",
          truncated: run.changesCut,
          elsewhere: run.elsewhere,
        }),
});
