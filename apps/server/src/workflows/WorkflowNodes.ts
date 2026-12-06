import { EntryId as ProtocolEntryId } from "@cairn/protocol/Ids";
import type { Context as ChordContext } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import { copyJson } from "@earendil-works/chord/json";
import type { Message, Models } from "@earendil-works/pi-ai";
import type {
  ConversationId,
  EntryId,
  SubmissionId,
  TaskId,
  TaskOutcome,
  TaskRuntime,
  ToolExecutionApi,
  ToolExecutionResult,
  Tx,
} from "@earendil-works/pi-durable";
import { ToolResultEntry, UsageDoc } from "@earendil-works/pi-durable";
import { Option, Predicate, Result, Schema } from "effect";

import { Approvals } from "../brain/CairnDocs.ts";
import type { ApprovalRecord, JsonRecord } from "../brain/CairnDocs.ts";
import { messageText } from "../brain/CommitFeed.ts";
import { emit } from "../brain/Events.ts";
import { piEntryId } from "../brain/PiIds.ts";
import { jsonRecordOf } from "../brain/SubagentDocs.ts";
import type { WorkflowItemState } from "../brain/WorkflowsDoc.ts";
import { WorkflowsDoc } from "../brain/WorkflowsDoc.ts";
import {
  NUDGE_TEXT,
  nudgeDue,
  readAttemptState,
  readResult,
} from "../models/ResultTool.ts";
import { conversationOf } from "../subagents/Delivery.ts";
import { isObjectRootSchema } from "./Prelude.ts";
import type { NodeOutcome } from "./Prelude.ts";
import {
  applyMeter,
  budgetStopped,
  cancelPendingRaises,
  NO_SPEND,
  readSpends,
} from "./WorkflowBudget.ts";
import type { NodeSpend, SpendCache } from "./WorkflowBudget.ts";
import {
  isNodeEnded,
  isWorkflowEnded,
  nudgeRequestIdOf,
  resultRefOf,
  settledTokens,
  usageTotals,
} from "./WorkflowDocs.ts";
import type {
  NodeItemState,
  NodeReceiptState,
  UsageTotals,
} from "./WorkflowDocs.ts";
import { GATE_MEMO } from "./WorkflowGate.ts";

export const ROW_RESULT_LIMIT_BYTES = 16_384;

const SUMMARY_LIMIT = 200;

export const DISPLAY_TEXT_LIMIT = 4096;

export const BUDGET_STOP_TEXT =
  "stopped at the workflow's budget before it answered";

export const CHILD_STOPPED_TEXT =
  "its child's run was stopped before it answered";

export const stoppedText = (
  ending: Result.Result<unknown, string>,
  atLineNow: boolean,
  reachedLine: boolean
): Option.Option<string> => {
  if (Result.isSuccess(ending)) {
    return Option.none();
  }

  if (atLineNow || ending.failure === BUDGET_STOP_TEXT) {
    return Option.some(BUDGET_STOP_TEXT);
  }

  if (ending.failure === CHILD_STOPPED_TEXT) {
    return Option.some(reachedLine ? BUDGET_STOP_TEXT : CHILD_STOPPED_TEXT);
  }

  return Option.none();
};

const TOOL_SCAN_LIMIT = 1000;

const decodeMark = Schema.decodeUnknownOption(
  Schema.Struct({ workflowId: Schema.String, scriptHash: Schema.String })
);

const decodeToolTaskResult = Schema.decodeUnknownOption(
  Schema.Struct({ kind: Schema.String, entryId: Schema.Int })
);

export const entryOf = (id: number) => piEntryId(ProtocolEntryId.make(id));

export const refused = (text: string): ToolExecutionResult => ({
  output: [{ type: "text", text }],
  isError: true,
});

const outcomeText = (outcome: NodeOutcome): string => {
  const node = outcome.nodeId ?? "";

  return outcome.status === "ok"
    ? `Node ${node} answered.`
    : `Node ${node} ${outcome.status}: ${outcome.reason ?? ""}`;
};

export const outcomeResult = (outcome: NodeOutcome): ToolExecutionResult => ({
  output: [{ type: "text", text: outcomeText(outcome) }],
  structuredOutput: {
    status: outcome.status,
    value: copyJson(outcome.value),
    reason: outcome.reason,
    nodeId: outcome.nodeId,
  },
});

export const summaryOf = (text: string): string => {
  const [line = ""] = text.trim().split("\n");

  return line.length > SUMMARY_LIMIT
    ? `${line.slice(0, SUMMARY_LIMIT - 1)}…`
    : line;
};

