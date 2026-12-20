import type { ParentStop } from "@cairn/domain/aggregates/Thread";
import { machineText } from "@cairn/domain/HandStatus";
import { RunId, ThreadId } from "@cairn/domain/Ids";
import type { WorkflowId } from "@cairn/domain/Ids";
import {
  HarnessFailed,
  HarnessNote,
  NO_RUN_OUTCOME,
  PiHarnessPort,
} from "@cairn/domain/Ports";
import type {
  AbortScope,
  ApprovalSignalOutcome,
  ApprovalSignalRequest,
  ConversationSpec,
  DoneWhenCheck,
  FolderChanges,
  ModelChoice,
  NoteDelivery,
  PermissionsChoice,
  RequestId,
  RoleRebind,
  RunOutcomeSummary,
  SettlementSummary,
  ToolSwitchesChoice,
  TurnRequest,
  TypedResult,
} from "@cairn/domain/Ports";
import {
  REPORT_TOOL,
  reportOfDetails,
  SUBAGENT_SPAWN_TOOL,
} from "@cairn/domain/SubagentTools";
import type { ReportDetails } from "@cairn/domain/SubagentTools";
import {
  AttachmentRef,
  DisplayText,
  SETTLEMENT_INLINE_LIMIT,
} from "@cairn/domain/Types";
import type {
  ModelSpec,
  Permissions,
  PreparedAttachment,
  RichQuestion,
  RunFailureClass,
  ThinkingLevel,
  Title,
  Workspace,
} from "@cairn/domain/Types";
import type { Context as ChordContext } from "@earendil-works/chord/context";
import {
  AgentDoc,
  ConversationBusy,
  ConversationIdle,
  createRegistry,
  defineDoc,
  DEFAULT_RESTART_LIMIT,
  DEFAULT_RETRY_POLICY,
  Harness,
  InboxDoc,
  LiveDoc,
  ResetEntry,
} from "@earendil-works/pi-durable";
import type {
  CommitPublication,
  CompactionResult,
  Conversation,
  ConversationId,
  EntryId,
  EntryRecord,
  HarnessInspection,
  HarnessSettings,
  JsonObject,
  LiveState,
  ModelRef,
  SettledSubmissionRecord,
  SettledTask,
  SubmissionId,
  TaskId,
  Tx,
  UserInput,
} from "@earendil-works/pi-durable";
import {
  Clock,
  Context,
  Effect,
  FiberSet,
  Layer,
  Option,
  Predicate,
  Queue,
  Schema,
  Semaphore,
  Stream,
} from "effect";
import type { Cause, Scope } from "effect";

import { AttachmentStage } from "../attachments/AttachmentStage.ts";
import {
  guardParkedCodemodeWaits,
  tasksOfWorkflow,
} from "../codemode/Codemode.ts";
import type { CodemodeGuardReport } from "../codemode/Codemode.ts";
import {
  mayHoldCommand,
  SlashCommands,
  withBuiltins,
} from "../context/SlashCommands.ts";
import type { SlashCommand } from "../context/SlashCommands.ts";
import {
  earlierOutcomeText,
  handEndingLines,
  handOutcomeText,
  NOTHING_RERUN_TEXT,
} from "../hands/HandTexts.ts";
import { deliverApprovalSignal } from "../tools/ApprovalGate.ts";
import {
  commandEndedText,
  endBackgroundCommands,
  observeBackground,
  stopBackgroundCommand,
} from "../tools/BackgroundCommands.ts";
import type { BackgroundStopOutcome } from "../tools/BackgroundCommands.ts";
import { verdictNoteText } from "../tools/GoalTools.ts";
import { scopeRoleTools } from "../tools/RoleGate.ts";
import { toJsonValue } from "../tools/SchemaParams.ts";
import {
  acceptedResultOf,
  askRunForResult,
  freshRequest,
  RESULT_MISSING_TEXT,
  runOwesResult,
  writeResultRequest,
} from "../tools/TypedResult.ts";
import type { QueueState } from "../transcript/QueueState.ts";
import type {
  LiveDelta,
  LiveToolSlot,
  LiveToolStatus,
} from "../transcript/TranscriptHub.ts";
import { USER_ENTRY_KIND } from "../transcript/TranscriptProjection.ts";
import { queuedRowsOf } from "../transcript/TranscriptQueue.ts";
import type { QueuedRow } from "../transcript/TranscriptQueue.ts";
import { TranscriptSource } from "../transcript/TranscriptSource.ts";
import type { LiveJoin } from "../transcript/TranscriptSource.ts";
import { recordCompactionFailure } from "./CompactionFailure.ts";
import { observeContext } from "./ContextUsage.ts";
import { durable, durableRunner } from "./Durable.ts";
import type { PiDurableError } from "./Durable.ts";
import { HarnessExtensions, orderExtensions } from "./ExtensionOrder.ts";
import type { ModelUnresolved } from "./HarnessModels.ts";
import {
  HarnessModels,
  modelRefOfSpec,
  thinkingLevelOfSpec,
} from "./HarnessModels.ts";
import {
  compactIdleConversation,
  compactOncePerRequest,
  IDLE_COMPACTION_MIN_TOKENS,
  idleCompactionWindowOf,
  noteIdleCompaction,
  startCompaction,
} from "./IdleCompaction.ts";
import type {
  IdleCompactionOutcome,
  IdleCompactionWindow,
} from "./IdleCompaction.ts";
import {
  editQueuedInput,
  holdsQueue,
  moveQueuedInput,
  promoteQueuedInput,
  queueBehindHold,
  replaceQueuedWake,
  settleStoppedQueue,
  withdrawQueuedInput,
} from "./InboxQueue.ts";
import type {
  EditOutcome,
  MoveOutcome,
  PromoteOutcome,
  WithdrawOutcome,
} from "./InboxQueue.ts";
import { piConversationId, piEntryId, piTaskId } from "./PiIds.ts";
import { PiStorage } from "./PiStorage.ts";
import { observeQueueState } from "./QueueObservation.ts";
import {
  narrowToReadOnly,
  NOT_IN_PLAN_MODE,
  readThreadBinding,
  ThreadDoc,
  threadStateOf,
} from "./ThreadDoc.ts";
import type { ThreadDocSpec, ThreadDocState } from "./ThreadDoc.ts";
import {
  admitNote,
  queuedWakesFor,
  READ_BEFORE_WAKE_TEXT,
  rideBeforeSubmission,
  rideQueuedWakes,
  wakeRidingExtension,
} from "./WakeBatching.ts";

export type ThreadIndexState = JsonObject & {
  items: Record<string, number>;
};

export const ThreadIndexDoc = defineDoc<ThreadIndexState>({
  kind: "cairn.thread-index",
  version: 1,
  scope: "session",
  initial: () => ({ items: {} }),
  checkpointWhen: (_value, _ops, { deltasSinceBase }) => deltasSinceBase >= 64,
});

export class ThreadNotOpen extends Schema.TaggedError<ThreadNotOpen>()(
  "ThreadNotOpen",
  {
    threadId: ThreadId,
    message: Schema.String,
  }
) {}

export class NoModelConfigured extends Schema.TaggedError<NoModelConfigured>()(
  "NoModelConfigured",
  {
    threadId: ThreadId,
    message: Schema.String,
  }
) {}

export type PiHarnessError =
  | PiDurableError
  | ThreadNotOpen
  | ModelUnresolved
  | NoModelConfigured;

export class PiHarnessSettings extends Context.Reference<HarnessSettings>(
  "cairn/harness/pi/PiHarness/PiHarnessSettings",
  { defaultValue: () => ({}) }
) {}

export class CrashGuardLimit extends Context.Reference<Option.Option<number>>(
  "cairn/harness/pi/PiHarness/CrashGuardLimit",
  { defaultValue: () => Option.some(DEFAULT_RESTART_LIMIT) }
) {}

const NO_GUARD: CodemodeGuardReport = { preserved: [], ended: [] };

export interface ThreadSkill {
  readonly name: string;
  readonly description: string;
}

export interface SteerRequest {
  readonly threadId: ThreadId;
  readonly requestId: RequestId;
  readonly text: string;
  readonly attachments: ReadonlyArray<PreparedAttachment>;
}

export interface BrainSteerRequest {
  readonly threadId: ThreadId;
  readonly requestId: RequestId;
  readonly text: string;
}

export interface BrainMessageRequest {
  readonly threadId: ThreadId;
  readonly requestId: RequestId;
  readonly text: string;
  readonly outputSchema: Option.Option<Schema.JsonObject>;
  readonly whenBusy: "queue" | "refuse";
}

export interface AdmittedMessage {
  readonly submissionId: SubmissionId;
  readonly startsRun: boolean;
}

const USER_DATA = { from: "user" } as const;

interface UserStamp {
  readonly requestId: RequestId;
  readonly steered: boolean;
}

const userDataOf = (stamp: UserStamp) => ({
  ...USER_DATA,
  requestId: stamp.requestId,
  ...(stamp.steered ? { steered: true } : {}),
});

const encodeAttachmentRef = Schema.encodeSync(AttachmentRef);

export class ConversationCwd extends Context.Reference<
  (spec: ConversationSpec) => Effect.Effect<Option.Option<string>>
>("cairn/harness/pi/PiHarness/ConversationCwd", {
  defaultValue: () => (spec) => Effect.succeed(spec.workspace.path),
}) {}

export interface SubmittedTurn {
  readonly conversationId: ConversationId;
  readonly submissionId: Option.Option<SubmissionId>;
}

const encodeNote = toJsonValue(HarnessNote);

type SettlementNote = Extract<HarnessNote, { readonly _tag: "Settlement" }>;

type QuestionNote = Extract<HarnessNote, { readonly _tag: "Question" }>;

type ReadOnlyNotAppliedNote = Extract<
  HarnessNote,
  { readonly _tag: "ReadOnlyNotApplied" }
>;

const subagentLine = (
  title: Option.Option<string>,
  childThreadId: ThreadId
): string =>
  Option.match(title, {
    onNone: () => `Subagent: thread ${childThreadId}`,
    onSome: (named) => `Subagent: ${named} (thread ${childThreadId})`,
  });

const atPath = (path: Option.Option<string>): string =>
  Option.match(path, { onNone: () => "", onSome: (found) => ` at ${found}` });

