import { setTimeout as sleep } from "node:timers/promises";

import { ThinkingLevel } from "@cairn/protocol/Models";
import type { ModelRef } from "@cairn/protocol/Models";
import { ModelSpec } from "@cairn/protocol/ModelSpecs";
import type {
  ApprovalDecision,
  Envelope,
  RuntimeMode,
} from "@cairn/protocol/Policy";
import { Budget, DEFAULT_BUDGET } from "@cairn/protocol/Spend";
import { MAX_SUBAGENT_DEPTH } from "@cairn/protocol/Subagents";
import { MAX_WORKFLOW_NODES } from "@cairn/protocol/Workflows";
import type { NodeRefusal } from "@cairn/protocol/Workflows";
import type { Context as ChordContext } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import type {
  AgentChange,
  ConversationId,
  EntryId,
  NextTaskState,
  SubmissionId,
  ToolExecutionApi,
  ToolExecutionResult,
  Tx,
} from "@earendil-works/pi-durable";
import {
  configure,
  defineExtension,
  defineTask,
  defineTool,
  UsageDoc,
} from "@earendil-works/pi-durable";
import { DateTime, Effect, Option, Predicate, Result, Schema } from "effect";
import { Type } from "typebox";

import type { ApprovalRequest } from "../approvals/ApprovalLedger.ts";
import {
  approvalIdOf,
  approvalLedger,
  emitBriefApproved,
} from "../approvals/ApprovalLedger.ts";
import {
  Approvals,
  ThreadMeta,
  ThreadReceipt,
  writeMode,
} from "../brain/CairnDocs.ts";
import type { ApprovalRecord, JsonRecord } from "../brain/CairnDocs.ts";
import { ScriptSlots } from "../brain/CodeMode.ts";
import type { DurableRunner } from "../brain/Durable.ts";
import { emit } from "../brain/Events.ts";
import { ExtensionOrder } from "../brain/Extensions.ts";
import type { CairnExtension } from "../brain/Extensions.ts";
import {
  cutSummary,
  GATED_APPROVAL_TTL_MILLIS,
  readPermissions,
} from "../brain/Permissions.ts";
import { usageLimitOf } from "../brain/RunFailure.ts";
import { ChildDoc, isLinked } from "../brain/SubagentDocs.ts";
import type { WorkflowItemState } from "../brain/WorkflowsDoc.ts";
import { WorkflowsDoc } from "../brain/WorkflowsDoc.ts";
import { parseModelSpec, specOf } from "../models/ModelSpecs.ts";
import {
  childThreadIdOf,
  conversationOf,
  taskOf,
} from "../subagents/Delivery.ts";
import { nodeChildTools } from "../subagents/Subagents.ts";
import { failsVisibly } from "../subagents/TaskFailures.ts";
import type { FailedPhase } from "../subagents/TaskFailures.ts";
import {
  AgentCall,
  ApproveCall,
  BeginCall,
  BudgetCall,
  LogCall,
  PhaseCall,
  PRELUDE_VERSION,
  RUNNABLE_PRELUDE_VERSIONS,
  VerifyCall,
} from "./Prelude.ts";
import type { NodeOutcome } from "./Prelude.ts";
import {
  applyMeter,
  budgetPushTask,
  BudgetStopper,
  budgetStopped,
  effectiveBudget,
  MAX_HOLDS,
  METER_INTERVAL_MILLIS,
  meterCommit,
  minutesLineOf,
  NO_BUDGET_PUSH,
  readSpends,
  SpendCache,
} from "./WorkflowBudget.ts";
import type { BudgetPushSink } from "./WorkflowBudget.ts";
import {
  dispatchedCount,
  envelopeOf,
  isNodeEnded,
  nextIndex,
  nodeIdOf,
  nodeRequestIdOf,
} from "./WorkflowDocs.ts";
import type { NodeItemState } from "./WorkflowDocs.ts";
import { workflowGate } from "./WorkflowGate.ts";
import {
  briefWithin,
  closeWaiting,
  isWaitingNode,
  LaunchWatch,
  nodeBriefPayload,
  nodeBriefRecord,
} from "./WorkflowLaunch.ts";
import type { Outside } from "./WorkflowLaunch.ts";
import {
  answerText,
  askChildFully,
  BUDGET_STOP_TEXT,
  callerOf,
  cutText,
  endedOutcome,
  endNode,
  endWorkflow,
  nodeSchemaOf,
  outcomeResult,
  refused,
  runningCaller,
  runningProblem,
  scriptEnding,
  settleNode,
  spentTokens,
  summaryOf,
  typedResult,
} from "./WorkflowNodes.ts";
import type { Caller, NodeEnding } from "./WorkflowNodes.ts";
import { planTool } from "./WorkflowPlanTool.ts";
import type { PlanAccess } from "./WorkflowPlanTool.ts";
import { throwIfStopped, untilStopped } from "./WorkflowStop.ts";

export const WORKFLOWS_EXTENSION = "cairn.workflows";

export const WATCH_TASK = "cairn.workflow-watch";

const WATCH_RETRY_MILLIS = 30_000;

interface WatchInput {
  workflowId: string;
  nodeId: string | null;
  target: number;
}

export const AGENT_TOOL = "agent";

export const VERIFY_TOOL = "verify";

export const LOG_LINE_LIMIT = 2000;

const PHASE_TITLE_LIMIT = 120;

const KEY_LIMIT = 200;

const MAX_APPROVE_OPTIONS = 9;

const decodeModelSpec = Schema.decodeOption(ModelSpec);

const isThinkingLevel = Schema.is(ThinkingLevel);

const optionalText = (
  text: Option.Option<string>,
  limit: number
): Option.Option<string> =>
  Option.filter(
    Option.map(text, (given) => given.trim().slice(0, limit).trim()),
    (kept) => kept !== ""
  );

const labelOf = (label: Option.Option<string>, prompt: string): string =>
  Option.getOrElse(
    Option.filter(Option.map(label, summaryOf), (kept) => kept !== ""),
    () => summaryOf(prompt)
  );

export const VERDICT_SCHEMA: JsonRecord = {
  type: "object",
  title: "verdict",
  properties: {
    verdict: { type: "string", enum: ["verified", "refuted", "unverified"] },
    reason: { type: "string" },
  },
  required: ["verdict", "reason"],
  additionalProperties: false,
};

export interface ResolvedNodeModel {
  readonly spec: string;
  readonly provider: string;
  readonly modelId: string;
  readonly thinkingLevel: Option.Option<ThinkingLevel>;
}

export type ModelResolver = (
  spec: string
) => Promise<Result.Result<ResolvedNodeModel, string>>;

export type HoldPoint =
  | "after-reserve"
  | "after-submit"
  | "after-nudge"
  | "before-settle";

export interface WorkflowFaultSet {
  readonly freshDispatch: boolean;
  readonly grantAll: boolean;
  readonly ignoreBudget: boolean;
  readonly deafToStop: boolean;
}

export const NO_WORKFLOW_FAULTS: WorkflowFaultSet = {
  freshDispatch: false,
  grantAll: false,
  ignoreBudget: false,
  deafToStop: false,
};

export interface WorkflowToolOptions {
  readonly run: DurableRunner;
  readonly resolveModel: ModelResolver;
  readonly plan: PlanAccess;
  readonly faults: WorkflowFaultSet;
  readonly hold: (point: HoldPoint, label: string) => Promise<void>;
  readonly holdRetryMillis: number;
  readonly push?: BudgetPushSink;
}

export const NO_HOLD = async (): Promise<void> => {
  await Promise.resolve();
};

const decodeBegin = Schema.decodeUnknownOption(BeginCall);

const decodeAgent = Schema.decodeUnknownOption(AgentCall);

const decodeVerify = Schema.decodeUnknownOption(VerifyCall);

const decodeApprove = Schema.decodeUnknownOption(ApproveCall);

