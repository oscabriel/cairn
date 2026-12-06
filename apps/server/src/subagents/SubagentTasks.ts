import { setTimeout as sleep } from "node:timers/promises";

import { narrowerMode } from "@cairn/client-logic/EffectiveMode";
import { ThreadId } from "@cairn/protocol/Ids";
import type { ResolvedModel } from "@cairn/protocol/ModelSpecs";
import type { RuntimeMode } from "@cairn/protocol/Policy";
import {
  MAX_SUBAGENT_DEPTH,
  SUBAGENT_RESULT_ENTRY,
} from "@cairn/protocol/Subagents";
import type { SettlementOutcome } from "@cairn/protocol/Subagents";
import type { DocumentState } from "@cairn/protocol/Thread";
import type { JsonValue } from "@earendil-works/chord/json";
import type { Message } from "@earendil-works/pi-ai";
import type {
  Agent,
  AgentChange,
  ConversationId,
  Cursor,
  EntryId,
  EntryQuery,
  EntryRecord,
  InputSubmissionDraft,
  NextTaskState,
  SettledSubmissionRecord,
  Submission,
  SubmissionRecord,
  TaskRuntime,
  Tx,
} from "@earendil-works/pi-durable";
import {
  configure,
  ConversationBusy,
  defineTask,
  InboxDoc,
  LiveDoc,
} from "@earendil-works/pi-durable";
import { DateTime, Effect, Option, Predicate, Result, Schema } from "effect";

import {
  expirePending,
  RELAYED_QUESTION_TOOL,
  cancelRecord,
} from "../approvals/ApprovalLedger.ts";
import {
  Approvals,
  Permissions,
  ThreadMeta,
  ThreadReceipt,
  writeMode,
} from "../brain/CairnDocs.ts";
import type { ApprovalRecord } from "../brain/CairnDocs.ts";
import { messageText } from "../brain/CommitFeed.ts";
import { documentCall } from "../brain/Durable.ts";
import type { DurableRunner } from "../brain/Durable.ts";
import {
  admitNote,
  applyNote,
  noteEntry,
  readNote,
} from "../brain/NoteAdmission.ts";
import { classifyRunFailure } from "../brain/RunFailure.ts";
import {
  ChildDoc,
  EscalationsDoc,
  isJsonRecord,
  isLinked,
  jsonRecordOf,
  markInputs,
  SubagentsDoc,
} from "../brain/SubagentDocs.ts";
import type {
  RunMarkState,
  SubagentItemState,
  SubagentsState,
} from "../brain/SubagentDocs.ts";
import type {
  SubagentCrashPoint,
  SubagentFaultSet,
} from "../brain/SubagentFaults.ts";
import {
  BRIEF_ANSWER_ENTRY,
  NO_RESULT_ERROR,
  questionFailedText,
  renderAnswer,
  renderBrief,
  renderBriefAnswer,
  renderQuestion,
  renderSettlement,
  renderWake,
  reporterFailedText,
  SubagentRequestIds,
  TYPED_RESULT_SUMMARY,
} from "../brain/SubagentText.ts";
import type { BriefAnswer } from "../brain/SubagentText.ts";
import {
  CAP_TEXT,
  markOf,
  MAX_RESULT_ATTEMPTS,
  NUDGE_TEXT,
  nudgeDue,
  readAttemptState,
  readResult,
} from "../models/ResultTool.ts";
import type { ResultState } from "../models/ResultTool.ts";
import type {
  PrepareChildWorkspace,
  PreparedChildWorkspace,
} from "../workspaces/ChildWorkspaces.ts";
import { countLive, isSpawnBrief, listParent } from "./BrainCap.ts";
import type { BriefFaultHooks } from "./BriefFaults.ts";
import { briefOfPayload, namedSpecOf } from "./Briefs.ts";
import {
  childThreadIdOf,
  conversationOf,
  parentHalted,
  setStatus,
  settlementOf,
  taskOf,
} from "./Delivery.ts";
import type { SettlementState } from "./Delivery.ts";
import {
  CheckWhy,
  checkNotRun,
  checkOfOutcome,
  checkTaskWith,
  doneWhenCommandOf,
} from "./DoneWhenCheck.ts";
import type { CheckCommand, CheckTaskDefinition } from "./DoneWhenCheck.ts";
import { needsDecision } from "./NeedsDecision.ts";
import {
  endUnanswered,
  placedMemoOf,
  questionRecord,
  relayedAsk,
  routeQuestion,
} from "./QuestionRoute.ts";
import type { RouteIo } from "./QuestionRoute.ts";
import { failsVisibly } from "./TaskFailures.ts";
import type { FailedPhase } from "./TaskFailures.ts";
import { awaitDoc, runWait } from "./Waits.ts";

export const ANCHOR_TASK = "cairn.subagent-anchor";

export const BRIEF_TASK = "cairn.subagent-brief";

export const START_TASK = "cairn.subagent-start";

export const BRIEF_TELL_TASK = "cairn.subagent-brief-tell";

export const REPORTER_TASK = "cairn.subagent-reporter";

export const SUBAGENT_WAIT_TASKS: ReadonlySet<string> = new Set([
  BRIEF_TASK,
  BRIEF_TELL_TASK,
  REPORTER_TASK,
  START_TASK,
]);

const BACKGROUND = {
  ownership: { kind: "conversation" },
  background: true,
} as const;

const completed = <S>(): NextTaskState<S, null> => ({
  status: "terminal",
  outcome: { status: "completed", result: null },
});

export const Anchor = defineTask<null, { phase: "done" }, null>({
  name: ANCHOR_TASK,
  version: 1,
  initial: () => ({ phase: "done" }),
  phases: {
    done: async (_anchor, runtime, context) => {
      await runtime.commit(() => completed(), context);
    },
  },
  abort: async (_anchor, runtime, context) => {
    await runtime.commit(
      () => ({ status: "terminal", outcome: { status: "aborted" } }),
      context
    );
  },
});

export type InputPartState =
  | { [key: string]: JsonValue; type: "text"; text: string }
  | { [key: string]: JsonValue; type: "image"; data: string; mimeType: string };

export interface InputEntryState {
  [key: string]: JsonValue;
  kind: string;
  data: JsonValue;
}

export interface ReporterInput {
  [key: string]: JsonValue;
  key: string;
  child: number;
  childThreadId: string;
  requestId: string;
  content: string | Array<InputPartState>;
  entry: InputEntryState | null;
  whenBusy: "steer" | "followUp" | "reject";
  quiet: boolean;
}

interface RunInputs {
  readonly quiet: boolean;
  readonly from: EntryId | undefined;
  readonly inputs: Array<string>;
}

interface RunSpan {
  readonly key: string;
  readonly start: EntryId | undefined;
  readonly end: EntryId | undefined;
}

const RUN_SCAN = 4096;

const RUN_PAGE = 256;

const RUN_CONTINUES: ReadonlySet<string> = new Set([
  "pi.assistant",
  "pi.tool-result",
]);

const midRun = async (tx: Tx, entry: EntryRecord): Promise<boolean> => {
  if (RUN_CONTINUES.has(entry.kind)) {
    return true;
  }

  if (entry.kind !== "pi.compaction" || entry.byTaskId === undefined) {
    return false;
  }

  const task = await tx.task(entry.byTaskId);

  return task?.owner !== undefined;
};

const mayEnd = (entry: EntryRecord): boolean => {
  const [message] = entry.model ?? [];

  return (
    entry.kind === "pi.assistant" &&
    message?.role === "assistant" &&
    message.stopReason !== "toolUse"
  );
};

const callsTools = (entry: EntryRecord): boolean => {
  const [message] = entry.model ?? [];

  return (
    entry.kind === "pi.assistant" &&
    message?.role === "assistant" &&
    message.stopReason === "toolUse" &&
    message.content.some((part) => part.type === "toolCall")
  );
};

const isReset = (entry: EntryRecord): boolean =>
  entry.head !== undefined && entry.head === entry.id;

const isInput = (
  entry: EntryRecord,
  placed: ReadonlyMap<EntryId, SubmissionRecord>
): boolean => {
  if (placed.has(entry.id)) {
    return true;
  }

  const [message] = entry.model ?? [];

  return (
    entry.kind !== "pi.compaction" &&
    !isReset(entry) &&
    message?.role === "user"
  );
};

const goesOn = (entry: EntryRecord, before: EntryRecord | undefined): boolean =>
  before !== undefined &&
  before.byTaskId !== undefined &&
  before.byTaskId === entry.byTaskId &&
  callsTools(before);

const placedWith = (
  entry: EntryRecord,
  previous: EntryRecord | undefined
): boolean =>
  previous !== undefined &&
  entry.id - previous.id === 1 &&
  entry.byTaskId === previous.byTaskId;

const runStart = async (
  tx: Tx,
  child: ConversationId,
  from: EntryId,
  placed: ReadonlyMap<EntryId, SubmissionRecord>
): Promise<EntryId | undefined> => {
  const own = await tx.entry(from);

  if (own === undefined) {
    return undefined;
  }

  let pending: EntryRecord | undefined = own;
  let earliest = own;
  let read = 0;
  let cursor: Cursor | undefined;

  do {
    // oxlint-disable-next-line no-await-in-loop
    const page: Awaited<ReturnType<Tx["scanEntries"]>> = await tx.scanEntries(
      { conversationId: child, maxEntryId: from, order: "descending" },
      RUN_PAGE,
      cursor
    );

    for (const entry of page.items) {
      if (entry.id === from) {
        continue;
      }

      if (pending === undefined) {
        if (isReset(entry)) {
          return earliest.id;
        }

        if (isInput(entry, placed)) {
          pending = entry;
          earliest = entry;
        }

        continue;
      }

      if (isReset(entry)) {
        return pending.id;
      }

      if (entry.kind === "pi.assistant") {
        if (!goesOn(pending, entry)) {
          return pending.id;
        }

        pending = undefined;
      } else if (isInput(entry, placed)) {
        if (!placedWith(pending, entry)) {
          return pending.id;
        }

        pending = entry;
        earliest = entry;
      }
    }

    read += page.items.length;
    cursor = page.next;
  } while (cursor !== undefined && read < RUN_SCAN);

  return cursor === undefined ? earliest.id : undefined;
};

