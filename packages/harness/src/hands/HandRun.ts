import { createHash } from "node:crypto";

import { ApprovalId, RunId } from "@cairn/domain/Ids";
import type { ThreadId } from "@cairn/domain/Ids";
import type { RunOutcomeSummary } from "@cairn/domain/Ports";
import { DECLINED_RESULT, HandEnding } from "@cairn/domain/RunOnHand";
import type {
  DeclinedResult,
  UnansweredResult,
  UnansweredWhy,
} from "@cairn/domain/RunOnHand";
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
import type { JsonValue } from "@earendil-works/chord/json";
import type { EntryDraft, JsonObject } from "@earendil-works/pi-durable";
import { Option, Predicate, Schema } from "effect";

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

export type AskAnswer = "accepted" | "declined" | "lapsed";

export type HandSender = "user" | "brain";

export type AskState = JsonObject & {
  ask: string;
  approvalId: string;
  item: string | null;
  tool: string;
  summary: string;
  decision: boolean | null;
  byMode: boolean;
  lapsed: boolean;
  open: boolean;
};

export type OpenCall = JsonObject & { id: string; name: string };

type FirstEndingState = JsonObject & {
  outcome: string;
  failure: string | null;
  detail: string;
};

export type EndingState = FirstEndingState & { known: string };

export type RunTokens = JsonObject & {
  input: number;
  cached: number;
  output: number;
  total: number;
};