const decodePhase = Schema.decodeUnknownOption(PhaseCall);

const decodeLog = Schema.decodeUnknownOption(LogCall);

const decodeBudget = Schema.decodeUnknownOption(BudgetCall);

const anyObject = Type.Unsafe<{ [key: string]: JsonValue }>({
  type: "object",
});

const BACKGROUND = {
  ownership: { kind: "conversation" },
  background: true,
} as const;

interface MeterNode {
  readonly api: ToolExecutionApi;
  readonly context: ChordContext;
}

interface MeterState {
  last: number;
  scheduled: boolean;
  readonly nodes: Set<MeterNode>;
}

export const CONTINUE_TEXT =
  "The provider's usage limit that stopped you has reset. Go on with your task from where you stopped.";

const HOLD_POLL_MILLIS = 1000;

const atLine = async (
  api: Pick<ToolExecutionApi, "snapshot" | "conversationId">,
  workflowId: string,
  context: ChordContext
): Promise<boolean> => {
  const ledger = await api.snapshot(WorkflowsDoc, api.conversationId, context);
  const approvals = await api.snapshot(Approvals, api.conversationId, context);
  const row = ledger?.items[workflowId];

  return row !== undefined && budgetStopped(row, approvals?.items ?? {});
};

const inputWentIn = async (
  api: Pick<ToolExecutionApi, "commit">,
  child: ConversationId,
  requestId: string,
  context: ChordContext
): Promise<boolean> =>
  await api.commit(
    async (tx) =>
      (await tx.submissionByRequest(child, requestId)) !== undefined,
    context
  );

interface ResumeTarget {
  readonly nodeId: string;
  readonly conversationId: ConversationId;
}

interface Dispatch {
  readonly workflowId: string;
  readonly prompt: string;
  readonly label: string;
  readonly phase: Option.Option<string>;
  readonly spec: Option.Option<string>;
  readonly schema: Option.Option<JsonRecord>;
  readonly key: Option.Option<string>;
  readonly readonly: boolean;
  readonly effort: Option.Option<string>;
  readonly verify: boolean;
  readonly resume: Option.Option<ResumeTarget>;
}

type Reserved =
  | { readonly kind: "ended"; readonly row: NodeItemState }
  | {
      readonly kind: "running";
      readonly row: NodeItemState;
      readonly child: ConversationId;
    }
  | { readonly kind: "waiting"; readonly row: NodeItemState }
  | { readonly kind: "problem"; readonly text: string };

const admissionMessage: Readonly<Record<Reserved["kind"], string>> = {
  running: "workflow node admitted",
  ended: "workflow node already ended",
  waiting: "workflow node still waits for its own brief",
  problem: "workflow node not admitted",
};

interface ReserveInput {
  readonly nodeId: string;
  readonly caller: Caller;
  readonly dispatch: Dispatch;
  readonly model: Result.Result<ResolvedNodeModel, string>;
  readonly mode: RuntimeMode;
  readonly cwd: Option.Option<string>;
  readonly parentLink: Option.Option<{
    readonly depth: number;
    readonly rootThreadId: string;
  }>;
}

const decodeBudgetState = Schema.decodeUnknownOption(Budget);

const budgetOf = (row: WorkflowItemState): Budget =>
  Option.getOrElse(decodeBudgetState(row.budget), () => DEFAULT_BUDGET);

const reservedRow = (
  api: ToolExecutionApi,
  row: WorkflowItemState,
  input: ReserveInput
): NodeItemState => {
  const { dispatch, nodeId } = input;

  return {
    id: nodeId,
    workflowId: row.id,
    key: Option.getOrNull(dispatch.key),
    label: dispatch.label,
    phase: Option.getOrNull(dispatch.phase),
    index: nextIndex(row),
    requestId: nodeRequestIdOf(row.id, nodeId),
    briefId: null,
    model: Result.match(input.model, {
      onFailure: () => Option.getOrNull(dispatch.spec),
      onSuccess: (model) => model.spec,
    }),
    provider: null,
    modelId: null,
    effort: Option.getOrNull(dispatch.effort),
    readonly: dispatch.readonly,
    arms: "host",
    state: "reserved",
    stage: "reserved",
    childThreadId: null,
    conversationId: null,
    submissionId: null,
    nestedTaskId: api.taskId,
    attempt: 1,
    schemaAttempts: 0,
    receipt: null,
    result: null,
    resultSummary: null,
    refusal: null,
    held: null,
    startedAt: api.now(),
    endedAt: null,
    error: null,
  };
};

const refusalOf = (
  envelope: Option.Option<Envelope>,
  row: WorkflowItemState,
  input: ReserveInput
): Option.Option<NodeRefusal> => {
  if (Option.isNone(envelope)) {
    return Option.some("outside_grant");
  }

  if (dispatchedCount(row) >= MAX_WORKFLOW_NODES) {
    return Option.some("node_cap");
  }

  return Result.isFailure(input.model)
    ? Option.some("no_provider")
    : Option.none();
};

const NO_MODEL: ModelRef = { provider: "", modelId: "" };

const askOf = (row: WorkflowItemState, input: ReserveInput) => ({
  model: Result.match(input.model, {
    onFailure: () => NO_MODEL,
    onSuccess: ({ provider, modelId }): ModelRef => ({ provider, modelId }),
  }),
  readonly: input.dispatch.readonly,
  mode: input.mode,
  dispatched: dispatchedCount(row),
});

const declinedRefusal = (
  envelope: Envelope,
  row: WorkflowItemState,
  input: ReserveInput
): NodeRefusal =>
  Option.isNone(
    briefWithin(
      { ...envelope, maxNodes: MAX_WORKFLOW_NODES },
      { ...askOf(row, input), dispatched: 0 }
    )
  )
    ? "node_cap"
    : "outside_grant";

const promptOf = (dispatch: Dispatch) =>
  Option.isSome(dispatch.schema)
    ? `${dispatch.prompt}\n\nWhen you are done, call submit_result with your result; its parameters are the schema it must match.`
    : dispatch.prompt;

const nodeRecordOf = (
  api: ToolExecutionApi,
  row: WorkflowItemState,
  input: ReserveInput,
  outside: Option.Option<Outside>
) => {
  const { dispatch } = input;

  return nodeBriefRecord({
    id: approvalIdOf(api.taskId),
    toolTaskId: api.taskId,
    tool: dispatch.verify ? "verify" : "agent",
    summary: cutSummary(`Run node "${dispatch.label}" of workflow ${row.name}`),
    at: api.now(),
    payload: nodeBriefPayload({
      workflowName: row.name,
      label: dispatch.label,
      prompt: promptOf(dispatch),
      spec: dispatch.spec,
      effort: dispatch.effort,
      readonly: dispatch.readonly,
      mode: input.mode,
      budget: budgetOf(row),
      resultSchema: dispatch.schema,
      outside,
    }),
    envelope: Option.isNone(outside)
      ? Option.some(row.approvalId)
      : Option.none(),
  });
};

const childAgentOf = (
  resolved: ResolvedNodeModel,
  typed: boolean,
  cwd: Option.Option<string>
): AgentChange => ({
  model: { provider: resolved.provider, modelId: resolved.modelId },
  ...Option.match(cwd, {
    onNone: () => ({}),
    onSome: (dir) => ({ cwd: dir }),
  }),
  ...Option.match(resolved.thinkingLevel, {
    onNone: () => ({}),
    onSome: (level) => ({ thinkingLevel: level }),
  }),
  ...nodeChildTools(typed),
});