const runExtent = async (
  tx: Tx,
  child: ConversationId,
  from: EntryId,
  placed: ReadonlyMap<EntryId, SubmissionRecord>
): Promise<EntryId | undefined> => {
  let candidate: EntryId | undefined;
  let last = from;
  let before: EntryRecord | undefined;
  let previous: EntryRecord | undefined;
  let read = 0;
  let cursor: Cursor | undefined;

  do {
    // oxlint-disable-next-line no-await-in-loop
    const page: Awaited<ReturnType<Tx["scanEntries"]>> = await tx.scanEntries(
      { conversationId: child, minEntryId: from, order: "ascending" },
      RUN_PAGE,
      cursor
    );

    for (const entry of page.items) {
      // oxlint-disable-next-line no-await-in-loop
      if (candidate !== undefined && !(await midRun(tx, entry))) {
        return candidate;
      }

      if (entry.id === from) {
        previous = entry;
      } else if (isReset(entry)) {
        return last;
      } else if (entry.kind === "pi.assistant") {
        before = entry;
        previous = undefined;
      } else if (isInput(entry, placed)) {
        if (!placedWith(entry, previous) && !goesOn(entry, before)) {
          return last;
        }

        previous = entry;
      }

      candidate = mayEnd(entry) ? entry.id : undefined;
      last = entry.id;
    }

    read += page.items.length;
    cursor = page.next;
  } while (cursor !== undefined && read < RUN_SCAN);

  if (cursor !== undefined) {
    return undefined;
  }

  return last;
};

const answerEnd = async (
  tx: Tx,
  child: ConversationId,
  answer: EntryId
): Promise<EntryId> => {
  let end = answer;
  let cursor: Cursor | undefined;

  do {
    // oxlint-disable-next-line no-await-in-loop
    const page: Awaited<ReturnType<Tx["scanEntries"]>> = await tx.scanEntries(
      { conversationId: child, minEntryId: answer, order: "ascending" },
      RUN_PAGE,
      cursor
    );

    for (const entry of page.items) {
      if (entry.id !== answer && entry.kind !== "pi.tool-result") {
        return end;
      }

      end = entry.id;
    }

    cursor = page.next;
  } while (cursor !== undefined);

  return end;
};

interface RunContext {
  readonly placed: ReadonlyMap<EntryId, SubmissionRecord>;
}

const runContext = async (
  tx: Tx,
  child: ConversationId,
  item: SubagentItemState
): Promise<RunContext> => {
  const requestIds = new Set([
    ...Object.keys(item.inputs),
    ...item.runs.flatMap((mark) =>
      mark.phase === "nudge"
        ? [
            SubagentRequestIds.nudge(item.threadId, mark.seq),
            SubagentRequestIds.answer(item.threadId, mark.seq),
          ]
        : []
    ),
  ]);

  const placed = new Map<EntryId, SubmissionRecord>();

  for (const requestId of requestIds) {
    // oxlint-disable-next-line no-await-in-loop
    const submission = await tx.submissionByRequest(child, requestId);

    if (submission?.entry !== undefined) {
      placed.set(submission.entry, submission);
    }
  }

  return { placed };
};

const runOf = async (
  tx: Tx,
  child: ConversationId,
  submission: SubmissionRecord,
  context: RunContext
): Promise<RunSpan> => {
  const alone = {
    key: `input:${submission.id}`,
    start: submission.entry,
    end: undefined,
  };

  if (submission.type !== "input" || submission.entry === undefined) {
    return alone;
  }

  if (submission.status === "done") {
    return {
      key: `answer:${submission.answer}`,
      start: submission.entry,
      end: await answerEnd(tx, child, submission.answer),
    };
  }

  if (submission.status !== "unanswered") {
    return alone;
  }

  const first = await runStart(tx, child, submission.entry, context.placed);

  if (first === undefined) {
    return alone;
  }

  const end = await runExtent(tx, child, submission.entry, context.placed);

  return { key: `run:${first}`, start: submission.entry, end };
};

const inRun = (
  mine: RunSpan,
  settled: SettledSubmissionRecord,
  other: SubmissionRecord,
  theirs: RunSpan
): boolean =>
  theirs.key === mine.key &&
  (settled.status === "done" ||
    (other.status === "unanswered" &&
      other.reason === settled.reason &&
      JSON.stringify(other.detail ?? null) ===
        JSON.stringify(settled.detail ?? null)));

type NudgeMarkState = Extract<RunMarkState, { phase: "nudge" }>;

const nudgeMarkOf = (
  item: SubagentItemState,
  seq: number,
  requestId: string
): NudgeMarkState | undefined =>
  item.runs.findLast(
    (mark): mark is NudgeMarkState =>
      mark.phase === "nudge" &&
      mark.seq === seq &&
      mark.inputs.includes(requestId)
  );

interface PeerWait {
  readonly waitsOn: string;
  readonly submission: SubmissionRecord;
  readonly quiet: boolean;
  readonly carried: ReadonlyArray<string>;
}

const peerWait = async (
  tx: Tx,
  item: SubagentItemState,
  child: ConversationId,
  requestId: string,
  taskId: number
): Promise<PeerWait | undefined> => {
  const task = await tx.task(taskOf(taskId));
  const state = task?.state;

  if (
    task === undefined ||
    state === undefined ||
    state.status === "completing" ||
    state.status === "terminal" ||
    !isJsonRecord(state.checkpoint)
  ) {
    return undefined;
  }

  const { phase, seq } = state.checkpoint;
  const reporter = isJsonRecord(task.input) ? task.input : {};

  if (phase === "deliver") {
    const submission = await tx.submissionByRequest(child, requestId);

    return submission === undefined
      ? undefined
      : {
          waitsOn: requestId,
          submission,
          quiet: reporter.quiet !== false,
          carried: [],
        };
  }

  const nudge =
    (phase === "nudge" || phase === "answer") && Predicate.isNumber(seq)
      ? nudgeMarkOf(item, seq, requestId)
      : undefined;

  if (nudge === undefined || !Predicate.isString(reporter.childThreadId)) {
    return undefined;
  }

  const waitsOn =
    phase === "answer"
      ? SubagentRequestIds.answer(reporter.childThreadId, nudge.seq)
      : SubagentRequestIds.nudge(reporter.childThreadId, nudge.seq);

  const submission = await tx.submissionByRequest(child, waitsOn);

  return submission === undefined
    ? undefined
    : { waitsOn, submission, quiet: nudge.quiet, carried: nudge.inputs };
};

const peerInRun = async (
  tx: Tx,
  child: ConversationId,
  mine: RunSpan,
  settled: SettledSubmissionRecord,
  peer: PeerWait,
  context: RunContext
): Promise<boolean> =>
  (peer.submission.status === "done" ||
    peer.submission.status === "unanswered") &&
  inRun(
    mine,
    settled,
    peer.submission,
    await runOf(tx, child, peer.submission, context)
  );

const runInputs = async (
  tx: Tx,
  input: ReporterInput,
  item: SubagentItemState,
  current: string,
  own: NudgeMarkState | undefined,
  settled: SettledSubmissionRecord,
  mine: RunSpan,
  context: RunContext
): Promise<RunInputs> => {
  const child = conversationOf(input.child);
  const inputs = [current];
  let quiet = own === undefined ? input.quiet : own.quiet;
  let from = mine.start;

  const add = (requestId: string) => {
    if (!inputs.includes(requestId)) {
      inputs.push(requestId);
    }
  };

  for (const requestId of own?.inputs ?? []) {
    add(requestId);
  }

  for (const [requestId, taskId] of Object.entries(item.inputs)) {
    if (requestId === input.requestId) {
      continue;
    }

    // oxlint-disable-next-line no-await-in-loop
    const peer = await peerWait(tx, item, child, requestId, taskId);

    const joined =
      peer !== undefined &&
      // oxlint-disable-next-line no-await-in-loop
      (await peerInRun(tx, child, mine, settled, peer, context));

    if (joined) {
      add(peer.waitsOn);

      for (const carried of peer.carried) {
        add(carried);
      }

      quiet &&= peer.quiet;

      const { entry } = peer.submission;

      if (entry !== undefined && (from === undefined || entry < from)) {
        from = entry;
      }
    }
  }

  return { quiet, from, inputs };
};

const acceptedIn = async (
  tx: Tx,
  child: ConversationId,
  range: { readonly minEntryId: EntryId; readonly maxEntryId?: EntryId }
): Promise<boolean> => {
  const scan = async (cursor?: Cursor): Promise<boolean> => {
    const page = await tx.scanEntries(
      { conversationId: child, order: "ascending", ...range },
      RUN_PAGE,
      cursor
    );

    if (
      page.items.some((entry) => Option.contains(markOf(entry), "accepted"))
    ) {
      return true;
    }

    return page.next === undefined ? false : await scan(page.next);
  };

  return await scan();
};

type ResultPlace = "none" | "before" | "in" | "after";

const resultPlace = async (
  tx: Tx,
  child: ConversationId,
  from: EntryId | undefined,
  end: EntryId | undefined,
  accepted: Option.Option<ResultState>
): Promise<ResultPlace> => {
  if (Option.isNone(accepted)) {
    return "none";
  }

  if (from === undefined) {
    return "before";
  }

  if (
    await acceptedIn(
      tx,
      child,
      end === undefined
        ? { minEntryId: from }
        : { minEntryId: from, maxEntryId: end }
    )
  ) {
    return "in";
  }

  return end !== undefined && (await acceptedIn(tx, child, { minEntryId: end }))
    ? "after"
    : "before";
};

export const inputPartsOf = (
  content: InputSubmissionDraft["content"]
): string | Array<InputPartState> =>
  Predicate.isString(content)
    ? content
    : content.map((part): InputPartState =>
        part.type === "text"
          ? { type: "text", text: part.text }
          : { type: "image", data: part.data, mimeType: part.mimeType }
      );

const draftOf = (input: ReporterInput): InputSubmissionDraft => {
  const content = Predicate.isString(input.content)
    ? input.content
    : input.content.map((part) =>
        part.type === "text"
          ? { type: "text" as const, text: part.text }
          : {
              type: "image" as const,
              data: part.data,
              mimeType: part.mimeType,
            }
      );

  return input.entry === null
    ? {
        type: "input",
        requestId: input.requestId,
        content,
        whenBusy: input.whenBusy,
      }
    : {
        type: "input",
        requestId: input.requestId,
        content,
        whenBusy: input.whenBusy,
        entry: { kind: input.entry.kind, data: input.entry.data },
      };
};

