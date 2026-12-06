import { Buffer } from "node:buffer";
import { spawnSync } from "node:child_process";

import { isWiderThan, narrowerMode } from "@cairn/client-logic/EffectiveMode";
import { goalOf, goalTallyOf } from "@cairn/client-logic/GoalProgress";
import { tallyOf } from "@cairn/client-logic/SubagentTally";
import {
  ApprovalId,
  ConversationId,
  EntryId,
  RunId,
  SubmissionId,
  TaskId,
  ThreadId,
} from "@cairn/protocol/Ids";
import type { ProjectId } from "@cairn/protocol/Ids";
import { ModelRef, ThinkingLevel } from "@cairn/protocol/Models";
import { ModelSpec } from "@cairn/protocol/ModelSpecs";
import type { ResolvedModel } from "@cairn/protocol/ModelSpecs";
import { Brief as BriefSchema, GOAL_DOCUMENT } from "@cairn/protocol/Policy";
import type { Brief, RuntimeMode, WakeMode } from "@cairn/protocol/Policy";
import { DEFAULT_BUDGET } from "@cairn/protocol/Spend";
import {
  MAX_LIVE_CHILDREN,
  MAX_SUBAGENT_DEPTH,
  NO_SUBAGENTS,
  SUBAGENT_RESULT_ENTRY,
  SubagentSettlement as SubagentSettlementSchema,
} from "@cairn/protocol/Subagents";
import type {
  ChildCheck,
  SettlementOutcome,
  SubagentCheck,
  SubagentSettlement,
  SubagentStatus,
} from "@cairn/protocol/Subagents";
import {
  FULL_ENTRY_LIMIT_BYTES,
  ThreadOpsItem,
  ThreadSnapshotItem,
} from "@cairn/protocol/Thread";
import type { DocumentState } from "@cairn/protocol/Thread";
import type { JsonValue } from "@earendil-works/chord/json";
import { copyJson, isJsonValue } from "@earendil-works/chord/json";
import type {
  AssistantMessage,
  ImageContent,
  Message,
  TextContent,
  ToolCall,
} from "@earendil-works/pi-ai";
import type {
  ConversationView as PiConversationView,
  EntryRecord,
} from "@earendil-works/pi-durable";
import {
  Clock,
  Context,
  DateTime,
  Duration,
  Effect,
  Fiber,
  Layer,
  Option,
  Predicate,
  PubSub,
  Ref,
  Result,
  Schema,
  Semaphore,
  Stream,
  SubscriptionRef,
} from "effect";

import type {
  ApprovalSettlement,
  RecordAnswer,
  AnswerOutcome,
} from "../approvals/ApprovalLedger.ts";
import {
  settlementOf,
  copyRecord,
  UNDECIDED,
  approvalIdOf,
  expirePending,
  refusalText,
  applyAnswer,
  heldByRun,
  RELAYED_QUESTION_TOOL,
  relayedQuestion,
  cancelRecord,
} from "../approvals/ApprovalLedger.ts";
import {
  ASK_USER_TOOL,
  askUserResult,
  QUESTION_TTL_MILLIS,
  questionAskOf,
} from "../approvals/AskUser.ts";
import { FAILURE_WORDS, parseModelSpec } from "../models/ModelSpecs.ts";
import {
  attemptStateOf,
  CAP_TEXT,
  canSubmit,
  checkResultSchema,
  markOf,
  MAX_RESULT_ATTEMPTS,
  NUDGE_TEXT,
  nudgeDue,
  RESULT_TOOL_NAME,
  ResultToolText,
  validateResult,
} from "../models/ResultTool.ts";
import type { ResultState } from "../models/ResultTool.ts";
import { doneWhenOf } from "../subagents/Briefs.ts";
import { CheckWhy, doneWhenCommandOf } from "../subagents/DoneWhenCheck.ts";
import type { CheckCommand } from "../subagents/DoneWhenCheck.ts";
import { needsDecision } from "../subagents/NeedsDecision.ts";
import {
  MAX_ESCALATE_REASON,
  MAX_QUESTION_LENGTH,
  MAX_QUESTION_OPTIONS,
  questionRecord,
  relayedAsk,
} from "../subagents/QuestionRoute.ts";
import { TAIL_LIMIT } from "../verdicts/CommandRun.ts";
import { NO_GOAL } from "../verdicts/GoalDocs.ts";
import type { GoalState } from "../verdicts/GoalDocs.ts";
import { BriefTtl } from "./BriefTtl.ts";
import type {
  ApprovalPayloadState,
  ApprovalRecord,
  JsonRecord,
} from "./CairnDocs.ts";
import { messageText } from "./CommitFeed.ts";
import {
  CompactionEnded,
  CompactionStarted,
  GoalUpdated,
  HarnessError,
  HarnessSeam,
  MessageCommitted,
  QueueChanged,
  RunStarted,
  RunTerminal,
  RuntimeRequestUpdated,
  SubagentTallyUpdated,
  SubagentUpdated,
  ThreadEnsured,
} from "./HarnessSeam.ts";
import type {
  ApprovalAnswerInput,
  EnsureThread,
  HarnessEvent,
  RunFailureInfo,
  HarnessTurnInput,
  InputEntry,
  LastRunFailure,
  LiveThreadState,
  PassiveEntry,
  PassiveNote,
  StopOptions,
  ThreadAgentChange,
  ThreadFrame,
} from "./HarnessSeam.ts";
import { callAsks } from "./Permissions.ts";
import type { ThreadPermissions } from "./Permissions.ts";
import { piConversationId, piEntryId, piTaskId } from "./PiIds.ts";
import { classifyRunFailure, UNKNOWN_RUN_FAILURE } from "./RunFailure.ts";
import { plainCopy } from "./SubagentDocs.ts";
import { SubagentFaults } from "./SubagentFaults.ts";
import {
  BRIEF_ANSWER_ENTRY,
  EscalationWhy,
  NO_RESULT_ERROR,
  renderAnswer,
  renderBrief,
  renderBriefAnswer,
  renderQuestion,
  renderSettlement,
  renderWake,
  SPAWN_WAITING,
  SubagentRequestIds,
  SubagentToolText,
  TYPED_RESULT_SUMMARY,
} from "./SubagentText.ts";
import type { BriefAnswer } from "./SubagentText.ts";
import {
  entryImages,
  isStreamDocument,
  projectDocument,
  projectEntry,
  wireProjector,
} from "./ThreadWire.ts";
import type { ProjectionMode } from "./ThreadWire.ts";

type RunStatus = (typeof RunTerminal.Type)["status"];

export interface ScriptedRequest {
  readonly threadId: ThreadId;
  readonly messages: ReadonlyArray<Message>;
  readonly tools: ReadonlyArray<string>;
}

export const scriptedAnswer = (
  text: string,
  timestamp: number
): AssistantMessage => ({
  role: "assistant",
  content: [{ type: "text", text }],
  api: "scripted",
  provider: "scripted",
  model: "scripted",
  usage: {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  },
  stopReason: "stop",
  timestamp,
});

export class ScriptedModel extends Context.Service<
  ScriptedModel,
  { answer(request: ScriptedRequest): Effect.Effect<AssistantMessage> }
>()("cairn/server/brain/ScriptedModel") {
  static readonly layerEcho = Layer.succeed(
    ScriptedModel,
    ScriptedModel.of({
      answer: (request) =>
        Effect.gen(function* () {
          yield* Effect.sleep(Duration.millis(400));

          const asked = request.messages.findLast(
            (message) => message.role === "user"
          );

          const now = yield* Clock.currentTimeMillis;

          return scriptedAnswer(
            `You said: ${asked === undefined ? "" : messageText(asked)}`,
            now
          );
        }),
    })
  );
}

export interface ScriptedToolApi {
  ask(summary: string, autoAccept: boolean): Effect.Effect<ApprovalSettlement>;
  readonly mode: Effect.Effect<RuntimeMode>;
  permissions(): ThreadPermissions;
  askBrief(
    summary: string,
    payload: ApprovalPayloadState
  ): Effect.Effect<Option.Option<ApprovalRecord>>;
  writeDocument(kind: string, value: JsonRecord): Effect.Effect<void>;
}

export const TOOL_DOCUMENTS: ReadonlySet<string> = new Set(["cairn.workflows"]);

export interface ScriptedToolResult {
  readonly text: string;
  readonly isError: boolean;
}

export class ScriptedTools extends Context.Service<
  ScriptedTools,
  {
    run(
      call: ToolCall,
      api: ScriptedToolApi
    ): Effect.Effect<ScriptedToolResult>;
  }
>()("cairn/server/brain/ScriptedTools") {
  static readonly layerEcho = Layer.succeed(
    ScriptedTools,
    ScriptedTools.of({
      run: (call) => {
        const { text } = call.arguments;

        return Effect.succeed(
          call.name === "echo"
            ? { text: Predicate.isString(text) ? text : "", isError: false }
            : { text: `Tool ${call.name} not found`, isError: true }
        );
      },
    })
  );
}

interface ToolOutcome extends ScriptedToolResult {
  readonly terminate: boolean;
}

interface QueuedInput {
  readonly submissionId: number;
  readonly requestId: string;
  readonly mode: "steer" | "followUp";
  readonly content: ReadonlyArray<TextContent | ImageContent>;
  readonly entry: Option.Option<InputEntry>;
}

interface SubmissionEnd {
  readonly runId: Option.Option<number>;
  readonly lastEntry: Option.Option<number>;
  readonly status: RunStatus;
  readonly failure: Option.Option<RunFailureInfo>;
  readonly detail: Option.Option<string>;
}

interface Submission {
  readonly id: number;
  status: "queued" | "placed" | "done" | "unanswered";
  placedAs: Option.Option<number>;
  ended: Option.Option<SubmissionEnd>;
}

interface PendingWrite {
  readonly id: number;
  readonly kind: string;
  readonly data: JsonValue;
  readonly text: string;
}

interface Run {
  readonly runId: number;
  readonly inputs: Array<number>;
  segment: number;
}

interface Agent {
  model: ModelRef;
  thinkingLevel: ThinkingLevel;
  cwd: string;
}

interface ChildReport {
  readonly runId: number;
  readonly summary: string;
  readonly divergence: string;
  readonly commit: Option.Option<string>;
}

interface ChildLink {
  readonly key: string;
  readonly parentThreadId: ThreadId;
  readonly rootThreadId: ThreadId;
  readonly depth: number;
  readonly briefApprovalId: string;
  readonly description: string;
  readonly resultSchema: JsonRecord | null;
  report: Option.Option<ChildReport>;
  result: Option.Option<ResultState>;
  readonly command: Option.Option<CheckCommand>;
  check: Option.Option<ChildCheckState>;
}

interface SubagentItem {
  readonly threadId: ThreadId;
  readonly conversationId: number;
  readonly anchorTaskId: number;
  readonly briefApprovalId: string;
  readonly description: string;
  readonly dispatch: JsonRecord;
  readonly isolation: "worktree" | "shared";
  status: SubagentStatus;
  readonly wake: WakeMode;
  readonly settlements: Array<{
    readonly seq: number;
    readonly outcome: SettlementOutcome;
    readonly answerEntry: number | null;
    readonly reportedAt: number;
    readonly inputs: ReadonlyArray<string>;
  }>;
  delivered: number;
  readonly questions: Map<
    string,
    {
      state: "pending" | "answered" | "escalated" | "cancelled";
      escalatedAt: number | null;
    }
  >;
  readonly inputs: Map<string, number>;
  readonly runs: Array<ScriptedRunMark>;
}

interface OfferedQuestion {
  readonly child: ThreadId;
  readonly approvalId: string;
  readonly requestId: string;
}

interface ScriptedThread {
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
  readonly conversationId: number;
  agent: Agent;
  readonly entries: Array<EntryRecord>;
  head: number;
  readonly queue: Array<QueuedInput>;
  readonly pendingWrites: Array<PendingWrite>;
  readonly byRequest: Map<string, Submission>;
  readonly writes: Set<string>;
  readonly byId: Map<number, Submission>;
  run: Option.Option<Run>;
  readonly approvals: Map<string, ApprovalRecord>;
  readonly toolTasks: Map<string, number>;
  permissions: ThreadPermissions;
  usage: { input: number; output: number };
  halted: boolean;
  lastRunFailure: Option.Option<LastRunFailure>;
  readonly link: Option.Option<ChildLink>;
  readonly briefs: Map<string, Brief>;
  readonly subagents: Map<string, SubagentItem>;
  readonly escalations: Map<string, JsonRecord>;
  readonly offered: Map<string, OfferedQuestion>;
  readonly documents: Map<string, JsonRecord>;
  goal: Option.Option<GoalState>;
}

interface Reporter {
  readonly id: number;
  readonly parent: ThreadId;
  readonly child: ThreadId;
  readonly key: string;
  readonly requestId: string;
  readonly content: ReadonlyArray<TextContent | ImageContent>;
  readonly entry: Option.Option<InputEntry>;
  readonly whenBusy: "steer" | "followUp";
  readonly quiet: boolean;
  quietRun: boolean;
  phase: "deliver" | "nudge" | "ask" | "answer" | "report" | "done";
  nudgeSeq: number;
  settlement: Option.Option<SubagentSettlement>;
  asked: Option.Option<{
    readonly approvalId: string;
    readonly answerEntry: number | null;
  }>;
  answerText: string;
}

const continuationOf = (reporter: Reporter, child: ThreadId) =>
  reporter.phase === "answer"
    ? SubagentRequestIds.answer(child, reporter.nudgeSeq)
    : SubagentRequestIds.nudge(child, reporter.nudgeSeq);

const continues = (reporter: Reporter) =>
  reporter.phase === "nudge" || reporter.phase === "answer";

const outcomeOf = (status: RunStatus, noResult: boolean): SettlementOutcome => {
  if (status === "interrupted") {
    return "stopped";
  }

  return status === "failed" || noResult ? "failed" : "completed";
};

const nudgeMarkOf = (item: SubagentItem, reporter: Reporter) =>
  item.runs.findLast(
    (mark): mark is Extract<ScriptedRunMark, { phase: "nudge" }> =>
      mark.phase === "nudge" &&
      mark.seq === reporter.nudgeSeq &&
      mark.inputs.includes(reporter.requestId)
  );

type ScriptedRunMark =
  | {
      readonly run: string;
      readonly phase: "nudge";
      readonly seq: number;
      readonly inputs: ReadonlyArray<string>;
      readonly quiet: boolean;
    }
  | { readonly run: string; readonly phase: "settled"; readonly seq: number };

const markInputs = (
  item: SubagentItem,
  mark: ScriptedRunMark
): ReadonlyArray<string> =>
  mark.phase === "nudge"
    ? mark.inputs
    : (item.settlements.find((settled) => settled.seq === mark.seq)?.inputs ??
      []);