export const cutText = (text: string, limit = DISPLAY_TEXT_LIMIT): string =>
  text.length > limit ? `${text.slice(0, limit - 1)}…` : text;

const rowResultOf = (value: JsonValue, conversationId: number): JsonValue => {
  const written = JSON.stringify(value);

  return Buffer.byteLength(written, "utf-8") <= ROW_RESULT_LIMIT_BYTES
    ? copyJson(value)
    : {
        ref: `conversation-${String(conversationId)}`,
        bytes: Buffer.byteLength(written, "utf-8"),
      };
};

export const nodeSchemaOf = (
  schema: Option.Option<Schema.Json>
): Result.Result<Option.Option<JsonRecord>, string> => {
  if (Option.isNone(schema)) {
    return Result.succeed(Option.none());
  }

  const record = jsonRecordOf(schema.value);

  return record !== null && isObjectRootSchema(schema.value)
    ? Result.succeed(Option.some(record))
    : Result.fail(
        "agent(): `schema` must be a JSON Schema whose root is an object"
      );
};

export interface Caller {
  readonly workflowId: string;
  readonly scriptHash: string;
  readonly codemodeTaskId: TaskId;
}

export const callerOf = async (
  api: Pick<ToolExecutionApi, "getTask" | "taskId">,
  context: ChordContext
): Promise<Result.Result<Caller, string>> => {
  const self = await api.getTask(api.taskId, context);
  const owner = self?.owner;

  if (owner === undefined) {
    return Result.fail(
      "Workflow node tools run only inside an approved workflow script."
    );
  }

  const script = await api.getTask(owner, context);

  const mark =
    script === undefined || script.memos === undefined
      ? Option.none()
      : decodeMark(script.memos[GATE_MEMO]);

  return Option.match(mark, {
    onNone: () =>
      Result.fail(
        "This script was not launched as a workflow: node tools run only inside a workflow script whose launch was approved, rewritten by the workflow gate."
      ),
    onSome: (found) =>
      Result.succeed({
        workflowId: found.workflowId,
        scriptHash: found.scriptHash,
        codemodeTaskId: owner,
      }),
  });
};

export const runningProblem = (
  row: Readonly<WorkflowItemState> | undefined,
  caller: Caller
): Option.Option<string> => {
  if (row === undefined) {
    return Option.some(
      `Workflow ${caller.workflowId} is not in this thread's ledger.`
    );
  }

  if (row.state !== "running" || row.codemodeTaskId !== caller.codemodeTaskId) {
    return Option.some(
      `Workflow ${caller.workflowId} is ${row.state}, not running from this script call.`
    );
  }

  return Option.none();
};

export const runningCaller = async (
  api: ToolExecutionApi,
  workflowId: string,
  tool: string,
  context: ChordContext
): Promise<Result.Result<Caller, string>> => {
  const caller = await callerOf(api, context);

  if (Result.isFailure(caller)) {
    return Result.fail(`${tool} refused: ${caller.failure}`);
  }

  if (caller.success.workflowId !== workflowId) {
    return Result.fail(
      `${tool} refused: this script runs workflow ${caller.success.workflowId}, not ${workflowId}.`
    );
  }

  const ledger = await api.snapshot(WorkflowsDoc, api.conversationId, context);
  const problem = runningProblem(ledger?.items[workflowId], caller.success);

  return Option.match(problem, {
    onSome: (text) => Result.fail(`${tool} refused: ${text}`),
    onNone: () => Result.succeed(caller.success),
  });
};

const answerTextOf = (model: ReadonlyArray<Message> | undefined): string => {
  const [message] = model ?? [];

  return message === undefined ? "" : messageText(message);
};

export interface Answered {
  readonly answer: EntryId;
  readonly submission: SubmissionId;
}

export interface Unanswered {
  readonly text: string;
  readonly detail: string;
}

export const askChildFully = async (
  api: ToolExecutionApi,
  child: ConversationId,
  content: string,
  requestId: string,
  context: ChordContext,
  submitted: (submission: SubmissionId) => Promise<void> = async () => {
    await Promise.resolve();
  }
): Promise<Result.Result<Answered, Unanswered>> => {
  const handle = await api.conversation(child, context);

  if (handle === undefined) {
    return Result.fail({
      text: `its child conversation ${String(child)} is gone`,
      detail: "",
    });
  }

  const submission = await handle.submit(
    { type: "input", content, requestId },
    context
  );

  await submitted(submission.id);

  const settled = await submission.wait(context);

  if (settled.status === "done" && settled.answer !== undefined) {
    return Result.succeed({
      answer: settled.answer,
      submission: submission.id,
    });
  }

  return Result.fail({
    text:
      settled.reason === "aborted"
        ? CHILD_STOPPED_TEXT
        : `its child's run ended unanswered (${settled.reason ?? settled.status})`,
    detail: Predicate.isString(settled.detail)
      ? settled.detail
      : (settled.reason ?? ""),
  });
};