const workspaceText = (
  workspace: Workspace,
  handTitle: Option.Option<Title>
): string => {
  if (workspace._tag === "HandFolder") {
    return `${workspace.folder} on ${machineText(workspace.hand, handTitle)}, not on this brain`;
  }

  if (workspace._tag === "GitWorktree") {
    const branch = Option.match(workspace.branch, {
      onNone: () => "git worktree",
      onSome: (named) => `git worktree on branch ${named}`,
    });

    return `${branch}${atPath(workspace.path)}, from ${workspace.baseRef}`;
  }

  if (workspace._tag === "ProjectCheckout") {
    const branch = Option.match(workspace.branch, {
      onNone: () => "",
      onSome: (named) => `, on branch ${named}`,
    });

    return `the project's checkout${atPath(workspace.path)}${branch}`;
  }

  return `a scratch folder${atPath(workspace.path)}`;
};

const CHECK_WORDS: Readonly<Record<DoneWhenCheck["status"], string>> = {
  met: "met",
  not_met: "not met",
  not_run: "not run",
};

const checkText = (check: DoneWhenCheck): string =>
  `Done-when check: ${CHECK_WORDS[check.status]}${Option.match(check.detail, {
    onNone: () => "",
    onSome: (detail) => ` (${detail})`,
  })}`;

const isOnHand = (note: SettlementNote): boolean =>
  Option.exists(note.workspace, ({ _tag }) => _tag === "HandFolder");

const outcomeText = (note: SettlementNote): string =>
  isOnHand(note)
    ? handOutcomeText({ ...note, ending: note.handEnding })
    : Option.match(note.errorClass, {
        onNone: () => note.outcome,
        onSome: (errorClass) => `${note.outcome} (${errorClass})`,
      });

const parentStopLines = (stop: ParentStop): ReadonlyArray<string> => [
  "Stopped by: this thread, with subagent_stop, so this note did not wake it",
  ...Option.toArray(Option.map(stop.reason, (reason) => `Reason: ${reason}`)),
];

const summaryLabel = (summary: SettlementSummary, onHand: boolean): string => {
  if (summary.from === "report") {
    return Option.match(summary.status, {
      onNone: () => "Its report:",
      onSome: (status) => `Its report (status: ${status}):`,
    });
  }

  return onHand
    ? "Its last message:"
    : "It did not call report. Its last message:";
};

const resultJson = (value: TypedResult["value"]): string => {
  const pretty = JSON.stringify(value, null, 2);

  return pretty.length <= SETTLEMENT_INLINE_LIMIT
    ? pretty
    : JSON.stringify(value);
};

export const typedResultText = (result: TypedResult): string =>
  [
    "Its typed result, as JSON:",
    resultJson(result.value),
    `Divergence from the brief: ${result.divergence}`,
  ].join("\n");

export const WAKES_PAUSED_TEXT =
  "Wakes are paused: settlements woke this thread too often in the last hour, so this one did not. They resume once that hour has passed; until then, call subagent_status to see what settled.";

const cutLine = (childThreadId: ThreadId): string =>
  `The summary was cut at ${String(SETTLEMENT_INLINE_LIMIT)} characters. Call subagent_status with thread_id "${childThreadId}" to read the rest.`;

const changesText = (changes: FolderChanges): string =>
  [
    ...(changes.elsewhere.length === 0
      ? []
      : ["Its edits also moved or reached these:", ...changes.elsewhere]),
    ...(changes.text === ""
      ? []
      : [
          "What it changed in its folder there:",
          "```diff",
          changes.text,
          "```",
        ]),
    ...(changes.truncated
      ? ["The diff was cut. The rest is only in that folder."]
      : []),
  ].join("\n");

const correctionLines = (note: SettlementNote): ReadonlyArray<string> =>
  Option.match(note.corrects, {
    onNone: () => [`Outcome: ${outcomeText(note)}`],
    onSome: (was) => [
      `Told before: ${earlierOutcomeText(was)}`,
      `What really happened: ${outcomeText(note)}`,
    ],
  });

const settlementText = (note: SettlementNote): string => {
  const onHand = isOnHand(note);
  const head = [
    Option.isSome(note.corrects)
      ? "Cairn note: a correction to an earlier settlement note. A subagent's run on a hand did not end as this thread was told."
      : "Cairn note: a subagent settled.",
    subagentLine(note.title, note.childThreadId),
    ...correctionLines(note),
    ...Option.match(note.parentStop, {
      onNone: () => [],
      onSome: parentStopLines,
    }),
    ...Option.toArray(
      Option.map(
        note.workspace,
        (found) =>
          `Workspace: ${workspaceText(found, Option.fromUndefinedOr(note.handTitle))}`
      )
    ),
    ...Option.toArray(Option.map(note.check, checkText)),
    ...Option.toArray(
      Option.map(
        note.errorDetail,
        (detail) => `${onHand ? "Detail" : "Error"}: ${detail}`
      )
    ),
    ...(onHand ? handEndingLines(note.handEnding) : []),
    ...(Option.isSome(note.corrects) ? [NOTHING_RERUN_TEXT] : []),
  ];
  const body = Option.match(note.summary, {
    onNone: () => [
      onHand
        ? "It left no final message."
        : "It left no report and no final message.",
    ],
    onSome: (summary) => [
      `${summaryLabel(summary, onHand)}\n${summary.text}`,
      ...(summary.truncated ? [cutLine(note.childThreadId)] : []),
    ],
  });

  return [
    head.join("\n"),
    ...Option.toArray(Option.map(note.result, typedResultText)),
    ...(note.resultMissing ? [RESULT_MISSING_TEXT] : []),
    ...body,
    ...Option.toArray(Option.map(note.changes, changesText)),
    ...(note.wakesPaused ? [WAKES_PAUSED_TEXT] : []),
  ].join("\n\n");
};

type QuestionAnsweredNote = Extract<
  HarnessNote,
  { readonly _tag: "QuestionAnswered" }
>;

const richQuestionLines = (
  question: RichQuestion,
  index: number
): ReadonlyArray<string> => [
  `${String(index + 1)}. ${question.header}: ${question.question}${
    question.multiSelect ? " (pick any)" : ""
  }`,
  ...question.options.map((option) =>
    option.description === ""
      ? `   - ${option.label}`
      : `   - ${option.label}: ${option.description}`
  ),
  ...(question.allowCustom ? ["   - or an answer in their own words"] : []),
];

const questionText = (note: QuestionNote): string =>
  [
    [
      "Cairn note: a subagent asks a question.",
      subagentLine(note.title, note.childThreadId),
      `Question: ${note.question}`,
      ...(note.options.length === 0
        ? []
        : ["Choices:", ...note.options.map((option) => `- ${option}`)]),
      ...Option.match(note.questions, {
        onNone: () => [],
        onSome: (questions) => questions.flatMap(richQuestionLines),
      }),
    ].join("\n"),
    `Answer it with subagent_reply, approval_id "${note.approvalId}". If only the user can decide, ask the user.`,
  ].join("\n\n");

const questionAnsweredText = (note: QuestionAnsweredNote): string =>
  [
    [
      note.decision === "answer"
        ? "Cairn note: the user answered the question you asked without waiting."
        : "Cairn note: the user declined the question you asked without waiting.",
      `Question: ${note.question}`,
    ].join("\n"),
    ...(note.decision === "answer"
      ? [
          `Answer:\n${note.text}`,
          ...Option.toArray(
            Option.map(note.reason, (reason) => `Their reason: ${reason}`)
          ),
        ]
      : [note.text === "" ? "They gave no reason." : `Reason: ${note.text}`]),
  ].join("\n\n");

const readOnlyNotAppliedText = (note: ReadOnlyNotAppliedNote): string =>
  `Cairn note: subagent ${note.childThreadId} was made read only, but brain ${note.brainId}, which runs it, did not take the change. Cairn asked that brain to stop it rather than let it go on in its earlier mode, and cannot confirm from here that it stopped: if that brain was out of reach, it may still be running there in its earlier mode. Tell the user so they can check that brain. What it did before the stop stays. For read-only work, start an investigation with ${SUBAGENT_SPAWN_TOOL} and mode "read-only".`;

export const noteText = (note: HarnessNote): string => {
  if (note._tag === "QuestionAnswered") {
    return questionAnsweredText(note);
  }

  if (note._tag === "Settlement") {
    return settlementText(note);
  }

  if (note._tag === "Question") {
    return questionText(note);
  }

  if (note._tag === "CommandEnded") {
    return commandEndedText(note);
  }

  if (note._tag === "Verdict") {
    return verdictNoteText(note);
  }

  if (note._tag === "ReadOnlyNotApplied") {
    return readOnlyNotAppliedText(note);
  }

  return `Cairn note: ${JSON.stringify(encodeNote(note))}`;
};

const queueLine = (
  message: string,
  event: string,
  threadId: ThreadId,
  submissionId: SubmissionId,
  outcome: string
) =>
  Effect.logInfo(message).pipe(
    Effect.annotateLogs({ event, threadId, submissionId, outcome })
  );

const modelless = (threadId: ThreadId) =>
  new NoModelConfigured({
    threadId,
    message: `NoModelConfigured: thread ${threadId} has no model to run on, so nothing was sent. Choose a model for the thread, then send again.`,
  });

const agentOf = (handle: Conversation) =>
  durable("agent", async (context) => await handle.agent(context));

const unopened = (threadId: ThreadId) =>
  new ThreadNotOpen({
    threadId,
    message: `Thread ${threadId} has no conversation on this brain. Open it first.`,
  });

interface ChosenModel {
  readonly model: ModelRef;
  readonly thinkingLevel: Option.Option<ThinkingLevel>;
}

const modelChange = (chosen: ChosenModel) => ({
  model: chosen.model,
  thinkingLevel: Option.getOrNull(chosen.thinkingLevel),
});

const writeThreadDoc = (thread: ThreadDocState, spec: ThreadDocSpec): void => {
  const state = threadStateOf(spec);

  thread.threadId = state.threadId;
  thread.permissions = state.permissions;
  thread.role = state.role;
  thread.origin = state.origin;
  thread.projectTitle = state.projectTitle;
};

const writePermissions = (
  thread: ThreadDocState,
  permissions: Permissions
): void => {
  const kept = thread.permissions.allow.filter(
    (tool) => !permissions.allow.includes(tool)
  );

  thread.permissions = {
    mode: permissions.mode,
    allow: [...permissions.allow, ...kept],
  };
  thread.interaction = NOT_IN_PLAN_MODE;
};

export type RoleRebound = "changed" | "unchanged";

