import { couldNotStart, modeProblem } from "@cairn/domain/aggregates/Thread";
import type { ThreadRecord } from "@cairn/domain/aggregates/Thread";
import type { ThreadId } from "@cairn/domain/Ids";
import type {
  ApprovalKind,
  Budget,
  BudgetRequest,
  PermissionMode,
  RelationToParent,
  RunActivity,
  RunFailureClass,
  Spent,
} from "@cairn/domain/Types";
import type { ThreadRow } from "@cairn/domain/views/ShellSidebarView";
import { DateTime, Duration, Match, Option } from "effect";

import type { Tone } from "../kit/Tone.ts";
import type { LinkProblem } from "../queries/BrainCommands.ts";
import {
  REQUEST_DEADLINE,
  SLOW_REQUEST_AFTER,
  SUBMIT_DEADLINE,
} from "../queries/BrainHttp.ts";
import type { BrainOperation, SlowRequest } from "../queries/BrainHttp.ts";
import type {
  ConnectionProblem,
  ConnectionState,
} from "../queries/ConnectionSupervisor.ts";
import {
  handStandingOf,
  shortStandingWord,
  standingStatus,
} from "./HandStanding.ts";
import type { HandStanding } from "./HandStanding.ts";
import { ADD_IT_AGAIN_TEXT } from "./machines/MachinePlace.ts";

export type CommandFailure =
  | {
      readonly _tag: "Rejected";
      readonly rejection: { readonly _tag: string };
    }
  | { readonly _tag: "Denied" }
  | { readonly _tag: "Unknown" }
  | { readonly _tag: "TimedOut" };

export const MODEL_REQUIRED_TEXT =
  "The brain needs a model to start this thread. Choose one from the model menu, or connect a provider in Settings.";

export const NO_MODEL_CONFIGURED_TEXT =
  "This thread has no model yet. Choose one from the model menu, then send again.";

export const ALREADY_SETTLED_TEXT =
  "This request was already settled, so your answer changed nothing.";

export const NOT_USAGE_LIMITED_TEXT =
  "This thread's last run did not stop on a usage limit, so there is no reset to wait for.";

export const commandFailureText = (failure: CommandFailure): string =>
  Match.valueTags(failure, {
    Rejected: ({ rejection }) => {
      if (rejection._tag === "ModelRequired") {
        return MODEL_REQUIRED_TEXT;
      }

      if (rejection._tag === "AlreadySettled") {
        return ALREADY_SETTLED_TEXT;
      }

      return rejection._tag === "NotUsageLimited"
        ? NOT_USAGE_LIMITED_TEXT
        : `The brain refused this (${rejection._tag}).`;
    },
    Denied: () => "This device may not do that. Pair it again from Settings.",
    Unknown: () => "The brain did not answer. Try again.",
    TimedOut: () =>
      "The brain saved this, but the screen has not caught up yet.",
  });

export interface CallFailure {
  readonly _tag: string;
  readonly operation?: string;
  readonly reason: string;
  readonly code?: Option.Option<string>;
  readonly detail?: Option.Option<string>;
}

export const ALLOWED_ORIGINS_HINT =
  "If this page is served from another address, add its origin to the brain's Allowed origins in Settings, or to CAIRN_ALLOWED_ORIGINS on the brain.";

const sentence = (text: string): string =>
  /[.!?]$/u.test(text) ? text : `${text}.`;

const secondsOf = (duration: Duration.Duration): string =>
  String(Math.round(Duration.toSeconds(duration)));

export const SEND_TIMEOUT_TEXT = `The brain did not confirm this message within ${secondsOf(SUBMIT_DEADLINE)} seconds. It may still arrive, so look at the thread before sending it again.`;

export const REQUEST_TIMEOUT_TEXT = `The brain did not answer within ${secondsOf(REQUEST_DEADLINE)} seconds. Try again; if it keeps happening, the brain may be overloaded.`;

export const UNSENDABLE_REQUEST_TEXT =
  "Nothing was sent, because something you entered is too long or not in the right form. Check it and try again.";

export const HAND_REMOVED_SEND_TEXT = `This thread's machine was removed from Cairn, so nothing was sent. ${ADD_IT_AGAIN_TEXT}`;