export const askChild = async (
  api: ToolExecutionApi,
  child: ConversationId,
  content: string,
  requestId: string,
  context: ChordContext,
  submitted?: (submission: SubmissionId) => Promise<void>
): Promise<Result.Result<Answered, string>> =>
  Result.mapError(
    await askChildFully(api, child, content, requestId, context, submitted),
    (unanswered) => unanswered.text
  );

export const answerText = async (
  api: Pick<ToolExecutionApi, "commit">,
  answer: EntryId,
  context: ChordContext
): Promise<string> => {
  const entry = await api.commit(async (tx) => await tx.entry(answer), context);

  return answerTextOf(entry?.model);
};

export interface TypedValue {
  readonly value: JsonValue;
  readonly attempts: number;
}

export const typedResult = async (
  api: ToolExecutionApi,
  requestId: string,
  child: ConversationId,
  context: ChordContext,
  nudgeSubmitted?: (submission: SubmissionId) => Promise<void>,
  mayContinue: () => Promise<boolean> = async () => await Promise.resolve(true)
): Promise<Result.Result<TypedValue, string>> => {
  const first = await readResult(api, child, context);

  if (Option.isSome(first)) {
    return Result.succeed({
      value: first.value.result,
      attempts: first.value.attempts,
    });
  }

  const attempts = await api.commit(
    async (tx) => await readAttemptState(tx, child),
    context
  );

  const asking = nudgeDue(attempts) || (attempts.nudged && !attempts.accepted);

  if (!asking) {
    return Result.fail(
      "invalid_result: its child ended without a valid submit_result"
    );
  }

  if (!attempts.nudged && !(await mayContinue())) {
    return Result.fail(BUDGET_STOP_TEXT);
  }

  const nudged = await askChild(
    api,
    child,
    NUDGE_TEXT,
    nudgeRequestIdOf(requestId),
    context,
    nudgeSubmitted
  );

  if (Result.isFailure(nudged)) {
    return Result.fail(nudged.failure);
  }

  const second = await readResult(api, child, context);

  return Option.match(second, {
    onNone: () =>
      Result.fail(
        "invalid_result: its child ended without a valid submit_result after the nudge"
      ),
    onSome: (found) =>
      Result.succeed({ value: found.result, attempts: found.attempts }),
  });
};

export const endedOutcome = async (
  api: ToolExecutionApi,
  row: NodeItemState,
  context: ChordContext
): Promise<NodeOutcome> => {
  if (row.state === "refused") {
    return {
      status: "refused",
      value: null,
      reason: row.error ?? row.refusal,
      nodeId: row.id,
    };
  }

  if (row.state !== "settled" || row.conversationId === null) {
    return {
      status: row.state === "stopped" ? "stopped" : "failed",
      value: null,
      reason: row.error,
      nodeId: row.id,
    };
  }

  const typed = await readResult(
    api,
    conversationOf(row.conversationId),
    context
  );

  if (Option.isSome(typed)) {
    return {
      status: "ok",
      value: copyJson(typed.value.result),
      reason: null,
      nodeId: row.id,
    };
  }

  const answer = row.receipt?.answerEntry ?? null;

  const value =
    answer === null ? "" : await answerText(api, entryOf(answer), context);

  return { status: "ok", value, reason: null, nodeId: row.id };
};

export type NodeEnding = Result.Result<
  {
    readonly value: JsonValue;
    readonly answer: EntryId;
    readonly schemaAttempts: number;
    readonly submission: SubmissionId;
  },
  string
>;

const stageOf = (
  value: JsonValue,
  schemaAttempts: number,
  verify: boolean
): NodeItemState["stage"] => {
  if (!verify) {
    return schemaAttempts > 0 ? "validated" : "answered";
  }

  const verdict =
    Predicate.isObject(value) && !Array.isArray(value)
      ? value.verdict
      : undefined;

  return verdict === "verified" ? "verified" : "answered";
};