const peerOf = (
  other: Reporter,
  child: ScriptedThread,
  item: SubagentItem,
  end: SubmissionEnd
) => {
  const nudge = continues(other) ? nudgeMarkOf(item, other) : undefined;

  const waitsOn =
    nudge === undefined
      ? other.requestId
      : continuationOf(other, child.threadId);

  const found = child.byRequest.get(waitsOn);

  if (
    found === undefined ||
    (other.phase !== "deliver" && nudge === undefined) ||
    !Option.exists(found.ended, (ended) =>
      Option.exists(end.runId, (runId) => Option.contains(ended.runId, runId))
    )
  ) {
    return Option.none();
  }

  const inputs = [waitsOn];

  if (nudge !== undefined) {
    inputs.push(...nudge.inputs);
  }

  return Option.some({
    inputs,
    quiet: nudge === undefined ? other.quiet : nudge.quiet,
    placedAs: found.placedAs,
  });
};

const settleInputs = (
  thread: ScriptedThread,
  run: Run,
  status: RunStatus,
  failureInfo: Option.Option<RunFailureInfo>,
  detail: Option.Option<string>
) => {
  for (const id of run.inputs.splice(0)) {
    const submission = thread.byId.get(id);

    if (submission !== undefined) {
      submission.status = status === "completed" ? "done" : "unanswered";
      submission.ended = Option.some({
        runId: Option.some(run.segment),
        lastEntry: Option.fromUndefinedOr(thread.entries.at(-1)?.id),
        status,
        failure: failureInfo,
        detail,
      });
    }
  }
};

export class ScriptedStore extends Context.Service<
  ScriptedStore,
  {
    readonly threads: Map<ThreadId, ScriptedThread>;
    readonly reporters: Map<number, Reporter>;
    readonly ids: { next: number };
  }
>()("cairn/server/brain/ScriptedStore") {
  static readonly layer = Layer.sync(ScriptedStore, () =>
    ScriptedStore.of({
      threads: new Map(),
      reporters: new Map(),
      ids: { next: 1 },
    })
  );
}

const failure = (
  reason: HarnessError["reason"],
  threadId: ThreadId,
  message: string
) =>
  new HarnessError({
    message,
    reason,
    retryable: false,
    threadId: Option.some(threadId),
  });

const RECORD_TTL_MILLIS = 86_400_000;

const CHILD_TOOLS: ReadonlySet<string> = new Set(["ask_parent", "report"]);

const PARENT_TOOLS: ReadonlyArray<string> = [
  "subagent_spawn",
  "subagent_send",
  "subagent_status",
  "subagent_stop",
  "subagent_reply",
];

const offeredTools = (thread: ScriptedThread): ReadonlyArray<string> =>
  Option.match(thread.link, {
    onNone: () => PARENT_TOOLS,
    onSome: (link) =>
      link.resultSchema === null
        ? [...CHILD_TOOLS]
        : [...CHILD_TOOLS, RESULT_TOOL_NAME],
  });

const MAX_WAIT_SECONDS = 600;

const childThreadIdOf = (n: number) =>
  ThreadId.make(`0190f0c0-0000-7000-9000-${n.toString(16).padStart(12, "0")}`);

const textArgument = (call: ToolCall, name: string): Option.Option<string> => {
  const value: unknown = call.arguments[name];

  return Predicate.isString(value) && value.trim() !== ""
    ? Option.some(value)
    : Option.none();
};

const isJsonRecord = (value: JsonValue | undefined): value is JsonRecord =>
  Predicate.isObject(value) && !Array.isArray(value);

const queuedItems = (thread: ScriptedThread) => [
  ...thread.queue.map((item): JsonValue => {
    const queued = {
      id: item.submissionId,
      mode: item.mode,
      content: copyJson(item.content),
    };

    return Option.match(item.entry, {
      onNone: () => queued,
      onSome: (entry) => ({
        ...queued,
        entry: { kind: entry.kind, data: entry.data },
      }),
    });
  }),
  ...thread.pendingWrites.map((item): JsonValue => ({
    id: item.id,
    mode: "write",
    content: [{ type: "text", text: item.text }],
    entry: { kind: item.kind, data: item.data },
  })),
];

const approvalItems = (thread: ScriptedThread) => {
  const items: { [key: string]: JsonValue } = {};

  for (const [id, record] of thread.approvals) {
    items[id] = { ...record };
  }

  return items;
};

const subagentItem = (item: SubagentItem): JsonValue => ({
  threadId: item.threadId,
  conversationId: item.conversationId,
  anchorTaskId: item.anchorTaskId,
  briefApprovalId: item.briefApprovalId,
  description: item.description,
  dispatch: item.dispatch,
  isolation: item.isolation,
  worktree: null,
  status: item.status,
  wake: item.wake,
  settlements: item.settlements.map((mark) => ({
    ...mark,
    inputs: [...mark.inputs],
  })),
  runs: item.runs.map((mark) =>
    mark.phase === "nudge" ? { ...mark, inputs: [...mark.inputs] } : { ...mark }
  ),
  delivered: item.delivered,
  questions: Object.fromEntries(
    [...item.questions].map(([id, question]) => [id, { ...question }])
  ),
  inputs: Object.fromEntries(item.inputs),
});

const childDocument = (
  thread: ScriptedThread,
  link: ChildLink,
  parentConversationId: number
): JsonRecord => ({
  key: link.key,
  parentThreadId: link.parentThreadId,
  parentConversationId,
  rootThreadId: link.rootThreadId,
  depth: link.depth,
  briefApprovalId: link.briefApprovalId,
  resultSchema: link.resultSchema,
  attempts: 0,
  report: Option.match(link.report, {
    onNone: () => null,
    onSome: (report) => ({
      summary: report.summary,
      divergence: report.divergence,
      payload: null,
      commit: Option.getOrNull(report.commit),
    }),
  }),
  permissionMode: thread.permissions.mode,
  ...Option.match(link.check, {
    onNone: () => ({}),
    onSome: (check) => ({ check }),
  }),
});

const copyRecordJson = (value: Schema.JsonObject): JsonRecord => {
  const copied = isJsonValue(value) ? copyJson(value) : null;

  return isJsonRecord(copied) ? copied : {};
};

const viewOf = (
  thread: ScriptedThread,
  parentConversation: Option.Option<number>
): PiConversationView => {
  const cairnDocs: Array<readonly [string, JsonRecord]> = [
    [
      "cairn.permissions",
      {
        mode: thread.permissions.mode,
        allow: [...thread.permissions.allow],
      },
    ],
  ];

  if (thread.approvals.size > 0) {
    cairnDocs.push(["cairn.approvals", { items: approvalItems(thread) }]);
  }

  if (Option.isNone(thread.link) || thread.subagents.size > 0) {
    cairnDocs.push([
      "cairn.subagents",
      {
        items: Object.fromEntries(
          [...thread.subagents].map(([key, item]) => [key, subagentItem(item)])
        ),
      },
    ]);
  }

  if (Option.isSome(thread.goal)) {
    cairnDocs.push([GOAL_DOCUMENT, copyRecordJson(thread.goal.value)]);
  }

  if (thread.escalations.size > 0) {
    cairnDocs.push([
      "cairn.escalations",
      { items: Object.fromEntries(thread.escalations) },
    ]);
  }

  for (const [kind, document] of thread.documents) {
    cairnDocs.push([kind, document]);
  }

  if (Option.isSome(thread.link) && Option.isSome(parentConversation)) {
    cairnDocs.push([
      "cairn.child",
      childDocument(thread, thread.link.value, parentConversation.value),
    ]);
  }

  const docs = {
    "pi.agent": {
      model: { ...thread.agent.model },
      thinkingLevel: thread.agent.thinkingLevel,
      cwd: thread.agent.cwd,
    },
    "pi.live": Option.match(thread.run, {
      onNone: () => ({}),
      onSome: (run) => ({
        run: { taskId: run.runId, inputs: [...run.inputs] },
      }),
    }),
    "pi.inbox": { items: queuedItems(thread) },
    "pi.usage": {
      models: {
        [`${thread.agent.model.provider}/${thread.agent.model.modelId}`]: {
          input: thread.usage.input,
          output: thread.usage.output,
        },
      },
      tools: {},
    },
    ...Object.fromEntries(cairnDocs),
  };

  return {
    conversation: {
      id: piConversationId(ConversationId.make(thread.conversationId)),
    },
    entries: thread.entries.toSorted((a, b) => a.id - b.id),
    docs,
  };
};

const contextOf = (thread: ScriptedThread): ReadonlyArray<Message> =>
  thread.entries.slice(thread.head).flatMap((entry) => entry.model ?? []);

const anyPending = (thread: ScriptedThread) =>
  [...thread.approvals.values()].some((record) => record.status === "pending");

const pendingCalls = (thread: ScriptedThread): ReadonlyArray<ToolCall> => {
  const active = thread.entries.slice(thread.head);
  const lastAnswer = active.findLast((entry) => entry.kind === "pi.assistant");
  const message = lastAnswer?.model?.[0];

  if (lastAnswer === undefined || message?.role !== "assistant") {
    return [];
  }

  const answered = new Set(
    active
      .filter(
        (entry) => entry.id > lastAnswer.id && entry.kind === "pi.tool-result"
      )
      .flatMap((entry) => entry.model ?? [])
      .flatMap((result) =>
        result.role === "toolResult" ? [result.toolCallId] : []
      )
  );

  return message.content.flatMap((part) =>
    part.type === "toolCall" && !answered.has(part.id) ? [part] : []
  );
};

const within = (entry: EntryRecord, until: Option.Option<number>): boolean =>
  !Option.exists(until, (last) => entry.id > last);

const lastAnswerAfter = (
  thread: ScriptedThread,
  after: Option.Option<number>,
  until: Option.Option<number>
): Option.Option<{ readonly id: number; readonly text: string }> => {
  const floor = Option.getOrElse(after, () => 0);

  const found = thread.entries.findLast(
    (entry) =>
      entry.kind === "pi.assistant" && entry.id > floor && within(entry, until)
  );

  const message = found?.model?.[0];

  return found === undefined || message === undefined
    ? Option.none()
    : Option.some({ id: found.id, text: messageText(message) });
};

const lastSpokenIn = (
  thread: ScriptedThread,
  until: Option.Option<number>
): string => {
  for (const entry of thread.entries.toReversed()) {
    if (!within(entry, until)) {
      continue;
    }

    const message = entry.model?.[0];

    const text =
      entry.kind === "pi.assistant" && message !== undefined
        ? messageText(message)
        : "";

    if (text.trim() !== "") {
      return text;
    }
  }

  return "";
};

const resultPlace = (
  child: ScriptedThread,
  from: Option.Option<number>,
  end: Option.Option<number>,
  accepted: Option.Option<unknown>
): "none" | "before" | "in" | "after" => {
  if (Option.isNone(accepted)) {
    return "none";
  }

  const at = child.entries.find((entry) =>
    Option.contains(markOf(entry), "accepted")
  )?.id;

  if (Option.isNone(from) || at === undefined || at < from.value) {
    return "before";
  }

  return Option.exists(end, (last) => at > last) ? "after" : "in";
};

const answersAfter = (
  thread: ScriptedThread,
  after: Option.Option<number>,
  until: Option.Option<number> = Option.none()
) => {
  const floor = Option.getOrElse(after, () => 0);

  return thread.entries.filter(
    (entry) =>
      entry.kind === "pi.assistant" && entry.id > floor && within(entry, until)
  ).length;
};

export class ScriptedBoot extends Context.Service<
  ScriptedBoot,
  { readonly resume: Effect.Effect<void> }
>()("cairn/server/brain/ScriptedBoot") {}

export interface ScriptedGoalThread {
  readonly child: boolean;
  readonly model: ModelRef;
}

export class ScriptedGoals extends Context.Service<
  ScriptedGoals,
  {
    thread(
      threadId: ThreadId
    ): Effect.Effect<Option.Option<ScriptedGoalThread>>;
    resolveJudge(spec: string): Result.Result<ModelRef, string>;
    read(threadId: ThreadId): Effect.Effect<Option.Option<GoalState>>;
    change<A>(
      threadId: ThreadId,
      change: (goal: GoalState) => A
    ): Effect.Effect<Option.Option<A>>;
  }
>()("cairn/server/brain/ScriptedGoals") {}

const queueChanged = (thread: ScriptedThread) =>
  QueueChanged.make({
    threadId: thread.threadId,
    length: thread.queue.length,
  });

interface Changes {
  readonly events: Array<HarnessEvent>;
  readonly touched: Set<ScriptedThread>;
  readonly runs: Array<ScriptedThread>;
  readonly reporters: Array<Reporter>;
}

const noChanges = (): Changes => ({
  events: [],
  touched: new Set(),
  runs: [],
  reporters: [],
});

interface AdmitInput {
  readonly requestId: string;
  readonly content: ReadonlyArray<TextContent | ImageContent>;
  readonly entry: Option.Option<InputEntry>;
  readonly whenBusy: "steer" | "followUp";
}

const textInput = (requestId: string, text: string): AdmitInput => ({
  requestId,
  content: [{ type: "text", text }],
  entry: Option.none(),
  whenBusy: "followUp",
});

const decodeModelSpec = Schema.decodeOption(ModelSpec);

const decodeModelRef = Schema.decodeUnknownOption(ModelRef);

const decodeThinkingLevel = Schema.decodeUnknownOption(ThinkingLevel);

const resolvedJson = (
  spec: string,
  model: ModelRef,
  thinkingLevel: ThinkingLevel | null
): DocumentState<typeof ResolvedModel> => ({
  spec,
  model: { provider: model.provider, modelId: model.modelId },
  thinkingLevel,
  priced: false,
});

const scriptedResolve = (
  spec: string
): Result.Result<DocumentState<typeof ResolvedModel>, string> =>
  Option.match(parseModelSpec(spec), {
    onNone: () => Result.fail(`"${spec}": ${FAILURE_WORDS.invalid_spec}.`),
    onSome: ({ model, level }) =>
      Result.succeed(resolvedJson(spec, model, Option.getOrNull(level))),
  });

const decodeArgv = Schema.decodeUnknownOption(Schema.Array(Schema.String));

const doneWhenArgument = (
  call: ToolCall
): Option.Option<ReadonlyArray<string>> =>
  call.arguments.done_when === undefined
    ? Option.none()
    : Option.orElse(decodeArgv(call.arguments.done_when), () =>
        Option.some([])
      );

const briefOf = (
  call: ToolCall,
  description: string,
  task: string,
  mode: RuntimeMode
): Result.Result<Brief, string> => {
  const schema: unknown = call.arguments.result_schema;
  const wake: unknown = call.arguments.wake;
  const isolation: unknown = call.arguments.isolation;

  const resultSchema = isJsonValue(schema) ? copyJson(schema) : null;

  if (schema !== undefined && !isJsonRecord(resultSchema)) {
    return Result.fail(SubagentToolText.resultSchemaNotObject);
  }

  const model = Option.map(textArgument(call, "model"), (text) => text.trim());

  const spec = Option.flatMap(model, decodeModelSpec);

  if (Option.isSome(model) && Option.isNone(spec)) {
    return Result.fail(SubagentToolText.modelInvalid(model.value));
  }

  const doneWhen = doneWhenOf(doneWhenArgument(call));

  if (Result.isFailure(doneWhen)) {
    return Result.fail(doneWhen.failure);
  }

  if (isJsonRecord(resultSchema)) {
    const checked = checkResultSchema(resultSchema);

    if (Result.isFailure(checked)) {
      return Result.fail(checked.failure.message);
    }
  }

  return Result.succeed({
    type: "brief",
    title: description,
    task,
    why: Option.getOrElse(textArgument(call, "why"), () => ""),
    avoid: [],
    doneWhen: doneWhen.success,
    workspace: isolation === "worktree" ? "worktree" : "shared",
    base: null,
    writes: [],
    model: Option.getOrNull(spec),
    thinking: null,
    mode,
    mayCommit: false,
    budget: DEFAULT_BUDGET,
    resultSchema: isJsonRecord(resultSchema) ? resultSchema : null,
    wake: wake === "quiet" ? "quiet" : "answer",
    decisions: [],
  });
};