interface WakeState {
  [key: string]: JsonValue;
  requestId: string;
  text: string;
}

type ReporterState =
  | { phase: "deliver" }
  | { phase: "nudge"; seq: number }
  | {
      phase: "ask";
      seq: number;
      approvalId: string;
      question: string;
      settlement: SettlementState;
      answerEntry: number | null;
      quiet: boolean;
    }
  | { phase: "answer"; seq: number; text: string }
  | {
      phase: "check";
      settlement: SettlementState;
      quiet: boolean;
      command: CheckCommand;
      checkTask: number;
    }
  | { phase: "report"; settlement: SettlementState; quiet: boolean }
  | { phase: "wake"; settlement: SettlementState; wakes: Array<WakeState> };

type AskState = Extract<ReporterState, { phase: "ask" }>;

const answerTextOf = (record: Readonly<ApprovalRecord>): string =>
  renderAnswer(
    record.decidedBy?.kind === "thread" ? "parent" : "user",
    record.answer?.answers?.[0]
  );

export interface BriefInput {
  [key: string]: JsonValue;
  approvalId: string;
}

type BriefState =
  | { phase: "wait"; legacy?: boolean }
  | {
      phase: "tell";
      halted: boolean;
      failure: string | null;
    };

interface StartState {
  [key: string]: JsonValue;
  phase: "start";
  unread?: number;
}

export interface StartFailure {
  [key: string]: JsonValue;
  at: "budget" | "fault" | "role" | "roles" | "room" | "workspace";
  why: string;
  live?: number;
}

const failureWord = (at: StartFailure["at"]): string => {
  if (at === "role") {
    return "model";
  }

  return at === "roles" ? "models" : at;
};

export const MODEL_REREAD_MILLIS = 30_000;

export const MODEL_REREADS = 20;

export interface BriefTellInput {
  [key: string]: JsonValue;
  approvalId: string;
  halted: boolean;
  failure: StartFailure | null;
}

interface BriefTellState {
  [key: string]: JsonValue;
  phase: "tell";
}

const answerOf = (
  record: ApprovalRecord,
  failure: StartFailure | null
): BriefAnswer => {
  if (failure !== null) {
    const unstarted: Record<StartFailure["at"], BriefAnswer> = {
      role: { kind: "noModel", why: failure.why },
      roles: { kind: "modelsUnread", why: failure.why },
      room: { kind: "noRoom", live: failure.live ?? 0 },
      budget: { kind: "noBudget", why: failure.why },
      workspace: { kind: "noWorkspace", why: failure.why },
      fault: { kind: "startFailed", why: failure.why },
    };

    return unstarted[failure.at];
  }

  if (record.status === "expired") {
    return { kind: "expired" };
  }

  return {
    kind: record.status === "revised" ? "revised" : "declined",
    reason: Option.fromNullOr(record.reason),
  };
};

const tellFailed = async (
  tx: Tx,
  failed: FailedPhase<BriefTellInput, BriefTellState>
): Promise<NextTaskState<BriefTellState, null>> => {
  const { conversationId, input, at } = failed;
  const approvals = await tx.doc(Approvals, conversationId);
  const record = approvals.items[input.approvalId];
  const brief = briefOfPayload(record?.payload ?? null);

  if (record !== undefined && Option.isSome(brief)) {
    await admitNote(
      tx,
      conversationId,
      SubagentRequestIds.briefAnswer(input.approvalId),
      noteEntry({
        kind: BRIEF_ANSWER_ENTRY,
        data: {
          briefId: input.approvalId,
          decision: record.status,
          started: false,
        },
        text: renderBriefAnswer(
          brief.value.title,
          answerOf(record, input.failure)
        ),
        at,
      })
    );
  }

  return completed();
};

const nonEmptyCwd = (cwd: string): Option.Option<string> =>
  cwd === "" ? Option.none() : Option.some(cwd);

const entryText = (model: ReadonlyArray<Message> | undefined) => {
  const [message] = model ?? [];

  return message === undefined ? "" : messageText(message);
};

const entriesBetween = (
  conversationId: ConversationId,
  from: EntryId | undefined,
  until: EntryId | undefined,
  order: "ascending" | "descending"
): EntryQuery => {
  if (from === undefined) {
    return until === undefined
      ? { conversationId, order }
      : { conversationId, maxEntryId: until, order };
  }

  return until === undefined
    ? { conversationId, minEntryId: from, order }
    : { conversationId, minEntryId: from, maxEntryId: until, order };
};

const answerAfter = async (
  tx: Tx,
  conversationId: ConversationId,
  after: EntryId,
  until: EntryId | undefined
): Promise<string> => {
  const page = await tx.scanEntries(
    entriesBetween(conversationId, after, until, "descending"),
    50
  );

  const found = page.items.find((entry) => entry.kind === "pi.assistant");

  return entryText(found?.model);
};

const withCleanup = async <A>(
  work: Promise<A>,
  cleanup: () => Promise<void>
): Promise<A> => {
  try {
    return await work;
  } finally {
    await cleanup();
  }
};

interface InputEnd {
  readonly outcome: SettlementOutcome;
  readonly error: string | null;
  readonly usageLimit: boolean;
}

const endOf = (
  settled: SettledSubmissionRecord,
  noResult: Option.Option<string>,
  now: number
): InputEnd => {
  if (Option.isSome(noResult)) {
    return { outcome: "failed", error: noResult.value, usageLimit: false };
  }

  if (settled.status === "done") {
    return { outcome: "completed", error: null, usageLimit: false };
  }

  if (settled.reason === "aborted") {
    return { outcome: "stopped", error: null, usageLimit: false };
  }

  const detail = Predicate.isString(settled.detail)
    ? settled.detail
    : settled.reason;

  const failure = classifyRunFailure({
    message: detail,
    reason: Option.some(settled.reason),
    at: DateTime.makeUnsafe(now),
  });

  return {
    outcome: "failed",
    error: `The child's run failed before it answered: ${detail}`,
    usageLimit: failure.class === "usage_limit",
  };
};

const HANDING_PHASES: ReadonlySet<JsonValue> = new Set([
  "nudge",
  "ask",
  "answer",
]);

export const workAhead = async (
  tx: Tx,
  child: ConversationId,
  item: SubagentItemState,
  mine: string
): Promise<boolean> => {
  for (const [requestId, taskId] of Object.entries(item.inputs)) {
    if (requestId === mine) {
      continue;
    }

    // oxlint-disable-next-line no-await-in-loop
    if ((await tx.submissionByRequest(child, requestId)) === undefined) {
      return true;
    }

    // oxlint-disable-next-line no-await-in-loop
    const task = await tx.task(taskOf(taskId));
    const state = task?.state;

    if (
      state !== undefined &&
      state.status !== "completing" &&
      state.status !== "terminal" &&
      isJsonRecord(state.checkpoint) &&
      HANDING_PHASES.has(state.checkpoint.phase ?? null)
    ) {
      return true;
    }
  }

  return false;
};

const questionOpen = (item: SubagentItemState): boolean =>
  Object.values(item.questions).some(
    (question) => question.state === "pending" || question.state === "escalated"
  );

const settleUnlessWorking = (
  item: SubagentItemState,
  running: boolean,
  ahead: boolean
) => {
  if (running) {
    return;
  }

  if (questionOpen(item)) {
    setStatus(item, "waiting");
  } else if (!ahead) {
    setStatus(item, "settled");
  }
};

const wakeQueued = async (
  tx: Tx,
  parent: ConversationId,
  registry: Readonly<SubagentsState>
): Promise<boolean> => {
  const inbox = await tx.doc(InboxDoc, parent);

  if (!inbox.items.some((item) => item.mode !== "write")) {
    return false;
  }

  for (const item of Object.values(registry.items)) {
    if (item.wake === "quiet") {
      continue;
    }

    for (const mark of item.settlements.toReversed()) {
      // oxlint-disable-next-line no-await-in-loop
      const found = await tx.submissionByRequest(
        parent,
        SubagentRequestIds.wake(item.threadId, mark.seq)
      );

      if (found?.status === "queued") {
        return true;
      }

      if (found !== undefined) {
        break;
      }
    }
  }

  return false;
};

const REPORTER_SCAN = 256;

const wakeFrozen = async (
  tx: Tx,
  parent: ConversationId,
  mine: number
): Promise<boolean> => {
  for (const status of ["running", "pending"] as const) {
    let cursor: Parameters<Tx["scanTasks"]>[2];

    do {
      // oxlint-disable-next-line no-await-in-loop
      const page = await tx.scanTasks(
        { conversationId: parent, kind: REPORTER_TASK, status },
        REPORTER_SCAN,
        cursor
      );

      for (const { id, state } of page.items) {
        const { checkpoint } = state;

        const first =
          Number(id) !== mine &&
          isJsonRecord(checkpoint) &&
          checkpoint.phase === "wake" &&
          Array.isArray(checkpoint.wakes)
            ? checkpoint.wakes[0]
            : undefined;

        if (
          isJsonRecord(first) &&
          Predicate.isString(first.requestId) &&
          // oxlint-disable-next-line no-await-in-loop
          (await tx.submissionByRequest(parent, first.requestId)) === undefined
        ) {
          return true;
        }
      }

      cursor = page.next;
    } while (cursor !== undefined);
  }

  return false;
};

const TURN_SCAN = 500;

const turnsAfter = async (
  tx: Tx,
  conversationId: ConversationId,
  from: EntryId | undefined,
  until: EntryId | undefined
): Promise<number> => {
  if (from === undefined) {
    return 0;
  }

  const page = await tx.scanEntries(
    entriesBetween(conversationId, from, until, "ascending"),
    TURN_SCAN
  );

  return page.items.filter((entry) => entry.kind === "pi.assistant").length;
};

const TOTAL_TURN_SCAN = 4 * TURN_SCAN;

const turnsTotal = async (
  tx: Tx,
  conversationId: ConversationId
): Promise<number> => {
  let total = 0;
  let read = 0;
  let cursor: Parameters<Tx["scanEntries"]>[2];

  do {
    // oxlint-disable-next-line no-await-in-loop
    const page = await tx.scanEntries(
      { conversationId, order: "ascending" },
      TURN_SCAN,
      cursor
    );

    total += page.items.filter((entry) => entry.kind === "pi.assistant").length;
    read += page.items.length;
    cursor = page.next;
  } while (cursor !== undefined && read < TOTAL_TURN_SCAN);

  return total;
};