const applyEnding = (
  node: NodeItemState,
  ending: NodeEnding,
  child: ConversationId,
  verify: boolean
) => {
  if (Result.isFailure(ending)) {
    node.state = "failed";
    node.error = cutText(ending.failure);

    return;
  }

  const ended = ending.success;

  node.state = "settled";
  node.result = rowResultOf(ended.value, child);
  node.resultSummary = summaryOf(
    Predicate.isString(ended.value) ? ended.value : JSON.stringify(ended.value)
  );
  node.schemaAttempts = ended.schemaAttempts;
  node.submissionId = ended.submission;
  node.stage = stageOf(ended.value, ended.schemaAttempts, verify);
};

export interface Settling {
  readonly caller: Caller;
  readonly nodeId: string;
  readonly child: ConversationId;
  readonly ending: NodeEnding;
  readonly verify: boolean;
}

export interface Pricing {
  readonly models: Pick<Models, "getModel">;
  readonly cache: SpendCache;
}

const receiptOf = (
  totals: UsageTotals,
  spend: NodeSpend,
  counted: Pick<NodeReceiptState, "answerEntry" | "toolCalls" | "durationMs">
): NodeReceiptState => ({
  answerEntry: counted.answerEntry,
  input: totals.input,
  output: totals.output,
  cacheRead: totals.cacheRead,
  cacheWrite: totals.cacheWrite,
  totalTokens: spend.tokens,
  listMicros: spend.pricedResponses > 0 ? spend.listMicros : null,
  toolCalls: counted.toolCalls,
  durationMs: counted.durationMs,
});

const toolCallsOf = async (tx: Tx, child: ConversationId): Promise<number> => {
  const entries = await tx.scanEntries(
    { conversationId: child, order: "descending" },
    TOOL_SCAN_LIMIT
  );

  return entries.items.filter(
    (entry) => entry.conversationId === child && ToolResultEntry.is(entry)
  ).length;
};

export const settleNode = async (
  api: ToolExecutionApi,
  settling: Settling,
  pricing: Pricing,
  context: ChordContext
): Promise<Option.Option<Pick<NodeItemState, "state" | "error">>> => {
  const { caller, nodeId, child, ending, verify } = settling;

  return await api.commit(async (tx) => {
    const toolCalls = await toolCallsOf(tx, child);

    const ledger = await tx.doc(WorkflowsDoc, api.conversationId);
    const approvals = await tx.doc(Approvals, api.conversationId);
    const workflow = ledger.items[caller.workflowId];
    const node = workflow?.nodes[nodeId];

    if (
      workflow === undefined ||
      node === undefined ||
      node.nestedTaskId !== api.taskId ||
      isNodeEnded(node.state)
    ) {
      return Option.none();
    }

    const spends = await readSpends(
      tx,
      workflow,
      pricing.models,
      pricing.cache
    );

    const totals = usageTotals(await tx.doc(UsageDoc, child));
    const spend = spends.get(nodeId) ?? NO_SPEND;
    const at = api.now();

    const receipt = receiptOf(totals, spend, {
      answerEntry: Result.isSuccess(ending) ? ending.success.answer : null,
      toolCalls,
      durationMs: Math.max(0, at - (node.startedAt ?? at)),
    });

    const stoppedWith = stoppedText(
      ending,
      budgetStopped(workflow, approvals.items),
      workflow.spentAt !== null
    );

    const atLine = Option.isSome(stoppedWith);

    node.receipt = receipt;
    node.endedAt = at;
    node.held = null;

    if (Option.isSome(stoppedWith)) {
      node.state = "stopped";
      node.error = stoppedWith.value;
    } else {
      applyEnding(node, ending, child, verify);
    }

    await emit(tx, {
      name: atLine ? "workflow.node.stopped" : "workflow.node.settled",
      data: {
        workflowId: workflow.id,
        nodeId: node.id,
        state: node.state,
        totalTokens: receipt.totalTokens,
      },
      at,
      context: Option.none(),
    });

    await applyMeter(tx, {
      conversationId: api.conversationId,
      row: workflow,
      approvals: approvals.items,
      spends,
      at,
    });

    return Option.some({ state: node.state, error: node.error });
  }, context);
};