type FirstHandRunState = JsonObject & {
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
  ending: FirstEndingState | null;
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

export type HandRunState = FirstHandRunState & {
  ending: EndingState | null;
  late: EndingState | null;
  abandoned: boolean;
  closed: boolean;
};

export interface RunEnding {
  readonly outcome: RunOutcome;
  readonly failure: Option.Option<RunFailureClass>;
  readonly detail: string;
  readonly known: HandEnding;
}

export const STOP_ASKED = "stop";

export const STOP_READ_ONLY = "read_only";

const KEPT_RUNS_WITH_EVIDENCE = 5;

const COMMAND_DETAIL_LIMIT = 3000;

const HIGH_SURROGATE = /[\uD800-\uDBFF]$/u;

const LOW_SURROGATE = /^[\uDC00-\uDFFF]/u;

export const cutText = (text: string, limit: number): string =>
  text.length <= limit
    ? text
    : text.slice(0, limit).replace(HIGH_SURROGATE, "");

const fitted = (text: string, limit: number): string =>
  text.length <= limit ? text : `${cutText(text, limit - 1)}\u2026`;

const bothEnds = (text: string, limit: number): string => {
  if (text.length <= limit) {
    return text;
  }

  const head = Math.floor((limit - 1) / 2);

  return `${cutText(text, head)}\u2026${text
    .slice(head + 1 - limit)
    .replace(LOW_SURROGATE, "")}`;
};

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

const HIDDEN_CHARACTERS = /[\p{Cc}\p{Cf}\u2028\u2029]/gu;

const shownPath = (text: string): string =>
  text.replaceAll(
    HIDDEN_CHARACTERS,
    (found) => `\\u{${(found.codePointAt(0) ?? 0).toString(16)}}`
  );

export interface AskPlace {
  readonly place: HandFolder;
  readonly machine: string;
}

const MACHINE_LIMIT = 240;

const PLACE_PATH_LIMIT = 1100;

const REASON_LIMIT = 520;

const SHORTEST_REASON = 40;

const folderText = (folder: string): string =>
  bothEnds(shownPath(folder), PLACE_PATH_LIMIT);

const whereAsked = (place: HandFolder, cwd: Option.Option<string>): string => {
  const dir = Option.getOrElse(cwd, () => place.folder);

  return dir.startsWith("/")
    ? `${folderText(dir)}.`
    : `a folder the agent did not name; the thread's folder is ${folderText(place.folder)}.`;
};

const placeLine = (
  { place, machine }: AskPlace,
  cwd: Option.Option<string>
): string =>
  `On ${fitted(shownPath(machine), MACHINE_LIMIT)}, in ${whereAsked(place, cwd)}`;

const reasonLines = (
  reason: Option.Option<string>,
  room: number
): ReadonlyArray<string> =>
  Option.toArray(reason).flatMap((text) =>
    room < SHORTEST_REASON
      ? []
      : [
          fitted(
            `The agent's reason: ${text.trim().replaceAll(/\s+/gu, " ")}`,
            Math.min(REASON_LIMIT, room)
          ),
        ]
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

const SHORTEST_EXCERPT = 200;

const notShownText = (whole: boolean): string =>
  whole
    ? "The change is not shown here. Read it in the thread before you accept"
    : "The change is not shown here";

const SUMMARY_LIMIT = 4096;

const CUT_IN_APPROVAL =
  "[Cut here. Read all of it in the thread before you accept.]";

const CUT_EVERYWHERE = "[Cut here.]";

const shown = (text: string, limit: number, whole: boolean): string => {
  const mark = whole ? CUT_IN_APPROVAL : CUT_EVERYWHERE;

  if (text.length <= limit) {
    return text;
  }

  const room = limit - mark.length - 1;

  return room > 0
    ? `${cutText(text, room)}\n${mark}`
    : cutText(mark, Math.max(0, limit));
};

const HOST_LIMIT = 200;

const commandSummary = (at: AskPlace, ask: CommandAsk): string => {
  const whole = ask.whole && fitsInThread(ask.command);
  const what = Option.match(ask.host, {
    onNone: () => (ask.input ? "Type into a running command:\n" : ""),
    onSome: (host) =>
      `Let this command reach ${bothEnds(shownPath(host), HOST_LIMIT)} over the network:\n`,
  });
  const head = `${whole ? "" : `${NOT_WHOLE}.\n`}${what}`;
  const place = placeLine(at, ask.cwd);
  const room = SUMMARY_LIMIT - head.length - place.length - 2;
  const told = `${head}${shown(ask.command, Math.min(COMMAND_DETAIL_LIMIT, room), whole)}\n\n${place}`;

  return [
    told,
    ...reasonLines(ask.reason, SUMMARY_LIMIT - told.length - 1),
  ].join("\n");
};

const isDisplayText = Schema.is(DisplayText);

export const askSummary = (
  at: AskPlace,
  ask: HandAsk
): Option.Option<string> => {
  if (ask.kind === "command") {
    return Option.liftPredicate(commandSummary(at, ask), isDisplayText);
  }

  const { place } = at;
  const deciding = decidingFacts(place, ask).join("\n");

  if (deciding.length > FACTS_LIMIT) {
    return Option.none();
  }

  const facts = [
    ...(deciding === "" ? [] : [deciding]),
    ...ordinaryText(place, ask),
  ].join("\n");
  const full = changesInFull(ask.changes);
  const whole = ask.whole && fitsInThread(full);
  const mark = whole ? CUT_IN_APPROVAL : CUT_EVERYWHERE;
  const placed = placeLine(at, Option.none());
  const held =
    full === ""
      ? 0
      : Math.min(full.length, SHORTEST_EXCERPT + mark.length + 1) + 2;
  const where = [
    placed,
    ...reasonLines(
      ask.reason,
      SUMMARY_LIMIT - facts.length - placed.length - held - 3
    ),
  ].join("\n");
  const room = SUMMARY_LIMIT - facts.length - where.length - 4;
  const excerpt =
    full.length <= room || room >= SHORTEST_EXCERPT + mark.length + 1;

  return Option.liftPredicate(
    [
      excerpt || full === "" ? facts : `${facts}\n${notShownText(whole)}`,
      ...(full === "" ? [] : [excerpt ? shown(full, room, whole) : mark]),
      where,
    ].join("\n\n"),
    isDisplayText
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

interface CallResult {
  readonly text: string;
  readonly failed: boolean;
  readonly answer: Option.Option<typeof DeclinedResult.Type | UnansweredResult>;
}

const resultEntry = (
  call: { readonly id: string; readonly name: string },
  { text, failed, answer }: CallResult,
  now: number
): EntryDraft => ({
  kind: "pi.tool-result",
  model: [
    {
      role: "toolResult",
      toolCallId: call.id,
      toolName: call.name,
      content: [{ type: "text", text }],
      ...Option.match(answer, {
        onNone: () => ({}),
        onSome: (details) => ({ details: { ...details } }),
      }),
      isError: failed,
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

type Refusal = "declined" | "unused" | UnansweredWhy;

const refusalOf = (run: Readonly<HandRunState>, id: string): Refusal => {
  const asked = run.asks.findLast(({ item }) => item === id);

  if (asked === undefined) {
    return "unasked";
  }

  if ((asked.decision === null || asked.lapsed) && run.stop !== null) {
    return "stopped";
  }

  if (asked.decision === null) {
    return "withdrawn";
  }

  if (asked.lapsed) {
    return "lapsed";
  }

  return asked.decision ? "unused" : "declined";
};

const REFUSAL_WORDS: Readonly<Record<Refusal, string>> = {
  declined: "Declined",
  unused: "It was accepted, but the agent did not act on that",
  stopped: "The run was stopped before anybody answered this",
  withdrawn: "The agent withdrew this before anybody answered it",
  lapsed: "Its request closed before anybody answered it",
  unasked: "The agent turned this down without an answer from here",
};

const answerOf = (refusal: Refusal): CallResult["answer"] => {
  if (refusal === "unused") {
    return Option.none();
  }

  return Option.some(
    refusal === "declined"
      ? DECLINED_RESULT
      : { decision: "unanswered", why: refusal }
  );
};

const refusedResult = (
  run: Readonly<HandRunState>,
  id: string,
  soNothing: string
): CallResult => {
  const refusal = refusalOf(run, id);

  return {
    text: `${REFUSAL_WORDS[refusal]}, so ${soNothing}.`,
    failed: true,
    answer: answerOf(refusal),
  };
};

const outputText = (
  event: Extract<HandEvent, { readonly type: "output" }>
): string => {
  const ended = Option.match(event.exitCode, {
    onNone: () => "[ended with no exit code]",
    onSome: (code) => `[exit code ${String(code)}]`,
  });
  const lines = [event.text.trimEnd(), ended].filter((text) => text !== "");

  return lines.length === 0 ? "(no output)" : lines.join("\n");
};

const outputResult = (
  run: Readonly<HandRunState>,
  event: Extract<HandEvent, { readonly type: "output" }>
): CallResult =>
  event.status === "declined"
    ? refusedResult(run, event.id, "it did not run")
    : {
        text: outputText(event),
        failed: event.status !== "completed",
        answer: Option.none(),
      };

const editResult = (
  run: Readonly<HandRunState>,
  { id, status }: Extract<HandEvent, { readonly type: "edit" }>
): CallResult => {
  if (status === "declined") {
    return refusedResult(run, id, "nothing was changed");
  }

  return status === "completed"
    ? { text: "Applied.", failed: false, answer: Option.none() }
    : {
        text: `The edit did not complete (${status}).`,
        failed: true,
        answer: Option.none(),
      };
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

const HOLDER_UNNAMED = "Another run is working";

export const withHolderNamed = (
  ended: HandEnded,
  title: Option.Option<string>
): HandEnded =>
  Option.match(title, {
    onNone: () => ended,
    onSome: (known) => ({
      ...ended,
      detail: ended.detail.replace(
        HOLDER_UNNAMED,
        () => `Another run, “${known}”, is working`
      ),
    }),
  });

const ENDING_WORDS: Readonly<Record<HandEnded["outcome"], string>> = {
  completed: "The run completed",
  failed: "The run failed",
  stopped: "The run stopped",
  unknown: "How the run ended is unknown",
};

const endingWords = ({ began, outcome }: HandEnded): string =>
  began || outcome === "unknown"
    ? ENDING_WORDS[outcome]
    : "Nothing was started";

const UNKNOWN_PREFIX = "Outcome unknown.";

export const unknownDetail = (detail: string): string =>
  `${UNKNOWN_PREFIX} ${detail}`;

const endingOf = (ended: HandEnded): EndingState => {
  if (ended.outcome === "unknown") {
    return {
      outcome: "failed",
      failure: "unknown",
      detail: unknownDetail(ended.detail),
      known: "unknown" satisfies HandEnding,
    };
  }

  const known: HandEnding = ended.began ? "confirmed" : "never_started";

  return {
    outcome: ended.outcome,
    failure:
      ended.outcome === "failed"
        ? Option.getOrElse(ended.failure, () => "unknown")
        : null,
    detail: ended.detail,
    known,
  };
};

const NEVER_STARTED = /nothing was started there\./iu;

const knownOf = ({ failure, detail }: FirstEndingState): HandEnding => {
  if (failure === "unknown" && detail.startsWith(UNKNOWN_PREFIX)) {
    return "unknown";
  }

  return NEVER_STARTED.test(detail) ? "never_started" : "confirmed";
};

const isFirstRun = (value: JsonValue): value is FirstHandRunState =>
  Predicate.isObject(value) &&
  "runId" in value &&
  Predicate.isString(value.runId);

export const migrateHandRuns = (
  stored: JsonValue | undefined
): Array<HandRunState> =>
  Array.isArray(stored)
    ? stored.filter(isFirstRun).map((run) => ({
        ...run,
        ending:
          run.ending === null
            ? null
            : { ...run.ending, known: knownOf(run.ending) },
        asks: run.asks.map((ask) => ({
          ...ask,
          item: Predicate.isString(ask.item) ? ask.item : null,
          lapsed: Predicate.isBoolean(ask.lapsed) && ask.lapsed,
        })),
        late: null,
        abandoned: false,
        closed: run.settled && run.confirmed,
      }))
    : [];

const decodeFailure = Schema.decodeUnknownOption(RunFailureClass);

const decodeOutcome = Schema.decodeUnknownOption(
  Schema.Literals(["completed", "failed", "stopped"])
);

const decodeKnown = Schema.decodeUnknownOption(HandEnding);

const readEnding = (
  stored: Readonly<EndingState> | null
): Option.Option<RunEnding> =>
  Option.map(Option.fromNullOr(stored), (ending) => ({
    outcome: Option.getOrElse(decodeOutcome(ending.outcome), () => "failed"),
    failure: decodeFailure(ending.failure),
    detail: ending.detail,
    known: Option.getOrElse(decodeKnown(ending.known), () => "unknown"),
  }));

export const runEndingOf = (
  run: Readonly<HandRunState>
): Option.Option<RunEnding> => readEnding(run.ending);

export const lateEndingOf = (
  run: Readonly<HandRunState>
): Option.Option<RunEnding> => readEnding(run.late);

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
  late: null,
  abandoned: false,
  closed: false,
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

interface Applying extends AskPlace {
  readonly threadId: ThreadId;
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
      {
        text: "The run ended before this did.",
        failed: true,
        answer: Option.none(),
      },
      now
    )
  );

  run.calls.splice(0);

  for (const ask of run.asks) {
    ask.open = false;
  }

  return entries;
};

const saysSomethingElse = (recorded: EndingState, said: EndingState): boolean =>
  said.known !== "unknown" &&
  (recorded.outcome !== said.outcome ||
    recorded.failure !== said.failure ||
    recorded.known !== said.known);

const recordEnded = (
  run: HandRunState,
  said: EndingState
): "ended" | "late" | "corrected" => {
  if (run.ending === null) {
    run.ending = said;

    return "ended";
  }

  if (!saysSomethingElse(run.ending, said)) {
    return "late";
  }

  run.late = said;

  return "corrected";
};

const CORRECTED_TEXT =
  "Cairn corrected the outcome it had recorded for this run. Nothing was run again.";

const applyEnded = (
  run: HandRunState,
  ended: HandEnded,
  { place, machine, now }: Applying
): Array<EntryDraft> => {
  const entries = closeOpen(run, now);
  const taken = recordEnded(run, endingOf(ended));

  run.confirmed = true;

  if (ended.changes.known && ended.changes.files > 0) {
    run.changes = cutText(ended.changes.diff, SETTLEMENT_INLINE_LIMIT);
    run.changesCut =
      ended.changes.truncated ||
      ended.changes.diff.length > SETTLEMENT_INLINE_LIMIT;
  }

  entries.push(
    noticeEntry(
      [
        taken === "ended"
          ? `${endingWords(ended)} on ${machine}. ${ended.detail}`
          : `${machine} is back and says how this run went there. ${endingWords(ended)}: ${ended.detail}`,
        ...(taken === "corrected" ? [CORRECTED_TEXT] : []),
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

const TOO_LONG_TO_SHOW =
  "The agent asked for something too long to show in one approval, so it was declined. It can ask again in smaller parts.";

const applyAsk = (
  run: HandRunState,
  ask: HandAsk,
  applying: Applying
): ReadonlyArray<EntryDraft> => {
  const accepted = modeAccepts(applying.mode, ask);
  const summary = askSummary(applying, ask);
  const unshown = !accepted && Option.isNone(summary);

  run.asks.push({
    ask: ask.ask,
    approvalId: handApprovalId(applying.threadId, run.runId, ask.ask),
    item: Option.getOrNull(ask.item),
    tool: ask.kind === "command" ? HAND_COMMAND_TOOL : HAND_EDIT_TOOL,
    summary: Option.getOrElse(summary, () => ""),
    decision: accepted || unshown ? accepted : null,
    byMode: accepted || unshown,
    lapsed: false,
    open: true,
  });

  if (!unshown) {
    return [];
  }

  return [
    noticeEntry(ask.kind === "edit" ? TOO_MANY_PLACES : TOO_LONG_TO_SHOW),
  ];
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
          outputResult(run, event),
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
          editResult(run, event),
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
    known: ending.known,
  };
  run.confirmed = confirmed;

  return [...entries, noticeEntry(ending.detail)];
};

export const outageNotice = (
  run: Readonly<HandRunState>,
  machine: string,
  detail: string
): string => {
  const why = cutText(detail.trim(), 400);

  if (run.stop !== null) {
    return `The stop is asked for but not confirmed: ${machine} cannot be reached (${why}). Its agent may still be working. Cairn sends the stop as soon as ${machine} answers.`;
  }

  return run.asked
    ? `${machine} cannot be reached (${why}). Its agent goes on by itself, and Cairn catches up when ${machine} answers.`
    : `${machine} cannot be reached yet (${why}), so nothing has started there. Cairn keeps trying.`;
};

export const abandonedNotice = (machine: string): string =>
  `${machine} was removed from this brain before it confirmed the end of its work here. Cairn does not follow that work any more, and what it recorded as the outcome stays as it is. The work may still be going on there.`;

export const forgetOldEvidence = (runs: Array<HandRunState>): void => {
  for (const run of runs.slice(0, -KEPT_RUNS_WITH_EVIDENCE)) {
    if (run.settled && run.closed) {
      run.lastMessage = null;
      run.changes = null;
      run.elsewhere = [];
      run.asks = [];
    }
  }
};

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