const writeRole = (thread: ThreadDocState, rebind: RoleRebind): boolean => {
  const { role } = rebind;
  const origin = Option.getOrNull(rebind.origin);
  const projectTitle = Option.getOrNull(rebind.projectTitle);

  if (
    thread.role === role &&
    thread.origin === origin &&
    thread.projectTitle === projectTitle
  ) {
    return false;
  }

  thread.role = role;
  thread.origin = origin;
  thread.projectTitle = projectTitle;

  return true;
};

const bindRole = async (
  tx: Tx,
  conversationId: ConversationId,
  rebind: RoleRebind
): Promise<RoleRebound> => {
  const thread = await tx.doc(ThreadDoc, conversationId);
  const agent = await tx.doc(AgentDoc, conversationId);
  const wrote = writeRole(thread, rebind);
  const narrowed = rebind.heldByPlanMode && narrowToReadOnly(thread);
  const scoped = scopeRoleTools(agent, rebind.role);

  return wrote || narrowed || scoped ? "changed" : "unchanged";
};

export const bindThread =
  (spec: ThreadDocSpec) =>
  async (tx: Tx, conversationId: ConversationId): Promise<void> => {
    const index = await tx.doc(ThreadIndexDoc);
    const thread = await tx.doc(ThreadDoc, conversationId);
    const agent = await tx.doc(AgentDoc, conversationId);

    await tx.doc(LiveDoc, conversationId);
    index.items[spec.threadId] = Number(conversationId);
    writeThreadDoc(thread, spec);
    scopeRoleTools(agent, spec.role);
  };

const FAILURE_CLASSES: Readonly<
  Record<PiHarnessError["_tag"], RunFailureClass>
> = {
  PiDurableError: "unknown",
  ThreadNotOpen: "unknown",
  ModelUnresolved: "provider_error",
  NoModelConfigured: "provider_error",
};

export const failureClassOf = (error: PiHarnessError): RunFailureClass =>
  FAILURE_CLASSES[error._tag];

type HarnessOperation = typeof HarnessFailed.fields.operation.Type;

const failedWith =
  (threadId: ThreadId, operation: HarnessOperation) =>
  (error: PiHarnessError): HarnessFailed =>
    new HarnessFailed({
      threadId,
      operation,
      failureClass: failureClassOf(error),
      retryable: error._tag === "PiDurableError",
    });

const submitTo = Effect.fnUntraced(function* (
  handle: Conversation,
  draft: Parameters<Conversation["submit"]>[0]
) {
  const now = yield* Clock.currentTimeMillis;

  return yield* durable("submit", async (context) => {
    await handle.commit(async (tx) => {
      await rideBeforeSubmission(tx, handle.id, draft, now);
    }, context);

    const submission = await handle.submit(draft, context);

    return submission.id;
  });
});

const isBusy = (error: PiDurableError): boolean =>
  error.cause instanceof ConversationBusy;

const isIdle = (error: PiDurableError): boolean =>
  error.cause instanceof ConversationIdle;

export interface LiveCursor {
  seen: Array<string>;
  tools: string;
  compacting: boolean;
  retry: string;
}

export const freshLiveCursor = (): LiveCursor => ({
  seen: [],
  tools: "",
  compacting: false,
  retry: "",
});

export interface RetryBasis {
  readonly maxAttempts: number;
  readonly nowMs: number;
}

export const maxAttemptsOf = (settings: HarnessSettings): number =>
  (settings.retry?.maxRetries ?? DEFAULT_RETRY_POLICY.maxRetries) + 1;

type TextDelta = Extract<LiveDelta, { readonly text: string }>;

const contentText = (item: unknown): Option.Option<TextDelta> => {
  if (!Predicate.isObject(item)) {
    return Option.none();
  }

  if (Predicate.hasProperty(item, "text") && Predicate.isString(item.text)) {
    return Option.some({ _tag: "TextDelta", text: item.text });
  }

  if (
    Predicate.hasProperty(item, "thinking") &&
    Predicate.isString(item.thinking)
  ) {
    return Option.some({ _tag: "ThinkingDelta", text: item.thinking });
  }

  return Option.none();
};

export const ARGS_PREVIEW_LIMIT = 400;

interface LiveToolCall {
  readonly callId: string;
  readonly name: string;
  readonly argsPreview: string;
}

const previewOf = (value: unknown): string => {
  const text = Predicate.isUndefined(value) ? "" : JSON.stringify(value);

  return text.length > ARGS_PREVIEW_LIMIT
    ? text.slice(0, ARGS_PREVIEW_LIMIT)
    : text;
};

const toolCallOf = (item: unknown): Option.Option<LiveToolCall> =>
  Predicate.isObject(item) &&
  Predicate.hasProperty(item, "type") &&
  item.type === "toolCall" &&
  Predicate.hasProperty(item, "id") &&
  Predicate.isString(item.id) &&
  Predicate.hasProperty(item, "name") &&
  Predicate.isString(item.name)
    ? Option.some({
        callId: item.id,
        name: item.name,
        argsPreview: Predicate.hasProperty(item, "arguments")
          ? previewOf(item.arguments)
          : "",
      })
    : Option.none();

export interface LiveToolState {
  readonly callId: string;
  readonly name: string;
  readonly status: LiveToolStatus;
}

export interface LiveMessageState {
  readonly generation?:
    | {
        readonly attempt?: number | undefined;
        readonly message?:
          | { readonly content: ReadonlyArray<unknown> }
          | undefined;
        readonly retry?:
          | { readonly at: number; readonly error: string }
          | undefined;
      }
    | undefined;
  readonly tools?: ReadonlyArray<LiveToolState> | undefined;
  readonly compactions?: ReadonlyArray<unknown> | undefined;
}

export const liveToolSlotsOf = (
  state: LiveMessageState
): ReadonlyArray<LiveToolSlot> => {
  const calls = (state.generation?.message?.content ?? []).flatMap((item) =>
    Option.toArray(toolCallOf(item))
  );
  const argsOf = new Map(calls.map((call) => [call.callId, call.argsPreview]));
  const running = (state.tools ?? []).map((tool): LiveToolSlot => ({
    callId: tool.callId,
    name: tool.name,
    status: tool.status,
    argsPreview: argsOf.get(tool.callId) ?? "",
  }));
  const known = new Set(running.map((slot) => slot.callId));
  const streaming = calls
    .filter((call) => !known.has(call.callId))
    .map((call): LiveToolSlot => ({
      callId: call.callId,
      name: call.name,
      status: "pending",
      argsPreview: call.argsPreview,
    }));

  return [...running, ...streaming];
};

const textDeltasOf = (
  cursor: LiveCursor,
  state: LiveMessageState
): ReadonlyArray<LiveDelta> => {
  const content = state.generation?.message?.content;

  if (content === undefined) {
    cursor.seen = [];

    return [];
  }

  return content.flatMap((item, index) =>
    Option.match(contentText(item), {
      onNone: () => [],
      onSome: (full): ReadonlyArray<TextDelta> => {
        const before = cursor.seen[index] ?? "";

        cursor.seen[index] = full.text;

        if (full.text === before) {
          return [];
        }

        return [
          {
            ...full,
            text: full.text.startsWith(before)
              ? full.text.slice(before.length)
              : full.text,
          },
        ];
      },
    })
  );
};

const slotDeltasOf = (
  cursor: LiveCursor,
  state: LiveMessageState
): ReadonlyArray<LiveDelta> => {
  const tools = liveToolSlotsOf(state);
  const signature = tools.length === 0 ? "" : JSON.stringify(tools);

  if (signature === cursor.tools) {
    return [];
  }

  cursor.tools = signature;

  return [{ _tag: "ToolSlots", tools }];
};

const compactionDeltasOf = (
  cursor: LiveCursor,
  state: LiveMessageState
): ReadonlyArray<LiveDelta> => {
  const active = (state.compactions?.length ?? 0) > 0;

  if (active === cursor.compacting) {
    return [];
  }

  cursor.compacting = active;

  return [{ _tag: "Compaction", active }];
};

const retryDeltasOf = (
  cursor: LiveCursor,
  state: LiveMessageState,
  basis: RetryBasis
): ReadonlyArray<LiveDelta> => {
  const retry = state.generation?.retry;
  const attempt = (state.generation?.attempt ?? 0) + 1;
  const signature =
    retry === undefined ? "" : `${String(attempt)}@${String(retry.at)}`;

  if (signature === cursor.retry) {
    return [];
  }

  cursor.retry = signature;

  return retry === undefined
    ? [{ _tag: "RetryEnded" }]
    : [
        {
          _tag: "Retry",
          attempt,
          maxAttempts: Math.max(basis.maxAttempts, attempt),
          delayMs: Math.max(0, Math.round(retry.at - basis.nowMs)),
        },
      ];
};

export const liveDeltasOf = (
  cursor: LiveCursor,
  state: LiveMessageState,
  basis: RetryBasis
): ReadonlyArray<LiveDelta> => [
  ...retryDeltasOf(cursor, state, basis),
  ...textDeltasOf(cursor, state),
  ...slotDeltasOf(cursor, state),
  ...compactionDeltasOf(cursor, state),
];

export const runIdOfTask = (taskId: number): RunId =>
  RunId.make(`run-${String(taskId)}`);

const RUN_ID_PATTERN = /^run-(?<taskId>\d+)$/u;

export const taskIdOfRun = (runId: RunId): Option.Option<TaskId> =>
  Option.flatMap(
    Option.fromNullishOr(RUN_ID_PATTERN.exec(runId)?.groups?.taskId),
    (digits) => piTaskId(Number(digits))
  );

type EntryMessage = NonNullable<EntryRecord["model"]>[number];

type AssistantEntryMessage = Extract<EntryMessage, { role: "assistant" }>;

type ToolResultEntryMessage = Extract<EntryMessage, { role: "toolResult" }>;

const ASSISTANT_ENTRY_KIND = "pi.assistant";

const TOOL_RESULT_ENTRY_KIND = "pi.tool-result";

const isAssistantMessage = (
  message: EntryMessage
): message is AssistantEntryMessage => message.role === "assistant";

const isToolResultMessage = (
  message: EntryMessage
): message is ToolResultEntryMessage => message.role === "toolResult";

const assistantOf = (
  entry: EntryRecord
): Option.Option<AssistantEntryMessage> =>
  entry.kind === ASSISTANT_ENTRY_KIND
    ? Option.fromUndefinedOr((entry.model ?? []).find(isAssistantMessage))
    : Option.none();

const writerOf = (entry: EntryRecord): Option.Option<number> =>
  Option.map(Option.fromUndefinedOr(entry.byTaskId), Number);