const linkChild = async (
  tx: Tx,
  parent: ConversationId,
  child: ConversationId,
  link: {
    readonly nodeId: string;
    readonly approvalId: string;
    readonly childThreadId: string;
    readonly schema: Option.Option<JsonRecord>;
    readonly mode: RuntimeMode;
    readonly parentLink: ReserveInput["parentLink"];
  }
) => {
  const parentMeta = await tx.doc(ThreadMeta, parent);

  const receipt = await tx.doc(ThreadReceipt, link.childThreadId, {
    conversationId: 0,
  });

  receipt.conversationId = child;

  const meta = await tx.doc(ThreadMeta, child);

  meta.threadId = link.childThreadId;
  meta.projectId = parentMeta.projectId;

  const doc = await tx.doc(ChildDoc, child);

  doc.key = link.nodeId;
  doc.parentThreadId = parentMeta.threadId;
  doc.parentConversationId = parent;
  doc.rootThreadId = Option.match(link.parentLink, {
    onNone: () => parentMeta.threadId,
    onSome: (found) => found.rootThreadId,
  });
  doc.depth = Math.min(
    MAX_SUBAGENT_DEPTH,
    Option.match(link.parentLink, {
      onNone: () => 1,
      onSome: (found) => found.depth + 1,
    })
  );
  doc.briefApprovalId = link.approvalId;
  doc.resultSchema = Option.getOrNull(link.schema);
  doc.permissionMode = link.mode;

  await tx.doc(Approvals, child);
  await writeMode(tx, child, link.mode);
};

const namedSpecOf = (
  tool: string,
  given: { readonly model: Option.Option<string> }
): Result.Result<Option.Option<string>, string> => {
  const model = Option.filter(
    Option.map(given.model, (text) => text.trim()),
    (text) => text !== ""
  );

  if (Option.isNone(model)) {
    return Result.succeed(Option.none());
  }

  return Option.match(
    Option.filter(decodeModelSpec(model.value), (spec) =>
      Option.isSome(parseModelSpec(spec))
    ),
    {
      onNone: () =>
        Result.fail(
          `${tool}(): model \`${summaryOf(model.value)}\` is not provider/modelId[:level].`
        ),
      onSome: (spec) => Result.succeed(Option.some<string>(spec)),
    }
  );
};

const outcomeOf = (ending: NodeEnding, nodeId: string): NodeOutcome =>
  Result.match(ending, {
    onFailure: (text): NodeOutcome => ({
      status: "failed",
      value: null,
      reason: text,
      nodeId,
    }),
    onSuccess: (ended): NodeOutcome => ({
      status: "ok",
      value: ended.value,
      reason: null,
      nodeId,
    }),
  });

const approveRequest = (
  summary: string,
  choices: Option.Option<ReadonlyArray<string>>
): ApprovalRequest =>
  Option.match(choices, {
    onNone: (): ApprovalRequest => ({
      tool: "approve",
      kind: "tool-call",
      summary,
      ttlMillis: GATED_APPROVAL_TTL_MILLIS,
      payload: Option.none(),
      acceptedBy: Option.none(),
    }),
    onSome: (labels): ApprovalRequest => ({
      tool: "approve",
      kind: "user-input",
      summary,
      ttlMillis: GATED_APPROVAL_TTL_MILLIS,
      payload: Option.some({
        type: "questions",
        questions: [
          {
            header: "Workflow",
            question: summary,
            options: labels.map((label) => ({
              label,
              description: null,
              recommended: false,
            })),
            multiSelect: false,
            allowCustomAnswer: false,
          },
        ],
      }),
      acceptedBy: Option.none(),
    }),
  });

const verifyPrompt = (claim: string, result: Schema.Json): string =>
  [
    "Check one claim against the evidence below, in a fresh context. Read what you need; change nothing.",
    `Claim: ${claim}`,
    "Evidence (another node's result):",
    "```json",
    JSON.stringify(result, null, 2),
    "```",
    "Answer verified when the evidence supports the claim, refuted when it contradicts it, unverified when you cannot tell, with your reason.",
  ].join("\n");

const resumeProblem = (nodeId: string, why: string) =>
  `agent(): cannot resume node \`${summaryOf(nodeId)}\`: ${why}. Start a new node with what it needs instead.`;

const latestEntryOf = async (
  tx: Tx,
  conversation: ConversationId
): Promise<Option.Option<EntryId>> => {
  const page = await tx.scanEntries(
    { conversationId: conversation, order: "descending" },
    1
  );

  return Option.map(Option.fromUndefinedOr(page.items[0]), (entry) => entry.id);
};

const resumeTargetOf = async (
  api: ToolExecutionApi,
  workflowId: string,
  resume: Option.Option<string>,
  context: ChordContext
): Promise<Result.Result<Option.Option<ResumeTarget>, string>> => {
  if (Option.isNone(resume)) {
    return Result.succeed(Option.none());
  }

  const nodeId = resume.value;
  const ledger = await api.snapshot(WorkflowsDoc, api.conversationId, context);
  const node = ledger?.items[workflowId]?.nodes[nodeId];

  if (node === undefined) {
    return Result.fail(
      resumeProblem(nodeId, "it is not a node of this workflow")
    );
  }

  if (node.state !== "settled" || node.conversationId === null) {
    return Result.fail(
      resumeProblem(
        nodeId,
        `it is ${node.state}, and only a settled node can be resumed`
      )
    );
  }

  return Result.succeed(
    Option.some({
      nodeId,
      conversationId: conversationOf(node.conversationId),
    })
  );
};

const refuseRow = async (
  tx: Tx,
  row: WorkflowItemState,
  base: NodeItemState,
  refusal: NodeRefusal,
  error: string | null,
  at: number = base.startedAt ?? 0
): Promise<Reserved> => {
  const node: NodeItemState = {
    ...base,
    state: "refused",
    refusal,
    endedAt: at,
    error: error === null ? null : cutText(error),
  };

  row.nodes[node.id] = node;

  await emit(tx, {
    name: "workflow.node.refused",
    data: { workflowId: row.id, nodeId: node.id, refusal },
    at,
    context: Option.none(),
  });

  return { kind: "ended", row: { ...node } };
};

const markSubmitted = async (
  api: ToolExecutionApi,
  workflowId: string,
  nodeId: string,
  submission: SubmissionId,
  context: ChordContext
): Promise<void> => {
  await api.commit(async (tx) => {
    const ledger = await tx.doc(WorkflowsDoc, api.conversationId);
    const node = ledger.items[workflowId]?.nodes[nodeId];

    if (
      node?.state === "running" &&
      node.nestedTaskId === api.taskId &&
      node.stage === "child_created"
    ) {
      node.stage = "submitted";
      node.submissionId = submission;
    }
  }, context);
};

const foundOf = (existing: NodeItemState): Reserved => {
  if (isWaitingNode(existing)) {
    return { kind: "waiting", row: { ...existing } };
  }

  return isNodeEnded(existing.state) || existing.conversationId === null
    ? { kind: "ended", row: { ...existing } }
    : {
        kind: "running",
        row: { ...existing },
        child: conversationOf(existing.conversationId),
      };
};

const launchRecordOf = async (
  api: ToolExecutionApi,
  workflowId: string,
  context: ChordContext
): Promise<Option.Option<ApprovalRecord>> => {
  const approvals = await api.snapshot(Approvals, api.conversationId, context);

  const ledger = await api.snapshot(WorkflowsDoc, api.conversationId, context);

  const approvalId = ledger?.items[workflowId]?.approvalId;

  return Option.fromUndefinedOr(
    approvalId === undefined ? undefined : approvals?.items[approvalId]
  );
};