export const callFailureText = (failure: CallFailure): string => {
  if (failure.reason === "timeout") {
    return failure.operation === "submitTurn"
      ? SEND_TIMEOUT_TEXT
      : REQUEST_TIMEOUT_TEXT;
  }

  const code = Option.getOrElse(failure.code ?? Option.none(), () => "");

  if (failure.reason === "invalid_input" && code === "") {
    return UNSENDABLE_REQUEST_TEXT;
  }

  if (code === "no_model_configured") {
    return NO_MODEL_CONFIGURED_TEXT;
  }

  if (code === "hand_removed" && failure.operation === "submitTurn") {
    return HAND_REMOVED_SEND_TEXT;
  }

  const lead =
    failure._tag === "BrainUnavailable"
      ? "The brain is not connected"
      : "The brain refused the request";
  const label = code === "" ? failure.reason : `${failure.reason}: ${code}`;
  const said = Option.match(failure.detail ?? Option.none(), {
    onNone: () => "",
    onSome: (message) => ` ${sentence(message)}`,
  });
  const hint = code === "origin_refused" ? ` ${ALLOWED_ORIGINS_HINT}` : "";

  return `${lead} (${label}).${said}${hint}`;
};

const SAID_ELSEWHERE: ReadonlySet<string> = new Set([
  "hand_removed",
  "no_model_configured",
]);

export const sendFailureText = (failure: CallFailure): string => {
  const code = Option.getOrElse(failure.code ?? Option.none(), () => "");
  const detail = failure.detail ?? Option.none();

  return failure._tag === "BrainRequestFailed" &&
    failure.reason === "refused" &&
    !SAID_ELSEWHERE.has(code) &&
    Option.isSome(detail)
    ? sentence(detail.value)
    : callFailureText(failure);
};

const LINK_PROBLEM_TEXT: Readonly<Record<LinkProblem, string>> = {
  not_a_brain_address:
    "Enter a brain address such as https://brain.example, or paste a cairn://pair link.",
  not_a_pairing_link: "That link is not a cairn://pair link.",
  bad_brain_url: "The pairing link names no usable brain address.",
  missing_code: "The pairing link carries no pairing code.",
  bad_code: "The pairing code holds characters a code never has.",
  bad_brain_id: "The pairing link names a malformed brain id.",
  unreachable: "Nothing answered at that address. Check it and try again.",
  unauthenticated: "The brain did not accept the code. Ask it for a new one.",
  forbidden:
    "The brain refuses pairing from this page's address. Add this page's origin to the brain's Allowed origins or to CAIRN_ALLOWED_ORIGINS, then try again.",
  refused: "The brain refused. The code may be used or expired.",
  malformed: "The answer did not look like a Cairn brain.",
  invalid_input: "That code is too long to be a pairing code.",
  timeout: "The brain at that address did not answer in time. Try again.",
  brain_mismatch: "A different brain answered than the link names.",
  catalog: "This device could not save the brain. Free some storage.",
};

export const linkProblemText = (problem: LinkProblem): string =>
  LINK_PROBLEM_TEXT[problem];

const CONNECTION_WORD: Readonly<Record<ConnectionState, string>> = {
  connecting: "Connecting",
  live: "Live",
  reconnecting: "Reconnecting",
  unauthenticated: "Sign in needed",
  offline: "Offline",
};

export const connectionWord = (state: ConnectionState): string =>
  CONNECTION_WORD[state];

const PROBLEM_TEXT: Readonly<Record<ConnectionProblem, string>> = {
  unreachable: "The brain cannot be reached.",
  no_network:
    "This device has no network. Cairn connects again as soon as it returns.",
  brain_mismatch: "A different brain answers at this address.",
  unauthenticated: "This device's sign-in expired or was revoked.",
  forbidden:
    "The brain refuses this device or this page's address. Pair again, or add this page's origin to the brain's Allowed origins or CAIRN_ALLOWED_ORIGINS.",
  refused: "The brain refused the connection.",
  malformed: "The brain answered with something unexpected.",
  protocol_mismatch:
    "The brain runs another version of Cairn than this page, so this page does not connect to it.",
};

export const connectionProblemText = (problem: ConnectionProblem): string =>
  PROBLEM_TEXT[problem];