const handsOver = (entry: EntryRecord): boolean =>
  Option.exists(
    assistantOf(entry),
    (message) => message.stopReason === "toolUse"
  );

const anchorOf = (
  entries: ReadonlyArray<EntryRecord>,
  taskId: number
): Option.Option<number> => {
  const own = entries.findLastIndex(
    (entry) =>
      entry.kind === ASSISTANT_ENTRY_KIND &&
      Option.contains(writerOf(entry), taskId)
  );

  if (own !== -1) {
    return Option.some(own);
  }

  const before = entries.findLastIndex(
    (entry) =>
      entry.kind === ASSISTANT_ENTRY_KIND &&
      Option.exists(writerOf(entry), (writer) => writer < taskId)
  );
  const found = entries[before];

  return found !== undefined && handsOver(found)
    ? Option.some(before)
    : Option.none();
};

export const runEntriesOf = (
  entries: ReadonlyArray<EntryRecord>,
  taskId: number
): ReadonlyArray<EntryRecord> =>
  Option.match(anchorOf(entries, taskId), {
    onNone: () => [],
    onSome: (anchor) => {
      let start = anchor;

      for (let index = anchor - 1; index >= 0; index -= 1) {
        const entry = entries[index];

        if (entry === undefined || entry.kind !== ASSISTANT_ENTRY_KIND) {
          continue;
        }

        if (!handsOver(entry)) {
          break;
        }

        start = index;
      }

      let end = anchor + 1;

      while (entries[end]?.kind === TOOL_RESULT_ENTRY_KIND) {
        end += 1;
      }

      return entries.slice(start, end);
    },
  });

const reportOf = (entry: EntryRecord): Option.Option<ReportDetails> =>
  entry.kind === TOOL_RESULT_ENTRY_KIND
    ? Option.flatMap(
        Option.fromUndefinedOr(
          (entry.model ?? [])
            .filter(isToolResultMessage)
            .find(
              (message) => message.toolName === REPORT_TOOL && !message.isError
            )
        ),
        (message) => reportOfDetails(message.details)
      )
    : Option.none();

const textOf = (message: AssistantEntryMessage): string =>
  message.content
    .flatMap((part) => (part.type === "text" ? [part.text] : []))
    .join("");

const reportText = (report: ReportDetails): string =>
  report.artifacts.length === 0
    ? report.summary
    : `${report.summary}\n\nArtifacts:\n${report.artifacts
        .map((artifact) => `- ${artifact}`)
        .join("\n")}`;

const HIGH_SURROGATE = /[\uD800-\uDBFF]$/u;

const cutAt = (
  text: string,
  limit: number
): { readonly text: string; readonly truncated: boolean } =>
  text.length <= limit
    ? { text, truncated: false }
    : {
        text: text.slice(0, limit).replace(HIGH_SURROGATE, ""),
        truncated: true,
      };

const summaryOf = (
  text: string,
  from: SettlementSummary["from"],
  status: SettlementSummary["status"]
): SettlementSummary => ({
  ...cutAt(text, SETTLEMENT_INLINE_LIMIT),
  from,
  status,
});

const DISPLAY_TEXT_LIMIT = 4096;

const isDisplayText = Schema.is(DisplayText);

const errorDetailOf = (text: string): Option.Option<string> =>
  Option.liftPredicate(
    cutAt(text.trim(), DISPLAY_TEXT_LIMIT).text,
    (cut) => cut.length > 0 && isDisplayText(cut)
  );

export const runOutcomeOf = (
  entries: ReadonlyArray<EntryRecord>,
  taskId: number,
  failure: Option.Option<string>,
  resultOwed: boolean
): RunOutcomeSummary => {
  const run = runEntriesOf(entries, taskId);
  const assistants = run.flatMap((entry) => Option.toArray(assistantOf(entry)));
  const report = Option.fromUndefinedOr(
    run.flatMap((entry) => Option.toArray(reportOf(entry))).at(-1)
  );
  const result = Option.fromUndefinedOr(
    run.flatMap((entry) => Option.toArray(acceptedResultOf(entry))).at(-1)
  );
  const lastText = Option.fromUndefinedOr(
    assistants.map(textOf).findLast((text) => text.trim().length > 0)
  );
  const modelError = Option.flatMap(
    Option.fromUndefinedOr(assistants.at(-1)),
    (message) =>
      message.stopReason === "error"
        ? Option.fromUndefinedOr(message.errorMessage)
        : Option.none()
  );

  return {
    summary: Option.match(report, {
      onNone: () =>
        Option.map(lastText, (text) =>
          summaryOf(text.trim(), "last_message", Option.none())
        ),
      onSome: (found) =>
        Option.some(
          summaryOf(reportText(found), "report", Option.some(found.status))
        ),
    }),
    errorDetail: Option.flatMap(
      Option.orElse(failure, () => modelError),
      errorDetailOf
    ),
    result,
    resultMissing: resultOwed && Option.isNone(result),
    changes: Option.none(),
  };
};

type GenerationRecord = Awaited<ReturnType<Harness["getTask"]>>;

export const failureOfTask = (
  task: GenerationRecord
): Option.Option<string> => {
  if (task === undefined || task.state.status !== "terminal") {
    return Option.none();
  }

  const { outcome } = task.state;

  if (outcome.status === "failed" || outcome.status === "faulted") {
    return Option.some(outcome.error.message);
  }

  return outcome.status === "orphaned"
    ? Option.some(outcome.reason)
    : Option.none();
};

export class PiHarness extends Context.Service<
  PiHarness,
  {
    readonly harness: Harness;
    readonly guard: CodemodeGuardReport;
    createConversation(
      spec: ConversationSpec
    ): Effect.Effect<ConversationId, PiHarnessError>;
    conversationOf(
      threadId: ThreadId
    ): Effect.Effect<ConversationId, ThreadNotOpen | PiDurableError>;
    rebindRole(
      binding: RoleRebind
    ): Effect.Effect<RoleRebound, ThreadNotOpen | PiDurableError>;
    readOutcome(
      threadId: ThreadId,
      runId: RunId
    ): Effect.Effect<RunOutcomeSummary, ThreadNotOpen | PiDurableError>;
    setModel(choice: ModelChoice): Effect.Effect<void, PiHarnessError>;
    setPermissions(
      choice: PermissionsChoice
    ): Effect.Effect<void, ThreadNotOpen | PiDurableError>;
    setToolSwitches(
      choice: ToolSwitchesChoice
    ): Effect.Effect<void, ThreadNotOpen | PiDurableError>;
    skillsOf(
      threadId: ThreadId
    ): Effect.Effect<
      ReadonlyArray<ThreadSkill>,
      ThreadNotOpen | PiDurableError
    >;
    submitTurn(
      request: TurnRequest
    ): Effect.Effect<
      SubmittedTurn,
      ThreadNotOpen | NoModelConfigured | PiDurableError
    >;
    steer(
      request: SteerRequest
    ): Effect.Effect<
      SubmissionId,
      ThreadNotOpen | NoModelConfigured | PiDurableError
    >;
    steerAsBrain(
      request: BrainSteerRequest
    ): Effect.Effect<
      Option.Option<SubmissionId>,
      ThreadNotOpen | NoModelConfigured | PiDurableError
    >;
    submitAsBrain(
      request: BrainMessageRequest
    ): Effect.Effect<
      Option.Option<AdmittedMessage>,
      ThreadNotOpen | NoModelConfigured | PiDurableError
    >;
    resetAsBrain(
      threadId: ThreadId,
      requestId: RequestId
    ): Effect.Effect<boolean, ThreadNotOpen | PiDurableError>;
    askResult(
      threadId: ThreadId,
      schema: Option.Option<Schema.JsonObject>
    ): Effect.Effect<void, ThreadNotOpen | PiDurableError>;
    deliverNote(
      delivery: NoteDelivery
    ): Effect.Effect<SubmissionId, ThreadNotOpen | PiDurableError>;
    withdrawSettlementWake(
      threadId: ThreadId,
      childThreadId: ThreadId,
      runId: RunId
    ): Effect.Effect<boolean, ThreadNotOpen | PiDurableError>;
    awaitSubmission(
      id: SubmissionId
    ): Effect.Effect<Option.Option<SettledSubmissionRecord>, PiDurableError>;
    signalApproval(
      request: ApprovalSignalRequest
    ): Effect.Effect<ApprovalSignalOutcome, PiDurableError>;
    readonly primeModels: Effect.Effect<void>;
    listCommands(
      threadId: ThreadId
    ): Effect.Effect<
      ReadonlyArray<SlashCommand>,
      ThreadNotOpen | PiDurableError
    >;
    abortTask(
      taskId: TaskId
    ): Effect.Effect<"marked" | "terminal", PiDurableError>;
    abortConversation(
      threadId: ThreadId,
      keepQueue: boolean
    ): Effect.Effect<void, ThreadNotOpen | PiDurableError>;
    stopBackgroundCommand(
      threadId: ThreadId,
      commandId: TaskId
    ): Effect.Effect<BackgroundStopOutcome, ThreadNotOpen | PiDurableError>;
    admittedContinue(
      threadId: ThreadId,
      requestId: RequestId
    ): Effect.Effect<boolean, ThreadNotOpen | PiDurableError>;
    admittedRequest(
      threadId: ThreadId,
      requestId: RequestId
    ): Effect.Effect<boolean, ThreadNotOpen | PiDurableError>;
    listQueued(
      threadId: ThreadId
    ): Effect.Effect<ReadonlyArray<QueuedRow>, ThreadNotOpen | PiDurableError>;
    queueOf(
      threadId: ThreadId
    ): Effect.Effect<
      Stream.Stream<QueueState>,
      ThreadNotOpen | PiDurableError,
      Scope.Scope
    >;
    withdrawQueued(
      threadId: ThreadId,
      submissionId: SubmissionId
    ): Effect.Effect<WithdrawOutcome, ThreadNotOpen | PiDurableError>;
    promoteQueued(
      threadId: ThreadId,
      submissionId: SubmissionId
    ): Effect.Effect<PromoteOutcome, ThreadNotOpen | PiDurableError>;
    editQueued(
      threadId: ThreadId,
      submissionId: SubmissionId,
      text: string
    ): Effect.Effect<EditOutcome, ThreadNotOpen | PiDurableError>;
    moveQueued(
      threadId: ThreadId,
      submissionId: SubmissionId,
      before: Option.Option<SubmissionId>
    ): Effect.Effect<MoveOutcome, ThreadNotOpen | PiDurableError>;
    abortWorkflow(
      workflowId: WorkflowId
    ): Effect.Effect<ReadonlyArray<TaskId>, PiDurableError>;
    compact(
      threadId: ThreadId,
      instructions: Option.Option<string>
    ): Effect.Effect<
      SettledTask<CompactionResult>,
      ThreadNotOpen | PiDurableError
    >;
    requestCompaction(
      threadId: ThreadId,
      instructions: Option.Option<string>,
      requestId: RequestId
    ): Effect.Effect<boolean, ThreadNotOpen | PiDurableError>;
    idleCompactionWindow(
      threadId: ThreadId
    ): Effect.Effect<
      Option.Option<IdleCompactionWindow>,
      ThreadNotOpen | PiDurableError
    >;
    compactIdle(
      threadId: ThreadId,
      minTokens: number
    ): Effect.Effect<IdleCompactionOutcome, ThreadNotOpen | PiDurableError>;
    fork(
      threadId: ThreadId,
      at: EntryId,
      spec: ConversationSpec
    ): Effect.Effect<
      ConversationId,
      ThreadNotOpen | PiDurableError | ModelUnresolved
    >;
    readonly inspect: Effect.Effect<HarnessInspection, PiDurableError>;
    readEntries(
      threadId: ThreadId
    ): Effect.Effect<
      ReadonlyArray<EntryRecord>,
      ThreadNotOpen | PiDurableError
    >;
    activeEntries(
      conversationId: ConversationId
    ): Effect.Effect<ReadonlyArray<EntryRecord>, PiDurableError>;
    waitForIdle(
      threadId: ThreadId
    ): Effect.Effect<void, ThreadNotOpen | PiDurableError>;
    readonly commits: Effect.Effect<
      Stream.Stream<CommitPublication>,
      never,
      Scope.Scope
    >;
    liveTokens(
      conversationId: ConversationId
    ): Effect.Effect<LiveJoin, PiDurableError, Scope.Scope>;
  }