export const workflowExtension = (
  options: WorkflowToolOptions
): CairnExtension => {
  const { run, resolveModel, faults, plan, holdRetryMillis, push } = options;

  const cache = new SpendCache();

  const stoppable = async <A>(
    context: ChordContext,
    work: Promise<A>
  ): Promise<A> =>
    faults.deafToStop
      ? await work
      : await untilStopped(run, context.abortSignal, work);

  const hold = async (
    point: HoldPoint,
    label: string,
    context: ChordContext
  ): Promise<void> => {
    await stoppable(context, options.hold(point, label));
  };

  const slots = new Map<string, ScriptSlots>();

  const meters = new Map<string, MeterState>();

  const meterThrough = async (
    workflowId: string,
    node: MeterNode
  ): Promise<void> => {
    const { api, context } = node;

    await api
      .commit(
        async (tx) =>
          await meterCommit(
            tx,
            api.conversationId,
            workflowId,
            api.now(),
            api.models,
            cache
          ),
        context
      )
      .catch(() => Option.none());
  };

  const meterSoon = (workflowId: string, now: number) => {
    const state = meters.get(workflowId);

    if (state === undefined || state.scheduled) {
      return;
    }

    state.scheduled = true;

    setTimeout(
      () => {
        state.scheduled = false;

        for (const node of state.nodes) {
          const read = Result.try(() => node.api.now());

          if (Result.isSuccess(read)) {
            state.last = read.success;
            void meterThrough(workflowId, node);

            return;
          }

          state.nodes.delete(node);
        }
      },
      Math.max(0, state.last + METER_INTERVAL_MILLIS - now)
    );
  };

  const startMeter = async (
    api: ToolExecutionApi,
    workflowId: string,
    child: ConversationId,
    deadline: Option.Option<number>,
    context: ChordContext
  ): Promise<() => Promise<void>> => {
    const node: MeterNode = { api, context };

    const state = meters.get(workflowId) ?? {
      last: 0,
      scheduled: false,
      nodes: new Set<MeterNode>(),
    };

    meters.set(workflowId, state);
    state.nodes.add(node);

    const soon = () => {
      const now = Result.try(() => api.now());

      if (Result.isSuccess(now)) {
        meterSoon(workflowId, now.success);
      }
    };

    const watch = await api.watchDoc(UsageDoc, child, context);

    watch?.start(async () => {
      soon();
      await Promise.resolve();
    });

    const timer = Option.map(deadline, (at) =>
      setTimeout(
        () => {
          soon();
        },
        Math.max(0, at - api.now())
      )
    );

    return async () => {
      Option.map(timer, clearTimeout);
      state.nodes.delete(node);
      await watch?.stop();
    };
  };

  const slotsOf = (workflowId: string, limit: number): ScriptSlots => {
    const found = slots.get(workflowId);

    if (found !== undefined) {
      return found;
    }

    const made = new ScriptSlots(limit);

    slots.set(workflowId, made);

    return made;
  };

  const watchFailed = async (
    tx: Tx,
    failed: FailedPhase<WatchInput, { phase: "wait" }>
  ): Promise<NextTaskState<{ phase: "wait" }, null>> => {
    const { workflowId, nodeId, target } = failed.input;

    const watched = await tx.task(taskOf(target));

    if (watched !== undefined && watched.state.status !== "terminal") {
      return {
        status: "sleeping",
        until: failed.at + WATCH_RETRY_MILLIS,
        checkpoint: { phase: "wait" },
      };
    }

    const ledger = await tx.doc(WorkflowsDoc, failed.conversationId);
    const approvals = await tx.doc(Approvals, failed.conversationId);
    const row = ledger.items[workflowId];

    if (row !== undefined && nodeId !== null) {
      await endNode(
        tx,
        row,
        nodeId,
        {
          status: "faulted",
          error: {
            message: `Cairn could not record how it ended: ${failed.why}`,
          },
        },
        failed.at,
        new Map()
      );
    }

    if (row !== undefined && nodeId === null) {
      await endWorkflow(
        tx,
        row,
        { status: "faulted", isError: true, text: failed.why },
        failed.at,
        approvals.items
      );
      slots.delete(workflowId);
      meters.delete(workflowId);
    }

    return {
      status: "terminal",
      outcome: { status: "completed", result: null },
    };
  };

  const Watch = defineTask<WatchInput, { phase: "wait" }, null>({
    name: WATCH_TASK,
    version: 1,
    initial: () => ({ phase: "wait" }),
    phases: {
      wait: failsVisibly(watchFailed)(async (task, runtime, context) => {
        const { workflowId, nodeId, target } = task.input;
        const settled = await runtime.waitForTask(taskOf(target), context);
        const { outcome } = settled.state;
        const at = runtime.now();

        const ending =
          nodeId === null
            ? Option.some(await scriptEnding(runtime, outcome, context))
            : Option.none();

        await runtime.commit(
          async (tx): Promise<NextTaskState<{ phase: "wait" }, null>> => {
            const ledger = await tx.doc(WorkflowsDoc, runtime.conversationId);
            const approvals = await tx.doc(Approvals, runtime.conversationId);
            const row = ledger.items[workflowId];

            const node = nodeId === null ? undefined : row?.nodes[nodeId];

            if (
              row !== undefined &&
              node !== undefined &&
              isWaitingNode(node)
            ) {
              await closeWaiting(tx, runtime.conversationId, row, node, at);
            } else if (row !== undefined && nodeId !== null) {
              const spends = await readSpends(tx, row, runtime.models, cache);

              await endNode(tx, row, nodeId, outcome, at, spends);

              await applyMeter(tx, {
                conversationId: runtime.conversationId,
                row,
                approvals: approvals.items,
                spends,
                at,
              });
            }

            if (row !== undefined && Option.isSome(ending)) {
              await endWorkflow(tx, row, ending.value, at, approvals.items);
            }

            return {
              status: "terminal",
              outcome: { status: "completed", result: null },
            };
          },
          context
        );

        run.line(nodeId === null ? "workflow ended" : "workflow node ended", {
          event: "workflow_watch",
          conversationId: runtime.conversationId,
          taskId: runtime.taskId,
          workflowId,
          nodeId,
          target,
          outcome: outcome.status,
        });

        if (nodeId === null) {
          slots.delete(workflowId);
          meters.delete(workflowId);
        }
      }),
    },
    abort: async (_task, runtime, context) => {
      await runtime.commit(
        () => ({ status: "terminal", outcome: { status: "aborted" } }),
        context
      );
    },
  });

  const beginRow = async (
    api: ToolExecutionApi,
    caller: Caller,
    call: BeginCall,
    context: ChordContext
  ): Promise<Option.Option<string>> =>
    await api.commit(async (tx) => {
      const ledger = await tx.doc(WorkflowsDoc, api.conversationId);
      const approvals = await tx.doc(Approvals, api.conversationId);
      const row = ledger.items[call.workflowId];

      if (row === undefined) {
        return Option.some(
          `workflow ${call.workflowId} is not in this thread's ledger`
        );
      }

      if (
        row.state === "running" &&
        row.codemodeTaskId === caller.codemodeTaskId
      ) {
        return Option.none<string>();
      }

      if (row.state !== "approved") {
        return Option.some(
          `workflow ${call.workflowId} is ${row.state}, not approved`
        );
      }

      const record = approvals.items[row.approvalId];

      if (record?.status !== "accepted") {
        return Option.some(
          `its launch approval ${row.approvalId} is ${record?.status ?? "missing"}, not accepted`
        );
      }

      if (row.scriptHash !== call.scriptHash) {
        return Option.some("the script is not the one the launch approved");
      }

      const at = api.now();

      row.state = "running";
      row.codemodeTaskId = caller.codemodeTaskId;
      row.startedAt = at;

      await tx.createTask(
        Watch,
        {
          workflowId: call.workflowId,
          nodeId: null,
          target: caller.codemodeTaskId,
        },
        BACKGROUND
      );

      await emit(tx, {
        name: "workflow.started",
        data: {
          workflowId: call.workflowId,
          codemodeTaskId: caller.codemodeTaskId,
        },
        at,
        context: Option.none(),
      });

      return Option.none<string>();
    }, context);

  const begin = defineTool({
    name: "workflow_begin",
    description:
      "Called by the workflow prelude as a script's first step: marks the approved workflow running. Not for direct use.",
    parameters: anyObject,
    callers: ["tools"],
    replay: "safe",
    execute: async (args, api, context): Promise<ToolExecutionResult> => {
      throwIfStopped(context.abortSignal);

      const call = decodeBegin(args);

      if (Option.isNone(call)) {
        return refused("workflow_begin: arguments are not the prelude's.");
      }

      const caller = await callerOf(api, context);

      if (Result.isFailure(caller)) {
        return refused(`workflow_begin refused: ${caller.failure}`);
      }

      const { workflowId, scriptHash, preludeVersion } = call.value;

      if (
        caller.success.workflowId !== workflowId ||
        caller.success.scriptHash !== scriptHash
      ) {
        return refused(
          `workflow_begin refused: this script call was launched as workflow ${caller.success.workflowId}, not ${workflowId}.`
        );
      }

      if (!RUNNABLE_PRELUDE_VERSIONS.has(preludeVersion)) {
        return refused(
          `workflow_begin refused: the script carries prelude version ${String(preludeVersion)}, and this brain runs ${String(PRELUDE_VERSION)}.`
        );
      }

      const problem = await beginRow(api, caller.success, call.value, context);

      run.line(
        Option.isNone(problem) ? "workflow started" : "workflow not started",
        {
          event: "workflow_begin",
          conversationId: api.conversationId,
          taskId: api.taskId,
          workflowId,
          started: Option.isNone(problem),
        }
      );

      return Option.match(problem, {
        onSome: (text) => refused(`workflow_begin refused: ${text}.`),
        onNone: () => ({
          output: [{ type: "text", text: `Workflow ${workflowId} running.` }],
        }),
      });
    },
  });

  const startChild = async (
    tx: Tx,
    api: ToolExecutionApi,
    row: WorkflowItemState,
    base: NodeItemState,
    resolved: ResolvedNodeModel,
    input: ReserveInput,
    watch: boolean,
    forkAt: Option.Option<EntryId>
  ): Promise<Reserved> => {
    const ownership = { kind: "task", taskId: api.taskId } as const;

    const child = await Option.match(
      Option.all({ target: input.dispatch.resume, at: forkAt }),
      {
        onNone: async () => await tx.createConversation({ ownership }),
        onSome: async ({ target, at }) =>
          await tx.forkConversation(target.conversationId, at, { ownership }),
      }
    );

    const thinkingLevel = Option.orElse(
      Option.filter(input.dispatch.effort, isThinkingLevel),
      () => resolved.thinkingLevel
    );

    await configure(
      tx,
      child.id,
      childAgentOf(
        { ...resolved, thinkingLevel },
        Option.isSome(input.dispatch.schema),
        input.cwd
      )
    );

    const childThreadId = childThreadIdOf(
      base.startedAt ?? api.now(),
      api.conversationId,
      base.requestId
    );

    const briefId = base.briefId ?? row.approvalId;

    await linkChild(tx, api.conversationId, child.id, {
      nodeId: input.nodeId,
      approvalId: briefId,
      childThreadId,
      schema: input.dispatch.schema,
      mode: input.mode,
      parentLink: input.parentLink,
    });

    const node: NodeItemState = {
      ...base,
      childThreadId,
      briefId,
      provider: resolved.provider,
      modelId: resolved.modelId,
      thinkingLevel: Option.getOrNull(thinkingLevel),
      state: "running",
      stage: "child_created",
      conversationId: child.id,
    };

    row.nodes[input.nodeId] = node;

    if (watch) {
      await tx.createTask(
        Watch,
        { workflowId: row.id, nodeId: input.nodeId, target: api.taskId },
        BACKGROUND
      );
    }

    return { kind: "running", row: { ...node }, child: child.id };
  };

  const reserve = async (
    api: ToolExecutionApi,
    input: ReserveInput,
    context: ChordContext
  ): Promise<Reserved> =>
    await api.commit(async (tx): Promise<Reserved> => {
      const forkAt = await Option.match(input.dispatch.resume, {
        onNone: async () => await Promise.resolve(Option.none<EntryId>()),
        onSome: async (target) =>
          await latestEntryOf(tx, target.conversationId),
      });

      const ledger = await tx.doc(WorkflowsDoc, api.conversationId);
      const approvals = await tx.doc(Approvals, api.conversationId);
      const row = ledger.items[input.dispatch.workflowId];
      const problem = runningProblem(row, input.caller);

      if (row === undefined || Option.isSome(problem)) {
        return {
          kind: "problem",
          text: Option.getOrElse(problem, () => "no workflow"),
        };
      }

      const existing = row.nodes[input.nodeId];

      if (existing !== undefined) {
        return foundOf(existing);
      }

      if (Option.isSome(input.dispatch.resume) && Option.isNone(forkAt)) {
        return {
          kind: "problem",
          text: resumeProblem(
            input.dispatch.resume.value.nodeId,
            "its conversation has no entries left to continue from"
          ),
        };
      }

      const spends = await readSpends(tx, row, api.models, cache);
      const base = reservedRow(api, row, input);

      const metered = await applyMeter(tx, {
        conversationId: api.conversationId,
        row,
        approvals: approvals.items,
        spends,
        at: base.startedAt ?? api.now(),
      });

      if (metered.stopped && !faults.ignoreBudget) {
        return await refuseRow(tx, row, base, "budget_spent", null);
      }

      const envelope = Option.flatMap(
        Option.fromUndefinedOr(approvals.items[row.approvalId]),
        envelopeOf
      );

      const refusal = refusalOf(envelope, row, input);

      if (Option.isSome(refusal) || Option.isNone(envelope)) {
        const why = Option.getOrElse(
          refusal,
          (): NodeRefusal => "outside_grant"
        );

        const error =
          why === "no_provider" && Result.isFailure(input.model)
            ? input.model.failure
            : null;

        return await refuseRow(tx, row, base, why, error);
      }

      if (Result.isFailure(input.model)) {
        return await refuseRow(
          tx,
          row,
          base,
          "no_provider",
          input.model.failure
        );
      }

      const outside = faults.grantAll
        ? Option.none<Outside>()
        : briefWithin(envelope.value, askOf(row, input));

      const record = nodeRecordOf(api, row, input, outside);

      const node: NodeItemState = { ...base, briefId: record.id };

      approvals.items[record.id] = record;

      if (Option.isSome(outside)) {
        row.nodes[input.nodeId] = node;

        await tx.createTask(
          Watch,
          { workflowId: row.id, nodeId: input.nodeId, target: api.taskId },
          BACKGROUND
        );

        return { kind: "waiting", row: { ...node } };
      }

      const started = await startChild(
        tx,
        api,
        row,
        node,
        input.model.success,
        input,
        true,
        forkAt
      );

      await emitBriefApproved(tx, api.conversationId, record, api.now());

      return started;
    }, context);

  const admit = async (
    api: ToolExecutionApi,
    input: ReserveInput,
    context: ChordContext
  ): Promise<Reserved> =>
    await api.commit(async (tx): Promise<Reserved> => {
      const forkAt = await Option.match(input.dispatch.resume, {
        onNone: async () => await Promise.resolve(Option.none<EntryId>()),
        onSome: async (target) =>
          await latestEntryOf(tx, target.conversationId),
      });

      const ledger = await tx.doc(WorkflowsDoc, api.conversationId);
      const approvals = await tx.doc(Approvals, api.conversationId);
      const row = ledger.items[input.dispatch.workflowId];
      const problem = runningProblem(row, input.caller);

      if (row === undefined || Option.isSome(problem)) {
        return {
          kind: "problem",
          text: Option.getOrElse(problem, () => "no workflow"),
        };
      }

      const node = row.nodes[input.nodeId];

      if (node === undefined) {
        return { kind: "problem", text: `node ${input.nodeId} has no row` };
      }

      if (!isWaitingNode(node)) {
        return foundOf(node);
      }

      if (Option.isSome(input.dispatch.resume) && Option.isNone(forkAt)) {
        return {
          kind: "problem",
          text: resumeProblem(
            input.dispatch.resume.value.nodeId,
            "its conversation has no entries left to continue from"
          ),
        };
      }

      const record = approvals.items[node.briefId ?? ""];

      if (record === undefined || record.status === "pending") {
        return { kind: "waiting", row: { ...node } };
      }

      const at = api.now();

      if (record.status === "accepted") {
        const metered = await applyMeter(tx, {
          conversationId: api.conversationId,
          row,
          approvals: approvals.items,
          spends: await readSpends(tx, row, api.models, cache),
          at,
        });

        if (metered.stopped && !faults.ignoreBudget) {
          return await refuseRow(tx, row, node, "budget_spent", null, at);
        }

        return Result.isFailure(input.model)
          ? await refuseRow(
              tx,
              row,
              node,
              "no_provider",
              input.model.failure,
              at
            )
          : await startChild(
              tx,
              api,
              row,
              node,
              input.model.success,
              input,
              false,
              forkAt
            );
      }

      const envelope = Option.flatMap(
        Option.fromUndefinedOr(approvals.items[row.approvalId]),
        envelopeOf
      );

      const refusal = Option.match(envelope, {
        onNone: (): NodeRefusal => "outside_grant",
        onSome: (granted) => declinedRefusal(granted, row, input),
      });

      const reason = record.reason === null ? "" : `: ${record.reason}`;

      return await refuseRow(
        tx,
        row,
        node,
        refusal,
        `Its own brief was ${record.status}${reason}.`,
        at
      );
    }, context);

  const holdNode = async (
    api: ToolExecutionApi,
    target: { readonly workflowId: string; readonly nodeId: string },
    attempt: number,
    resetAt: Option.Option<number>,
    context: ChordContext
  ): Promise<boolean> => {
    const { workflowId, nodeId } = target;

    const held = await api.commit(
      async (tx): Promise<Option.Option<number>> => {
        const ledger = await tx.doc(WorkflowsDoc, api.conversationId);
        const node = ledger.items[workflowId]?.nodes[nodeId];

        if (
          node === undefined ||
          node.nestedTaskId !== api.taskId ||
          isNodeEnded(node.state)
        ) {
          return Option.none();
        }

        if (node.attempt >= attempt) {
          return Option.some(0);
        }

        const stored = node.state === "held" ? node.held?.until : undefined;

        const until = Predicate.isNumber(stored)
          ? stored
          : Option.getOrElse(resetAt, () => api.now() + holdRetryMillis);

        node.state = "held";
        node.held = { until };

        return Option.some(until);
      },
      context
    );

    run.line(
      Option.match(held, {
        onNone: () => "workflow node not held",
        onSome: (until) =>
          until === 0
            ? "workflow node hold already counted"
            : "workflow node held for its usage limit",
      }),
      {
        event: "workflow_node_held",
        conversationId: api.conversationId,
        taskId: api.taskId,
        workflowId,
        nodeId,
        attempt,
        until: Option.getOrNull(held),
      }
    );

    if (Option.isNone(held)) {
      return false;
    }

    while (api.now() < held.value) {
      // oxlint-disable-next-line no-await-in-loop
      if (await atLine(api, workflowId, context)) {
        return false;
      }

      // oxlint-disable-next-line no-await-in-loop
      await sleep(
        Math.min(HOLD_POLL_MILLIS, held.value - api.now()),
        undefined,
        {
          signal: context.abortSignal,
        }
      );
    }

    if (await atLine(api, workflowId, context)) {
      return false;
    }

    return await api.commit(async (tx) => {
      const ledger = await tx.doc(WorkflowsDoc, api.conversationId);
      const node = ledger.items[workflowId]?.nodes[nodeId];

      if (node === undefined || isNodeEnded(node.state)) {
        return false;
      }

      if (node.attempt < attempt) {
        node.state = "running";
        node.held = null;
        node.attempt = attempt;
      }

      return true;
    }, context);
  };

  const endingOf = async (
    api: ToolExecutionApi,
    row: NodeItemState,
    child: ConversationId,
    dispatch: Dispatch,
    context: ChordContext
  ): Promise<NodeEnding> => {
    const requestId = faults.freshDispatch
      ? `${row.requestId}-${String(api.now())}`
      : row.requestId;

    if (
      row.stage === "child_created" &&
      (await atLine(api, dispatch.workflowId, context)) &&
      !(await inputWentIn(api, child, requestId, context))
    ) {
      return Result.fail(BUDGET_STOP_TEXT);
    }

    let asked = await askChildFully(
      api,
      child,
      promptOf(dispatch),
      requestId,
      context,
      async (submission) => {
        await hold("after-submit", dispatch.label, context);
        await markSubmitted(
          api,
          dispatch.workflowId,
          row.id,
          submission,
          context
        );
      }
    );

    for (
      let attempt = 2;
      Result.isFailure(asked) && attempt <= MAX_HOLDS + 1;
      attempt += 1
    ) {
      const limit = usageLimitOf(
        asked.failure.detail,
        DateTime.makeUnsafe(api.now())
      );

      if (Option.isNone(limit)) {
        break;
      }

      // oxlint-disable-next-line no-await-in-loop
      const resumed = await holdNode(
        api,
        { workflowId: dispatch.workflowId, nodeId: row.id },
        attempt,
        Option.map(limit.value.resetAt, DateTime.toEpochMillis),
        context
      );

      if (!resumed) {
        return Result.fail(BUDGET_STOP_TEXT);
      }

      // oxlint-disable-next-line no-await-in-loop
      asked = await askChildFully(
        api,
        child,
        CONTINUE_TEXT,
        `${requestId}-r${String(attempt)}`,
        context
      );
    }

    if (Result.isFailure(asked)) {
      return Result.fail(asked.failure.text);
    }

    const { answer, submission } = asked.success;

    if (Option.isNone(dispatch.schema)) {
      const value = await answerText(api, answer, context);

      return Result.succeed({ value, answer, schemaAttempts: 0, submission });
    }

    const typed = await typedResult(
      api,
      row.requestId,
      child,
      context,
      async () => {
        await hold("after-nudge", dispatch.label, context);
      },
      async () => !(await atLine(api, dispatch.workflowId, context))
    );

    return Result.map(typed, (found) => ({
      value: found.value,
      answer,
      schemaAttempts: found.attempts,
      submission,
    }));
  };

  const nodeModelOf = async (
    dispatch: Dispatch,
    threadModel: Option.Option<ModelRef>,
    threadLevel: string | undefined
  ): Promise<Result.Result<ResolvedNodeModel, string>> => {
    if (Option.isSome(dispatch.spec)) {
      return await resolveModel(dispatch.spec.value);
    }

    return Option.match(threadModel, {
      onNone: () =>
        Result.fail(
          'the launching thread runs on no model; name one with model: "provider/modelId[:level]"'
        ),
      onSome: (model) => {
        const thinkingLevel = Option.filter(
          Option.fromUndefinedOr(threadLevel),
          isThinkingLevel
        );

        return Result.succeed<ResolvedNodeModel>({
          spec: specOf(model, thinkingLevel),
          provider: model.provider,
          modelId: model.modelId,
          thinkingLevel,
        });
      },
    });
  };

  const reserveInput = async (
    api: ToolExecutionApi,
    caller: Caller,
    dispatch: Dispatch,
    context: ChordContext
  ): Promise<ReserveInput> => {
    const nodeId = faults.freshDispatch
      ? `${nodeIdOf(api.taskId)}-${String(api.now())}`
      : nodeIdOf(api.taskId);

    const ledger = await api.snapshot(
      WorkflowsDoc,
      api.conversationId,
      context
    );

    const known = ledger?.items[dispatch.workflowId]?.nodes[nodeId];

    const agent = await api.agent(context);

    const threadModel = Option.map(
      Option.fromUndefinedOr(agent.model),
      (found): ModelRef => ({
        provider: found.provider,
        modelId: found.modelId,
      })
    );

    const model =
      known === undefined || isWaitingNode(known)
        ? await nodeModelOf(dispatch, threadModel, agent.thinkingLevel)
        : Result.succeed<ResolvedNodeModel>({
            spec: known.model ?? "",
            provider: known.provider ?? "",
            modelId: known.modelId ?? "",
            thinkingLevel: Option.filter(
              Option.fromNullishOr(known.thinkingLevel),
              isThinkingLevel
            ),
          });

    const { mode } = await readPermissions(api, context);
    const link = await api.snapshot(ChildDoc, api.conversationId, context);

    return {
      nodeId,
      caller,
      dispatch,
      model,
      mode,
      cwd: Option.filter(
        Option.fromUndefinedOr(agent.cwd),
        (dir) => dir.trim() !== ""
      ),
      parentLink: isLinked(link)
        ? Option.some({ depth: link.depth, rootThreadId: link.rootThreadId })
        : Option.none(),
    };
  };

  const awaitBrief = async (
    api: ToolExecutionApi,
    waiting: NodeItemState,
    input: ReserveInput,
    context: ChordContext
  ): Promise<Reserved> => {
    const settled = await run.promise(
      approvalLedger(api).awaitSettlement.pipe(Effect.result),
      { signal: context.abortSignal }
    );

    if (Result.isFailure(settled)) {
      return {
        kind: "problem",
        text: `node ${waiting.id}'s own brief could not be read: ${settled.failure.message}`,
      };
    }

    const fresh = await stoppable(
      context,
      reserveInput(api, input.caller, input.dispatch, context)
    );

    return await admit(api, fresh, context);
  };

  const runHeld = async (
    api: ToolExecutionApi,
    input: ReserveInput,
    context: ChordContext
  ): Promise<ToolExecutionResult> => {
    const { dispatch } = input;
    const first = await reserve(api, input, context);

    const nodeLine = (
      message: string,
      outcome: string,
      row:
        | (Pick<NodeItemState, "state"> &
            Partial<Pick<NodeItemState, "childThreadId" | "conversationId">>)
        | null
    ) => {
      run.line(message, {
        event: "workflow_node",
        conversationId: api.conversationId,
        taskId: api.taskId,
        workflowId: dispatch.workflowId,
        nodeId: input.nodeId,
        outcome,
        state: row?.state ?? null,
        childThreadId: row?.childThreadId ?? null,
        childConversationId: row?.conversationId ?? null,
      });
    };

    if (first.kind === "waiting") {
      nodeLine("workflow node waits for its own brief", "waiting", null);
    }

    const reserved =
      first.kind === "waiting"
        ? await awaitBrief(api, first.row, input, context)
        : first;

    nodeLine(
      admissionMessage[reserved.kind],
      reserved.kind,
      reserved.kind === "problem" ? null : reserved.row
    );

    if (reserved.kind === "waiting") {
      const tool = dispatch.verify ? "verify" : "agent";

      return refused(
        `${tool}: node ${reserved.row.id}'s own brief is still waiting for the user.`
      );
    }

    if (reserved.kind === "problem") {
      const tool = dispatch.verify ? "verify" : "agent";

      return refused(`${tool} refused: ${reserved.text}`);
    }

    if (reserved.kind === "ended") {
      return outcomeResult(await endedOutcome(api, reserved.row, context));
    }

    const { row, child } = reserved;

    await hold("after-reserve", dispatch.label, context);

    const workflow = await api.snapshot(
      WorkflowsDoc,
      api.conversationId,
      context
    );

    const stopMeter = await startMeter(
      api,
      dispatch.workflowId,
      child,
      minutesLineOf(workflow?.items[dispatch.workflowId]),
      context
    );

    let ending: NodeEnding;

    try {
      ending = await endingOf(api, row, child, dispatch, context);
    } finally {
      await stopMeter();
    }

    await hold("before-settle", dispatch.label, context);
    throwIfStopped(context.abortSignal);

    const settled = await settleNode(
      api,
      {
        caller: input.caller,
        nodeId: row.id,
        child,
        ending,
        verify: dispatch.verify,
      },
      { models: api.models, cache },
      context
    );

    nodeLine(
      "workflow node settled",
      Result.isSuccess(ending) ? "answered" : "failed",
      Option.getOrNull(settled)
    );

    if (Option.isSome(settled) && settled.value.state === "stopped") {
      return outcomeResult({
        status: "stopped",
        value: null,
        reason: settled.value.error,
        nodeId: row.id,
      });
    }

    return outcomeResult(outcomeOf(ending, row.id));
  };

  const runNode = async (
    api: ToolExecutionApi,
    caller: Caller,
    dispatch: Dispatch,
    context: ChordContext
  ): Promise<ToolExecutionResult> => {
    const record = await launchRecordOf(api, dispatch.workflowId, context);

    const input = await stoppable(
      context,
      reserveInput(api, caller, dispatch, context)
    );

    const limit = Option.match(Option.flatMap(record, envelopeOf), {
      onNone: () => 1,
      onSome: (granted) => granted.maxConcurrent,
    });

    const pool = slotsOf(dispatch.workflowId, limit);

    if (!(await pool.take(context.abortSignal))) {
      context.abortSignal?.throwIfAborted();

      return refused("agent: stopped while waiting for a node slot.");
    }

    try {
      return await runHeld(api, input, context);
    } finally {
      pool.release();
    }
  };

  const agent = defineTool({
    name: AGENT_TOOL,
    description:
      "Called by the workflow prelude's agent(): runs one node of the workflow as a child conversation. Not for direct use.",
    parameters: anyObject,
    structuredOutputSchema: anyObject,
    callers: ["tools"],
    replay: "safe",
    execute: async (args, api, context): Promise<ToolExecutionResult> => {
      throwIfStopped(context.abortSignal);

      const call = decodeAgent(args);

      if (Option.isNone(call)) {
        return refused("agent: arguments are not the prelude's.");
      }

      const given = call.value;

      const caller = await runningCaller(
        api,
        given.workflowId,
        "agent",
        context
      );

      if (Result.isFailure(caller)) {
        return refused(caller.failure);
      }

      const unknown = given.unknownOptions;

      if (unknown.length > 0) {
        return refused(`agent(): unknown options ${unknown.join(", ")}.`);
      }

      const resume = await resumeTargetOf(
        api,
        given.workflowId,
        given.resume,
        context
      );

      if (Result.isFailure(resume)) {
        return refused(resume.failure);
      }

      const schema = nodeSchemaOf(given.schema);

      if (Result.isFailure(schema)) {
        return refused(schema.failure);
      }

      const spec = namedSpecOf("agent", given);

      const effort = optionalText(given.effort, PHASE_TITLE_LIMIT);

      if (Result.isFailure(spec)) {
        return refused(spec.failure);
      }

      if (Option.isSome(effort) && !isThinkingLevel(effort.value)) {
        return refused(
          `agent(): effort \`${summaryOf(effort.value)}\` is not one of off, minimal, low, medium, high, xhigh, max.`
        );
      }

      return await runNode(
        api,
        caller.success,
        {
          workflowId: given.workflowId,
          prompt: given.prompt,
          label: labelOf(given.label, given.prompt),
          phase: optionalText(given.phase, PHASE_TITLE_LIMIT),
          spec: spec.success,
          schema: schema.success,
          key: optionalText(given.key, KEY_LIMIT),
          readonly: given.readonly,
          effort,
          verify: false,
          resume: resume.success,
        },
        context
      );
    },
  });

  const verify = defineTool({
    name: VERIFY_TOOL,
    description:
      "Called by the workflow prelude's verify(): checks one result against a claim in a fresh child. Not for direct use.",
    parameters: anyObject,
    structuredOutputSchema: anyObject,
    callers: ["tools"],
    replay: "safe",
    execute: async (args, api, context): Promise<ToolExecutionResult> => {
      throwIfStopped(context.abortSignal);

      const call = decodeVerify(args);

      if (Option.isNone(call)) {
        return refused("verify: arguments are not the prelude's.");
      }

      const given = call.value;

      const caller = await runningCaller(
        api,
        given.workflowId,
        "verify",
        context
      );

      if (Result.isFailure(caller)) {
        return refused(caller.failure);
      }

      const claim = Option.getOrElse(
        given.claim,
        () => "The result is correct and complete."
      );

      const spec = namedSpecOf("verify", given);

      if (Result.isFailure(spec)) {
        return refused(spec.failure);
      }

      return await runNode(
        api,
        caller.success,
        {
          workflowId: given.workflowId,
          prompt: verifyPrompt(claim, given.result),
          label: labelOf(given.label, `Verify: ${claim}`),
          phase: optionalText(given.phase, PHASE_TITLE_LIMIT),
          spec: spec.success,
          schema: Option.some(VERDICT_SCHEMA),
          key: Option.none(),
          readonly: true,
          effort: Option.none(),
          verify: true,
          resume: Option.none(),
        },
        context
      );
    },
  });

  const approve = defineTool({
    name: "approve",
    description:
      "Called by the workflow prelude's approve(): asks the user and waits for the answer. Not for direct use.",
    parameters: anyObject,
    structuredOutputSchema: anyObject,
    callers: ["tools"],
    replay: "safe",
    execute: async (args, api, context): Promise<ToolExecutionResult> => {
      throwIfStopped(context.abortSignal);

      const call = decodeApprove(args);

      if (Option.isNone(call)) {
        return refused("approve: arguments are not the prelude's.");
      }

      const caller = await runningCaller(
        api,
        call.value.workflowId,
        "approve",
        context
      );

      if (Result.isFailure(caller)) {
        return refused(caller.failure);
      }

      const choices = Option.filter(
        call.value.options,
        (labels) => labels.length > 0
      );

      if (
        Option.isSome(choices) &&
        choices.value.length > MAX_APPROVE_OPTIONS
      ) {
        return refused(
          `approve(): at most ${String(MAX_APPROVE_OPTIONS)} options, and this call gave ${String(choices.value.length)}.`
        );
      }

      const ledger = approvalLedger(api);

      const request = approveRequest(
        cutSummary(call.value.summary.trim()),
        Option.map(choices, (labels) => labels.map(summaryOf))
      );

      const settlement = await run.promise(
        Effect.gen(function* () {
          yield* ledger.ask(request);

          return yield* ledger.awaitSettlement;
        }).pipe(Effect.result),
        { signal: context.abortSignal }
      );

      if (Result.isFailure(settlement)) {
        return refused(`approve: ${settlement.failure.message}`);
      }

      const approvals = await api.snapshot(
        Approvals,
        api.conversationId,
        context
      );

      const answer = approvals?.items[ledger.approvalId]?.answer ?? null;
      const decision: ApprovalDecision | null = answer?.decision ?? null;
      const choice = answer?.answers?.[0]?.picks[0] ?? null;

      const accepted =
        settlement.success.status === "accepted" && decision !== "decline";

      const text = accepted
        ? `Approved${choice === null ? "" : `: ${choice}`}.`
        : `Not approved (${settlement.success.status}).`;

      return {
        output: [{ type: "text", text }],
        structuredOutput: { accepted, choice },
      };
    },
  });

  const phase = defineTool({
    name: "phase",
    description:
      "Called by the workflow prelude's phase(): records a phase. Not for direct use.",
    parameters: anyObject,
    callers: ["tools"],
    replay: "safe",
    execute: async (args, api, context): Promise<ToolExecutionResult> => {
      throwIfStopped(context.abortSignal);

      const call = decodePhase(args);

      if (Option.isNone(call)) {
        return refused("phase: arguments are not the prelude's.");
      }

      const { workflowId } = call.value;
      const caller = await runningCaller(api, workflowId, "phase", context);

      if (Result.isFailure(caller)) {
        return refused(caller.failure);
      }

      const title = call.value.title.trim().slice(0, PHASE_TITLE_LIMIT);

      await api.commit(async (tx) => {
        const ledger = await tx.doc(WorkflowsDoc, api.conversationId);
        const row = ledger.items[workflowId];

        if (
          row !== undefined &&
          title !== "" &&
          !row.phases.some((known) => known.title === title)
        ) {
          row.phases.push({ title, detail: null });
        }
      }, context);

      return { output: [{ type: "text", text: `Phase ${title}.` }] };
    },
  });

  const log = defineTool({
    name: "log",
    description:
      "Called by the workflow prelude's log(): writes a line to the workflow's log. Not for direct use.",
    parameters: anyObject,
    callers: ["tools"],
    replay: "safe",
    execute: async (args, api, context): Promise<ToolExecutionResult> => {
      throwIfStopped(context.abortSignal);

      const call = decodeLog(args);

      if (Option.isNone(call)) {
        return refused("log: arguments are not the prelude's.");
      }

      const { workflowId } = call.value;
      const caller = await runningCaller(api, workflowId, "log", context);

      if (Result.isFailure(caller)) {
        return refused(caller.failure);
      }

      const text = call.value.text.slice(0, LOG_LINE_LIMIT);
      const key = String(api.taskId);

      await api.commit(async (tx) => {
        const ledger = await tx.doc(WorkflowsDoc, api.conversationId);
        const row = ledger.items[workflowId];

        if (row !== undefined && row.log[key] === undefined) {
          row.log[key] = { at: api.now(), text };
        }
      }, context);

      return { output: [{ type: "text", text: "Logged." }] };
    },
  });

  const budget = defineTool({
    name: "budget",
    description:
      "Called by the workflow prelude's budget: reads what the workflow spent. Not for direct use.",
    parameters: anyObject,
    structuredOutputSchema: anyObject,
    callers: ["tools"],
    replay: "safe",
    execute: async (args, api, context): Promise<ToolExecutionResult> => {
      throwIfStopped(context.abortSignal);

      const call = decodeBudget(args);

      if (Option.isNone(call)) {
        return refused("budget: arguments are not the prelude's.");
      }

      const { workflowId } = call.value;
      const caller = await runningCaller(api, workflowId, "budget", context);

      if (Result.isFailure(caller)) {
        return refused(caller.failure);
      }

      const ledger = await api.snapshot(
        WorkflowsDoc,
        api.conversationId,
        context
      );

      const approvals = await api.snapshot(
        Approvals,
        api.conversationId,
        context
      );

      const row = ledger?.items[workflowId];

      const spent =
        row === undefined ? 0 : await spentTokens(api, row, context);

      const records = approvals?.items ?? {};

      const ceiling =
        row === undefined
          ? null
          : effectiveBudget(row, records).budget.maxTokens;

      const stopped = row !== undefined && budgetStopped(row, records);

      const left = ceiling === null ? null : Math.max(0, ceiling - spent);
      const remaining = stopped ? 0 : left;

      return {
        output: [{ type: "text", text: `Spent ${String(spent)} tokens.` }],
        structuredOutput: { spent, remaining },
      };
    },
  });

  return {
    order: ExtensionOrder.workflows,
    extension: defineExtension({
      name: WORKFLOWS_EXTENSION,
      tools: [
        planTool(plan, run),
        begin,
        agent,
        verify,
        approve,
        phase,
        log,
        budget,
      ],
      hooks: [workflowGate(run)],
      tasks: [
        Watch,
        BudgetStopper,
        LaunchWatch,
        budgetPushTask(push ?? NO_BUDGET_PUSH),
      ],
    }),
  };
};