export const endNode = async (
  tx: Tx,
  row: WorkflowItemState,
  nodeId: string,
  outcome: TaskOutcome<unknown>,
  at: number,
  spends: ReadonlyMap<string, NodeSpend>
): Promise<void> => {
  const node = row.nodes[nodeId];

  if (node === undefined || isNodeEnded(node.state)) {
    return;
  }

  const stopped = outcome.status === "aborted";

  if (node.conversationId !== null && node.receipt === null) {
    const child = conversationOf(node.conversationId);
    const toolCalls = await toolCallsOf(tx, child);

    const totals = usageTotals(await tx.doc(UsageDoc, child));

    node.receipt = receiptOf(totals, spends.get(nodeId) ?? NO_SPEND, {
      answerEntry: null,
      toolCalls,
      durationMs: Math.max(0, at - (node.startedAt ?? at)),
    });
  }

  node.state = stopped ? "stopped" : "failed";
  node.endedAt = at;
  node.held = null;

  node.error = stopped
    ? "stopped before it answered"
    : cutText(
        outcome.error?.message ??
          `its task ended ${outcome.status} without settling`
      );

  await emit(tx, {
    name: stopped ? "workflow.node.stopped" : "workflow.node.settled",
    data: { workflowId: row.id, nodeId, state: node.state },
    at,
    context: Option.none(),
  });
};

export interface ScriptEnding {
  readonly status: TaskOutcome<unknown>["status"];
  readonly isError: boolean;
  readonly text: string;
}

export const scriptEnding = async (
  runtime: Pick<TaskRuntime<never, never, never, object>, "entry">,
  outcome: TaskOutcome<unknown>,
  context: ChordContext
): Promise<ScriptEnding> => {
  if (outcome.status !== "completed") {
    return { status: outcome.status, isError: true, text: "" };
  }

  const reference = decodeToolTaskResult(outcome.result);

  if (Option.isNone(reference)) {
    return { status: outcome.status, isError: false, text: "" };
  }

  const entry = await runtime.entry(entryOf(reference.value.entryId), context);

  const [message] = entry?.model ?? [];

  if (message?.role !== "toolResult") {
    return { status: outcome.status, isError: false, text: "" };
  }

  return {
    status: outcome.status,
    isError: message.isError,
    text: message.content
      .map((part) => (part.type === "text" ? part.text : ""))
      .join(""),
  };
};

const REPLAY_ENDINGS = [
  "The script cannot resume:",
  "The script took a different path when resumed after a restart",
] as const;

export const isReplayEnding = (text: string): boolean =>
  REPLAY_ENDINGS.some((prefix) => text.includes(prefix));

const endingState = (
  ending: ScriptEnding,
  atLine: boolean
): Pick<WorkflowItemState, "state" | "outcome"> => {
  if (ending.status === "aborted") {
    return {
      state: "stopped",
      outcome: { kind: "partial", reason: "stopped" },
    };
  }

  if (ending.isError && isReplayEnding(ending.text)) {
    return {
      state: "failed",
      outcome: { kind: "partial", reason: "replay_diverged" },
    };
  }

  if (atLine) {
    return {
      state: ending.isError ? "failed" : "finished",
      outcome: { kind: "partial", reason: "budget_spent" },
    };
  }

  return ending.isError
    ? {
        state: "failed",
        outcome: { kind: "partial", reason: "script_error" },
      }
    : { state: "finished", outcome: { kind: "complete" } };
};

export const endWorkflow = async (
  tx: Tx,
  row: WorkflowItemState,
  ending: ScriptEnding,
  at: number,
  approvals: Record<string, ApprovalRecord>
): Promise<void> => {
  if (isWorkflowEnded(row.state)) {
    return;
  }

  const ended = endingState(ending, row.spentAt !== null);

  row.state = ended.state;
  row.outcome = ended.outcome;
  row.endedAt = at;
  cancelPendingRaises(approvals, row.id, at);

  row.result =
    row.codemodeTaskId === null ? null : resultRefOf(row.codemodeTaskId);

  await emit(tx, {
    name: "workflow.finished",
    data: {
      workflowId: row.id,
      state: row.state,
      outcome: ended.outcome === null ? null : { ...ended.outcome },
    },
    at,
    context: Option.none(),
  });
};

export const spentTokens = async (
  api: Pick<ToolExecutionApi, "snapshot">,
  row: Readonly<WorkflowItemState>,
  context: ChordContext
): Promise<number> => {
  const running = Object.values(row.nodes).flatMap((node) =>
    (node.state === "running" || node.state === "held") &&
    node.conversationId !== null
      ? [node.conversationId]
      : []
  );

  const live = await Promise.all(
    running.map(async (child) => {
      const usage = await api.snapshot(
        UsageDoc,
        conversationOf(child),
        context
      );

      return usageTotals(usage).totalTokens;
    })
  );

  return live.reduce((sum, tokens) => sum + tokens, settledTokens(row));
};