const OPERATION_WORD: Readonly<Record<BrainOperation, string>> = {
  fetchDescriptor: "Reading the brain's details",
  fetchHealth: "Checking the brain's health",
  pairDevice: "Pairing this device",
  issuePairingCode: "Making a pairing code",
  issueWsTicket: "Opening a live connection",
  whoami: "Checking this device's sign-in",
  listProviderMethods: "Listing providers",
  connectProvider: "Connecting a provider",
  refreshProvider: "Refreshing a provider",
  linkExecutor: "Linking Executor",
  executorStatus: "Reading Executor's status",
  listFolders: "Listing folders",
  listCommands: "Listing commands",
  cloneRepo: "Cloning a repository",
  createRepo: "Creating a repository",
  linkPeer: "Linking a brain",
  fetchVapidKey: "Reading the push key",
  subscribePush: "Turning on notifications",
  unsubscribePush: "Turning off notifications",
  submitTurn: "Sending a message",
  fetchTranscriptHistory: "Loading earlier messages",
  findInThread: "Searching the thread",
  fetchTranscriptImage: "Loading an image",
  fetchProjectFavicon: "Loading a project icon",
  createUploadUrl: "Preparing an upload",
  attachmentStatus: "Checking an attachment",
  mintAssetUrl: "Preparing a download",
  fetchAsset: "Loading a file",
  readFile: "Reading a file",
  listDirectory: "Listing a folder",
  searchPaths: "Searching files",
  searchContents: "Searching file contents",
  searchThreads: "Searching threads",
  provideSecret: "Handing over a secret",
  fetchChanges: "Loading changes",
  fetchFilePatch: "Loading a diff",
  changeQueued: "Changing a queued message",
  clearQueue: "Clearing the queue",
  fetchReview: "Loading a review",
  fetchReviewPatch: "Loading a review diff",
  fetchCommits: "Listing commits",
  stopBackgroundCommand: "Stopping a background command",
  listThreadTools: "Listing a thread's tools",
  closeTerminal: "Closing a terminal",
  discoverHand: "Looking for a machine's programs",
  probeHand: "Checking a machine",
  registerHand: "Adding a machine",
  updateHand: "Changing a machine",
  removeHand: "Removing a machine",
  checkHand: "Checking a machine",
  setHandFolder: "Linking a project folder",
  clearHandFolder: "Removing a project folder",
  browseHandFolders: "Listing a machine's folders",
};

export const operationWord = (operation: BrainOperation): string =>
  OPERATION_WORD[operation];

export const SLOW_REQUESTS_TITLE = "Some requests are slow";

export const slowRequestsText = (
  requests: ReadonlyArray<SlowRequest>
): string =>
  `${requests.length === 1 ? "1 request" : `${String(requests.length)} requests`} waiting longer than ${secondsOf(SLOW_REQUEST_AFTER)} seconds.`;

const RUN_FAILURE_TEXT: Readonly<Record<RunFailureClass, string>> = {
  usage_limit: "The provider's usage limit is spent. Try again when it resets.",
  provider_error:
    "The model provider refused the request. Check that the thread's model is still offered and that its provider is healthy.",
  transport_error:
    "The model provider could not be reached. Check the brain's network and try again.",
  brain_restart: "The brain restarted while this thread was working.",
  unknown: "The brain recorded no reason. Its log has the detail.",
};

export const runFailureText = (failure: RunFailureClass): string =>
  RUN_FAILURE_TEXT[failure];

export const launchFailureText = (failure: RunFailureClass): string =>
  failure === "unknown"
    ? "The brain could not prepare this thread's folder or open its conversation."
    : runFailureText(failure);

const RESET_MONTHS: ReadonlyArray<string> = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

const twoDigits = (value: number): string => String(value).padStart(2, "0");

const localClockText = (at: DateTime.Utc, zone: DateTime.TimeZone): string => {
  const parts = DateTime.toParts(DateTime.setZone(at, zone));

  return `${twoDigits(parts.hour)}:${twoDigits(parts.minute)} on ${RESET_MONTHS[parts.month - 1] ?? ""} ${String(parts.day)}`;
};

export const slowRequestLine = (
  request: SlowRequest,
  zone: DateTime.TimeZone
): string => {
  const parts = DateTime.toParts(DateTime.setZone(request.startedAt, zone));

  return `${operationWord(request.operation)}, started ${twoDigits(parts.hour)}:${twoDigits(parts.minute)}:${twoDigits(parts.second)}`;
};

export const usageLimitResetText = (
  resetsAt: DateTime.Utc,
  zone: DateTime.TimeZone
): string =>
  `Usage limit reached. Retry after ${localClockText(resetsAt, zone)}.`;

export const usageLimitResumeText = (
  resumesAt: DateTime.Utc,
  zone: DateTime.TimeZone
): string =>
  `Usage limit reached. Resumes at ${localClockText(resumesAt, zone)}.`;