const lastSpoken = async (
  tx: Tx,
  conversationId: ConversationId,
  until: EntryId | undefined
): Promise<string> => {
  const page = await tx.scanEntries(
    entriesBetween(conversationId, undefined, until, "descending"),
    50
  );

  for (const entry of page.items) {
    const text = entry.kind === "pi.assistant" ? entryText(entry.model) : "";

    if (text.trim() !== "") {
      return text;
    }
  }

  return "";
};

export interface StartReads {
  readonly parentLink: Option.Option<{
    readonly depth: number;
    readonly rootThreadId: string;
  }>;
  readonly model: Option.Option<{
    readonly provider: string;
    readonly modelId: string;
  }>;
  readonly thinkingLevel: Option.Option<Agent["thinkingLevel"]>;
  readonly childThreadId: ThreadId;
  readonly dispatch: Option.Option<ResolvedModel>;
  readonly literal: Option.Option<ResolvedModel>;
  readonly workspace: PreparedChildWorkspace;
}

export interface ChildWorkspaceAccess {
  readonly prepare: (
    input: PrepareChildWorkspace
  ) => Promise<Result.Result<PreparedChildWorkspace, string>>;
}

const tellParent = async <I, S, H extends object>(
  runtime: TaskRuntime<I, S, null, H>,
  approvalId: string,
  halted: boolean,
  failure: StartFailure | null,
  context: Parameters<typeof runWait>[2],
  delayMillis: number
) => {
  const parent = runtime.conversationId;

  if (delayMillis > 0) {
    await sleep(delayMillis);
  }

  const approvals = await runtime.snapshot(Approvals, parent, context);
  const record = approvals?.items[approvalId];
  const brief = briefOfPayload(record?.payload ?? null);

  if (record !== undefined && Option.isSome(brief)) {
    const text = renderBriefAnswer(
      brief.value.title,
      answerOf(record, failure)
    );

    const requestId = SubagentRequestIds.briefAnswer(approvalId);

    const data = {
      briefId: approvalId,
      decision: record.status,
      started: false,
    };

    const conversation = await runtime.conversation(parent, context);

    await runtime.commit(async (tx): Promise<NextTaskState<S, null>> => {
      const stopped = halted || (await parentHalted(tx, parent));

      await (stopped
        ? admitNote(
            tx,
            parent,
            requestId,
            noteEntry({
              kind: BRIEF_ANSWER_ENTRY,
              data,
              text,
              at: runtime.now(),
            })
          )
        : conversation?.admit(tx, {
            type: "input",
            requestId,
            content: text,
            whenBusy: "followUp",
            entry: { kind: BRIEF_ANSWER_ENTRY, data },
          }));

      return completed();
    }, context);

    return;
  }

  await runtime.commit(() => completed(), context);
};

export interface ModelFailure {
  readonly retry: boolean;
  readonly why: string;
}

export interface ModelAccess {
  readonly resolve: (
    spec: string
  ) => Promise<Result.Result<ResolvedModel, ModelFailure>>;
}

export interface BudgetAccess {
  readonly admit: (
    parentThreadId: string
  ) => Promise<Result.Result<void, string>>;
}

export interface TaskDependencies {
  readonly run: DurableRunner;
  readonly faults: SubagentFaultSet;
  readonly childAgent: (typed: boolean) => AgentChange;
  readonly workspaces: ChildWorkspaceAccess;
  readonly settleDelayMillis: (quiet: boolean) => number;
  readonly wakeDelayMillis: number;
  readonly wokenDelayMillis: number;
  readonly briefFaults: BriefFaultHooks;
  readonly models: ModelAccess;
  readonly budgets: BudgetAccess;
  readonly maxLivePerBrain: number;
  readonly questionTtlMillis: number;
  readonly questionWindowMillis: number;
  readonly crashAt: (point: SubagentCrashPoint) => void;
}

const StoredBriefInput = Schema.Struct({ approvalId: Schema.String });

const LegacyTell = Schema.Struct({
  phase: Schema.Literal("tell"),
  halted: Schema.Boolean,
  failure: Schema.optionalKey(Schema.Unknown),
});

const briefInputId = (input: JsonValue): string =>
  Option.match(Schema.decodeUnknownOption(StoredBriefInput)(input), {
    onNone: () => "",
    onSome: (found) => found.approvalId,
  });

const legacyCheckpoint = (checkpoint: JsonValue): BriefState =>
  Option.match(Schema.decodeUnknownOption(LegacyTell)(checkpoint), {
    onNone: (): BriefState => ({ phase: "wait", legacy: true }),
    onSome: (tell): BriefState => ({
      phase: "tell",
      halted: tell.halted,
      failure: Option.getOrNull(
        Schema.decodeUnknownOption(Schema.String)(tell.failure)
      ),
    }),
  });

const ANSWER_SCAN_CEILING = 4096;

const answerTaskExists = async (
  tx: Tx,
  parent: ConversationId,
  approvalId: string
): Promise<boolean> => {
  for (const kind of [START_TASK, BRIEF_TELL_TASK]) {
    let cursor: Parameters<Tx["scanTasks"]>[2];
    let read = 0;

    do {
      // oxlint-disable-next-line no-await-in-loop
      const page = await tx.scanTasks(
        { conversationId: parent, kind },
        256,
        cursor
      );

      if (
        page.items.some((found) => briefInputId(found.input) === approvalId)
      ) {
        return true;
      }

      read += page.items.length;
      cursor = page.next;
    } while (cursor !== undefined && read < ANSWER_SCAN_CEILING);
  }

  return false;
};

const answerEntryOf = (settled: SettledSubmissionRecord) =>
  settled.type === "input" && settled.status === "done" ? settled.answer : null;

const taskRouteIo = (
  runtime: TaskRuntime<ReporterInput, ReporterState, null, object>,
  context: Parameters<typeof runWait>[2],
  crashAt: (point: SubagentCrashPoint) => void,
  run: DurableRunner
): RouteIo => ({
  run,
  observer: runtime,
  now: () => runtime.now(),
  placedAt: async (approvalId, candidate) =>
    await runtime.memo(placedMemoOf(approvalId), candidate, context),
  conversation: async (id) => await runtime.conversation(id, context),
  commitDocs: async (change) => {
    await runtime.commit(async (tx) => {
      await change(tx);
    }, context);
  },
  offered: () => {
    crashAt("relayed-routed");
  },
});

const firstReason = (
  reasons: ReadonlyArray<readonly [applies: boolean, why: string]>
): string => reasons.find(([applies]) => applies)?.[1] ?? "none";

const isLatest = (item: Readonly<SubagentItemState>, seq: number): boolean =>
  item.settlements.at(-1)?.seq === seq;

const afterSettled = async (
  tx: Tx,
  checkDefinition: CheckTaskDefinition,
  parent: ConversationId,
  item: SubagentItemState,
  child: ConversationId,
  settlement: SettlementState,
  quiet: boolean,
  now: number
): Promise<NextTaskState<ReporterState, null>> => {
  const approvals = await tx.doc(Approvals, parent);

  const command = Option.flatMap(
    briefOfPayload(approvals.items[item.briefApprovalId]?.payload ?? null),
    doneWhenCommandOf
  );

  if (Option.isNone(command)) {
    return {
      status: "running",
      checkpoint: { phase: "report", settlement, quiet },
    };
  }

  const link = await tx.doc(ChildDoc, child);

  if (settlement.outcome !== "completed") {
    const check = checkNotRun(
      command.value,
      CheckWhy.outcome(settlement.outcome),
      now
    );

    link.check = check;

    return {
      status: "running",
      checkpoint: {
        phase: "report",
        settlement: { ...settlement, check },
        quiet,
      },
    };
  }

  const checkTask = await tx.createTask(checkDefinition, command.value, {
    ...BACKGROUND,
    conversationId: child,
  });

  link.check = {
    verdict: "running",
    argv: [...command.value.argv],
    expectExit: command.value.expectExit,
  };

  return {
    status: "running",
    checkpoint: {
      phase: "check",
      settlement,
      quiet,
      command: command.value,
      checkTask: Number(checkTask),
    },
  };
};