>()("cairn/harness/pi/PiHarness") {
  static readonly layerNoDeps = Layer.effect(
    PiHarness,
    Effect.gen(function* () {
      const storage = yield* (yield* PiStorage).open;
      const models = yield* HarnessModels;
      const { extensions } = yield* HarnessExtensions;
      const settings = yield* PiHarnessSettings;
      const guardLimit = yield* CrashGuardLimit;
      const cwdOf = yield* ConversationCwd;
      const slash = yield* SlashCommands;
      const stage = yield* AttachmentStage;
      const runner = yield* durableRunner;
      const opening = yield* Semaphore.make(1);
      const registry = createRegistry();

      registry.install(wakeRidingExtension);

      for (const extension of orderExtensions(extensions)) {
        registry.install(extension);
      }

      const harness = yield* Effect.acquireRelease(
        durable(
          "open",
          async (context) =>
            await Harness.open(
              storage,
              {
                models: () => models.current(),
                registry,
                settings: Option.match(guardLimit, {
                  onNone: () => settings,
                  onSome: () => ({ ...settings, restartLimit: Infinity }),
                }),
                now: () => runner.sync(Clock.currentTimeMillis),
              },
              context
            )
        ),
        (opened) =>
          Effect.ignore(
            durable("close", async (context) => {
              await opened.close(context);
            })
          )
      );

      const guard = yield* Option.match(guardLimit, {
        onNone: () => Effect.succeed(NO_GUARD),
        onSome: (limit) => guardParkedCodemodeWaits(harness, limit),
      });

      harness.resume();

      const idleNotices = yield* FiberSet.make<boolean>();

      const lookup = (threadId: ThreadId) =>
        durable("thread-index", async (context) => {
          const index = await harness.snapshot(ThreadIndexDoc, context);

          return Option.flatMap(
            Option.fromUndefinedOr(index?.items[threadId]),
            piConversationId
          );
        });

      const conversationOf = Effect.fn("PiHarness.conversationOf")(function* (
        threadId: ThreadId
      ) {
        const found = yield* lookup(threadId);

        return yield* Effect.fromOption(found).pipe(
          Effect.mapError(() => unopened(threadId))
        );
      });

      const handleOf = Effect.fn("PiHarness.handleOf")(function* (
        threadId: ThreadId
      ) {
        const id = yield* conversationOf(threadId);
        const handle = yield* durable(
          "conversation",
          async (context) => await harness.conversation(id, context)
        );

        return yield* Effect.fromNullishOr(handle).pipe(
          Effect.mapError(() => unopened(threadId))
        );
      });

      const parentModel = Effect.fn("PiHarness.parentModel")(function* (
        lineage: ModelChoice["lineage"]
      ) {
        if (Option.isNone(lineage)) {
          return Option.none<ChosenModel>();
        }

        const parent = yield* Effect.option(
          handleOf(lineage.value.parentThreadId)
        );

        if (Option.isNone(parent)) {
          return Option.none<ChosenModel>();
        }

        const agent = yield* durable(
          "parent-agent",
          async (context) => await parent.value.agent(context)
        );

        return Option.map(
          Option.fromUndefinedOr(agent.model),
          (model): ChosenModel => ({
            model,
            thinkingLevel: Option.some(agent.thinkingLevel),
          })
        );
      });

      const namedModel = Effect.fnUntraced(function* (spec: ModelSpec) {
        const chosen: ChosenModel = {
          model: yield* models.modelRef(spec),
          thinkingLevel: thinkingLevelOfSpec(spec),
        };

        return chosen;
      });

      const statedModel = (spec: ModelSpec) =>
        namedModel(spec).pipe(
          Effect.catchTag("ModelUnresolved", (refused) =>
            Option.match(modelRefOfSpec(spec), {
              onNone: () => Effect.fail(refused),
              onSome: (model) =>
                Effect.logWarning(
                  "a thread changed to a model that does not resolve; its next run fails on that model"
                ).pipe(
                  Effect.annotateLogs({ spec, reason: refused.reason }),
                  Effect.as<ChosenModel>({
                    model,
                    thinkingLevel: thinkingLevelOfSpec(spec),
                  })
                ),
            })
          )
        );

      const modelOf = Effect.fn("PiHarness.modelOf")(function* (
        choice: Pick<ModelChoice, "lineage" | "model">,
        resolve: (
          spec: ModelSpec
        ) => Effect.Effect<ChosenModel, ModelUnresolved> = namedModel
      ) {
        if (Option.isSome(choice.model)) {
          return Option.some(yield* resolve(choice.model.value));
        }

        return yield* parentModel(choice.lineage);
      });

      const requireModel = Effect.fnUntraced(function* (
        threadId: ThreadId,
        chosen: Option.Option<ChosenModel>
      ) {
        return yield* Effect.fromOption(chosen).pipe(
          Effect.mapError(() => modelless(threadId))
        );
      });

      const setModel = Effect.fn("PiHarness.setModel")(function* (
        choice: ModelChoice
      ) {
        const handle = yield* handleOf(choice.threadId);
        const chosen = yield* requireModel(
          choice.threadId,
          yield* modelOf(choice, statedModel)
        );

        yield* durable("set-model", async (context) => {
          await handle.configure(modelChange(chosen), context);
        });
      });

      const setPermissions = Effect.fn("PiHarness.setPermissions")(function* (
        choice: PermissionsChoice
      ) {
        const conversationId = yield* conversationOf(choice.threadId);

        yield* durable("set-permissions", async (context) => {
          await harness.commit(async (tx) => {
            writePermissions(
              await tx.doc(ThreadDoc, conversationId),
              choice.permissions
            );
          }, context);
        });
      });

      const setToolSwitches = Effect.fn("PiHarness.setToolSwitches")(function* (
        choice: ToolSwitchesChoice
      ) {
        const conversationId = yield* conversationOf(choice.threadId);

        yield* durable("set-tool-switches", async (context) => {
          await harness.commit(async (tx) => {
            const thread = await tx.doc(ThreadDoc, conversationId);

            thread.disabledSkills = [...choice.toolSwitches.disabledSkills];
          }, context);
        });
      });

      const rebind = Effect.fn("PiHarness.rebind")(function* (
        conversationId: ConversationId,
        spec: ConversationSpec
      ) {
        const cwd = yield* cwdOf(spec);

        yield* durable("rebind", async (context) => {
          await harness.commit(async (tx) => {
            const thread = await tx.doc(ThreadDoc, conversationId);
            const agent = await tx.doc(AgentDoc, conversationId);

            writeThreadDoc(thread, spec);
            scopeRoleTools(agent, spec.role);

            if (Option.isSome(cwd)) {
              agent.cwd = cwd.value;
            }
          }, context);
        });
      });

      const rebindRole = Effect.fn("PiHarness.rebindRole")(function* (
        binding: RoleRebind
      ) {
        const conversationId = yield* conversationOf(binding.threadId);

        return yield* durable(
          "rebind-role",
          async (context) =>
            await harness.commit(
              async (tx) => await bindRole(tx, conversationId, binding),
              context
            )
        );
      });

      const createConversation = Effect.fn("PiHarness.createConversation")(
        function* (spec: ConversationSpec) {
          const existing = yield* lookup(spec.threadId);

          if (Option.isSome(existing)) {
            yield* rebind(existing.value, spec);

            return existing.value;
          }

          const model = yield* requireModel(
            spec.threadId,
            yield* modelOf(spec)
          );
          const cwd = yield* cwdOf(spec);
          const created = yield* durable(
            "create-conversation",
            async (context) =>
              await harness.createConversation(
                {
                  ownership: { kind: "ownerless" },
                  agent: {
                    ...modelChange(model),
                    ...Option.match(cwd, {
                      onNone: () => ({}),
                      onSome: (path) => ({ cwd: path }),
                    }),
                  },
                  init: bindThread(spec),
                },
                context
              )
          );

          return created.id;
        },
        (effect) => opening.withPermits(1)(effect)
      );

      const folderOf = Effect.fnUntraced(function* (handle: Conversation) {
        const agent = yield* agentOf(handle);

        return Option.fromNullishOr(agent.cwd);
      });

      const runnableHandleOf = Effect.fnUntraced(function* (
        threadId: ThreadId
      ) {
        const handle = yield* handleOf(threadId);
        const agent = yield* agentOf(handle);

        if (agent.model === undefined) {
          return yield* modelless(threadId);
        }

        return handle;
      });

      const disabledSkillsOf = (handle: Conversation) =>
        durable("thread-binding", async (context) => {
          const binding = await readThreadBinding(harness, handle.id, context);

          return binding.disabledSkills;
        });

      const listCommands = Effect.fn("PiHarness.listCommands")(function* (
        threadId: ThreadId
      ) {
        const handle = yield* handleOf(threadId);
        const disabledSkills = yield* disabledSkillsOf(handle);
        const listed = yield* slash.list(yield* folderOf(handle));

        return withBuiltins(
          listed.filter(
            (command) =>
              command.kind !== "skill" || !disabledSkills.includes(command.name)
          )
        );
      });

      const skillsOf = Effect.fn("PiHarness.skillsOf")(function* (
        threadId: ThreadId
      ) {
        const listed = yield* slash.list(
          yield* folderOf(yield* handleOf(threadId))
        );

        return listed.flatMap((command): ReadonlyArray<ThreadSkill> =>
          command.kind === "skill"
            ? [{ name: command.name, description: command.description }]
            : []
        );
      });

      const expanded = Effect.fnUntraced(function* (
        handle: Conversation,
        text: string
      ) {
        return mayHoldCommand(text)
          ? yield* slash.expand(
              yield* folderOf(handle),
              text,
              yield* disabledSkillsOf(handle)
            )
          : text;
      });

      const userInput = Effect.fnUntraced(function* (
        handle: Conversation,
        text: string,
        attachments: ReadonlyArray<PreparedAttachment>,
        stamp: UserStamp
      ) {
        const content =
          text.length === 0 ? text : yield* expanded(handle, text);
        const data = userDataOf(stamp);

        if (attachments.length === 0) {
          return {
            content,
            data: content === text ? data : { ...data, typed: text },
          };
        }

        const staged = yield* stage.build(attachments);
        const blocks: UserInput = [
          ...(content.length === 0
            ? []
            : [{ type: "text" as const, text: content }]),
          ...staged,
        ];

        return {
          content: blocks,
          data: {
            ...data,
            typed: text,
            attachments: attachments.map((attachment) =>
              encodeAttachmentRef(attachment.ref)
            ),
          },
        };
      });

      const brainInput = Effect.fnUntraced(function* (
        text: string,
        attachments: ReadonlyArray<PreparedAttachment>
      ) {
        if (attachments.length === 0) {
          return text;
        }

        const staged = yield* stage.build(attachments);
        const blocks: UserInput = [
          ...(text.length === 0 ? [] : [{ type: "text" as const, text }]),
          ...staged,
        ];

        return blocks;
      });

      const submitScheduled = Effect.fnUntraced(function* (
        handle: Conversation,
        requestId: RequestId,
        content: UserInput
      ) {
        const admitted = yield* durable(
          "submit-scheduled",
          async (context) =>
            await handle.commit(async (tx) => {
              const known = await tx.submissionByRequest(handle.id, requestId);

              if (known !== undefined) {
                return { id: known.id, held: false };
              }

              if (await holdsQueue(tx, handle.id)) {
                const id = await queueBehindHold(tx, handle.id, {
                  requestId,
                  content,
                  entry: Option.none(),
                });

                return { id, held: true };
              }

              const id = await handle.admit(tx, {
                type: "input",
                requestId,
                content,
                whenBusy: "followUp",
                onAbort: "keep",
              });

              return { id, held: false };
            }, context)
        );

        if (admitted.held) {
          yield* Effect.logInfo(
            "scheduled prompt queued behind a held queue"
          ).pipe(
            Effect.annotateLogs({
              event: "queue.input_held",
              conversationId: handle.id,
              submissionId: admitted.id,
              from: "scheduled",
            })
          );
        }

        return admitted.id;
      });

      const submitTurn = Effect.fn("PiHarness.submitTurn")(function* (
        request: TurnRequest
      ) {
        const handle = yield* runnableHandleOf(request.threadId);
        const hasInput =
          Option.isSome(request.text) || request.attachments.length > 0;

        if (hasInput && request.inputKind === "scheduled") {
          const submissionId = yield* submitScheduled(
            handle,
            request.requestId,
            yield* brainInput(
              Option.getOrElse(request.text, () => ""),
              request.attachments
            )
          );

          return {
            conversationId: handle.id,
            submissionId: Option.some(submissionId),
          };
        }

        if (hasInput && request.inputKind === "brain") {
          const submissionId = yield* submitTo(handle, {
            type: "input",
            requestId: request.requestId,
            content: yield* brainInput(
              Option.getOrElse(request.text, () => ""),
              request.attachments
            ),
            whenBusy: "followUp",
          });

          return {
            conversationId: handle.id,
            submissionId: Option.some(submissionId),
          };
        }

        if (hasInput) {
          const input = yield* userInput(
            handle,
            Option.getOrElse(request.text, () => ""),
            request.attachments,
            { requestId: request.requestId, steered: false }
          );

          const submissionId = yield* submitTo(handle, {
            type: "input",
            requestId: request.requestId,
            content: input.content,
            whenBusy: "followUp",
            onAbort: "keep",
            entry: { kind: USER_ENTRY_KIND, data: input.data },
          });

          return {
            conversationId: handle.id,
            submissionId: Option.some(submissionId),
          };
        }

        const continued = yield* submitTo(handle, {
          type: "continue",
          requestId: request.requestId,
        }).pipe(
          Effect.asSome,
          Effect.catchIf(isBusy, () =>
            Effect.succeed(Option.none<SubmissionId>())
          )
        );

        return { conversationId: handle.id, submissionId: continued };
      });

      const steer = Effect.fn("PiHarness.steer")(function* (
        request: SteerRequest
      ) {
        const handle = yield* runnableHandleOf(request.threadId);
        const input = yield* userInput(
          handle,
          request.text,
          request.attachments,
          { requestId: request.requestId, steered: true }
        );

        return yield* submitTo(handle, {
          type: "input",
          requestId: request.requestId,
          content: input.content,
          whenBusy: "steer",
          onAbort: "keep",
          entry: { kind: USER_ENTRY_KIND, data: input.data },
        });
      });

      const steerAsBrain = Effect.fn("PiHarness.steerAsBrain")(function* (
        request: BrainSteerRequest
      ) {
        const handle = yield* runnableHandleOf(request.threadId);

        return yield* submitTo(handle, {
          type: "input",
          requestId: request.requestId,
          content: request.text,
          whenBusy: "steer",
          whenIdle: "reject",
        }).pipe(
          Effect.asSome,
          Effect.catchIf(isIdle, () => Effect.succeedNone)
        );
      });

      const submitAsBrain = Effect.fn("PiHarness.submitAsBrain")(function* (
        request: BrainMessageRequest
      ) {
        const handle = yield* runnableHandleOf(request.threadId);
        const now = yield* Clock.currentTimeMillis;
        const draft = {
          type: "input",
          requestId: request.requestId,
          content: request.text,
          whenBusy: "followUp",
        } as const;

        return yield* durable("submit-as-brain", async (context) => {
          await handle.commit(async (tx) => {
            await rideBeforeSubmission(tx, handle.id, draft, now);
          }, context);

          return await handle.commit(async (tx) => {
            const known = await tx.submissionByRequest(
              handle.id,
              request.requestId
            );
            const before = await tx.doc(LiveDoc, handle.id);
            const startsRun = before.run === undefined;

            if (
              known === undefined &&
              !startsRun &&
              request.whenBusy === "refuse"
            ) {
              return Option.none<AdmittedMessage>();
            }

            const submissionId = await handle.admit(tx, draft);
            const { run } = await tx.doc(LiveDoc, handle.id);

            if (startsRun && run !== undefined) {
              await askRunForResult(
                tx,
                request.threadId,
                run.taskId,
                request.outputSchema
              );
            }

            return Option.some({ submissionId, startsRun });
          }, context);
        });
      });

      const resetAsBrain = Effect.fn("PiHarness.resetAsBrain")(function* (
        threadId: ThreadId,
        requestId: RequestId
      ) {
        const handle = yield* handleOf(threadId);
        const resetRequestId = `${requestId}:fresh-context`;

        return yield* durable(
          "reset-as-brain",
          async (context) =>
            await handle.commit(async (tx) => {
              const known = await tx.submissionByRequest(
                handle.id,
                resetRequestId
              );

              if (known !== undefined) {
                return true;
              }

              const live = await tx.doc(LiveDoc, handle.id);

              if (live.run !== undefined) {
                return false;
              }

              await handle.admit(tx, {
                type: "write",
                requestId: resetRequestId,
                entry: { kind: ResetEntry.kind, head: "self" },
              });

              return true;
            }, context)
        );
      });

      const askResult = Effect.fn("PiHarness.askResult")(function* (
        threadId: ThreadId,
        schema: Option.Option<Schema.JsonObject>
      ) {
        const handle = yield* handleOf(threadId);

        yield* durable("ask-result", async (context) => {
          await handle.commit(
            async (tx) =>
              await writeResultRequest(tx, threadId, freshRequest(schema)),
            context
          );
        });
      });

      const deliverNote = Effect.fn("PiHarness.deliverNote")(function* (
        delivery: NoteDelivery
      ) {
        const handle = yield* handleOf(delivery.threadId);
        const now = yield* Clock.currentTimeMillis;
        const admitted = yield* durable(
          "deliver-note",
          async (context) =>
            await handle.commit(
              async (tx) =>
                await admitNote(handle, tx, {
                  requestId: delivery.requestId,
                  note: delivery.note,
                  text: noteText(delivery.note),
                  data: encodeNote(delivery.note),
                  wake: delivery.wake,
                  now,
                }),
              context
            )
        );

        if (admitted.placement === "held") {
          yield* Effect.logInfo("note queued behind a held queue").pipe(
            Effect.annotateLogs({
              event: "queue.input_held",
              threadId: delivery.threadId,
              conversationId: handle.id,
              submissionId: admitted.id,
              from: "note",
            })
          );
        }

        if (admitted.placement === "steers" || admitted.placement === "rides") {
          yield* Effect.logInfo("settlement wake joined").pipe(
            Effect.annotateLogs({
              event: "note.wake_joined",
              threadId: delivery.threadId,
              ...(delivery.note._tag === "Settlement"
                ? {
                    childThreadId: delivery.note.childThreadId,
                    runId: delivery.note.runId,
                  }
                : {}),
              conversationId: handle.id,
              submissionId: admitted.id,
              placement: admitted.placement,
            })
          );
        }

        return admitted.id;
      });

      const withdrawSettlementWake = Effect.fn(
        "PiHarness.withdrawSettlementWake"
      )(function* (threadId: ThreadId, childThreadId: ThreadId, runId: RunId) {
        const handle = yield* handleOf(threadId);
        const inbox = yield* durable(
          "inbox",
          async (context) =>
            await harness.snapshot(InboxDoc, handle.id, context)
        );
        const now = yield* Clock.currentTimeMillis;
        const withdrawn = yield* Effect.forEach(
          queuedWakesFor(inbox?.items ?? [], childThreadId, runId),
          (queued) =>
            durable(
              "withdraw-wake",
              async (context) =>
                await handle.commit(
                  async (tx) =>
                    await replaceQueuedWake(tx, handle.id, queued.id, {
                      requestId: `read:${queued.id}`,
                      data: encodeNote(queued.settlement),
                      text: `${noteText(queued.settlement)}\n\n${READ_BEFORE_WAKE_TEXT}`,
                      now,
                    }),
                  context
                )
            )
        );

        if (!withdrawn.includes("replaced")) {
          return false;
        }

        yield* Effect.logInfo("settlement wake withdrawn").pipe(
          Effect.annotateLogs({
            event: "note.wake_withdrawn",
            conversationId: handle.id,
            childThreadId,
            runId,
            reason: "result_read",
          })
        );

        return true;
      });

      const awaitSubmission = (id: SubmissionId) =>
        durable("await-submission", async (context) => {
          const submission = await harness.submission(id, context);

          if (submission === undefined) {
            return Option.none();
          }

          const settled = await submission.wait(context);

          return Option.some(settled);
        });

      const abortTask = (taskId: TaskId) =>
        durable(
          "abort-task",
          async (context) => await harness.abortTask(taskId, context)
        );

      const stopCommand = Effect.fn("PiHarness.stopBackgroundCommand")(
        function* (threadId: ThreadId, commandId: TaskId) {
          const conversationId = yield* conversationOf(threadId);
          const outcome = yield* stopBackgroundCommand(
            harness,
            conversationId,
            commandId
          );

          yield* Effect.logInfo("background command stop asked").pipe(
            Effect.annotateLogs({
              event: "background_command.stop_asked",
              threadId,
              conversationId,
              taskId: commandId,
              outcome,
            })
          );

          return outcome;
        }
      );

      const abortConversation = Effect.fn("PiHarness.abortConversation")(
        function* (threadId: ThreadId, keepQueue: boolean) {
          const handle = yield* handleOf(threadId);

          yield* durable("abort-conversation", async (context) => {
            await handle.abort(context);
          });

          const now = yield* Clock.currentTimeMillis;
          const stopped = yield* durable(
            "settle-stopped-queue",
            async (context) =>
              await handle.commit(async (tx) => {
                await rideQueuedWakes(tx, handle.id, now);

                return await settleStoppedQueue(tx, handle.id, keepQueue, now);
              }, context)
          );

          const commands = yield* endBackgroundCommands(harness, handle.id);

          if (commands.length > 0) {
            yield* Effect.logInfo("background commands stopped").pipe(
              Effect.annotateLogs({
                event: "background_command.stopped",
                threadId,
                conversationId: handle.id,
                commands: commands.length,
              })
            );
          }

          if (stopped.kept + stopped.withdrawn + stopped.notes > 0) {
            yield* Effect.logInfo(
              keepQueue ? "stopped queue held" : "stopped queue dropped"
            ).pipe(
              Effect.annotateLogs({
                event: keepQueue ? "queue.held" : "queue.dropped",
                threadId,
                conversationId: handle.id,
                kept: stopped.kept,
                withdrawn: stopped.withdrawn,
                notes: stopped.notes,
              })
            );
          }
        }
      );

      const queueOf = Effect.fnUntraced(function* (threadId: ThreadId) {
        return yield* observeQueueState(
          harness,
          yield* conversationOf(threadId)
        );
      });

      const admittedContinue = Effect.fn("PiHarness.admittedContinue")(
        function* (threadId: ThreadId, requestId: RequestId) {
          const handle = yield* handleOf(threadId);

          return yield* durable(
            "submission-by-request",
            async (context) =>
              await handle.commit(async (tx) => {
                const submission = await tx.submissionByRequest(
                  handle.id,
                  requestId
                );

                return submission?.type === "continue";
              }, context)
          );
        }
      );

      const admittedRequest = Effect.fn("PiHarness.admittedRequest")(function* (
        threadId: ThreadId,
        requestId: RequestId
      ) {
        const handle = yield* handleOf(threadId);

        return yield* durable(
          "submission-by-request",
          async (context) =>
            await handle.commit(
              async (tx) =>
                (await tx.submissionByRequest(handle.id, requestId)) !==
                undefined,
              context
            )
        );
      });

      const listQueued = Effect.fn("PiHarness.listQueued")(function* (
        threadId: ThreadId
      ) {
        const conversationId = yield* conversationOf(threadId);
        const inbox = yield* durable(
          "inbox",
          async (context) =>
            await harness.snapshot(InboxDoc, conversationId, context)
        );

        return queuedRowsOf(inbox?.items ?? []);
      });

      const withdrawQueued = Effect.fn("PiHarness.withdrawQueued")(function* (
        threadId: ThreadId,
        submissionId: SubmissionId
      ) {
        const handle = yield* handleOf(threadId);
        const now = yield* Clock.currentTimeMillis;
        const outcome = yield* durable(
          "withdraw-queued",
          async (context) =>
            await handle.commit(
              async (tx) =>
                await withdrawQueuedInput(tx, handle.id, submissionId, now),
              context
            )
        );

        yield* queueLine(
          "queued input withdrawn",
          "queue.withdrawn",
          threadId,
          submissionId,
          outcome
        );

        return outcome;
      });

      const promoteQueued = Effect.fn("PiHarness.promoteQueued")(function* (
        threadId: ThreadId,
        submissionId: SubmissionId
      ) {
        const handle = yield* handleOf(threadId);
        const outcome = yield* durable(
          "promote-queued",
          async (context) =>
            await handle.commit(
              async (tx) =>
                await promoteQueuedInput(tx, handle.id, submissionId),
              context
            )
        );

        yield* queueLine(
          "queued input promoted to a steer",
          "queue.promoted",
          threadId,
          submissionId,
          outcome
        );

        return outcome;
      });

      const editQueued = Effect.fn("PiHarness.editQueued")(function* (
        threadId: ThreadId,
        submissionId: SubmissionId,
        text: string
      ) {
        const handle = yield* handleOf(threadId);
        const content =
          text.length === 0 ? text : yield* expanded(handle, text);
        const outcome = yield* durable(
          "edit-queued",
          async (context) =>
            await handle.commit(
              async (tx) =>
                await editQueuedInput(tx, handle.id, submissionId, {
                  content,
                  typed: text,
                }),
              context
            )
        );

        yield* queueLine(
          "queued input edited",
          "queue.edited",
          threadId,
          submissionId,
          outcome
        );

        return outcome;
      });

      const moveQueued = Effect.fn("PiHarness.moveQueued")(function* (
        threadId: ThreadId,
        submissionId: SubmissionId,
        before: Option.Option<SubmissionId>
      ) {
        const handle = yield* handleOf(threadId);
        const outcome = yield* durable(
          "move-queued",
          async (context) =>
            await handle.commit(
              async (tx) =>
                await moveQueuedInput(tx, handle.id, submissionId, before),
              context
            )
        );

        yield* queueLine(
          "queued input moved",
          "queue.moved",
          threadId,
          submissionId,
          outcome
        );

        return outcome;
      });

      const inspect = durable(
        "inspect",
        async (context) => await harness.inspect(context)
      );

      const abortWorkflow = Effect.fn("PiHarness.abortWorkflow")(function* (
        workflowId: WorkflowId
      ) {
        const tasks = tasksOfWorkflow(yield* inspect, workflowId);

        yield* Effect.forEach(tasks, abortTask, { discard: true });

        return tasks;
      });

      const watchCompaction = (
        threadId: ThreadId,
        handle: Conversation,
        taskId: TaskId<CompactionResult>
      ) =>
        recordCompactionFailure(harness, handle, taskId).pipe(
          Effect.tap((failed) =>
            failed
              ? Effect.logInfo("compaction failed").pipe(
                  Effect.annotateLogs({
                    threadId,
                    conversationId: handle.id,
                    taskId,
                    outcome: "failure_written",
                  })
                )
              : Effect.void
          ),
          Effect.catchTag("PiDurableError", (failure) =>
            Effect.logWarning("compaction failure not written", failure).pipe(
              Effect.annotateLogs({ threadId }),
              Effect.as(false)
            )
          )
        );

      const requestCompaction = Effect.fn("PiHarness.requestCompaction")(
        function* (
          threadId: ThreadId,
          instructions: Option.Option<string>,
          requestId: RequestId
        ) {
          const handle = yield* handleOf(threadId);
          const started = yield* compactOncePerRequest(
            harness,
            handle,
            requestId,
            instructions
          );

          if (Option.isSome(started)) {
            yield* FiberSet.run(
              idleNotices,
              watchCompaction(threadId, handle, started.value)
            );
          }

          return Option.isSome(started);
        }
      );

      const compact = Effect.fn("PiHarness.compact")(function* (
        threadId: ThreadId,
        instructions: Option.Option<string>
      ) {
        const taskId = yield* startCompaction(
          yield* handleOf(threadId),
          instructions
        );

        return yield* durable(
          "wait-compaction",
          async (context) => await harness.waitForTask(taskId, context)
        );
      });

      const idleCompactionWindow = Effect.fn("PiHarness.idleCompactionWindow")(
        function* (threadId: ThreadId) {
          return idleCompactionWindowOf(
            yield* readEntries(threadId),
            IDLE_COMPACTION_MIN_TOKENS
          );
        }
      );

      const compactIdle = Effect.fn("PiHarness.compactIdle")(function* (
        threadId: ThreadId,
        minTokens: number
      ) {
        const handle = yield* handleOf(threadId);
        const outcome = yield* compactIdleConversation(
          harness,
          handle,
          yield* activeEntries(handle.id),
          minTokens
        );

        if (outcome._tag === "Started") {
          yield* FiberSet.run(
            idleNotices,
            watchCompaction(threadId, handle, outcome.taskId)
          );
          yield* FiberSet.run(
            idleNotices,
            noteIdleCompaction(harness, handle, outcome.taskId).pipe(
              Effect.catchTag("PiDurableError", (failure) =>
                Effect.logWarning(
                  "idle compaction notice not written",
                  failure
                ).pipe(Effect.annotateLogs({ threadId }), Effect.as(false))
              )
            )
          );
        }

        return outcome;
      });

      const fork = Effect.fn("PiHarness.fork")(
        function* (threadId: ThreadId, at: EntryId, spec: ConversationSpec) {
          const handle = yield* handleOf(threadId);
          const existing = yield* lookup(spec.threadId);

          if (Option.isSome(existing)) {
            yield* rebind(existing.value, spec);

            return existing.value;
          }

          const model = Option.isSome(spec.model)
            ? Option.some(yield* namedModel(spec.model.value))
            : Option.none<ChosenModel>();
          const cwd = yield* cwdOf(spec);
          const forked = yield* durable(
            "fork",
            async (context) =>
              await handle.fork(
                at,
                {
                  ownership: { kind: "ownerless" },
                  agent: {
                    ...Option.match(model, {
                      onNone: () => ({}),
                      onSome: modelChange,
                    }),
                    cwd: Option.getOrNull(cwd),
                  },
                  init: bindThread(spec),
                },
                context
              )
          );

          return forked.id;
        },
        (effect) => opening.withPermits(1)(effect)
      );

      const activeEntries = (conversationId: ConversationId) =>
        durable("active-entries", async (context) => {
          const handle = await harness.conversation(conversationId, context);

          if (handle === undefined) {
            return [];
          }

          const view = await handle.context(context);

          return view.entries;
        });

      const readEntries = Effect.fn("PiHarness.readEntries")(function* (
        threadId: ThreadId
      ) {
        return yield* activeEntries(yield* conversationOf(threadId));
      });

      const readOutcome = Effect.fn("PiHarness.readOutcome")(function* (
        threadId: ThreadId,
        runId: RunId
      ) {
        const conversationId = yield* conversationOf(threadId);
        const taskId = taskIdOfRun(runId);

        if (Option.isNone(taskId)) {
          return NO_RUN_OUTCOME;
        }

        const entries = yield* activeEntries(conversationId);
        const task = yield* durable(
          "get-task",
          async (context) => await harness.getTask(taskId.value, context)
        );
        const failure =
          task?.conversationId === conversationId
            ? failureOfTask(task)
            : Option.none<string>();
        const resultOwed = yield* durable(
          "read-result-request",
          async (context) =>
            await runOwesResult(harness, threadId, taskId.value, context)
        );

        return runOutcomeOf(entries, taskId.value, failure, resultOwed);
      });

      const waitForIdle = Effect.fn("PiHarness.waitForIdle")(function* (
        threadId: ThreadId
      ) {
        const handle = yield* handleOf(threadId);

        yield* durable("wait-for-idle", async (context) => {
          await handle.waitForIdle(context);
        });
      });

      const commits = Effect.gen(function* () {
        const queue = yield* Queue.unbounded<CommitPublication, Cause.Done>();

        yield* Effect.acquireRelease(
          Effect.sync(() =>
            harness.observeCommits({
              advance: (publication) => {
                Queue.offerUnsafe(queue, publication);
              },
              end: () => {
                Queue.endUnsafe(queue);
              },
            })
          ),
          (observation) =>
            Effect.sync(() => {
              observation.detach();
            })
        );

        return Stream.fromQueue(queue);
      });

      const liveTokens = Effect.fnUntraced(function* (
        conversationId: ConversationId
      ) {
        const queue = yield* Queue.unbounded<LiveDelta, Cause.Done>();
        const cursor = freshLiveCursor();
        const maxAttempts = maxAttemptsOf(settings);
        const join: {
          joined: boolean;
          latest: Option.Option<Readonly<LiveState>>;
        } = { joined: false, latest: Option.none() };
        const deltasOf = (state: Readonly<LiveState>) =>
          liveDeltasOf(cursor, state, {
            maxAttempts,
            nowMs: runner.sync(Clock.currentTimeMillis),
          });

        const observation = yield* Effect.acquireRelease(
          durable(
            "observe-live",
            async (context: ChordContext) =>
              await harness.observeDoc(
                LiveDoc,
                conversationId,
                {
                  advance: (call) => {
                    if (call.kind !== "value") {
                      return;
                    }

                    if (join.joined) {
                      for (const delta of deltasOf(call.value)) {
                        Queue.offerUnsafe(queue, delta);
                      }
                    } else {
                      join.latest = Option.some(call.value);
                    }
                  },
                  end: () => {
                    Queue.endUnsafe(queue);
                  },
                },
                context
              )
          ),
          (found) =>
            Effect.sync(() => {
              found?.detach();
            })
        );

        yield* observeBackground(harness, conversationId, (delta) => {
          Queue.offerUnsafe(queue, delta);
        });

        if (observation === undefined) {
          return {
            caughtUp: [],
            deltas: Stream.fromQueue(queue),
          } satisfies LiveJoin;
        }

        yield* observeContext(
          {
            harness,
            models: () => models.current(),
            settings,
            activeEntries: activeEntries(conversationId),
          },
          conversationId,
          (delta) => {
            Queue.offerUnsafe(queue, delta);
          }
        );
        join.joined = true;

        return {
          caughtUp: deltasOf(
            Option.getOrElse(join.latest, () => observation.value)
          ),
          deltas: Stream.fromQueue(queue),
        } satisfies LiveJoin;
      });

      return PiHarness.of({
        harness,
        guard,
        primeModels: models.prime,
        createConversation,
        setModel,
        setPermissions,
        setToolSwitches,
        skillsOf,
        conversationOf,
        rebindRole,
        readOutcome,
        submitTurn,
        listCommands,
        steer,
        steerAsBrain,
        submitAsBrain,
        resetAsBrain,
        askResult,
        deliverNote,
        withdrawSettlementWake,
        awaitSubmission,
        signalApproval: (request) => deliverApprovalSignal(harness, request),
        abortTask,
        abortConversation,
        stopBackgroundCommand: stopCommand,
        admittedContinue,
        admittedRequest,
        listQueued,
        queueOf,
        withdrawQueued,
        promoteQueued,
        editQueued,
        moveQueued,
        abortWorkflow,
        compact,
        requestCompaction,
        idleCompactionWindow,
        compactIdle,
        fork,
        inspect,
        readEntries,
        activeEntries,
        waitForIdle,
        commits,
        liveTokens,
      });
    })
  );

  static readonly transcriptSource = Layer.effect(
    TranscriptSource,
    PiHarness.useSync((pi) =>
      TranscriptSource.of({
        activeEntries: (conversationId) => pi.activeEntries(conversationId),
        appended: Effect.fnUntraced(function* (conversationId) {
          const commits = yield* pi.commits;

          return Stream.flatMap(commits, (publication) =>
            Stream.fromIterable(
              publication.changes.flatMap((change) =>
                change.type === "entry" &&
                change.value.conversationId === conversationId
                  ? [change.value]
                  : []
              )
            )
          );
        }),
        liveTokens: (conversationId) => pi.liveTokens(conversationId),
        queue: (conversationId) =>
          observeQueueState(pi.harness, conversationId),
      })
    )
  );

  static readonly piHarnessPort = Layer.effect(
    PiHarnessPort,
    PiHarness.useSync((pi) => {
      const abortScope = (threadId: ThreadId, scope: AbortScope) =>
        scope._tag === "Conversation"
          ? pi.abortConversation(threadId, scope.keepQueue)
          : Effect.asVoid(pi.abortWorkflow(scope.workflowId));

      return PiHarnessPort.of({
        open: (spec) =>
          pi
            .createConversation(spec)
            .pipe(
              Effect.asVoid,
              Effect.mapError(failedWith(spec.threadId, "open"))
            ),
        fork: (from, spec) =>
          Effect.fromOption(piEntryId(from.entryId)).pipe(
            Effect.mapError(() => unopened(from.threadId)),
            Effect.flatMap((at) => pi.fork(from.threadId, at, spec)),
            Effect.asVoid,
            Effect.mapError(failedWith(spec.threadId, "fork"))
          ),
        setModel: (choice) =>
          pi
            .setModel(choice)
            .pipe(Effect.mapError(failedWith(choice.threadId, "model"))),
        setPermissions: (choice) =>
          pi
            .setPermissions(choice)
            .pipe(Effect.mapError(failedWith(choice.threadId, "permissions"))),
        setToolSwitches: (choice) =>
          pi
            .setToolSwitches(choice)
            .pipe(Effect.mapError(failedWith(choice.threadId, "toolSwitches"))),
        rebindRole: (rebind) =>
          pi
            .rebindRole(rebind)
            .pipe(
              Effect.asVoid,
              Effect.mapError(failedWith(rebind.threadId, "role"))
            ),
        submitTurn: (request) =>
          pi
            .submitTurn(request)
            .pipe(
              Effect.asVoid,
              Effect.mapError(failedWith(request.threadId, "submit"))
            ),
        signalApproval: (request) =>
          pi
            .signalApproval(request)
            .pipe(Effect.mapError(failedWith(request.threadId, "signal"))),
        abort: (threadId, scope) =>
          abortScope(threadId, scope).pipe(
            Effect.mapError(failedWith(threadId, "abort"))
          ),
        deliverNote: (delivery) =>
          pi
            .deliverNote(delivery)
            .pipe(
              Effect.asVoid,
              Effect.mapError(failedWith(delivery.threadId, "note"))
            ),
        readOutcome: (threadId, runId) =>
          pi
            .readOutcome(threadId, runId)
            .pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning("could not read a run's outcome", cause).pipe(
                  Effect.annotateLogs({ threadId, runId }),
                  Effect.as(NO_RUN_OUTCOME)
                )
              )
            ),
        idleCompactionAt: (threadId) =>
          pi.idleCompactionWindow(threadId).pipe(
            Effect.map(Option.map((window) => window.startsAt)),
            Effect.catchCause((cause) =>
              Effect.logWarning(
                "could not read an idle thread's prompt cache",
                cause
              ).pipe(
                Effect.annotateLogs({ threadId }),
                Effect.as(Option.none())
              )
            )
          ),
        compactIdle: (threadId) =>
          pi.compactIdle(threadId, IDLE_COMPACTION_MIN_TOKENS).pipe(
            Effect.tap((outcome) =>
              Effect.logInfo("idle compaction").pipe(
                Effect.annotateLogs({
                  threadId,
                  outcome:
                    outcome._tag === "Started" ? "started" : outcome.reason,
                })
              )
            ),
            Effect.asVoid,
            Effect.mapError(failedWith(threadId, "compact"))
          ),
      });
    })
  );
}