export const providerWordsText = (words: string): string =>
  `The provider said: ${sentence(words)}`;

const MICROS_PER_DOLLAR = 1_000_000;

export const moneyOf = (micros: number): string =>
  `$${(micros / MICROS_PER_DOLLAR).toFixed(2)}`;

export const tokensOf = (tokens: number): string =>
  tokens >= 1000
    ? `${(tokens / 1000).toFixed(1)}k tokens`
    : `${String(tokens)} tokens`;

export const microsOfDollars = (raw: string): Option.Option<number> => {
  const trimmed = raw.trim();

  if (!/^\d+(?:\.\d{1,2})?$/u.test(trimmed)) {
    return Option.none();
  }

  return Option.some(Math.round(Number(trimmed) * MICROS_PER_DOLLAR));
};

export const dollarsOfMicros = (micros: Option.Option<number>): string =>
  Option.match(micros, {
    onNone: () => "",
    onSome: (value) => (value / MICROS_PER_DOLLAR).toFixed(2),
  });

export const budgetText = (budget: Budget): string => {
  const money = Option.map(budget.maxListMicros, moneyOf);
  const tokens = Option.map(budget.maxTokens, tokensOf);
  const parts = [money, tokens].flatMap((part) => Option.toArray(part));

  return parts.length === 0 ? "No limit" : parts.join(" or ");
};

export const spentText = (spent: Spent): string =>
  spent.unpricedTokens > 0
    ? `${moneyOf(spent.listMicros)} · ${tokensOf(spent.tokens)} (${tokensOf(spent.unpricedTokens)} unpriced)`
    : `${moneyOf(spent.listMicros)} · ${tokensOf(spent.tokens)}`;

const MODE_WORD: Readonly<Record<PermissionMode, string>> = {
  "read-only": "Read only",
  "approval-required": "Ask first",
  "auto-accept-edits": "Accept edits",
  auto: "Auto",
  "full-access": "Full access",
};

export const modeWord = (mode: PermissionMode): string => MODE_WORD[mode];

export const PERMISSION_MODES: ReadonlyArray<PermissionMode> = [
  "read-only",
  "approval-required",
  "auto-accept-edits",
  "auto",
  "full-access",
];

export const PICKABLE_MODES: ReadonlyArray<PermissionMode> =
  PERMISSION_MODES.filter((mode) => mode !== "auto");

export const modesOffered = (
  thread: Pick<ThreadRecord, "modeCeiling" | "lineage" | "workspace">
): ReadonlyArray<PermissionMode> =>
  PICKABLE_MODES.filter((mode) =>
    Option.isNone(
      modeProblem(mode, thread.modeCeiling, thread.lineage, thread.workspace)
    )
  );

const MODE_DESCRIPTION: Readonly<Record<PermissionMode, string>> = {
  "read-only":
    "Reads and searches run; edits, commands and other tools are refused, never asked.",
  "approval-required": "Reads run; edits, commands and other tools ask first.",
  "auto-accept-edits":
    "Reads and edits run; commands and other tools ask first.",
  auto: "Runs as Accept edits until Auto has a rule of its own.",
  "full-access": "Every tool runs without asking.",
};

export const modeDescription = (mode: PermissionMode): string =>
  MODE_DESCRIPTION[mode];

export const titleOr = (
  title: Option.Option<string>,
  fallback: string
): string => Option.getOrElse(title, () => fallback);

export const planUsedText = (used: Option.Option<number>): string =>
  Option.match(used, {
    onNone: () => "Unknown",
    onSome: (share) => `${String(Math.round(share * 100))}%`,
  });

export const timeText = (at: DateTime.Utc): string =>
  `${DateTime.formatIso(at).slice(0, 16).replace("T", " ")} UTC`;

export const budgetRequestOf = (budget: Budget): BudgetRequest => ({
  maxListMicros: budget.maxListMicros,
  maxTokens: budget.maxTokens,
  warnPercent: budget.warnPercent,
});

export const NO_SETTINGS_CHANGE = {
  brainId: Option.none(),
  name: Option.none(),
  titleModel: Option.none(),
  judgeModel: Option.none(),
  defaultBudget: Option.none(),
  bridgeEnabled: Option.none(),
  bridgeSlotCap: Option.none(),
} as const;

const OUTCOME_UNKNOWN_LEAD = "Outcome unknown.";