export const subagentTaskSet = (dependencies: TaskDependencies) => {
  const {
    run: runner,
    crashAt,
    faults,
    settleDelayMillis,
    wakeDelayMillis,
    wokenDelayMillis,
    briefFaults,
    questionTtlMillis,
    questionWindowMillis,
  } = dependencies;

  const Check = checkTaskWith(crashAt);

  const submitId = (requestId: string, now: number) =>
    faults.freshIds ? `${requestId}-${String(now)}` : requestId;

  const followChild = async (
    runtime: TaskRuntime<ReporterInput, ReporterState, null, object>,
    input: ReporterInput,
    context: Parameters<typeof runWait>[2]
  ) => {
    const child = conversationOf(input.child);
    const parent = runtime.conversationId;
    const watch = await runtime.watchDoc(Approvals, child, context);

    const apply = async (
      value: Readonly<{ items: Record<string, ApprovalRecord> }> | null
    ) => {
      const pending = Object.values(value?.items ?? {}).filter(
        (record) => record.status === "pending"
      );

      const offered: Array<ApprovalRecord> = [];
      let description = Option.none<string>();

      await runtime.commit(async (tx) => {
        const live = await tx.doc(LiveDoc, child);
        const registry = await tx.doc(SubagentsDoc, parent);
        const item = registry.items[input.key];

        if (
          item === undefined ||
          item.status === "settled" ||
          live.run === undefined
        ) {
          return;
        }

        setStatus(item, pending.length > 0 ? "waiting" : "working");

        if (faults.routeApprovalToParent) {
          for (const record of pending) {
            if (
              record.kind !== "user-input" &&
              item.questions[record.id] === undefined
            ) {
              item.questions[record.id] = {
                state: "pending",
                escalatedAt: null,
              };
              offered.push({ ...record });
            }
          }
        }

        description = Option.some(item.description);
      }, context);

      if (offered.length > 0 && Option.isSome(description)) {
        const conversation = await runtime.conversation(parent, context);

        for (const record of offered) {
          // oxlint-disable-next-line no-await-in-loop
          await conversation?.submit(
            {
              type: "input",
              requestId: SubagentRequestIds.question(
                input.childThreadId,
                record.id
              ),
              content: renderQuestion(description.value, record.summary),
              whenBusy: "followUp",
            },
            context
          );
        }
      }
    };

    if (watch === undefined) {
      return async () => {
        await Promise.resolve();
      };
    }

    await apply(watch.value);
    watch.start(async (call) => {
      for (const value of Option.toArray(documentCall(call))) {
        try {
          // oxlint-disable-next-line no-await-in-loop
          await apply(value);
        } catch (error) {
          runtime.report(error);
        }
      }
    });

    return async () => {
      await watch.stop();
    };
  };

  const settledOrExpired = async (
    runtime: TaskRuntime<ReporterInput, ReporterState, null, object>,
    child: ConversationId,
    approvalId: string,
    context: Parameters<typeof runWait>[2]
  ): Promise<void> => {
    const approvals = await runtime.snapshot(Approvals, child, context);
    const record = approvals?.items[approvalId];

    if (record === undefined || record.status !== "pending") {
      return;
    }

    const remaining = Math.max(0, record.expiresAt - runtime.now());

    const found = await runWait(
      runner,
      awaitDoc(runtime, Approvals, child, (value) => {
        const current = value?.items[approvalId];

        return current === undefined || current.status !== "pending"
          ? Option.some(true)
          : Option.none();
      }).pipe(Effect.timeoutOption(remaining), Effect.map(Option.flatten)),
      context
    );

    if (Option.isNone(found)) {
      await runtime.commit(async (tx) => {
        const ledger = await tx.doc(Approvals, child);
        const expiring = ledger.items[approvalId];

        if (expiring !== undefined) {
          expirePending(expiring, runtime.now());
        }
      }, context);
    }
  };

  interface RelayedRun {
    readonly input: ReporterInput;
    readonly item: SubagentItemState;
    readonly key: string;
    readonly run: RunInputs;
    readonly answer: EntryRecord | undefined;
    readonly answerEntry: number | null;
    readonly settlement: SettlementState;
    readonly reporterTask: number;
    readonly now: number;
    readonly outcome: SettlementOutcome;
    readonly reported: boolean;
    readonly typed: boolean;
  }

  const relayQuestion = async (
    tx: Tx,
    relayed: RelayedRun
  ): Promise<Option.Option<NextTaskState<ReporterState, null>>> => {
    const { input, item } = relayed;

    const asked =
      relayed.answer === undefined ? "" : entryText(relayed.answer.model);

    if (
      relayed.outcome !== "completed" ||
      relayed.reported ||
      relayed.typed ||
      relayed.run.quiet ||
      !needsDecision(asked)
    ) {
      return Option.none();
    }

    const seq = item.runs.length + 1;

    const approvalId = SubagentRequestIds.answerQuestion(
      input.childThreadId,
      seq
    );

    const { question, options } = relayedAsk(asked);
    const { items } = await tx.doc(Approvals, conversationOf(input.child));

    items[approvalId] ??= questionRecord(
      {
        approvalId,
        toolTaskId: relayed.reporterTask,
        tool: RELAYED_QUESTION_TOOL,
        source: "answer",
        askedAt: relayed.now,
        question,
        options,
      },
      questionTtlMillis
    );

    item.questions[approvalId] = { state: "pending", escalatedAt: null };
    item.runs.push({
      run: relayed.key,
      phase: "nudge",
      seq,
      inputs: relayed.run.inputs,
      quiet: relayed.run.quiet,
    });
    setStatus(item, "waiting");

    return Option.some({
      status: "running",
      checkpoint: {
        phase: "ask",
        seq,
        approvalId,
        question,
        settlement: relayed.settlement,
        answerEntry: relayed.answerEntry,
        quiet: relayed.run.quiet,
      },
    });
  };

  const settle = async (
    tx: Tx,
    parent: ConversationId,
    input: ReporterInput,
    current: string,
    settled: SettledSubmissionRecord,
    accepted: Option.Option<ResultState>,
    now: number,
    nudgeSeq: Option.Option<number>,
    reporterTask: number
  ): Promise<NextTaskState<ReporterState, null>> => {
    const child = conversationOf(input.child);

    const answerEntry = answerEntryOf(settled);

    const answer =
      answerEntry === null ? undefined : await tx.entry(answerEntry);

    const total = await turnsTotal(tx, child);

    const registry = await tx.doc(SubagentsDoc, parent);
    const item = registry.items[input.key];

    if (item === undefined) {
      return completed();
    }

    const ahead = await workAhead(tx, child, item, input.requestId);
    const live = await tx.doc(LiveDoc, child);
    const running = live.run !== undefined;
    const context = await runContext(tx, child, item);
    const mine = await runOf(tx, child, settled, context);

    const cutShort =
      settled.status === "unanswered" && settled.entry !== undefined
        ? await answerAfter(tx, child, settled.entry, mine.end)
        : "";

    const turns = await turnsAfter(tx, child, settled.entry, mine.end);

    const spoken = Option.isSome(accepted)
      ? await lastSpoken(tx, child, mine.end)
      : "";

    const marked = item.runs.filter(
      (mark) =>
        mark.run === mine.key || markInputs(item, mark).includes(current)
    );

    if (marked.length > 0) {
      if (marked.some((mark) => mark.phase === "settled")) {
        settleUnlessWorking(item, running, ahead);
      }

      return completed();
    }

    const own = Option.getOrUndefined(
      Option.flatMap(nudgeSeq, (seq) =>
        Option.fromUndefinedOr(nudgeMarkOf(item, seq, input.requestId))
      )
    );

    const run = await runInputs(
      tx,
      input,
      item,
      current,
      own,
      settled,
      mine,
      context
    );

    const link = await tx.doc(ChildDoc, child);

    const place = await resultPlace(tx, child, run.from, mine.end, accepted);
    const result = place === "in" ? accepted : Option.none<ResultState>();

    const missing =
      link.resultSchema !== null &&
      settled.status === "done" &&
      (place === "none" || place === "after")
        ? Option.some(
            await readAttemptState(tx, child, Option.fromUndefinedOr(mine.end))
          )
        : Option.none();

    const seq = item.settlements.length + 1;

    if (Option.isSome(missing) && nudgeDue(missing.value)) {
      item.runs.push({
        run: mine.key,
        phase: "nudge",
        seq,
        inputs: run.inputs,
        quiet: run.quiet,
      });

      return {
        status: "running",
        checkpoint: { phase: "nudge", seq },
      };
    }

    const report = Option.fromNullOr(link.report);

    const noResult = Option.map(missing, (state) =>
      state.used >= MAX_RESULT_ATTEMPTS ? CAP_TEXT : NO_RESULT_ERROR
    );

    const end = endOf(settled, noResult, now);

    const worded = Option.match(report, {
      onNone: () => (answer === undefined ? cutShort : entryText(answer.model)),
      onSome: (found) => found.summary,
    });

    const typedSummary = spoken.trim() === "" ? TYPED_RESULT_SUMMARY : spoken;

    const settlement: SettlementState = {
      subagent: input.childThreadId,
      seq,
      outcome: end.outcome,
      summary:
        worded.trim() === "" && Option.isSome(result) ? typedSummary : worded,
      divergence: Option.match(result, {
        onNone: () =>
          Option.match(report, {
            onNone: () => "not reported",
            onSome: (found) => found.divergence,
          }),
        onSome: (found) => found.divergence,
      }),
      payload: Option.match(result, {
        onNone: () => null,
        onSome: (found) => found.result,
      }),
      commit: Option.match(report, {
        onNone: () => null,
        onSome: (found) => found.commit,
      }),
      branch: null,
      turns: { thisRun: turns, total },
      error: end.error,
      usageLimit: end.usageLimit,
    };

    const asked = await relayQuestion(tx, {
      input,
      item,
      key: mine.key,
      run,
      answer,
      answerEntry,
      settlement,
      reporterTask,
      now,
      outcome: end.outcome,
      reported: Option.isSome(report),
      typed: Option.isSome(missing) || link.resultSchema !== null,
    });

    if (Option.isSome(asked)) {
      return asked.value;
    }

    item.settlements.push({
      seq,
      outcome: end.outcome,
      answerEntry,
      reportedAt: now,
      inputs: run.inputs,
    });

    item.runs.push({ run: mine.key, phase: "settled", seq });

    link.report = null;
    settleUnlessWorking(item, running, ahead);

    return await afterSettled(
      tx,
      Check,
      parent,
      item,
      child,
      settlement,
      run.quiet,
      now
    );
  };

  const deliverAndSettle = async (
    runtime: TaskRuntime<ReporterInput, ReporterState, null, object>,
    input: ReporterInput,
    current: string,
    submission: Submission,
    context: Parameters<typeof runWait>[2],
    nudgeSeq: Option.Option<number>
  ) => {
    const unfollowChild = await followChild(runtime, input, context);

    const settled = await withCleanup(submission.wait(context), async () => {
      await unfollowChild();
    });

    const delay = settleDelayMillis(input.quiet);

    if (delay > 0) {
      await sleep(delay);
    }

    crashAt("reporter-answered");

    const child = conversationOf(input.child);
    const result = await readResult(runtime, child, context);

    await runtime.commit(
      async (tx) =>
        await settle(
          tx,
          runtime.conversationId,
          input,
          current,
          settled,
          result,
          runtime.now(),
          nudgeSeq,
          Number(runtime.taskId)
        ),
      context
    );
  };

  const settleUnanswered = async (
    tx: Tx,
    parent: ConversationId,
    input: ReporterInput,
    asked: AskState,
    now: number
  ): Promise<NextTaskState<ReporterState, null>> => {
    const child = conversationOf(input.child);

    const live = await tx.doc(LiveDoc, child);
    const current = await tx.doc(SubagentsDoc, parent);
    const item = current.items[input.key];

    const ahead =
      item !== undefined && (await workAhead(tx, child, item, input.requestId));

    await endUnanswered(tx, {
      parentConversationId: parent,
      childConversationId: child,
      approvalId: asked.approvalId,
      now,
    });

    const mark = item?.runs.find(
      (found) => found.phase === "nudge" && found.seq === asked.seq
    );

    if (item === undefined || mark === undefined) {
      return completed();
    }

    const next = item.settlements.length + 1;
    const settling = { ...asked.settlement, seq: next };

    item.settlements.push({
      seq: next,
      outcome: settling.outcome,
      answerEntry: asked.answerEntry,
      reportedAt: now,
      inputs: [...markInputs(item, mark)],
    });
    item.runs.push({ run: mark.run, phase: "settled", seq: next });
    settleUnlessWorking(item, live.run !== undefined, ahead);

    return await afterSettled(
      tx,
      Check,
      parent,
      item,
      child,
      settling,
      asked.quiet,
      now
    );
  };

  const askFailed = async (
    tx: Tx,
    failed: FailedPhase<ReporterInput, ReporterState>,
    asked: AskState
  ): Promise<NextTaskState<ReporterState, null>> => {
    const { conversationId: parent, input, why, at } = failed;
    const { items } = await tx.doc(Approvals, conversationOf(input.child));
    const record = items[asked.approvalId];

    if (record?.status === "accepted") {
      return {
        status: "running",
        checkpoint: {
          phase: "answer",
          seq: asked.seq,
          text: answerTextOf(record),
        },
      };
    }

    if (record !== undefined) {
      cancelRecord(
        record,
        at,
        "run-stopped",
        Option.some(questionFailedText(why))
      );
    }

    return await settleUnanswered(tx, parent, input, asked, at);
  };

  const reporterFailed = async (
    tx: Tx,
    failed: FailedPhase<ReporterInput, ReporterState>
  ): Promise<NextTaskState<ReporterState, null>> => {
    const { conversationId: parent, input, checkpoint, why, at } = failed;
    const child = conversationOf(input.child);

    if (checkpoint.phase === "ask") {
      return await askFailed(tx, failed, checkpoint);
    }

    let decided = Option.none<SettlementState>();

    if (checkpoint.phase === "report" || checkpoint.phase === "wake") {
      decided = Option.some(checkpoint.settlement);
    } else if (checkpoint.phase === "check") {
      decided = Option.some({
        ...checkpoint.settlement,
        check: checkNotRun(checkpoint.command, CheckWhy.threw(why), at),
      });
    }

    const registry = await tx.doc(SubagentsDoc, parent);
    const item = registry.items[input.key];

    const ahead =
      item !== undefined && (await workAhead(tx, child, item, input.requestId));

    const settled =
      item?.settlements.some((mark) => mark.inputs.includes(input.requestId)) ??
      true;

    const seq = Option.match(decided, {
      onNone: () => (item?.settlements.length ?? 0) + 1,
      onSome: (found) => found.seq,
    });

    const note = SubagentRequestIds.note(input.childThreadId, seq);
    const reads = await readNote(tx, parent, note);

    if (item === undefined || (Option.isNone(decided) && settled)) {
      return completed();
    }

    const settlement: SettlementState = Option.getOrElse(decided, () => ({
      subagent: input.childThreadId,
      seq,
      outcome: "failed" as const,
      summary: "",
      divergence: "not reported",
      payload: null,
      commit: null,
      branch: null,
      turns: { thisRun: 0, total: 0 },
      error: reporterFailedText(why),
      usageLimit: false,
    }));

    if (Option.isNone(decided)) {
      item.settlements.push({
        seq,
        outcome: "failed",
        answerEntry: null,
        reportedAt: at,
        inputs: [input.requestId],
      });
      settleUnlessWorking(item, false, ahead);
    }

    await applyNote(
      tx,
      parent,
      note,
      reads,
      noteEntry({
        kind: SUBAGENT_RESULT_ENTRY,
        data: settlement,
        text: renderSettlement(item.description, settlementOf(settlement)),
        at,
      })
    );

    item.delivered = Math.max(item.delivered, seq);

    if (
      checkpoint.phase === "check" &&
      settlement.check !== undefined &&
      isLatest(item, seq)
    ) {
      const link = await tx.doc(ChildDoc, child);

      link.check = settlement.check;
    }

    return completed();
  };

  const reporterPhase = failsVisibly<
    ReporterInput,
    ReporterState,
    null,
    object
  >(reporterFailed);

  const Reporter = defineTask<ReporterInput, ReporterState, null>({
    name: REPORTER_TASK,
    version: 1,
    initial: () => ({ phase: "deliver" }),
    phases: {
      deliver: reporterPhase(async (task, runtime, context) => {
        const { input } = task;

        const child = await runtime.conversation(
          conversationOf(input.child),
          context
        );

        if (child === undefined) {
          await runtime.commit(() => completed(), context);

          return;
        }

        let submission: Submission;

        try {
          submission = await child.submit(
            {
              ...draftOf(input),
              requestId: submitId(input.requestId, runtime.now()),
            },
            context
          );

          if (input.requestId === SubagentRequestIds.brief(input.key)) {
            briefFaults.at("submitted");
          }
        } catch (error) {
          if (!(error instanceof ConversationBusy)) {
            throw error;
          }

          await runtime.commit(async (tx) => {
            const registry = await tx.doc(SubagentsDoc, runtime.conversationId);

            const item = registry.items[input.key];

            if (item !== undefined) {
              item.inputs = Object.fromEntries(
                Object.entries(item.inputs).filter(
                  ([requestId]) => requestId !== input.requestId
                )
              );
            }

            return completed();
          }, context);

          return;
        }

        crashAt("reporter-submitted");

        await deliverAndSettle(
          runtime,
          input,
          input.requestId,
          submission,
          context,
          Option.none()
        );
      }),
      nudge: reporterPhase(async (task, runtime, context) => {
        const { input } = task;
        const { seq } = task.state.checkpoint;
        const nudge = SubagentRequestIds.nudge(input.childThreadId, seq);

        crashAt("nudge-marked");

        const child = await runtime.conversation(
          conversationOf(input.child),
          context
        );

        if (child === undefined) {
          await runtime.commit(() => completed(), context);

          return;
        }

        const submission = await child.submit(
          {
            type: "input",
            requestId: submitId(nudge, runtime.now()),
            content: NUDGE_TEXT,
            whenBusy: "followUp",
          },
          context
        );

        crashAt("nudge-submitted");

        await deliverAndSettle(
          runtime,
          input,
          nudge,
          submission,
          context,
          Option.some(seq)
        );
      }),
      ask: reporterPhase(async (task, runtime, context) => {
        const { input } = task;

        const { seq, approvalId, question } = task.state.checkpoint;

        const parent = runtime.conversationId;

        crashAt("relayed-asked");

        const child = conversationOf(input.child);
        const registry = await runtime.snapshot(SubagentsDoc, parent, context);

        const settled = settledOrExpired(runtime, child, approvalId, context);

        await routeQuestion(
          taskRouteIo(runtime, context, crashAt, runner),
          {
            parent,
            child,
            childThreadId: input.childThreadId,
            approvalId,
            description: registry?.items[input.key]?.description ?? "",
            question,
            windowMillis: questionWindowMillis,
            settled,
            offerHalted: faults.wakeStoppedParent,
            freshId: faults.freshQuestionIds,
          },
          context
        );

        await settled;

        const approvals = await runtime.snapshot(Approvals, child, context);
        const record = approvals?.items[approvalId];

        if (record?.status === "accepted") {
          const text = answerTextOf(record);

          await runtime.commit(
            () => ({
              status: "running",
              checkpoint: { phase: "answer", seq, text },
            }),
            context
          );

          return;
        }

        await runtime.commit(
          async (tx) =>
            await settleUnanswered(
              tx,
              parent,
              input,
              task.state.checkpoint,
              runtime.now()
            ),
          context
        );
      }),
      answer: reporterPhase(async (task, runtime, context) => {
        const { input } = task;
        const { seq, text } = task.state.checkpoint;
        const requestId = SubagentRequestIds.answer(input.childThreadId, seq);

        crashAt("relayed-answered");

        const child = await runtime.conversation(
          conversationOf(input.child),
          context
        );

        if (child === undefined) {
          await runtime.commit(() => completed(), context);

          return;
        }

        const submission = await child.submit(
          {
            type: "input",
            requestId,
            content: text,
            whenBusy: "followUp",
          },
          context
        );

        crashAt("relayed-answer-submitted");

        await deliverAndSettle(
          runtime,
          input,
          requestId,
          submission,
          context,
          Option.some(seq)
        );
      }),
      check: reporterPhase(async (task, runtime, context) => {
        const { input } = task;
        const { settlement, quiet, command, checkTask } = task.state.checkpoint;
        const parent = runtime.conversationId;

        crashAt("reporter-checking");

        const settled = await runtime.waitForTask(taskOf(checkTask), context);

        const check = checkOfOutcome(
          settled.state.outcome,
          command,
          runtime.now()
        );

        await runtime.commit(async (tx) => {
          const registry = await tx.doc(SubagentsDoc, parent);
          const item = registry.items[input.key];

          if (item !== undefined && isLatest(item, settlement.seq)) {
            const link = await tx.doc(ChildDoc, conversationOf(input.child));

            link.check = check;
          }

          return {
            status: "running",
            checkpoint: {
              phase: "report",
              settlement: { ...settlement, check },
              quiet,
            },
          };
        }, context);

        runner.line(`subagent result checked: ${check.verdict}`, {
          event: "subagent_checked",
          conversationId: parent,
          taskId: runtime.taskId,
          childThreadId: input.childThreadId,
          seq: settlement.seq,
          verdict: check.verdict,
        });
      }),
      report: reporterPhase(async (task, runtime, context) => {
        const { input } = task;
        const { settlement, quiet } = task.state.checkpoint;
        const parent = runtime.conversationId;

        crashAt("reporter-settled");

        const fresh = runtime.now();

        const deliveries = faults.deliverTwice
          ? [1, 2].map((attempt) => ({
              note: `${SubagentRequestIds.note(input.childThreadId, settlement.seq)}-${fresh}-${attempt}`,
              wake: `${SubagentRequestIds.wake(input.childThreadId, settlement.seq)}-${fresh}-${attempt}`,
            }))
          : [
              {
                note: SubagentRequestIds.note(
                  input.childThreadId,
                  settlement.seq
                ),
                wake: SubagentRequestIds.wake(
                  input.childThreadId,
                  settlement.seq
                ),
              },
            ];

        let reported = { noted: false, wakes: false, withheld: "child-gone" };

        await runtime.commit(
          async (tx): Promise<NextTaskState<ReporterState, null>> => {
            const halted = await parentHalted(tx, parent);
            const registry = await tx.doc(SubagentsDoc, parent);

            const queued =
              (await wakeQueued(tx, parent, registry)) ||
              (await wakeFrozen(tx, parent, Number(runtime.taskId)));

            const notes = [];

            for (const ids of faults.dropNote ? [] : deliveries) {
              // oxlint-disable-next-line no-await-in-loop
              const reads = await readNote(tx, parent, ids.note);

              notes.push({ id: ids.note, reads });
            }

            const item = registry.items[input.key];

            if (item === undefined) {
              reported = { noted: false, wakes: false, withheld: "child-gone" };

              return completed();
            }

            for (const note of notes) {
              // oxlint-disable-next-line no-await-in-loop
              await applyNote(
                tx,
                parent,
                note.id,
                note.reads,
                noteEntry({
                  kind: SUBAGENT_RESULT_ENTRY,
                  data: settlement,
                  text: renderSettlement(
                    item.description,
                    settlementOf(settlement)
                  ),
                  at: runtime.now(),
                })
              );
            }

            const wakes =
              !quiet &&
              item.wake === "answer" &&
              !settlement.usageLimit &&
              (faults.wakeStoppedParent || !halted) &&
              !queued;

            reported = {
              noted: notes.length > 0,
              wakes,
              withheld: wakes
                ? "none"
                : firstReason([
                    [quiet, "quiet-input"],
                    [item.wake !== "answer", "quiet-spawn"],
                    [settlement.usageLimit, "usage-limit"],
                    [halted && !faults.wakeStoppedParent, "parent-halted"],
                    [queued, "wake-already-queued"],
                  ]),
            };

            return {
              status: "running",
              checkpoint: {
                phase: "wake",
                settlement,
                wakes: wakes
                  ? deliveries.map((ids) => ({
                      requestId: ids.wake,
                      text: renderWake(item.description),
                    }))
                  : [],
              },
            };
          },
          context
        );

        const wakeWords = reported.wakes
          ? "subagent result noted; parent to wake"
          : "subagent result noted; parent not woken";

        runner.line(
          reported.withheld === "child-gone"
            ? "subagent result not noted: child gone"
            : wakeWords,
          {
            event: "subagent_reported",
            conversationId: parent,
            taskId: runtime.taskId,
            childThreadId: input.childThreadId,
            seq: settlement.seq,
            outcome: settlement.outcome,
            noted: reported.noted,
            wake: reported.wakes,
            withheld: reported.withheld,
          }
        );
      }),
      wake: reporterPhase(async (task, runtime, context) => {
        const { input } = task;
        const { settlement, wakes } = task.state.checkpoint;
        const parent = runtime.conversationId;

        crashAt("reporter-noted");

        if (wakes.length > 0 && wakeDelayMillis > 0) {
          await sleep(wakeDelayMillis);
        }

        const conversation =
          wakes.length > 0
            ? await runtime.conversation(parent, context)
            : undefined;

        let woke = false;

        for (const wake of wakes) {
          let stopped = false;

          // oxlint-disable-next-line no-await-in-loop
          await runtime.commit(
            async (
              tx
            ): Promise<NextTaskState<ReporterState, null> | undefined> => {
              stopped =
                !faults.wakeStoppedParent && (await parentHalted(tx, parent));

              if (stopped) {
                return {
                  status: "running",
                  checkpoint: { phase: "wake", settlement, wakes: [] },
                };
              }

              await conversation?.admit(tx, {
                type: "input",
                requestId: submitId(wake.requestId, runtime.now()),
                content: wake.text,
                whenBusy: "followUp",
              });

              return undefined;
            },
            context
          );

          if (stopped) {
            break;
          }

          woke = true;
        }

        if (wakes.length > 0) {
          runner.line(
            woke ? "parent woken" : "parent not woken: stopped since",
            {
              event: "subagent_wake",
              conversationId: parent,
              taskId: runtime.taskId,
              childThreadId: input.childThreadId,
              seq: settlement.seq,
              woke,
            }
          );
        }

        if (woke && wokenDelayMillis > 0) {
          await sleep(wokenDelayMillis);
        }

        crashAt("reporter-woken");

        await runtime.commit(async (tx) => {
          const registry = await tx.doc(SubagentsDoc, parent);
          const item = registry.items[input.key];

          if (item !== undefined) {
            item.delivered = Math.max(item.delivered, settlement.seq);
          }

          return completed();
        }, context);
      }),
    },
    abort: async (_task, runtime, context) => {
      await runtime.commit(
        () => ({ status: "terminal", outcome: { status: "aborted" } }),
        context
      );
    },
  });

  const newReporter = async (
    tx: Tx,
    item: SubagentItemState,
    input: ReporterInput
  ) => {
    const taskId = await tx.createTask(Reporter, input, BACKGROUND);

    item.inputs[input.requestId] = taskId;
    setStatus(item, "working");
  };

  const startChild = async (
    tx: Tx,
    runtime: { readonly now: () => number },
    parent: ConversationId,
    approvalId: string,
    reads: StartReads
  ): Promise<number | null> => {
    const noteId = SubagentRequestIds.briefAnswer(approvalId);
    const noteReads = await readNote(tx, parent, noteId);
    const approvals = await tx.doc(Approvals, parent);
    const record = approvals.items[approvalId];
    const brief = briefOfPayload(record?.payload ?? null);

    if (
      record === undefined ||
      record.started !== null ||
      Option.isNone(brief)
    ) {
      return null;
    }

    const now = runtime.now();
    const { childThreadId, workspace } = reads;
    const parentMeta = await tx.doc(ThreadMeta, parent);
    const parentPermissions = await tx.doc(Permissions, parent);
    const parentMode = parentPermissions.mode;
    const anchor = await tx.createTask(Anchor, null, BACKGROUND);

    const child = await tx.createConversation({
      ownership: { kind: "task", taskId: anchor },
    });

    const parentModel = Option.getOrElse(reads.model, () => ({
      provider: "unknown",
      modelId: "unknown",
    }));

    const resolved: DocumentState<typeof ResolvedModel> = Option.match(
      reads.dispatch,
      {
        onNone: () => ({
          spec: `${parentModel.provider}/${parentModel.modelId}`,
          model: {
            provider: parentModel.provider,
            modelId: parentModel.modelId,
          },
          thinkingLevel: Option.getOrNull(reads.thinkingLevel),
          priced: Option.exists(reads.literal, (found) => found.priced),
        }),
        onSome: (found) => ({
          spec: found.spec,
          model: { ...found.model },
          thinkingLevel: found.thinkingLevel,
          priced: found.priced,
        }),
      }
    );

    const model = Option.match(reads.dispatch, {
      onNone: () => reads.model,
      onSome: (found) => Option.some(found.model),
    });

    const thinkingLevel = Option.match(reads.dispatch, {
      onNone: () => reads.thinkingLevel,
      onSome: (found) => Option.fromNullOr(found.thinkingLevel),
    });

    await configure(tx, child.id, {
      ...dependencies.childAgent(brief.value.resultSchema !== null),
      ...Option.match(model, {
        onNone: () => ({}),
        onSome: (found) => ({ model: { ...found } }),
      }),
      ...Option.match(thinkingLevel, {
        onNone: () => ({}),
        onSome: (level) => ({ thinkingLevel: level }),
      }),
      ...Option.match(nonEmptyCwd(workspace.cwd), {
        onNone: () => ({}),
        onSome: (cwd) => ({ cwd }),
      }),
    });

    const mode: RuntimeMode = narrowerMode(brief.value.mode, parentMode);

    const receipt = await tx.doc(ThreadReceipt, childThreadId, {
      conversationId: 0,
    });

    receipt.conversationId = child.id;

    const meta = await tx.doc(ThreadMeta, child.id);

    meta.threadId = childThreadId;
    meta.projectId = parentMeta.projectId;

    await tx.doc(Approvals, child.id);
    await tx.doc(EscalationsDoc, child.id);
    await writeMode(tx, child.id, mode);

    const link = await tx.doc(ChildDoc, child.id);

    link.key = approvalId;
    link.parentThreadId = parentMeta.threadId;
    link.parentConversationId = parent;
    link.rootThreadId = Option.match(reads.parentLink, {
      onNone: () => parentMeta.threadId,
      onSome: (found) => found.rootThreadId,
    });
    link.depth = Math.min(
      MAX_SUBAGENT_DEPTH,
      Option.match(reads.parentLink, {
        onNone: () => 1,
        onSome: (found) => found.depth + 1,
      })
    );
    link.briefApprovalId = approvalId;
    link.resultSchema =
      brief.value.resultSchema === null
        ? null
        : jsonRecordOf(brief.value.resultSchema);
    link.permissionMode = mode;

    for (const command of Option.toArray(doneWhenCommandOf(brief.value))) {
      link.check = {
        verdict: "pending",
        argv: [...command.argv],
        expectExit: command.expectExit,
      };
    }

    const registry = await tx.doc(SubagentsDoc, parent);

    const item: SubagentItemState = {
      threadId: childThreadId,
      conversationId: child.id,
      anchorTaskId: anchor,
      briefApprovalId: approvalId,
      description: brief.value.title,
      dispatch: {
        spec: Option.getOrNull(namedSpecOf(brief.value)),
        resolved,
        previewed: null,
        dispatchedAt: now,
      },
      isolation: brief.value.workspace,
      worktree: Option.match(workspace.worktree, {
        onNone: () => null,
        onSome: (found) => ({
          path: found.path,
          branch: found.branch,
          baseSha: found.baseSha,
        }),
      }),
      status: "working",
      wake: brief.value.wake,
      settlements: [],
      runs: [],
      delivered: 0,
      questions: {},
      inputs: {},
    };

    await newReporter(tx, item, {
      key: approvalId,
      child: child.id,
      childThreadId,
      requestId: SubagentRequestIds.brief(approvalId),
      content: renderBrief(brief.value),
      entry: null,
      whenBusy: "followUp",
      quiet: false,
    });

    registry.items[approvalId] = item;
    record.started = { childThreadId };

    await applyNote(
      tx,
      parent,
      noteId,
      noteReads,
      noteEntry({
        kind: BRIEF_ANSWER_ENTRY,
        data: {
          briefId: approvalId,
          decision: "accept",
          started: true,
          childThreadId,
        },
        text: renderBriefAnswer(brief.value.title, {
          kind: "go",
          childThreadId,
        }),
        at: now,
      })
    );

    return child.id;
  };

  const BriefTell = defineTask<BriefTellInput, BriefTellState, null>({
    name: BRIEF_TELL_TASK,
    version: 1,
    initial: () => ({ phase: "tell" }),
    phases: {
      tell: failsVisibly(tellFailed)(async (task, runtime, context) => {
        const { approvalId, halted, failure } = task.input;

        briefFaults.at("tell");

        await tellParent(
          runtime,
          approvalId,
          halted,
          failure,
          context,
          wakeDelayMillis
        );

        runner.line("parent told its brief started no child", {
          event: "subagent_brief_told",
          conversationId: runtime.conversationId,
          taskId: runtime.taskId,
          approvalId,
          halted,
          failure: failure === null ? null : failureWord(failure.at),
        });
      }),
    },
    abort: async (_task, runtime, context) => {
      await runtime.commit(
        () => ({ status: "terminal", outcome: { status: "aborted" } }),
        context
      );
    },
  });

  const newTell = async (
    tx: Tx,
    parent: ConversationId,
    approvalId: string,
    failure: StartFailure | null
  ) => {
    const halted = await parentHalted(tx, parent);

    await tx.createTask(
      BriefTell,
      { approvalId, halted, failure },
      { ...BACKGROUND, conversationId: parent }
    );
  };

  const start = async (
    runtime: TaskRuntime<BriefInput, StartState, null, object>,
    record: ApprovalRecord,
    checkpoint: StartState,
    context: Parameters<typeof runWait>[2]
  ) => {
    const parent = runtime.conversationId;
    const brief = briefOfPayload(record.payload);
    const parentLink = await runtime.snapshot(ChildDoc, parent, context);
    const parentMeta = await runtime.snapshot(ThreadMeta, parent, context);
    const agent = await runtime.agent(context);

    const childThreadId = childThreadIdOf(
      record.answeredAt ?? record.askedAt,
      parent,
      record.id
    );

    const decided = (
      outcome: string,
      childConversationId: number | null = null
    ) => {
      runner.line(
        outcome === "started" ? "subagent started" : "subagent not started",
        {
          event: "subagent_start",
          conversationId: parent,
          parentThreadId: parentMeta?.threadId ?? null,
          taskId: runtime.taskId,
          approvalId: record.id,
          childThreadId,
          childConversationId,
          outcome,
        }
      );
    };

    const named = Option.flatMap(brief, namedSpecOf);

    const dispatch = Option.isNone(named)
      ? Result.succeed(Option.none<ResolvedModel>())
      : Result.map(await dependencies.models.resolve(named.value), Option.some);

    if (Result.isFailure(dispatch)) {
      const { retry, why } = dispatch.failure;
      const unread = (checkpoint.unread ?? 0) + 1;

      if (retry && unread < MODEL_REREADS) {
        await runtime.sleepUntil(
          runtime.now() + MODEL_REREAD_MILLIS,
          { phase: "start", unread },
          context
        );
        decided("models-unread-retry");

        return;
      }

      await runtime.commit(
        async (tx): Promise<NextTaskState<StartState, null>> => {
          await newTell(tx, parent, record.id, {
            at: retry ? "roles" : "role",
            why,
          });

          return completed();
        },
        context
      );
      decided(retry ? "models-unread" : "model-not-ready");

      return;
    }

    const admitted = await dependencies.budgets.admit(
      parentMeta?.threadId ?? ""
    );

    if (Result.isFailure(admitted)) {
      await runtime.commit(
        async (tx): Promise<NextTaskState<StartState, null>> => {
          await newTell(tx, parent, record.id, {
            at: "budget",
            why: admitted.failure,
          });

          return completed();
        },
        context
      );
      decided("budget-at-line");

      return;
    }

    const literal =
      Option.isSome(named) || agent.model === undefined
        ? Option.none<ResolvedModel>()
        : Result.getSuccess(
            await dependencies.models.resolve(
              `${agent.model.provider}/${agent.model.modelId}:${agent.thinkingLevel}`
            )
          );

    const prepared = Option.isNone(brief)
      ? Result.succeed({ cwd: "", worktree: Option.none() })
      : await dependencies.workspaces.prepare({
          child: childThreadId,
          parent: ThreadId.make(parentMeta?.threadId ?? ""),
          parentCwd: agent.cwd ?? "",
          isolation: brief.value.workspace,
          base: Option.fromNullOr(brief.value.base),
        });

    briefFaults.at("prepared");

    let outcome = "started";
    let childConversationId: number | null = null;

    await runtime.commit(
      async (tx): Promise<NextTaskState<StartState, null>> => {
        outcome = "started";
        childConversationId = null;

        const brain = await countLive(tx, START_TASK, runtime.taskId);

        if (Result.isFailure(prepared)) {
          outcome = "no-workspace";

          await newTell(tx, parent, record.id, {
            at: "workspace",
            why: prepared.failure,
          });

          return completed();
        }

        if (brain.live >= dependencies.maxLivePerBrain) {
          outcome = "no-room";

          await newTell(tx, parent, record.id, {
            at: "room",
            why: "",
            live: brain.live,
          });

          return completed();
        }

        await listParent(tx, parent);
        childConversationId = await startChild(tx, runtime, parent, record.id, {
          parentLink: isLinked(parentLink)
            ? Option.some({
                depth: parentLink.depth,
                rootThreadId: parentLink.rootThreadId,
              })
            : Option.none(),
          model: Option.fromUndefinedOr(agent.model),
          thinkingLevel: Option.some(agent.thinkingLevel),
          childThreadId,
          workspace: prepared.success,
          dispatch: dispatch.success,
          literal,
        });

        return completed();
      },
      context
    );
    decided(outcome, childConversationId);

    briefFaults.at("created");
  };

  const startFailed = async (
    tx: Tx,
    failed: FailedPhase<BriefInput, StartState>
  ): Promise<NextTaskState<StartState, null>> => {
    const { conversationId, input, why } = failed;
    const approvals = await tx.doc(Approvals, conversationId);
    const record = approvals.items[input.approvalId];

    if (record?.status === "accepted" && record.started === null) {
      await newTell(tx, conversationId, input.approvalId, {
        at: "fault",
        why,
      });
    }

    return completed();
  };

  const StartChild = defineTask<BriefInput, StartState, null>({
    name: START_TASK,
    version: 1,
    initial: () => ({ phase: "start" }),
    phases: {
      start: failsVisibly(startFailed)(async (task, runtime, context) => {
        briefFaults.at("start");

        const approvals = await runtime.snapshot(
          Approvals,
          runtime.conversationId,
          context
        );

        const record = approvals?.items[task.input.approvalId];

        if (
          record === undefined ||
          record.status !== "accepted" ||
          record.started !== null
        ) {
          await runtime.commit(() => completed(), context);

          return;
        }

        await start(runtime, record, task.state.checkpoint, context);
      }),
    },
    abort: async (_task, runtime, context) => {
      await runtime.commit(
        () => ({ status: "terminal", outcome: { status: "aborted" } }),
        context
      );
    },
  });

  const Brief = defineTask<BriefInput, BriefState, null>({
    name: BRIEF_TASK,
    version: 2,
    initial: () => ({ phase: "wait" }),
    migrate: (input, checkpoint) => ({
      input: { approvalId: briefInputId(input) },
      checkpoint: legacyCheckpoint(checkpoint),
    }),
    phases: {
      wait: async (task, runtime, context) => {
        const parent = runtime.conversationId;
        const { approvalId } = task.input;
        const approvals = await runtime.snapshot(Approvals, parent, context);
        const record = approvals?.items[approvalId];

        if (
          task.state.checkpoint.legacy === true &&
          record !== undefined &&
          record.status !== "pending"
        ) {
          await runtime.commit(
            async (tx): Promise<NextTaskState<BriefState, null>> => {
              if (await answerTaskExists(tx, parent, approvalId)) {
                return completed();
              }

              const ledger = await tx.doc(Approvals, parent);
              const answered = ledger.items[approvalId];

              if (
                answered?.status === "accepted" &&
                answered.started === null
              ) {
                await tx.createTask(
                  StartChild,
                  { approvalId },
                  { ...BACKGROUND, conversationId: parent }
                );
              } else if (
                answered?.status === "declined" ||
                answered?.status === "revised" ||
                answered?.status === "expired"
              ) {
                await newTell(tx, parent, approvalId, null);
              }

              return completed();
            },
            context
          );

          return;
        }

        if (record?.status === "pending" && runtime.now() < record.expiresAt) {
          await runtime.sleepUntil(
            record.expiresAt,
            { phase: "wait" },
            context
          );

          return;
        }

        let expired = false;

        await runtime.commit(
          async (tx): Promise<NextTaskState<BriefState, null>> => {
            const ledger = await tx.doc(Approvals, parent);
            const expiring = ledger.items[approvalId];

            expired = false;

            if (expiring?.status !== "pending") {
              return completed();
            }

            await newTell(tx, parent, approvalId, null);

            expirePending(expiring, runtime.now());
            expired = true;

            return completed();
          },
          context
        );

        runner.line(
          expired ? "brief expired" : "brief answered before it expired",
          {
            event: "subagent_brief_ended",
            conversationId: parent,
            taskId: runtime.taskId,
            approvalId,
            expired,
          }
        );
      },
      tell: async (task, runtime, context) => {
        const { halted, failure } = task.state.checkpoint;

        await tellParent(
          runtime,
          task.input.approvalId,
          halted,
          failure === null ? null : { at: "workspace", why: failure },
          context,
          wakeDelayMillis
        );
      },
    },
    abort: async (_task, runtime, context) => {
      await runtime.commit(
        () => ({ status: "terminal", outcome: { status: "aborted" } }),
        context
      );
    },
  });

  const briefAnswered = async (
    tx: Tx,
    parent: ConversationId,
    record: ApprovalRecord
  ): Promise<void> => {
    if (
      !isSpawnBrief(record) ||
      Option.isNone(briefOfPayload(record.payload))
    ) {
      return;
    }

    if (record.status === "accepted") {
      await tx.createTask(
        StartChild,
        { approvalId: record.id },
        { ...BACKGROUND, conversationId: parent }
      );
    } else if (record.status === "declined" || record.status === "revised") {
      await newTell(tx, parent, record.id, null);
    }
  };

  return {
    Anchor,
    Brief,
    StartChild,
    BriefTell,
    Reporter,
    Check,
    newReporter,
    briefAnswered,
  };
};

export type SubagentTasks = ReturnType<typeof subagentTaskSet>;