const encodeBrief = Schema.encodeSync(BriefSchema);

const briefPayload = (brief: Brief): ApprovalPayloadState =>
  plainCopy(encodeBrief(brief));

type ChildCheckState = DocumentState<typeof ChildCheck>;

const scriptedTail = (text: string): string =>
  text.length > TAIL_LIMIT ? text.slice(-TAIL_LIMIT) : text;

const scriptedNote = (
  command: CheckCommand,
  error: Error | undefined
): string =>
  error === undefined || error.message.includes("ETIMEDOUT")
    ? `timed out after ${String(command.timeoutSec)} s`
    : `${command.argv.join(" ")} could not run: ${error.message}`;

const scriptedCheck = (
  command: CheckCommand,
  outcome: SubagentSettlement["outcome"],
  permissions: ThreadPermissions,
  cwd: string,
  at: number
): SubagentCheck => {
  const [file, ...args] = command.argv;
  const argv: [string, ...Array<string>] = [file ?? "", ...args];

  const notRun = (why: string): SubagentCheck => ({
    verdict: "notRun",
    argv,
    expectExit: command.expectExit,
    why,
    at,
  });

  if (outcome !== "completed") {
    return notRun(CheckWhy.outcome(outcome));
  }

  if (callAsks(permissions, "bash", "command")) {
    return notRun(CheckWhy.mode(permissions.mode));
  }

  const ran = spawnSync(file ?? "", args, {
    cwd,
    encoding: "utf-8",
    timeout: command.timeoutSec * 1000,
  });

  const head = spawnSync("git", ["rev-parse", "HEAD"], {
    cwd,
    encoding: "utf-8",
  });

  const sha = head.status === 0 ? head.stdout.trim() : "";
  const timedOut = ran.error !== undefined || ran.status === null;
  const exit = timedOut ? null : ran.status;
  const tail = scriptedTail(`${ran.stdout ?? ""}${ran.stderr ?? ""}`);

  return {
    verdict: exit === command.expectExit ? "met" : "notMet",
    argv,
    expectExit: command.expectExit,
    exit,
    tail: tail === "" ? null : tail,
    sha: /^[0-9a-f]{7,64}$/u.test(sha) ? sha : null,
    note: timedOut ? scriptedNote(command, ran.error) : null,
    at,
  };
};

const encodeSettlement = Schema.encodeSync(SubagentSettlementSchema);

const settlementData = (settlement: SubagentSettlement): JsonValue =>
  plainCopy(encodeSettlement(settlement));

const decodeOptions = Schema.decodeUnknownOption(Schema.Array(Schema.String));

const endUnplaced = (submission: Submission) => {
  submission.status = "unanswered";
  submission.ended = Option.some({
    runId: Option.none(),
    lastEntry: Option.none(),
    status: "interrupted",
    failure: Option.none(),
    detail: Option.none(),
  });
};

const answerOne = (
  thread: ScriptedThread,
  approvalId: string,
  answer: RecordAnswer,
  at: number,
  changes: Changes
): AnswerOutcome => {
  const record = thread.approvals.get(approvalId);

  if (record === undefined) {
    return "not_found";
  }

  const answered = copyRecord(record);
  const outcome = applyAnswer(answered, answer, at);

  if (outcome === "answered") {
    thread.approvals.set(approvalId, answered);
    changes.touched.add(thread);
    changes.events.push(
      RuntimeRequestUpdated.make({
        threadId: thread.threadId,
        id: ApprovalId.make(approvalId),
        kind: answered.kind,
        status: answered.status,
      })
    );
  }

  return outcome;
};

const refused = (text: string): ToolOutcome => ({
  text,
  isError: true,
  terminate: false,
});

const said = (text: string): ToolOutcome => ({
  text,
  isError: false,
  terminate: false,
});

const notYours = (call: ToolCall) =>
  refused(
    SubagentToolText.notYours(
      Option.getOrElse(textArgument(call, "subagent"), () => "(none)")
    )
  );

const asking = (items: ReadonlyArray<SubagentItem>) =>
  items.some((item) =>
    [...item.questions.values()].some(
      (question) => question.state === "pending"
    )
  );

const statusText = (items: ReadonlyArray<SubagentItem>) =>
  items.length === 0
    ? SubagentToolText.noSubagents
    : items
        .map((item) =>
          SubagentToolText.statusLine(
            item.threadId,
            item.description,
            item.status,
            asking([item])
          )
        )
        .join("\n");

const settledCount = (items: ReadonlyArray<SubagentItem>) =>
  items.reduce((sum, item) => sum + item.settlements.length, 0);

const attemptStateIn = (
  thread: ScriptedThread,
  through: Option.Option<number> = Option.none()
) =>
  attemptStateOf(
    thread.entries.flatMap((entry) =>
      Option.exists(through, (last) => entry.id > last)
        ? []
        : Option.toArray(markOf(entry))
    )
  );

interface Starters {
  run: (thread: ScriptedThread) => Effect.Effect<void>;
  reporter: (reporter: Reporter) => Effect.Effect<void>;
}