export const withoutOutcomeLead = (detail: string): string =>
  detail.startsWith(OUTCOME_UNKNOWN_LEAD)
    ? detail.slice(OUTCOME_UNKNOWN_LEAD.length).trimStart()
    : detail;

export const threadStandingOf = (
  threadId: ThreadId,
  thread: ThreadRecord
): Option.Option<HandStanding> =>
  couldNotStart(threadId, thread.run)
    ? Option.none()
    : handStandingOf(
        thread.run,
        thread.workspace._tag === "HandFolder",
        thread.stopRequested
      );

export interface ThreadStateInput {
  readonly standing: Option.Option<HandStanding>;
  readonly activity: RunActivity;
  readonly failure: Option.Option<RunFailureClass>;
  readonly couldNotStart: boolean;
  readonly requestKinds: ReadonlyArray<ApprovalKind>;
  readonly liveChildren: number;
  readonly unseen: boolean;
  readonly isSubagent?: boolean;
}

export interface ThreadStateWord {
  readonly word: string;
  readonly tone: Tone;
}

const asksApproval = (kinds: ReadonlyArray<ApprovalKind>): boolean =>
  kinds.some((kind) => kind !== "question");

const requestWord = (
  kinds: ReadonlyArray<ApprovalKind>
): Option.Option<ThreadStateWord> => {
  if (asksApproval(kinds)) {
    return Option.some({ word: "Needs approval", tone: "waiting" });
  }

  return kinds.length > 0
    ? Option.some({ word: "Needs answer", tone: "waiting" })
    : Option.none();
};

const restingWord = (input: ThreadStateInput): ThreadStateWord => {
  if (input.activity === "failed" && input.couldNotStart) {
    return { word: "Could not start", tone: "failed" };
  }

  if (input.activity === "failed") {
    return Option.contains(input.failure, "usage_limit")
      ? { word: "Limited", tone: "failed" }
      : { word: "Failed", tone: "failed" };
  }

  if (input.liveChildren > 0) {
    return { word: "Waiting on subagents", tone: "working" };
  }

  if (input.isSubagent === true) {
    return {
      word: input.activity === "stopped" ? "Stopped" : "Finished",
      tone: "neutral",
    };
  }

  return input.unseen
    ? { word: "Completed", tone: "done" }
    : { word: "Settled", tone: "neutral" };
};

export const describeThreadState = (input: ThreadStateInput): ThreadStateWord =>
  Option.getOrElse(requestWord(input.requestKinds), () => {
    if (Option.isSome(input.standing)) {
      const { tone, word } = standingStatus(input.standing.value);

      return { tone, word };
    }

    if (input.activity === "preparing") {
      return { word: "Preparing", tone: "working" };
    }

    return input.activity === "working"
      ? { word: "Working", tone: "working" }
      : restingWord(input);
  });

export const rowStandingOf = (
  row: Pick<ThreadRow, "run" | "threadId">,
  placed: boolean
): Option.Option<HandStanding> =>
  couldNotStart(row.threadId, row.run)
    ? Option.none()
    : handStandingOf(row.run, placed);

const rowStateOf = (row: ThreadRow, placed: boolean): ThreadStateInput => ({
  standing: rowStandingOf(row, placed),
  activity: row.run.activity,
  failure: row.run.errorClass,
  couldNotStart: couldNotStart(row.threadId, row.run),
  requestKinds: row.requestKinds,
  liveChildren: row.liveChildren,
  unseen: row.unseen,
  isSubagent: Option.contains(row.relation, "subagent"),
});

export const describeThreadRow = (
  row: ThreadRow,
  placed = false
): ThreadStateWord => describeThreadState(rowStateOf(row, placed));

export const shortRowWord = (row: ThreadRow, placed: boolean): string => {
  const state = rowStateOf(row, placed);

  return Option.match(
    Option.filter(state.standing, () => state.requestKinds.length === 0),
    {
      onNone: () => describeThreadState(state).word,
      onSome: shortStandingWord,
    }
  );
};

const PLURAL_WORD: Readonly<Record<string, string>> = {
  "needs approval": "need approval",
  "needs answer": "need answers",
};

export const countedWord = (count: number, word: string): string =>
  `${String(count)} ${count === 1 ? word : (PLURAL_WORD[word] ?? word)}`;

const RELATION_WORD: Readonly<Record<RelationToParent, string>> = {
  subagent: "Subagent",
  workflow_node: "Workflow node",
  judge: "Judge",
};

export const relationWord = (relation: RelationToParent): string =>
  RELATION_WORD[relation];