const layerNoDeps = Layer.effectContext(
  Effect.gen(function* () {
    const store = yield* ScriptedStore;
    const model = yield* ScriptedModel;
    const tools = yield* ScriptedTools;
    const faults = yield* SubagentFaults;
    const briefTtlMillis = yield* BriefTtl;
    const events = yield* PubSub.unbounded<HarnessEvent>();
    const tallies = new Map<ThreadId, string>();
    const goalTallies = new Map<ThreadId, string>();
    const line = yield* Semaphore.make(1);

    const revisions = new Map<
      ThreadId,
      SubscriptionRef.SubscriptionRef<PiConversationView>
    >();

    const runs = new Map<ThreadId, Fiber.Fiber<void>>();
    const unannounced = new Set<ThreadId>();
    const reporting = new Set<number>();
    const expiring = new Set<string>();
    const scope = yield* Effect.scope;

    const nextId = () => {
      const id = store.ids.next;

      store.ids.next += 1;

      return id;
    };

    const now = Clock.currentTimeMillis;

    const parentConversationOf = (thread: ScriptedThread) =>
      Option.flatMap(thread.link, (link) =>
        Option.map(
          Option.fromUndefinedOr(store.threads.get(link.parentThreadId)),
          (parent) => parent.conversationId
        )
      );

    const currentView = (thread: ScriptedThread) =>
      viewOf(thread, parentConversationOf(thread));

    const revision = Effect.fn("ScriptedHarness.revision")(function* (
      thread: ScriptedThread
    ) {
      const existing = revisions.get(thread.threadId);

      if (existing !== undefined) {
        return existing;
      }

      const created = yield* SubscriptionRef.make(currentView(thread));

      revisions.set(thread.threadId, created);

      return created;
    });

    const find = (threadId: ThreadId) =>
      Effect.fromNullishOr(store.threads.get(threadId)).pipe(
        Effect.mapError(() =>
          failure(
            "thread_not_found",
            threadId,
            `Thread ${threadId} does not exist in the scripted store. Launch it before sending to it.`
          )
        )
      );

    const appendEntry = (
      thread: ScriptedThread,
      kind: string,
      fields: Omit<EntryRecord, "id" | "conversationId" | "kind">
    ) => {
      const entry: EntryRecord = {
        id: piEntryId(EntryId.make(nextId())),
        conversationId: piConversationId(
          ConversationId.make(thread.conversationId)
        ),
        kind,
        ...fields,
      };

      thread.entries.push(entry);

      return entry;
    };

    const linkOf = (child: ScriptedThread) =>
      Option.flatMap(child.link, (link) =>
        Option.flatMap(
          Option.fromUndefinedOr(store.threads.get(link.parentThreadId)),
          (parent) =>
            Option.map(
              Option.fromUndefinedOr(parent.subagents.get(link.key)),
              (item) => ({ link, parent, item })
            )
        )
      );

    const effectiveMode = (thread: ScriptedThread): RuntimeMode =>
      Option.match(linkOf(thread), {
        onNone: () => thread.permissions.mode,
        onSome: ({ parent }) =>
          narrowerMode(thread.permissions.mode, effectiveMode(parent)),
      });

    const setChildStatus = (
      child: ScriptedThread,
      status: SubagentStatus,
      changes: Changes
    ) => {
      for (const { parent, item } of Option.toArray(linkOf(child))) {
        if (item.status !== status) {
          item.status = status;
          changes.touched.add(parent);
          changes.events.push(
            SubagentUpdated.make({
              threadId: parent.threadId,
              child: child.threadId,
              status,
              tally: NO_SUBAGENTS,
            })
          );
        }
      }
    };

    const answerAhead = (child: ScriptedThread) =>
      [...store.reporters.values()].some(
        (reporter) =>
          reporter.child === child.threadId &&
          (reporter.phase === "answer" ||
            (reporter.phase === "ask" &&
              Option.exists(
                reporter.asked,
                ({ approvalId }) =>
                  child.approvals.get(approvalId)?.status === "accepted"
              )))
      );

    const recordsChanged = (child: ScriptedThread, changes: Changes) => {
      const pending = anyPending(child);

      for (const { item } of Option.toArray(linkOf(child))) {
        if (pending) {
          setChildStatus(child, "waiting", changes);
        } else if (
          item.status === "waiting" &&
          (Option.isSome(child.run) || answerAhead(child))
        ) {
          setChildStatus(child, "working", changes);
        }
      }
    };

    const place = (
      thread: ScriptedThread,
      input: QueuedInput,
      at: number,
      changes: Changes
    ) => {
      const message: Message = {
        role: "user",
        content: [...input.content],
        timestamp: at,
      };

      const entry = Option.match(input.entry, {
        onNone: () => appendEntry(thread, "pi.user", { model: [message] }),
        onSome: (custom) =>
          appendEntry(thread, custom.kind, {
            model: [message],
            data: custom.data,
          }),
      });

      const submission = thread.byId.get(input.submissionId);

      if (submission !== undefined) {
        submission.status = "placed";
        submission.placedAs = Option.some(entry.id);
      }

      if (Option.isSome(thread.run)) {
        thread.run.value.inputs.push(input.submissionId);
      }

      changes.touched.add(thread);

      if (entry.kind === "pi.user" || entry.kind === "cairn.user") {
        changes.events.push(
          MessageCommitted.make({
            threadId: thread.threadId,
            entryId: EntryId.make(entry.id),
            role: "user",
            text: messageText(message),
            at: DateTime.makeUnsafe(at),
          })
        );
      }
    };

    const placeWrites = (
      thread: ScriptedThread,
      at: number,
      changes: Changes
    ) => {
      for (const write of thread.pendingWrites.splice(0)) {
        appendEntry(thread, write.kind, {
          model: [
            {
              role: "user",
              content: [{ type: "text", text: write.text }],
              timestamp: at,
            },
          ],
          data: write.data,
        });
        changes.touched.add(thread);
      }
    };

    const writeNote = (
      thread: ScriptedThread,
      note: {
        readonly requestId: string;
        readonly kind: string;
        readonly data: JsonValue;
        readonly text: string;
      },
      at: number,
      changes: Changes
    ) => {
      if (thread.writes.has(note.requestId)) {
        return;
      }

      thread.writes.add(note.requestId);
      changes.touched.add(thread);

      if (Option.isSome(thread.run)) {
        thread.pendingWrites.push({ id: nextId(), ...note });

        return;
      }

      appendEntry(thread, note.kind, {
        model: [
          {
            role: "user",
            content: [{ type: "text", text: note.text }],
            timestamp: at,
          },
        ],
        data: note.data,
      });
    };

    const admit = (
      thread: ScriptedThread,
      input: AdmitInput,
      at: number,
      changes: Changes
    ): Submission => {
      const existing = thread.byRequest.get(input.requestId);

      if (existing !== undefined) {
        return existing;
      }

      const submission: Submission = {
        id: nextId(),
        status: "queued",
        placedAs: Option.none(),
        ended: Option.none(),
      };

      thread.byRequest.set(input.requestId, submission);
      thread.byId.set(submission.id, submission);
      thread.queue.push({
        submissionId: submission.id,
        requestId: input.requestId,
        mode: input.whenBusy,
        content: input.content,
        entry: input.entry,
      });
      changes.touched.add(thread);

      if (Option.isSome(thread.run)) {
        changes.events.push(queueChanged(thread));

        return submission;
      }

      const firstOf = (mode: QueuedInput["mode"]) =>
        thread.queue.findIndex((item) => item.mode === mode);

      const picked = [firstOf("steer"), firstOf("followUp")]
        .filter((index) => index !== -1)
        .toSorted((a, b) => a - b);

      const placing = picked.map((index) => thread.queue[index]);

      for (const index of picked.toReversed()) {
        thread.queue.splice(index, 1);
      }

      const runId = nextId();

      thread.run = Option.some({ runId, inputs: [], segment: runId });
      thread.lastRunFailure = Option.none();
      changes.events.push(
        RunStarted.make({
          threadId: thread.threadId,
          runId: RunId.make(runId),
          at: DateTime.makeUnsafe(at),
        })
      );

      for (const item of placing) {
        if (item !== undefined) {
          place(thread, item, at, changes);
        }
      }

      if (placing.length > 0) {
        changes.events.push(queueChanged(thread));
      }

      changes.runs.push(thread);

      return submission;
    };

    const escalate = (
      parent: ScriptedThread,
      child: ScriptedThread,
      approvalId: string,
      why: string,
      at: number,
      changes: Changes
    ) => {
      const record = child.approvals.get(approvalId);

      if (
        record === undefined ||
        record.status !== "pending" ||
        record.escalatedAt !== null
      ) {
        return;
      }

      const turned = copyRecord(record);

      turned.route = "user";
      turned.escalatedAt = at;
      child.approvals.set(approvalId, turned);

      const mirror: ApprovalRecord = {
        ...copyRecord(turned),
        id: `esc-${child.conversationId}-${approvalId}`,
        toolTaskId: 0,
        askedAt: at,
        escalatedAt: null,
        mirrorOf: { threadId: child.threadId, approvalId },
      };

      parent.approvals.set(mirror.id, mirror);
      parent.escalations.set(approvalId, {
        childThreadId: child.threadId,
        kind: record.kind,
        payload: record.payload,
        askedAt: record.askedAt,
        escalatedAt: at,
        why,
        status: "open",
      });
      parent.offered.delete(`${child.threadId}:${approvalId}`);

      for (const { item } of Option.toArray(linkOf(child))) {
        item.questions.set(approvalId, { state: "escalated", escalatedAt: at });
      }

      changes.touched.add(parent);
      changes.touched.add(child);
      changes.events.push(
        RuntimeRequestUpdated.make({
          threadId: child.threadId,
          id: ApprovalId.make(approvalId),
          kind: turned.kind,
          status: turned.status,
        }),
        RuntimeRequestUpdated.make({
          threadId: parent.threadId,
          id: ApprovalId.make(mirror.id),
          kind: mirror.kind,
          status: mirror.status,
          origin: child.threadId,
        })
      );
    };

    const escalateUnanswered = (
      parent: ScriptedThread,
      at: number,
      changes: Changes
    ) => {
      for (const offered of parent.offered.values()) {
        const shown = parent.byRequest.get(offered.requestId);
        const child = store.threads.get(offered.child);

        if (shown === undefined || child === undefined) {
          continue;
        }

        const queued = shown.status === "queued";

        if (queued && parent.halted) {
          const index = parent.queue.findIndex(
            (item) => item.requestId === offered.requestId
          );

          if (index !== -1) {
            parent.queue.splice(index, 1);
            changes.events.push(queueChanged(parent));
          }

          endUnplaced(shown);
        }

        if (!queued || parent.halted) {
          escalate(
            parent,
            child,
            offered.approvalId,
            EscalationWhy.parentRunEnded,
            at,
            changes
          );
        }
      }
    };

    const endRun = (
      thread: ScriptedThread,
      status: RunStatus,
      failureInfo: Option.Option<RunFailureInfo>,
      detail: Option.Option<string>,
      at: number,
      changes: Changes
    ) => {
      if (Option.isNone(thread.run)) {
        return;
      }

      const run = thread.run.value;

      unannounced.delete(thread.threadId);
      settleInputs(thread, run, status, failureInfo, detail);

      thread.run = Option.none();
      thread.halted = status !== "completed";
      thread.lastRunFailure =
        status === "failed"
          ? Option.some({
              failure: Option.getOrElse(failureInfo, () => UNKNOWN_RUN_FAILURE),
              at: Option.some(DateTime.makeUnsafe(at)),
            })
          : Option.none();
      changes.touched.add(thread);
      changes.events.push(
        RunTerminal.make({
          threadId: thread.threadId,
          runId: RunId.make(run.runId),
          status,
          failure: failureInfo,
          at: DateTime.makeUnsafe(at),
        })
      );
      placeWrites(thread, at, changes);
      escalateUnanswered(thread, at, changes);
    };

    const continueOrEnd = (
      thread: ScriptedThread,
      at: number,
      changes: Changes
    ) => {
      placeWrites(thread, at, changes);

      const nextIndex = Math.max(
        thread.queue.findIndex((item) => item.mode === "steer"),
        0
      );

      const [next] =
        thread.queue.length > 0 ? thread.queue.splice(nextIndex, 1) : [];

      if (next === undefined || Option.isNone(thread.run)) {
        endRun(thread, "completed", Option.none(), Option.none(), at, changes);

        return;
      }

      const run = thread.run.value;

      settleInputs(thread, run, "completed", Option.none(), Option.none());
      run.segment = nextId();
      changes.touched.add(thread);
      place(thread, next, at, changes);
      changes.events.push(queueChanged(thread));
    };

    const offerToParent = (
      child: ScriptedThread,
      record: ApprovalRecord,
      at: number,
      changes: Changes
    ) => {
      for (const { parent, item, link } of Option.toArray(linkOf(child))) {
        item.questions.set(record.id, { state: "pending", escalatedAt: null });
        changes.touched.add(parent);

        if (parent.halted && !faults.wakeStoppedParent) {
          escalate(
            parent,
            child,
            record.id,
            EscalationWhy.parentStopped,
            at,
            changes
          );
          continue;
        }

        const requestId = SubagentRequestIds.question(
          child.threadId,
          record.id
        );

        parent.offered.set(`${child.threadId}:${record.id}`, {
          child: child.threadId,
          approvalId: record.id,
          requestId,
        });
        admit(
          parent,
          textInput(
            requestId,
            renderQuestion(link.description, record.summary)
          ),
          at,
          changes
        );
      }
    };

    const questionSettled = (
      child: ScriptedThread,
      approvalId: string,
      changes: Changes
    ) => {
      for (const { parent, item } of Option.toArray(linkOf(child))) {
        if (item.questions.has(approvalId)) {
          item.questions.set(approvalId, {
            state: "answered",
            escalatedAt: item.questions.get(approvalId)?.escalatedAt ?? null,
          });
        }

        parent.offered.delete(`${child.threadId}:${approvalId}`);

        const escalation = parent.escalations.get(approvalId);

        if (escalation !== undefined) {
          parent.escalations.set(approvalId, {
            ...escalation,
            status: "resolved",
          });
        }

        changes.touched.add(parent);
      }

      recordsChanged(child, changes);
    };

    const freshThread = (
      threadId: ThreadId,
      projectId: ProjectId,
      agent: Agent,
      mode: RuntimeMode
    ): ScriptedThread => ({
      threadId,
      projectId,
      conversationId: nextId(),
      agent,
      entries: [],
      head: 0,
      queue: [],
      pendingWrites: [],
      byRequest: new Map(),
      writes: new Set(),
      byId: new Map(),
      run: Option.none(),
      approvals: new Map(),
      toolTasks: new Map(),
      usage: { input: 0, output: 0 },
      permissions: { mode, allow: [] },
      halted: false,
      lastRunFailure: Option.none(),
      link: Option.none(),
      briefs: new Map(),
      subagents: new Map(),
      escalations: new Map(),
      offered: new Map(),
      documents: new Map(),
      goal: Option.none(),
    });

    const newReporter = (
      parent: ScriptedThread,
      child: ScriptedThread,
      item: SubagentItem,
      input: AdmitInput,
      quiet: boolean,
      changes: Changes
    ) => {
      const reporter: Reporter = {
        id: nextId(),
        parent: parent.threadId,
        child: child.threadId,
        key: item.briefApprovalId,
        requestId: input.requestId,
        content: input.content,
        entry: input.entry,
        whenBusy: input.whenBusy,
        quiet,
        quietRun: quiet,
        phase: "deliver",
        nudgeSeq: 0,
        settlement: Option.none(),
        asked: Option.none(),
        answerText: "",
      };

      store.reporters.set(reporter.id, reporter);
      item.inputs.set(input.requestId, reporter.id);
      changes.reporters.push(reporter);
      changes.touched.add(parent);
      setChildStatus(child, "working", changes);
    };

    const tellNothingStarted = (
      parent: ScriptedThread,
      record: ApprovalRecord,
      brief: Brief,
      answer: BriefAnswer,
      at: number,
      changes: Changes
    ) => {
      const text = renderBriefAnswer(brief.title, answer);
      const requestId = SubagentRequestIds.briefAnswer(record.id);

      const data = {
        briefId: record.id,
        decision: record.status,
        started: false,
      };

      if (parent.halted) {
        writeNote(
          parent,
          { requestId, kind: BRIEF_ANSWER_ENTRY, data, text },
          at,
          changes
        );

        return;
      }

      admit(
        parent,
        {
          ...textInput(requestId, text),
          entry: Option.some({ kind: BRIEF_ANSWER_ENTRY, data }),
        },
        at,
        changes
      );
    };

    const startChild = (
      parent: ScriptedThread,
      record: ApprovalRecord,
      brief: Brief,
      at: number,
      changes: Changes
    ) => {
      if (record.started !== null) {
        return;
      }

      const named = Option.fromNullOr(brief.model);

      const dispatch = Option.match(named, {
        onNone: () => Result.succeed(Option.none<JsonRecord>()),
        onSome: (spec) => Result.map(scriptedResolve(spec), Option.some),
      });

      if (Result.isFailure(dispatch)) {
        tellNothingStarted(
          parent,
          record,
          brief,
          { kind: "noModel", why: dispatch.failure },
          at,
          changes
        );

        return;
      }

      const childThreadId = childThreadIdOf(nextId());

      const agent = Option.match(dispatch.success, {
        onNone: () => ({ ...parent.agent }),
        onSome: (resolved) => ({
          model: Option.getOrElse(
            decodeModelRef(resolved.model),
            () => parent.agent.model
          ),
          thinkingLevel: Option.getOrElse(
            decodeThinkingLevel(resolved.thinkingLevel),
            () => parent.agent.thinkingLevel
          ),
          cwd: parent.agent.cwd,
        }),
      });

      const depth = Option.match(parent.link, {
        onNone: () => 1,
        onSome: (link) => link.depth + 1,
      });

      const child: ScriptedThread = {
        ...freshThread(childThreadId, parent.projectId, agent, brief.mode),
        link: Option.some({
          key: record.id,
          parentThreadId: parent.threadId,
          rootThreadId: Option.match(parent.link, {
            onNone: () => parent.threadId,
            onSome: (link) => link.rootThreadId,
          }),
          depth,
          briefApprovalId: record.id,
          description: brief.title,
          resultSchema:
            brief.resultSchema === null
              ? null
              : copyRecordJson(brief.resultSchema),
          report: Option.none(),
          result: Option.none(),
          command: doneWhenCommandOf(brief),
          check: Option.map(
            doneWhenCommandOf(brief),
            (command): ChildCheckState => ({
              verdict: "pending",
              argv: [...command.argv],
              expectExit: command.expectExit,
            })
          ),
        }),
      };

      store.threads.set(childThreadId, child);

      const spec = `${parent.agent.model.provider}/${parent.agent.model.modelId}`;

      const resolved = Option.getOrElse(dispatch.success, () =>
        resolvedJson(spec, parent.agent.model, parent.agent.thinkingLevel)
      );

      const item: SubagentItem = {
        threadId: childThreadId,
        conversationId: child.conversationId,
        anchorTaskId: nextId(),
        briefApprovalId: record.id,
        description: brief.title,
        dispatch: {
          spec: Option.getOrNull(named),
          resolved,
          previewed: null,
          dispatchedAt: at,
        },
        isolation: brief.workspace,
        status: "working",
        wake: brief.wake,
        settlements: [],
        delivered: 0,
        questions: new Map(),
        inputs: new Map(),
        runs: [],
      };

      parent.subagents.set(record.id, item);
      record.started = { childThreadId };
      changes.touched.add(parent);
      changes.touched.add(child);
      changes.events.push(
        ThreadEnsured.make({
          threadId: childThreadId,
          conversationId: ConversationId.make(child.conversationId),
          parent: Option.some(parent.threadId),
        }),
        SubagentUpdated.make({
          threadId: parent.threadId,
          child: childThreadId,
          status: "working",
          tally: NO_SUBAGENTS,
        })
      );
      newReporter(
        parent,
        child,
        item,
        {
          requestId: SubagentRequestIds.brief(record.id),
          content: [{ type: "text", text: renderBrief(brief) }],
          entry: Option.none(),
          whenBusy: "followUp",
        },
        false,
        changes
      );
      writeNote(
        parent,
        {
          requestId: SubagentRequestIds.briefAnswer(record.id),
          kind: BRIEF_ANSWER_ENTRY,
          data: {
            briefId: record.id,
            decision: "accept",
            started: true,
            childThreadId,
          },
          text: renderBriefAnswer(brief.title, { kind: "go", childThreadId }),
        },
        at,
        changes
      );
    };

    const briefAnswered = (
      parent: ScriptedThread,
      record: ApprovalRecord,
      at: number,
      changes: Changes
    ) => {
      const brief = parent.briefs.get(record.id);

      if (brief === undefined) {
        return;
      }

      if (record.status === "accepted") {
        startChild(parent, record, brief, at, changes);

        return;
      }

      const reason = Option.fromNullOr(record.reason);

      tellNothingStarted(
        parent,
        record,
        brief,
        record.status === "expired"
          ? { kind: "expired" }
          : {
              kind: record.status === "revised" ? "revised" : "declined",
              reason,
            },
        at,
        changes
      );
    };

    const answerRecord = (
      thread: ScriptedThread,
      approvalId: string,
      given: RecordAnswer,
      at: number,
      changes: Changes
    ): AnswerOutcome => {
      const asked = thread.approvals.get(approvalId);

      if (
        asked?.mirrorOf !== null &&
        asked?.mirrorOf !== undefined &&
        asked.status === "pending" &&
        thread.escalations.get(asked.mirrorOf.approvalId)?.status !== "open"
      ) {
        return "not_found";
      }

      const outcome = answerOne(thread, approvalId, given, at, changes);

      if (outcome !== "answered") {
        return outcome;
      }

      const record = thread.approvals.get(approvalId);

      if (record === undefined) {
        return outcome;
      }

      if (record.mirrorOf !== null) {
        const child = store.threads.get(
          ThreadId.make(record.mirrorOf.threadId)
        );

        if (child !== undefined) {
          answerOne(child, record.mirrorOf.approvalId, given, at, changes);
          questionSettled(child, record.mirrorOf.approvalId, changes);
        }
      } else if (Option.isSome(thread.link)) {
        for (const { parent } of Option.toArray(linkOf(thread))) {
          for (const mirror of parent.approvals.values()) {
            if (
              mirror.mirrorOf?.threadId === thread.threadId &&
              mirror.mirrorOf.approvalId === approvalId
            ) {
              answerOne(parent, mirror.id, given, at, changes);
            }
          }
        }

        questionSettled(thread, approvalId, changes);
      }

      if (record.kind === "brief") {
        briefAnswered(thread, record, at, changes);
      }

      return outcome;
    };

    const settledUnlessWorking = (child: ScriptedThread, changes: Changes) => {
      const undelivered = [...store.reporters.values()].some(
        (reporter) =>
          reporter.child === child.threadId &&
          ((reporter.phase === "deliver" &&
            !child.byRequest.has(reporter.requestId)) ||
            reporter.phase === "ask" ||
            (continues(reporter) &&
              !child.byRequest.has(continuationOf(reporter, child.threadId))))
      );

      if (Option.isSome(child.run)) {
        return;
      }

      if (anyPending(child)) {
        setChildStatus(child, "waiting", changes);
      } else if (!undelivered) {
        setChildStatus(child, "settled", changes);
      }
    };

    const runInputsOf = (
      reporter: Reporter,
      child: ScriptedThread,
      item: SubagentItem,
      current: string,
      submission: Submission,
      end: SubmissionEnd
    ) => {
      const own = continues(reporter) ? nudgeMarkOf(item, reporter) : undefined;

      const inputs = [current];
      let quiet = own === undefined ? reporter.quiet : own.quiet;
      const placed = [...Option.toArray(submission.placedAs)];

      const add = (requestIds: ReadonlyArray<string>) => {
        for (const requestId of requestIds) {
          if (!inputs.includes(requestId)) {
            inputs.push(requestId);
          }
        }
      };

      add(own?.inputs ?? []);

      for (const other of store.reporters.values()) {
        const peer =
          other.child === child.threadId && other.id !== reporter.id
            ? peerOf(other, child, item, end)
            : Option.none();

        if (Option.isSome(peer)) {
          add(peer.value.inputs);
          quiet &&= peer.value.quiet;
          placed.push(...Option.toArray(peer.value.placedAs));
        }
      }

      return {
        inputs,
        quiet,
        from:
          placed.length === 0
            ? Option.none<number>()
            : Option.some(Math.min(...placed)),
      };
    };

    const relayQuestion = (
      reporter: Reporter,
      child: ScriptedThread,
      relayed: {
        readonly item: SubagentItem;
        readonly key: string;
        readonly inputs: ReadonlyArray<string>;
        readonly quiet: boolean;
        readonly outcome: SettlementOutcome;
        readonly reported: boolean;
        readonly typed: boolean;
        readonly answered: Option.Option<{
          readonly id: number;
          readonly text: string;
        }>;
        readonly settlement: SubagentSettlement;
        readonly at: number;
        readonly changes: Changes;
      }
    ): boolean => {
      const { item, at, changes } = relayed;

      const asked = Option.match(relayed.answered, {
        onNone: () => "",
        onSome: (found) => found.text,
      });

      if (
        relayed.outcome !== "completed" ||
        relayed.reported ||
        relayed.typed ||
        relayed.quiet ||
        !needsDecision(asked)
      ) {
        return false;
      }

      const seq = item.runs.length + 1;
      const approvalId = SubagentRequestIds.answerQuestion(child.threadId, seq);

      const record = questionRecord(
        {
          approvalId,
          toolTaskId: reporter.id,
          tool: RELAYED_QUESTION_TOOL,
          source: "answer",
          askedAt: at,
          ...relayedAsk(asked),
        },
        RECORD_TTL_MILLIS
      );

      item.runs.push({
        run: relayed.key,
        phase: "nudge",
        seq,
        inputs: relayed.inputs,
        quiet: relayed.quiet,
      });
      reporter.nudgeSeq = seq;
      reporter.phase = "ask";
      reporter.settlement = Option.some(relayed.settlement);
      reporter.asked = Option.some({
        approvalId,
        answerEntry: Option.getOrNull(
          Option.map(relayed.answered, (found) => found.id)
        ),
      });
      child.approvals.set(approvalId, record);
      changes.touched.add(child);
      changes.events.push(
        RuntimeRequestUpdated.make({
          threadId: child.threadId,
          id: ApprovalId.make(approvalId),
          kind: "user-input",
          status: "pending",
          route: "parent",
        })
      );
      recordsChanged(child, changes);
      offerToParent(child, record, at, changes);

      return true;
    };

    const settle = (
      reporter: Reporter,
      submission: Submission,
      end: SubmissionEnd,
      at: number,
      changes: Changes
    ) => {
      const child = store.threads.get(reporter.child);
      const linked = Option.flatMap(Option.fromUndefinedOr(child), linkOf);

      if (child === undefined || Option.isNone(linked)) {
        reporter.phase = "done";

        return;
      }

      const { link, parent, item } = linked.value;

      const key = Option.match(end.runId, {
        onNone: () => `input:${submission.id}`,
        onSome: (runId) => `seg:${runId}`,
      });

      const current = continues(reporter)
        ? continuationOf(reporter, child.threadId)
        : reporter.requestId;

      const marked = item.runs.filter(
        (mark) => mark.run === key || markInputs(item, mark).includes(current)
      );

      if (marked.length > 0) {
        reporter.phase = "done";

        if (marked.some((mark) => mark.phase === "settled")) {
          settledUnlessWorking(child, changes);
        }

        return;
      }

      const run = runInputsOf(reporter, child, item, current, submission, end);
      const { inputs, quiet } = run;

      reporter.quietRun = quiet;

      const { report } = link;

      const answered = lastAnswerAfter(
        child,
        submission.placedAs,
        end.lastEntry
      );

      const seq = item.settlements.length + 1;
      const where = resultPlace(child, run.from, end.lastEntry, link.result);

      const missing =
        link.resultSchema !== null &&
        end.status === "completed" &&
        (where === "none" || where === "after")
          ? Option.some(attemptStateIn(child, end.lastEntry))
          : Option.none();

      if (Option.isSome(missing) && nudgeDue(missing.value)) {
        item.runs.push({ run: key, phase: "nudge", seq, inputs, quiet });
        reporter.nudgeSeq = seq;
        reporter.phase = "nudge";

        return;
      }

      const noResult = Option.map(missing, (state) =>
        state.used >= MAX_RESULT_ATTEMPTS ? CAP_TEXT : NO_RESULT_ERROR
      );

      const outcome = outcomeOf(end.status, Option.isSome(noResult));

      const failureMessage = Option.orElse(noResult, () =>
        end.status === "failed"
          ? Option.some(
              `The child's run failed before it answered: ${Option.getOrElse(end.detail, () => "failed")}`
            )
          : Option.none()
      );

      const result = where === "in" ? link.result : Option.none();

      const worded = Option.match(report, {
        onNone: () =>
          Option.match(answered, {
            onNone: () => "",
            onSome: (found) => found.text,
          }),
        onSome: (found) => found.summary,
      });

      const spoken = lastSpokenIn(child, end.lastEntry);
      const typedSummary = spoken.trim() === "" ? TYPED_RESULT_SUMMARY : spoken;

      const settlement: SubagentSettlement = {
        subagent: child.threadId,
        seq,
        outcome,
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
        commit: Option.getOrNull(
          Option.flatMap(report, (found) => found.commit)
        ),
        branch: null,
        turns: {
          thisRun: answersAfter(child, submission.placedAs, end.lastEntry),
          total: answersAfter(child, Option.none()),
        },
        error:
          outcome === "failed"
            ? Option.getOrElse(failureMessage, () => "The child failed.")
            : null,
        usageLimit: Option.exists(
          end.failure,
          (info) => info.class === "usage_limit"
        ),
      };

      if (
        relayQuestion(reporter, child, {
          item,
          key,
          inputs,
          quiet,
          outcome,
          reported: Option.isSome(report),
          typed: Option.isSome(missing) || link.resultSchema !== null,
          answered,
          settlement,
          at,
          changes,
        })
      ) {
        return;
      }

      item.settlements.push({
        seq: settlement.seq,
        outcome,
        answerEntry: Option.getOrNull(
          Option.map(answered, (found) => found.id)
        ),
        reportedAt: at,
        inputs,
      });
      item.runs.push({ run: key, phase: "settled", seq });
      link.report = Option.none();
      reporter.settlement = Option.some(settlement);
      reporter.phase = "report";
      changes.touched.add(child);
      changes.touched.add(parent);
      settledUnlessWorking(child, changes);
    };

    const questionAnswered = (
      reporter: Reporter,
      child: ScriptedThread,
      asked: {
        readonly approvalId: string;
        readonly answerEntry: number | null;
      },
      at: number,
      changes: Changes
    ) => {
      const record = child.approvals.get(asked.approvalId);

      if (record?.status === "accepted") {
        reporter.answerText = renderAnswer(
          record.decidedBy?.kind === "thread" ? "parent" : "user",
          record.answer?.answers?.[0]
        );
        reporter.phase = "answer";

        return;
      }

      const linked = linkOf(child);

      const mark = Option.flatMap(linked, ({ item }) =>
        Option.fromUndefinedOr(
          item.runs.find(
            (found) =>
              found.phase === "nudge" && found.seq === reporter.nudgeSeq
          )
        )
      );

      if (
        Option.isNone(linked) ||
        Option.isNone(mark) ||
        Option.isNone(reporter.settlement)
      ) {
        reporter.phase = "done";

        return;
      }

      const { item, parent } = linked.value;
      const seq = item.settlements.length + 1;

      item.settlements.push({
        seq,
        outcome: reporter.settlement.value.outcome,
        answerEntry: asked.answerEntry,
        reportedAt: at,
        inputs: [...markInputs(item, mark.value)],
      });
      item.runs.push({ run: mark.value.run, phase: "settled", seq });
      reporter.settlement = Option.some({ ...reporter.settlement.value, seq });
      reporter.phase = "report";
      changes.touched.add(parent);
      settledUnlessWorking(child, changes);
    };

    const report = (reporter: Reporter, at: number, changes: Changes) => {
      const parent = store.threads.get(reporter.parent);
      const child = store.threads.get(reporter.child);

      const found = Option.flatMap(Option.fromUndefinedOr(child), linkOf);

      if (
        parent === undefined ||
        Option.isNone(found) ||
        Option.isNone(reporter.settlement)
      ) {
        reporter.phase = "done";

        return;
      }

      const { item, link } = found.value;

      const decided = reporter.settlement.value;

      const settlement: SubagentSettlement =
        Option.isSome(link.command) &&
        decided.check === undefined &&
        child !== undefined
          ? {
              ...decided,
              check: scriptedCheck(
                link.command.value,
                decided.outcome,
                {
                  mode: effectiveMode(child),
                  allow: child.permissions.allow,
                },
                child.agent.cwd,
                at
              ),
            }
          : decided;

      reporter.settlement = Option.some(settlement);

      if (settlement.check !== undefined && child !== undefined) {
        link.check = Option.some(plainCopy(settlement.check));
        changes.touched.add(child);
      }

      const deliver = (ids: {
        readonly note: string;
        readonly wake: string;
      }) => {
        if (!faults.dropNote) {
          writeNote(
            parent,
            {
              requestId: ids.note,
              kind: SUBAGENT_RESULT_ENTRY,
              data: settlementData(settlement),
              text: renderSettlement(link.description, settlement),
            },
            at,
            changes
          );
        }

        const wakes =
          !reporter.quietRun &&
          item.wake === "answer" &&
          !settlement.usageLimit &&
          (faults.wakeStoppedParent || !parent.halted);

        const queuedWake = parent.queue.some((queued) =>
          queued.requestId.startsWith("subagent-wake-")
        );

        if (wakes && !queuedWake) {
          admit(
            parent,
            textInput(ids.wake, renderWake(link.description)),
            at,
            changes
          );
        }
      };

      const ids = {
        note: SubagentRequestIds.note(reporter.child, settlement.seq),
        wake: SubagentRequestIds.wake(reporter.child, settlement.seq),
      };

      if (faults.deliverTwice) {
        for (let attempt = 0; attempt < 2; attempt += 1) {
          const fresh = nextId();

          deliver({
            note: `${ids.note}-${fresh}`,
            wake: `${ids.wake}-${fresh}`,
          });
        }
      } else {
        deliver(ids);
      }

      item.delivered = Math.max(item.delivered, settlement.seq);
      reporter.phase = "done";
      changes.touched.add(parent);
    };

    const starters: Starters = {
      run: () => Effect.void,
      reporter: () => Effect.void,
    };

    const tallyNow = (threadId: ThreadId) =>
      Option.match(Option.fromUndefinedOr(store.threads.get(threadId)), {
        onNone: () => NO_SUBAGENTS,
        onSome: (parent) =>
          tallyOf(
            [...parent.subagents.values()].map((item) => ({
              status: item.status,
              latest: Option.map(
                Option.fromUndefinedOr(item.settlements.at(-1)),
                (last) => last.outcome
              ),
              undelivered: item.delivered < item.settlements.length,
            }))
          ),
      });

    const commit = Effect.fn("ScriptedHarness.commit")(function* (
      changes: Changes
    ) {
      for (const thread of changes.touched) {
        const ref = yield* revision(thread);

        yield* SubscriptionRef.set(ref, currentView(thread));
      }

      const published = changes.events.map((event) => {
        if (!Predicate.isTagged(event, "SubagentUpdated")) {
          return event;
        }

        const tally = tallyNow(event.threadId);

        tallies.set(event.threadId, JSON.stringify(tally));

        return SubagentUpdated.make({ ...event, tally });
      });

      for (const thread of changes.touched) {
        if (thread.subagents.size > 0) {
          const tally = tallyNow(thread.threadId);
          const counted = JSON.stringify(tally);

          if (tallies.get(thread.threadId) !== counted) {
            tallies.set(thread.threadId, counted);
            published.push(
              SubagentTallyUpdated.make({ threadId: thread.threadId, tally })
            );
          }
        }
      }

      yield* PubSub.publishAll(events, published);

      for (const thread of changes.runs) {
        yield* starters.run(thread);
      }

      for (const reporter of changes.reporters) {
        yield* starters.reporter(reporter);
      }
    });

    const locked = <A, E>(
      change: (at: number, changes: Changes) => Effect.Effect<A, E>
    ) =>
      line.withPermits(1)(
        Effect.gen(function* () {
          const changes = noChanges();
          const value = yield* change(yield* now, changes);

          yield* commit(changes);

          return value;
        })
      );

    const awaitThread = <A>(
      thread: ScriptedThread,
      ready: () => Option.Option<A>
    ) =>
      Effect.gen(function* () {
        const ref = yield* revision(thread);

        return yield* SubscriptionRef.changes(ref).pipe(
          Stream.map(ready),
          Stream.filter(Option.isSome),
          Stream.map((found) => found.value),
          Stream.runHead
        );
      });

    const endParentSide = (
      thread: ScriptedThread,
      record: ApprovalRecord,
      at: number,
      changes: Changes,
      end: (mirror: ApprovalRecord) => void
    ) => {
      if (
        record.kind !== "user-input" ||
        (record.route !== "parent" && record.escalatedAt === null)
      ) {
        return;
      }

      for (const { parent, item } of Option.toArray(linkOf(thread))) {
        const mirrorId = `esc-${thread.conversationId}-${record.id}`;
        const mirror = parent.approvals.get(mirrorId);

        if (mirror?.status === "pending") {
          const ended = copyRecord(mirror);

          end(ended);
          ended.answeredAt = at;
          parent.approvals.set(mirrorId, ended);
          changes.events.push(
            RuntimeRequestUpdated.make({
              threadId: parent.threadId,
              id: ApprovalId.make(mirrorId),
              kind: ended.kind,
              status: ended.status,
            })
          );
        }

        const mark = item.questions.get(record.id);

        if (mark?.state !== "answered") {
          item.questions.set(record.id, {
            state: "cancelled",
            escalatedAt: mark?.escalatedAt ?? null,
          });
        }

        const escalation = parent.escalations.get(record.id);

        if (escalation !== undefined) {
          parent.escalations.set(record.id, {
            ...escalation,
            status: "resolved",
          });
        }

        parent.offered.delete(`${thread.threadId}:${record.id}`);
        changes.touched.add(parent);
      }
    };

    const expireRecord = (
      thread: ScriptedThread,
      approvalId: string,
      at: number,
      changes: Changes
    ) => {
      const found = thread.approvals.get(approvalId);

      if (found?.status !== "pending") {
        return;
      }

      const expired = copyRecord(found);

      expirePending(expired, at);
      thread.approvals.set(approvalId, expired);
      endParentSide(thread, expired, at, changes, (mirror) => {
        expirePending(mirror, at);
      });
      changes.touched.add(thread);
      changes.events.push(
        RuntimeRequestUpdated.make({
          threadId: thread.threadId,
          id: ApprovalId.make(approvalId),
          kind: expired.kind,
          status: expired.status,
        })
      );
      recordsChanged(thread, changes);
    };

    const settledRecord = (thread: ScriptedThread, approvalId: string) =>
      awaitThread(thread, () =>
        Option.filter(
          Option.fromUndefinedOr(thread.approvals.get(approvalId)),
          (record) => record.status !== "pending"
        )
      );

    const deliverAndSettle = (
      reporter: Reporter,
      child: ScriptedThread,
      input: AdmitInput
    ) =>
      Effect.gen(function* () {
        const submission = yield* locked((at, changes) =>
          Effect.sync(() => admit(child, input, at, changes))
        );

        const end = yield* awaitThread(child, () => submission.ended);

        yield* locked((at, changes) =>
          Effect.sync(() => {
            for (const found of Option.toArray(end)) {
              settle(reporter, submission, found, at, changes);
            }
          })
        );

        return Option.isSome(end);
      });

    const reporterStep = (
      reporter: Reporter,
      child: ScriptedThread
    ): Effect.Effect<boolean> =>
      Effect.gen(function* () {
        const { phase } = reporter;

        if (phase === "deliver") {
          return yield* deliverAndSettle(reporter, child, reporter);
        }

        if (phase === "nudge") {
          return yield* deliverAndSettle(reporter, child, {
            requestId: SubagentRequestIds.nudge(
              child.threadId,
              reporter.nudgeSeq
            ),
            content: [{ type: "text", text: NUDGE_TEXT }],
            entry: Option.none(),
            whenBusy: "followUp",
          });
        }

        if (phase === "ask") {
          const asked = Option.getOrUndefined(reporter.asked);

          if (asked === undefined) {
            return false;
          }

          const expiresAt =
            child.approvals.get(asked.approvalId)?.expiresAt ?? 0;

          const remaining = Math.max(0, expiresAt - (yield* now));

          const settled = yield* settledRecord(child, asked.approvalId).pipe(
            Effect.timeoutOption(Duration.millis(remaining))
          );

          yield* locked((at, changes) =>
            Effect.sync(() => {
              if (Option.isNone(settled)) {
                expireRecord(child, asked.approvalId, at, changes);
              }

              questionAnswered(reporter, child, asked, at, changes);
            })
          );

          return true;
        }

        if (phase === "answer") {
          return yield* deliverAndSettle(reporter, child, {
            requestId: continuationOf(reporter, child.threadId),
            content: [{ type: "text", text: reporter.answerText }],
            entry: Option.none(),
            whenBusy: "followUp",
          });
        }

        if (phase === "report") {
          yield* locked((at, changes) =>
            Effect.sync(() => {
              report(reporter, at, changes);
            })
          );

          return true;
        }

        return false;
      });

    const runReporter = (reporter: Reporter): Effect.Effect<void> =>
      Effect.gen(function* () {
        const child = store.threads.get(reporter.child);

        if (child === undefined) {
          return;
        }

        let going = true;

        while (going && reporter.phase !== "done") {
          going = yield* reporterStep(reporter, child);
        }
      });

    const startReporter = (reporter: Reporter) =>
      Effect.gen(function* () {
        if (reporting.has(reporter.id) || reporter.phase === "done") {
          return;
        }

        reporting.add(reporter.id);
        yield* runReporter(reporter).pipe(
          Effect.ensuring(Effect.sync(() => reporting.delete(reporter.id))),
          Effect.forkIn(scope)
        );
      });

    const taskOf = (thread: ScriptedThread, call: ToolCall) => {
      const existing = thread.toolTasks.get(call.id);

      if (existing !== undefined) {
        return existing;
      }

      const id = nextId();

      thread.toolTasks.set(call.id, id);

      return id;
    };

    const toolApi = (
      thread: ScriptedThread,
      call: ToolCall
    ): ScriptedToolApi => ({
      mode: Effect.sync(() => effectiveMode(thread)),
      permissions: () => ({
        mode: effectiveMode(thread),
        allow: thread.permissions.allow,
      }),
      ask: (summary, autoAccept) =>
        Effect.gen(function* () {
          const taskId = taskOf(thread, call);
          const approvalId = approvalIdOf(taskId);

          yield* locked((askedAt, changes) =>
            Effect.sync(() => {
              if (thread.approvals.has(approvalId)) {
                return;
              }

              const mode = effectiveMode(thread);

              const record: ApprovalRecord = {
                id: approvalId,
                toolTaskId: taskId,
                tool: call.name,
                kind: "tool-call",
                summary,
                status: autoAccept ? "accepted" : "pending",
                askedAt,
                expiresAt: askedAt + RECORD_TTL_MILLIS,
                answeredAt: autoAccept ? askedAt : null,
                run: null,
                executorRequestId: null,
                ...UNDECIDED,
                answer: autoAccept
                  ? {
                      decision: "accept",
                      answers: null,
                      note: null,
                      launch: null,
                    }
                  : null,
                decidedBy: autoAccept ? { kind: "mode", mode } : null,
              };

              thread.approvals.set(approvalId, record);
              changes.touched.add(thread);
              changes.events.push(
                RuntimeRequestUpdated.make({
                  threadId: thread.threadId,
                  id: ApprovalId.make(approvalId),
                  kind: "tool-call",
                  status: record.status,
                })
              );

              if (!autoAccept) {
                recordsChanged(thread, changes);

                if (faults.routeApprovalToParent) {
                  offerToParent(thread, record, askedAt, changes);
                }
              }
            })
          );

          const settled = yield* settledRecord(thread, approvalId);

          return Option.match(settled, {
            onNone: (): ApprovalSettlement => ({
              status: "cancelled",
              decidedBy: Option.none(),
              reason: Option.none(),
            }),
            onSome: settlementOf,
          });
        }),
      askBrief: (summary, payload) =>
        Effect.gen(function* () {
          const taskId = taskOf(thread, call);
          const approvalId = approvalIdOf(taskId);

          yield* locked((askedAt, changes) =>
            Effect.sync(() => {
              if (thread.approvals.has(approvalId)) {
                return;
              }

              const record: ApprovalRecord = {
                id: approvalId,
                toolTaskId: taskId,
                tool: call.name,
                kind: "brief",
                summary,
                status: "pending",
                askedAt,
                expiresAt: askedAt + RECORD_TTL_MILLIS,
                answeredAt: null,
                run: null,
                executorRequestId: null,
                ...UNDECIDED,
                payload: plainCopy(payload),
                answer: null,
                decidedBy: null,
              };

              thread.approvals.set(approvalId, record);
              changes.touched.add(thread);
              changes.events.push(
                RuntimeRequestUpdated.make({
                  threadId: thread.threadId,
                  id: ApprovalId.make(approvalId),
                  kind: "brief",
                  status: record.status,
                })
              );
              recordsChanged(thread, changes);
            })
          );

          return Option.map(
            yield* settledRecord(thread, approvalId),
            copyRecord
          );
        }),
      writeDocument: (kind, value) =>
        locked((_at, changes) =>
          Effect.sync(() => {
            if (!TOOL_DOCUMENTS.has(kind)) {
              return;
            }

            thread.documents.set(kind, copyRecordJson(value));
            changes.touched.add(thread);
          })
        ),
    });

    const watchExpiry = (thread: ScriptedThread, briefId: string) =>
      Effect.gen(function* () {
        const key = `${thread.threadId}:${briefId}`;
        const record = thread.approvals.get(briefId);

        if (
          expiring.has(key) ||
          record === undefined ||
          record.status !== "pending"
        ) {
          return;
        }

        expiring.add(key);

        const expire = Effect.gen(function* () {
          yield* Effect.sleep(
            Duration.millis(Math.max(0, record.expiresAt - (yield* now)))
          );

          yield* locked((at, changes) =>
            Effect.sync(() => {
              const current = thread.approvals.get(briefId);

              if (current?.status !== "pending") {
                return;
              }

              const expired = copyRecord(current);

              expirePending(expired, at);
              thread.approvals.set(briefId, expired);
              changes.touched.add(thread);
              changes.events.push(
                RuntimeRequestUpdated.make({
                  threadId: thread.threadId,
                  id: ApprovalId.make(briefId),
                  kind: expired.kind,
                  status: expired.status,
                })
              );
              briefAnswered(thread, expired, at, changes);
            })
          );
        });

        yield* expire.pipe(Effect.forkIn(scope));
      });

    const spawnTool = (thread: ScriptedThread, call: ToolCall) =>
      locked((askedAt, changes) =>
        Effect.sync((): ToolOutcome => {
          const description = textArgument(call, "description");
          const task = textArgument(call, "brief");

          if (Option.isNone(description) || Option.isNone(task)) {
            return refused(SubagentToolText.spawnNeedsBrief);
          }

          for (const link of Option.toArray(thread.link)) {
            if (link.depth >= MAX_SUBAGENT_DEPTH) {
              return refused(SubagentToolText.depthReached(link.depth));
            }
          }

          const briefId = `brief-${taskOf(thread, call)}`;

          if (thread.approvals.has(briefId)) {
            return said(SPAWN_WAITING);
          }

          const proposed = [...thread.approvals.values()].filter(
            (record) => record.kind === "brief" && record.status === "pending"
          ).length;

          const live =
            [...thread.subagents.values()].filter(
              (item) => item.status !== "settled"
            ).length + proposed;

          if (live >= MAX_LIVE_CHILDREN) {
            return refused(SubagentToolText.capReached(live));
          }

          const brief = briefOf(
            call,
            description.value,
            task.value,
            effectiveMode(thread)
          );

          if (Result.isFailure(brief)) {
            return refused(brief.failure);
          }

          if (brief.success.model !== null) {
            const resolved = scriptedResolve(brief.success.model);

            if (Result.isFailure(resolved)) {
              return refused(SubagentToolText.modelRefused(resolved.failure));
            }
          }

          thread.briefs.set(briefId, brief.success);
          thread.approvals.set(briefId, {
            id: briefId,
            toolTaskId: taskOf(thread, call),
            tool: call.name,
            kind: "brief",
            summary: description.value,
            status: "pending",
            askedAt,
            expiresAt: askedAt + briefTtlMillis,
            answeredAt: null,
            run: null,
            executorRequestId: null,
            ...UNDECIDED,
            payload: briefPayload(brief.success),
          });
          changes.touched.add(thread);
          changes.events.push(
            RuntimeRequestUpdated.make({
              threadId: thread.threadId,
              id: ApprovalId.make(briefId),
              kind: "brief",
              status: "pending",
            })
          );

          return said(SPAWN_WAITING);
        })
      ).pipe(
        Effect.tap(() => watchExpiry(thread, `brief-${taskOf(thread, call)}`))
      );

    const childNamed = (thread: ScriptedThread, call: ToolCall) =>
      Option.flatMap(textArgument(call, "subagent"), (name) =>
        Option.flatMap(
          Option.fromUndefinedOr(
            [...thread.subagents.values()].find(
              (item) => item.threadId === name
            )
          ),
          (item) =>
            Option.map(
              Option.fromUndefinedOr(store.threads.get(item.threadId)),
              (child) => ({ item, child })
            )
        )
      );

    const replyTool = (thread: ScriptedThread, call: ToolCall) =>
      locked((at, changes) =>
        Effect.sync((): ToolOutcome => {
          const named = childNamed(thread, call);

          if (Option.isNone(named)) {
            return notYours(call);
          }

          const { child } = named.value;
          const request = textArgument(call, "request");

          if (
            Option.isNone(textArgument(call, "answer")) &&
            Option.isNone(textArgument(call, "escalate"))
          ) {
            return refused(SubagentToolText.replyNeedsAnswer);
          }

          if (
            Option.exists(
              textArgument(call, "escalate"),
              (reason) => reason.length > MAX_ESCALATE_REASON
            )
          ) {
            return refused(
              SubagentToolText.escalateTooLong(MAX_ESCALATE_REASON)
            );
          }

          const questions = [...child.approvals.values()]
            .filter(
              (record) =>
                (faults.routeApprovalToParent ||
                  ((record.route === "parent" || record.escalatedAt !== null) &&
                    record.kind === "user-input")) &&
                (Option.isNone(request) || Option.contains(request, record.id))
            )
            .toSorted((a, b) => a.askedAt - b.askedAt);

          const record =
            questions.find(
              (found) =>
                found.status === "pending" && found.escalatedAt === null
            ) ?? questions.at(Option.isSome(request) ? 0 : -1);

          if (record === undefined) {
            return refused(SubagentToolText.noQuestionWaiting(child.threadId));
          }

          if (record.status !== "pending") {
            return said(SubagentToolText.replyAlreadySettled);
          }

          if (record.escalatedAt !== null) {
            return refused(
              SubagentToolText.replyAfterEscalation(record.id, child.threadId)
            );
          }

          const escalation = textArgument(call, "escalate");

          if (Option.isSome(escalation)) {
            escalate(
              thread,
              child,
              record.id,
              SubagentToolText.parentEscalated(escalation.value),
              at,
              changes
            );

            return said(SubagentToolText.replyEscalated);
          }

          const outcome = answerRecord(
            child,
            record.id,
            {
              decision: "accept",
              by: { kind: "thread", threadId: thread.threadId },
              reason: Option.none(),
              answers:
                record.payload?.type === "questions"
                  ? Option.some([
                      {
                        index: 0,
                        picks: [],
                        custom: Option.getOrElse(
                          textArgument(call, "answer"),
                          () => ""
                        ),
                      },
                    ])
                  : Option.none(),
              launch: Option.none(),
            },
            at,
            changes
          );

          return said(
            outcome === "answered"
              ? SubagentToolText.replySettled
              : SubagentToolText.replyAlreadySettled
          );
        })
      );

    const sendTool = (thread: ScriptedThread, call: ToolCall) =>
      locked((_at, changes) =>
        Effect.sync((): ToolOutcome => {
          const named = childNamed(thread, call);
          const message = textArgument(call, "message");

          if (Option.isNone(named)) {
            return notYours(call);
          }

          if (Option.isNone(message)) {
            return refused(SubagentToolText.sendNeedsMessage);
          }

          const { item, child } = named.value;
          const requestId = `subagent-send-${taskOf(thread, call)}`;

          if (!item.inputs.has(requestId)) {
            newReporter(
              thread,
              child,
              item,
              {
                requestId,
                content: [{ type: "text", text: message.value }],
                entry: Option.none(),
                whenBusy:
                  call.arguments.mode === "steer" ? "steer" : "followUp",
              },
              false,
              changes
            );
          }

          return said(SubagentToolText.sent(child.threadId));
        })
      );

    const askParentTool = (thread: ScriptedThread, call: ToolCall) =>
      Effect.gen(function* () {
        const question = textArgument(call, "question");

        if (Option.isNone(thread.link)) {
          return refused(SubagentToolText.askOutsideSubagent);
        }

        if (Option.isNone(question)) {
          return refused(SubagentToolText.askNeedsQuestion);
        }

        const options = Option.getOrElse(
          decodeOptions(call.arguments.options),
          () => []
        ).filter((label) => label.trim() !== "");

        if (options.length > MAX_QUESTION_OPTIONS) {
          return refused(SubagentToolText.tooManyOptions(MAX_QUESTION_OPTIONS));
        }

        if (
          [question.value, ...options].some(
            (text) => text.length > MAX_QUESTION_LENGTH
          )
        ) {
          return refused(SubagentToolText.tooLong(MAX_QUESTION_LENGTH));
        }

        const approvalId = approvalIdOf(taskOf(thread, call));

        yield* locked((askedAt, changes) =>
          Effect.sync(() => {
            if (thread.approvals.has(approvalId)) {
              return;
            }

            const record = questionRecord(
              {
                approvalId,
                toolTaskId: taskOf(thread, call),
                tool: call.name,
                source: "tool",
                askedAt,
                question: question.value,
                options,
              },
              RECORD_TTL_MILLIS
            );

            thread.approvals.set(approvalId, record);
            changes.touched.add(thread);
            changes.events.push(
              RuntimeRequestUpdated.make({
                threadId: thread.threadId,
                id: ApprovalId.make(approvalId),
                kind: "user-input",
                status: "pending",
                route: "parent",
              })
            );
            recordsChanged(thread, changes);
            offerToParent(thread, record, askedAt, changes);
          })
        );

        const settled = yield* settledRecord(thread, approvalId);

        return Option.match(settled, {
          onNone: () => refused(SubagentToolText.questionCancelled),
          onSome: (record) => {
            if (record.status !== "accepted") {
              return refused(SubagentToolText.questionEnded(record.status));
            }

            return said(
              renderAnswer(
                record.decidedBy?.kind === "thread" ? "parent" : "user",
                record.answer?.answers?.[0]
              )
            );
          },
        });
      });

    const askUserTool = (thread: ScriptedThread, call: ToolCall) =>
      Effect.gen(function* () {
        const ask = questionAskOf(call.arguments);

        if (Result.isFailure(ask)) {
          return refused(ask.failure);
        }

        const taskId = taskOf(thread, call);
        const approvalId = approvalIdOf(taskId);

        yield* locked((askedAt, changes) =>
          Effect.sync(() => {
            if (thread.approvals.has(approvalId)) {
              return;
            }

            thread.approvals.set(approvalId, {
              id: approvalId,
              toolTaskId: taskId,
              tool: ASK_USER_TOOL,
              kind: "user-input",
              summary: ask.success.summary,
              status: "pending",
              askedAt,
              expiresAt: askedAt + QUESTION_TTL_MILLIS,
              answeredAt: null,
              run: null,
              executorRequestId: null,
              ...UNDECIDED,
              payload: ask.success.payload,
            });
            changes.touched.add(thread);
            changes.events.push(
              RuntimeRequestUpdated.make({
                threadId: thread.threadId,
                id: ApprovalId.make(approvalId),
                kind: "user-input",
                status: "pending",
              })
            );
            recordsChanged(thread, changes);
          })
        );

        const settled = yield* settledRecord(thread, approvalId);

        return Option.match(settled, {
          onNone: () =>
            refused("The questions were cancelled. Nothing was answered."),
          onSome: (record): ToolOutcome => ({
            ...askUserResult(record, ask.success.questions),
            terminate: false,
          }),
        });
      });

    const reportTool = (thread: ScriptedThread, call: ToolCall) =>
      locked((_at, _changes) =>
        Effect.sync((): ToolOutcome => {
          const link = Option.getOrUndefined(thread.link);
          const run = Option.getOrUndefined(thread.run);

          if (link === undefined || run === undefined) {
            return refused(SubagentToolText.reportOutsideSubagent);
          }

          if (Option.isSome(link.report)) {
            return {
              text: SubagentToolText.alreadyReported,
              isError: false,
              terminate: true,
            };
          }

          link.report = Option.some({
            runId: run.runId,
            summary: Option.getOrElse(textArgument(call, "summary"), () => ""),
            divergence: Option.getOrElse(
              textArgument(call, "divergence"),
              () => "None"
            ),
            commit: textArgument(call, "commit"),
          });

          return {
            text:
              link.resultSchema === null
                ? SubagentToolText.reported
                : SubagentToolText.reportedTyped,
            isError: false,
            terminate: true,
          };
        })
      );

    const submitResultTool = (thread: ScriptedThread, call: ToolCall) =>
      locked((_at, _changes) =>
        Effect.sync((): ToolOutcome => {
          const link = Option.getOrUndefined(thread.link);

          if (link?.resultSchema === null || link === undefined) {
            return refused(ResultToolText.notTyped);
          }

          if (Option.isSome(link.result)) {
            return {
              text: ResultToolText.already,
              isError: false,
              terminate: true,
            };
          }

          const state = attemptStateIn(thread);

          if (!canSubmit(state)) {
            return refused(ResultToolText.capped);
          }

          const attempt = state.used + 1;
          const verdict = validateResult(link.resultSchema, call.arguments);

          if (Result.isFailure(verdict)) {
            return refused(ResultToolText.rejected(attempt, verdict.failure));
          }

          link.result = Option.some({
            result: copyJson(verdict.success.result),
            divergence: verdict.success.divergence,
            attempts: attempt,
          });

          return {
            text: ResultToolText.accepted,
            isError: false,
            terminate: true,
          };
        })
      );

    const statusTool = (thread: ScriptedThread, call: ToolCall) =>
      Effect.gen(function* () {
        const name = textArgument(call, "subagent");

        const chosen = () =>
          [...thread.subagents.values()].filter(
            (item) =>
              Option.isNone(name) || Option.contains(name, item.threadId)
          );

        const current = chosen();
        const requested: unknown = call.arguments.wait_seconds;

        const seconds = Math.min(
          MAX_WAIT_SECONDS,
          Predicate.isNumber(requested) && requested > 0 ? requested : 0
        );

        if (seconds === 0 || current.length === 0 || asking(current)) {
          return said(statusText(current));
        }

        const before = settledCount(current);

        const later = yield* awaitThread(thread, () => {
          const items = chosen();

          return settledCount(items) > before || asking(items)
            ? Option.some(items)
            : Option.none();
        }).pipe(
          Effect.timeoutOption(Duration.seconds(seconds)),
          Effect.map(Option.flatten)
        );

        return said(statusText(Option.getOrElse(later, chosen)));
      });

    const stop = (
      threadId: ThreadId,
      options: StopOptions
    ): Effect.Effect<ReadonlyArray<ThreadId>, HarnessError> =>
      Effect.gen(function* () {
        const thread = yield* find(threadId);
        const fiber = runs.get(threadId);

        if (fiber !== undefined) {
          yield* Fiber.interrupt(fiber);
        }

        yield* locked((at, changes) =>
          Effect.sync(() => {
            if (options.clearQueue) {
              for (const item of thread.queue.splice(0)) {
                const submission = thread.byId.get(item.submissionId);

                if (submission !== undefined) {
                  endUnplaced(submission);
                }
              }

              changes.touched.add(thread);
              changes.events.push(queueChanged(thread));
            }

            const held = [...thread.approvals.values()].filter(
              (record) =>
                relayedQuestion(record) ||
                (Option.isSome(thread.run) && heldByRun(record))
            );

            if (Option.isSome(thread.run)) {
              for (const call of pendingCalls(thread)) {
                appendEntry(thread, "pi.tool-result", {
                  model: [
                    {
                      role: "toolResult",
                      toolCallId: call.id,
                      toolName: call.name,
                      content: [
                        {
                          type: "text",
                          text: `<harness>\n[error] Tool ${call.name} was aborted\n</harness>`,
                        },
                      ],
                      isError: true,
                      timestamp: at,
                    },
                  ],
                  data: { diagnostics: [] },
                });
                changes.touched.add(thread);
              }
            }

            endRun(
              thread,
              "interrupted",
              Option.none(),
              Option.none(),
              at,
              changes
            );

            for (const record of held) {
              const cancelled = copyRecord(record);

              cancelRecord(cancelled, at, "run-stopped");
              thread.approvals.set(cancelled.id, cancelled);
              changes.events.push(
                RuntimeRequestUpdated.make({
                  threadId,
                  id: ApprovalId.make(cancelled.id),
                  kind: cancelled.kind,
                  status: cancelled.status,
                })
              );
            }

            for (const record of held) {
              endParentSide(thread, record, at, changes, (mirror) => {
                cancelRecord(mirror, at, "run-stopped");
              });
            }

            if (held.length > 0) {
              changes.touched.add(thread);
              recordsChanged(thread, changes);
            }
          })
        );

        const stopped: Array<ThreadId> = [];

        if (options.subagents !== "stop") {
          return stopped;
        }

        thread.halted = true;

        for (const item of thread.subagents.values()) {
          const child = store.threads.get(item.threadId);

          if (
            child !== undefined &&
            (Option.isSome(child.run) || child.queue.length > 0)
          ) {
            stopped.push(
              child.threadId,
              ...(yield* stop(child.threadId, {
                clearQueue: true,
                subagents: "stop",
              }))
            );
          }
        }

        return stopped;
      }).pipe(Effect.withSpan("ScriptedHarness.stop"));

    const stopTool = (thread: ScriptedThread, call: ToolCall) =>
      Effect.gen(function* () {
        const named = childNamed(thread, call);

        if (Option.isNone(named)) {
          return notYours(call);
        }

        const { child } = named.value;

        yield* stop(child.threadId, {
          clearQueue: true,
          subagents: "stop",
        }).pipe(
          Effect.catchTag("HarnessError", (cause) =>
            Effect.logWarning("scripted subagent stop failed").pipe(
              Effect.annotateLogs({
                event: "scripted_subagent_stop_failed",
                error: cause.message,
              })
            )
          )
        );

        return said(SubagentToolText.stopped(child.threadId));
      });

    const parentTools = new Map<
      string,
      (thread: ScriptedThread, call: ToolCall) => Effect.Effect<ToolOutcome>
    >([
      ["subagent_spawn", spawnTool],
      ["subagent_reply", replyTool],
      ["subagent_send", sendTool],
      ["subagent_stop", stopTool],
      ["subagent_status", statusTool],
    ]);

    const runTool = (
      thread: ScriptedThread,
      call: ToolCall
    ): Effect.Effect<ToolOutcome> => {
      const isChild = Option.isSome(thread.link);

      if (call.name === ASK_USER_TOOL) {
        return askUserTool(thread, call);
      }

      if (!isChild) {
        const handler = parentTools.get(call.name);

        if (handler !== undefined) {
          return handler(thread, call);
        }
      }

      if (isChild && CHILD_TOOLS.has(call.name)) {
        return call.name === "report"
          ? reportTool(thread, call)
          : askParentTool(thread, call);
      }

      if (isChild && call.name === RESULT_TOOL_NAME) {
        return submitResultTool(thread, call);
      }

      return Effect.map(tools.run(call, toolApi(thread, call)), (result) => ({
        ...result,
        terminate: false,
      }));
    };

    const runLoop = (thread: ScriptedThread): Effect.Effect<void> =>
      Effect.gen(function* () {
        while (Option.isSome(thread.run)) {
          const calls = pendingCalls(thread);

          if (calls.length > 0) {
            let terminated = true;

            for (const call of calls) {
              const result = yield* runTool(thread, call);

              terminated &&= result.terminate;

              yield* locked((at, changes) =>
                Effect.sync(() => {
                  appendEntry(thread, "pi.tool-result", {
                    model: [
                      {
                        role: "toolResult",
                        toolCallId: call.id,
                        toolName: call.name,
                        content: [{ type: "text", text: result.text }],
                        isError: result.isError,
                        timestamp: at,
                      },
                    ],
                    data: { diagnostics: [] },
                  });
                  changes.touched.add(thread);
                })
              );
            }

            yield* locked((at, changes) =>
              Effect.sync(() => {
                if (terminated) {
                  continueOrEnd(thread, at, changes);

                  return;
                }

                if (unannounced.delete(thread.threadId)) {
                  for (const run of Option.toArray(thread.run)) {
                    changes.events.push(
                      RunStarted.make({
                        threadId: thread.threadId,
                        runId: RunId.make(run.runId),
                        at: DateTime.makeUnsafe(at),
                      })
                    );
                  }
                }

                placeWrites(thread, at, changes);

                const steerIndex = thread.queue.findIndex(
                  (item) => item.mode === "steer"
                );

                const [steer] =
                  steerIndex === -1 ? [] : thread.queue.splice(steerIndex, 1);

                if (steer !== undefined) {
                  place(thread, steer, at, changes);
                  changes.events.push(queueChanged(thread));
                }
              })
            );

            continue;
          }

          const answer = yield* model.answer({
            threadId: thread.threadId,
            messages: contextOf(thread),
            tools: offeredTools(thread),
          });

          yield* locked((at, changes) =>
            Effect.sync(() => {
              const entry = appendEntry(thread, "pi.assistant", {
                model: [answer],
              });

              thread.usage = {
                input: thread.usage.input + answer.usage.input,
                output: thread.usage.output + answer.usage.output,
              };

              changes.touched.add(thread);
              changes.events.push(
                MessageCommitted.make({
                  threadId: thread.threadId,
                  entryId: EntryId.make(entry.id),
                  role: "assistant",
                  text: messageText(answer),
                  at: DateTime.makeUnsafe(answer.timestamp),
                })
              );

              if (
                answer.stopReason === "error" ||
                answer.stopReason === "aborted"
              ) {
                endRun(
                  thread,
                  answer.stopReason === "error" ? "failed" : "interrupted",
                  answer.stopReason === "error"
                    ? Option.some(
                        classifyRunFailure({
                          message: answer.errorMessage ?? "",
                          reason: Option.some("model_error"),
                          at: DateTime.makeUnsafe(answer.timestamp),
                        })
                      )
                    : Option.none(),
                  answer.stopReason === "error"
                    ? Option.some(answer.errorMessage ?? "model_error")
                    : Option.none(),
                  at,
                  changes
                );

                return;
              }

              if (pendingCalls(thread).length === 0) {
                continueOrEnd(thread, at, changes);
              }
            })
          );
        }
      });

    const startRun = (thread: ScriptedThread) =>
      Effect.gen(function* () {
        if (runs.has(thread.threadId)) {
          return;
        }

        const fiber = yield* runLoop(thread).pipe(
          Effect.ensuring(Effect.sync(() => runs.delete(thread.threadId))),
          Effect.forkIn(scope)
        );

        runs.set(thread.threadId, fiber);
      });

    starters.run = startRun;
    starters.reporter = startReporter;

    const resume = Effect.gen(function* () {
      const resumed = [...store.threads.values()].filter(
        (thread) => Option.isSome(thread.run) && !runs.has(thread.threadId)
      );

      for (const thread of resumed) {
        unannounced.add(thread.threadId);
      }

      yield* Effect.forEach(resumed, startRun, { discard: true });
      yield* Effect.forEach(store.reporters.values(), startReporter, {
        discard: true,
      });
      yield* Effect.forEach(
        [...store.threads.values()].flatMap((thread) =>
          [...thread.briefs.keys()].map((briefId) => ({ thread, briefId }))
        ),
        ({ thread, briefId }) => watchExpiry(thread, briefId),
        { discard: true }
      );
    });

    const ensureThread = Effect.fn("ScriptedHarness.ensureThread")(function* (
      input: EnsureThread
    ) {
      return yield* locked((_at, changes) =>
        Effect.sync(() => {
          const existing = store.threads.get(input.threadId);

          if (existing !== undefined) {
            return {
              threadId: input.threadId,
              conversationId: ConversationId.make(existing.conversationId),
              created: false,
            };
          }

          const thread = freshThread(
            input.threadId,
            input.projectId,
            {
              model: input.model,
              thinkingLevel: input.thinkingLevel,
              cwd: input.cwd,
            },
            input.runtimeMode
          );

          store.threads.set(input.threadId, thread);

          const conversationId = ConversationId.make(thread.conversationId);

          changes.touched.add(thread);
          changes.events.push(
            ThreadEnsured.make({
              threadId: input.threadId,
              conversationId,
              parent: Option.none(),
            })
          );

          return { threadId: input.threadId, conversationId, created: true };
        })
      );
    });

    const configure = Effect.fn("ScriptedHarness.configure")(function* (
      threadId: ThreadId,
      change: ThreadAgentChange
    ) {
      const thread = yield* find(threadId);

      return yield* locked((_at, changes) =>
        Effect.gen(function* () {
          if (Option.isSome(change.cwd) && Option.isSome(thread.run)) {
            return yield* failure(
              "invalid_input",
              threadId,
              `Thread ${threadId} is running, so its folder cannot change now. Stop it or wait, then change the folder.`
            );
          }

          for (const mode of Option.toArray(change.runtimeMode)) {
            for (const { parent } of Option.toArray(linkOf(thread))) {
              const ceiling = effectiveMode(parent);

              if (isWiderThan(mode, ceiling)) {
                return yield* failure(
                  "invalid_input",
                  threadId,
                  `A subagent's permission mode cannot be wider than its parent's (${ceiling}). Choose ${ceiling} or a narrower mode.`
                );
              }
            }
          }

          if (Option.isSome(change.runtimeMode) && Option.isSome(thread.run)) {
            return yield* failure(
              "invalid_input",
              threadId,
              `Thread ${threadId} is running, so its permission mode cannot change now. Stop it or wait, then change the mode.`
            );
          }

          thread.permissions = {
            mode: Option.getOrElse(
              change.runtimeMode,
              () => thread.permissions.mode
            ),
            allow: thread.permissions.allow,
          };

          thread.agent = {
            model: Option.getOrElse(change.model, () => thread.agent.model),
            thinkingLevel: Option.getOrElse(
              change.thinkingLevel,
              () => thread.agent.thinkingLevel
            ),
            cwd: Option.getOrElse(change.cwd, () => thread.agent.cwd),
          };

          changes.touched.add(thread);

          return yield* Effect.void;
        })
      );
    });

    const submit = Effect.fn("ScriptedHarness.submit")(function* (
      threadId: ThreadId,
      input: HarnessTurnInput
    ) {
      const thread = yield* find(threadId);

      return yield* locked((at, changes) =>
        Effect.gen(function* () {
          const existing = thread.byRequest.get(input.requestId);

          if (existing !== undefined) {
            return {
              submissionId: SubmissionId.make(existing.id),
              status: existing.status,
            };
          }

          if (Option.isSome(thread.run) && input.whenBusy === "reject") {
            return yield* failure(
              "thread_busy",
              threadId,
              "The thread is running and the input asked not to queue. Send it again when the run ends, or let it queue."
            );
          }

          const admitted: AdmitInput = {
            requestId: input.requestId,
            content: input.content,
            entry: input.entry,
            whenBusy: input.whenBusy === "steer" ? "steer" : "followUp",
          };

          thread.halted = false;

          const submission = admit(thread, admitted, at, changes);

          for (const { parent, item } of Option.toArray(linkOf(thread))) {
            newReporter(parent, thread, item, admitted, true, changes);
          }

          return {
            submissionId: SubmissionId.make(submission.id),
            status: submission.status,
          };
        })
      );
    });

    const withdraw = Effect.fn("ScriptedHarness.withdraw")(function* (
      threadId: ThreadId,
      submissionId: SubmissionId
    ) {
      const thread = yield* find(threadId);

      return yield* locked((_at, changes) =>
        Effect.gen(function* () {
          const submission = thread.byId.get(submissionId);

          if (submission === undefined) {
            return yield* failure(
              "submission_not_found",
              threadId,
              `Input ${submissionId} is not queued on thread ${threadId}. Refresh the thread and try again.`
            );
          }

          const index = thread.queue.findIndex(
            (item) => item.submissionId === submissionId
          );

          if (index === -1) {
            return { withdrawn: false };
          }

          thread.queue.splice(index, 1);
          endUnplaced(submission);
          changes.touched.add(thread);
          changes.events.push(queueChanged(thread));

          return { withdrawn: true };
        })
      );
    });

    const respond = Effect.fn("ScriptedHarness.respond")(function* (
      threadId: ThreadId,
      approvalId: ApprovalId,
      given: ApprovalAnswerInput
    ) {
      const thread = yield* find(threadId);

      return yield* locked((at, changes) =>
        Effect.gen(function* () {
          const outcome = answerRecord(
            thread,
            approvalId,
            { ...given, by: { kind: "user" } },
            at,
            changes
          );

          if (outcome === "not_found") {
            return yield* failure(
              "approval_not_found",
              threadId,
              `Approval ${approvalId} is not on thread ${threadId}. Refresh the thread; it may have been answered elsewhere.`
            );
          }

          const refusedAnswer = refusalText(outcome, approvalId);

          if (Option.isSome(refusedAnswer)) {
            return yield* failure(
              "invalid_input",
              threadId,
              refusedAnswer.value
            );
          }

          const answered = thread.approvals.get(approvalId);

          if (
            outcome === "answered" &&
            given.decision === "accept_for_thread" &&
            answered !== undefined &&
            !thread.permissions.allow.includes(answered.tool)
          ) {
            thread.permissions = {
              mode: thread.permissions.mode,
              allow: [...thread.permissions.allow, answered.tool],
            };
            changes.touched.add(thread);
          }

          return yield* Effect.void;
        })
      );
    });

    const write = Effect.fn("ScriptedHarness.write")(function* (
      threadId: ThreadId,
      entry: PassiveEntry | PassiveNote
    ) {
      const thread = yield* find(threadId);

      return yield* locked((at, changes) =>
        Effect.sync(() => {
          if ("model" in entry) {
            writeNote(
              thread,
              {
                requestId: entry.requestId,
                kind: entry.kind,
                data: entry.data,
                text: entry.model.map((part) => part.text).join("\n"),
              },
              at,
              changes
            );

            return;
          }

          if (!thread.writes.has(entry.requestId)) {
            thread.writes.add(entry.requestId);
            appendEntry(thread, entry.kind, { data: entry.data });
            changes.touched.add(thread);
          }
        })
      );
    });

    const compact = Effect.fn("ScriptedHarness.compact")(function* (
      threadId: ThreadId,
      _instructions: Option.Option<string>
    ) {
      const thread = yield* find(threadId);
      const taskId = TaskId.make(nextId());

      yield* PubSub.publish(
        events,
        CompactionStarted.make({ threadId, taskId })
      );

      const summary = yield* model.answer({
        threadId,
        messages: contextOf(thread),
        tools: [],
      });

      return yield* locked((at, changes) =>
        Effect.sync(() => {
          const kept = thread.entries.at(-1);

          const entry = appendEntry(thread, "pi.compaction", {
            model: [
              {
                role: "user",
                content: [
                  {
                    type: "text",
                    text: `<summary>\n${messageText(summary)}\n</summary>`,
                  },
                ],
                timestamp: at,
              },
            ],
            data: { reason: "manual" },
          });

          const withHead: EntryRecord =
            kept === undefined ? entry : { ...entry, head: kept.id };

          thread.entries.pop();
          thread.entries.push(withHead);

          if (kept !== undefined) {
            thread.entries.splice(thread.entries.indexOf(kept), 1);
            thread.entries.push(kept);
          }

          thread.head = thread.entries.indexOf(withHead);
          changes.touched.add(thread);
          changes.events.push(
            CompactionEnded.make({ threadId, taskId, failed: false })
          );
        })
      );
    });

    const watch = (threadId: ThreadId) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const thread = yield* find(threadId);
          const ref = yield* revision(thread);
          const projector = wireProjector();
          const seq = yield* Ref.make(0);

          return SubscriptionRef.changes(ref).pipe(
            Stream.mapEffect((view) =>
              Effect.gen(function* () {
                const next = yield* Ref.getAndUpdate(seq, (n) => n + 1);

                if (next === 0) {
                  const snapshot = yield* Effect.fromResult(
                    projector.snapshot(view)
                  );

                  return Option.some<ThreadFrame>(
                    ThreadSnapshotItem.make({
                      seq: next,
                      view: snapshot,
                      entriesOffset: 0,
                      hasMoreHistory: false,
                    })
                  );
                }

                const ops = yield* Effect.fromResult(projector.advance(view));

                return ops.length === 0
                  ? Option.none<ThreadFrame>()
                  : Option.some<ThreadFrame>(
                      ThreadOpsItem.make({ seq: next, ops })
                    );
              }).pipe(
                Effect.mapError((cause) =>
                  failure("internal", threadId, cause.message)
                )
              )
            ),
            Stream.filter(Option.isSome),
            Stream.map((frame) => frame.value)
          );
        })
      );

    const document = Effect.fn("ScriptedHarness.document")(function* (
      threadId: ThreadId,
      kind: string
    ) {
      if (!isStreamDocument(kind)) {
        return yield* failure(
          "invalid_input",
          threadId,
          `The thread stream does not carry ${kind}; read one of its cairn.* documents.`
        );
      }

      const thread = yield* find(threadId);

      return Option.flatMap(
        Option.fromUndefinedOr(currentView(thread).docs[kind]),
        (doc) => projectDocument(kind, doc)
      );
    });

    const whenEnsured = Effect.fn("ScriptedHarness.whenEnsured")(function* (
      threadId: ThreadId
    ) {
      const wake = yield* PubSub.subscribe(events);

      if (store.threads.has(threadId)) {
        return;
      }

      yield* PubSub.take(wake).pipe(
        Effect.repeat({
          until: (event) =>
            Predicate.isTagged(event, "ThreadEnsured") &&
            event.threadId === threadId,
        })
      );
    }, Effect.scoped);

    const history = Effect.fn("ScriptedHarness.history")(function* (
      threadId: ThreadId,
      query: { readonly before: EntryId; readonly limit: number }
    ) {
      const thread = yield* find(threadId);
      const older = thread.entries.filter((entry) => entry.id < query.before);
      const kept = older.slice(-query.limit);

      const entries = yield* Effect.forEach(kept, (entry) =>
        Effect.fromResult(projectEntry(entry, "stream")).pipe(
          Effect.mapError((cause) =>
            failure("internal", threadId, cause.message)
          )
        )
      );

      return { entries, hasMore: older.length > kept.length };
    });

    const findEntry = (threadId: ThreadId, entryId: EntryId) =>
      Effect.flatMap(find(threadId), (thread) =>
        Effect.fromNullishOr(
          thread.entries.find((entry) => entry.id === piEntryId(entryId))
        ).pipe(
          Effect.mapError(() =>
            failure(
              "entry_not_found",
              threadId,
              `Entry ${entryId} is not in thread ${threadId}.`
            )
          )
        )
      );

    const entry = Effect.fn("ScriptedHarness.entry")(function* (
      threadId: ThreadId,
      entryId: EntryId
    ) {
      const found = yield* findEntry(threadId, entryId);

      const projected = (mode: ProjectionMode) =>
        Effect.fromResult(projectEntry(found, mode)).pipe(
          Effect.mapError((cause) =>
            failure("internal", threadId, cause.message)
          )
        );

      const full = yield* projected("full");

      if (
        new TextEncoder().encode(JSON.stringify(full)).length <=
        FULL_ENTRY_LIMIT_BYTES
      ) {
        return { entry: full, truncated: false };
      }

      return { entry: yield* projected("stream"), truncated: true };
    });

    const entryImage = Effect.fn("ScriptedHarness.entryImage")(function* (
      threadId: ThreadId,
      entryId: EntryId,
      index: number
    ) {
      const found = yield* findEntry(threadId, entryId);

      const image = entryImages(found)[index];

      if (image === undefined) {
        return yield* failure(
          "entry_not_found",
          threadId,
          `Entry ${entryId} has no image ${index}.`
        );
      }

      return {
        mimeType: image.mimeType,
        bytes: Uint8Array.from(Buffer.from(image.data, "base64")),
      };
    });

    const inspect = Effect.sync(() => {
      const states: Array<LiveThreadState> = [];

      for (const thread of store.threads.values()) {
        const pending = [...thread.approvals.values()].flatMap((record) =>
          record.status === "pending"
            ? [
                {
                  id: ApprovalId.make(record.id),
                  kind: record.kind,
                  askedAt: record.askedAt,
                  route: record.route,
                  origin: Option.map(
                    Option.fromNullOr(record.mirrorOf),
                    (mirror) => ThreadId.make(mirror.threadId)
                  ),
                },
              ]
            : []
        );

        if (
          Option.isSome(thread.run) ||
          thread.queue.length > 0 ||
          pending.length > 0 ||
          Option.isSome(thread.lastRunFailure)
        ) {
          states.push({
            threadId: thread.threadId,
            conversationId: ConversationId.make(thread.conversationId),
            runId: Option.map(thread.run, (run) => RunId.make(run.runId)),
            queueLength: thread.queue.length,
            pendingApprovals: pending,
            lastRunFailure: thread.lastRunFailure,
          });
        }
      }

      return states;
    });

    const seam = HarnessSeam.of({
      ensureThread,
      configure,
      submit,
      stop,
      withdraw,
      respond,
      write,
      compact,
      watch,
      document,
      whenEnsured,
      history,
      entry,
      entryImage,
      events: Stream.fromPubSub(events),
      inspect,
      capabilities: { durable: true, live: false },
    });

    const goals = ScriptedGoals.of({
      thread: (threadId) =>
        Effect.sync(() =>
          Option.map(
            Option.fromUndefinedOr(store.threads.get(threadId)),
            (thread) => ({
              child: Option.isSome(thread.link),
              model: thread.agent.model,
            })
          )
        ),
      resolveJudge: (spec) =>
        Result.flatMap(scriptedResolve(spec), (resolved) =>
          Option.match(decodeModelRef(resolved.model), {
            onNone: () =>
              Result.fail(`"${spec}" resolves to no model in this brain.`),
            onSome: Result.succeed,
          })
        ),
      read: (threadId) =>
        Effect.sync(() =>
          Option.flatMap(
            Option.fromUndefinedOr(store.threads.get(threadId)),
            (thread) =>
              Option.map(thread.goal, (goal): GoalState =>
                structuredClone(goal)
              )
          )
        ),
      change: (threadId, change) =>
        locked((_at, changes) =>
          Effect.sync(() => {
            const thread = store.threads.get(threadId);

            if (thread === undefined) {
              return Option.none();
            }

            const goal = Option.getOrElse(thread.goal, NO_GOAL);

            thread.goal = Option.some(goal);

            const value = change(goal);
            const tally = goalTallyOf(goalOf(goal));
            const counted = JSON.stringify(Option.getOrNull(tally));

            changes.touched.add(thread);

            if (goalTallies.get(threadId) !== counted) {
              goalTallies.set(threadId, counted);
              changes.events.push(GoalUpdated.make({ threadId, tally }));
            }

            return Option.some(value);
          })
        ),
    });

    return Context.make(HarnessSeam, seam).pipe(
      Context.add(ScriptedBoot, ScriptedBoot.of({ resume })),
      Context.add(ScriptedGoals, goals)
    );
  })
);

export const ScriptedHarness = {
  layerNoDeps,
  layer: Layer.effectDiscard(ScriptedBoot.use((boot) => boot.resume)).pipe(
    Layer.provideMerge(layerNoDeps),
    Layer.provide(ScriptedStore.layer),
    Layer.provide(ScriptedModel.layerEcho),
    Layer.provide(ScriptedTools.layerEcho)
  ),
};

export const scriptedTaskId = (id: number) => piTaskId(TaskId.make(id));
