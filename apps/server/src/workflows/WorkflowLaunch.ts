import { ApprovalId } from "@cairn/protocol/Ids";
import { ThinkingLevel } from "@cairn/protocol/Models";
import type { ModelRef } from "@cairn/protocol/Models";
import { ModelSpec } from "@cairn/protocol/ModelSpecs";
import { Brief, LaunchEdits } from "@cairn/protocol/Policy";
import type { Envelope, RuntimeMode } from "@cairn/protocol/Policy";
import type { Budget } from "@cairn/protocol/Spend";
import type { NodeRefusal } from "@cairn/protocol/Workflows";
import type { ConversationId, Tx } from "@earendil-works/pi-durable";
import { defineTask, LiveDoc } from "@earendil-works/pi-durable";
import { Option, Schema } from "effect";

import {
  UNDECIDED,
  isLaunchRecord,
  cancelRecord,
} from "../approvals/ApprovalLedger.ts";
import { Approvals } from "../brain/CairnDocs.ts";
import type {
  ApprovalPayloadState,
  ApprovalRecord,
  JsonRecord,
} from "../brain/CairnDocs.ts";
import { emit } from "../brain/Events.ts";
import { plainCopy } from "../brain/SubagentDocs.ts";
import type { WorkflowItemState } from "../brain/WorkflowsDoc.ts";
import {
  WorkflowsDoc,
  declineRow,
  NODE_BRIEF_TOOLS,
  launchOf,
} from "../brain/WorkflowsDoc.ts";
import { modelOfSpec, modelText } from "../models/ModelSpecs.ts";
import {
  approveRecord,
  endApprovedRow,
  LaunchRunsDoc,
} from "./WorkflowDocs.ts";
import type {
  BudgetState,
  LaunchRunsState,
  NodeItemState,
} from "./WorkflowDocs.ts";

export const SAMPLE_SIZE = 1;

export const LAUNCH_TTL_MILLIS = 7 * 24 * 60 * 60 * 1000;

export const LAUNCH_TOOL = "workflow_plan";

const decodeEdits = Schema.decodeUnknownOption(LaunchEdits);

const encodeBrief = Schema.encodeSync(Brief);

export const budgetStateOf = (budget: Budget): BudgetState => ({
  maxListMicros: budget.maxListMicros,
  maxTokens: budget.maxTokens,
  maxTurns: budget.maxTurns,
  maxMinutes: budget.maxMinutes,
  planGuard: budget.planGuard === null ? null : { ...budget.planGuard },
  warnAt: budget.warnAt,
});

export const editsOf = (record: ApprovalRecord): Option.Option<LaunchEdits> =>
  record.answer?.launch === null || record.answer?.launch === undefined
    ? Option.none()
    : decodeEdits(record.answer.launch);

export const applyLaunchAnswer = (
  row: WorkflowItemState,
  record: ApprovalRecord
): boolean => {
  if (row.state !== "proposed" || record.status === "pending") {
    return false;
  }

  if (record.status !== "accepted") {
    return declineRow(row, record);
  }

  const at = record.answeredAt ?? record.askedAt;

  approveRecord(
    row,
    record.decidedBy === null ? { kind: "user" } : { ...record.decidedBy },
    at
  );
  row.sample = record.answer?.decision === "accept_sample" ? SAMPLE_SIZE : null;

  for (const edits of Option.toArray(editsOf(record))) {
    row.budget = budgetStateOf(edits.budget);
  }

  return true;
};

const boundRunOf = (
  runs: Readonly<LaunchRunsState>,
  workflowId: string
): Option.Option<number> =>
  Option.fromNullOr(runs.items[workflowId]?.run ?? null);

export const LAUNCH_WATCH_TASK = "cairn.workflow-launch-watch";

export const LaunchWatch = defineTask<
  { workflowId: string },
  { phase: "watch" },
  null
>({
  name: LAUNCH_WATCH_TASK,
  version: 1,
  initial: () => ({ phase: "watch" }),
  phases: {
    watch: async (task, runtime, context) => {
      const { workflowId } = task.input;

      for (;;) {
        // oxlint-disable-next-line no-await-in-loop
        const ledger = await runtime.snapshot(
          WorkflowsDoc,
          runtime.conversationId,
          context
        );

        // oxlint-disable-next-line no-await-in-loop
        const runs = await runtime.snapshot(
          LaunchRunsDoc,
          runtime.conversationId,
          context
        );

        // oxlint-disable-next-line no-await-in-loop
        const live = await runtime.snapshot(
          LiveDoc,
          runtime.conversationId,
          context
        );

        const bound = boundRunOf(runs ?? { items: {} }, workflowId);

        const current = Option.filter(
          Option.fromUndefinedOr(live?.run),
          (each) =>
            Option.exists(Option.fromUndefinedOr(each.first), (first) =>
              Option.contains(bound, first)
            )
        );

        if (
          ledger?.items[workflowId]?.state !== "approved" ||
          Option.isNone(current)
        ) {
          break;
        }

        // oxlint-disable-next-line no-await-in-loop
        await runtime.waitForTask(current.value.taskId, context);
      }

      await runtime.commit(async (tx) => {
        const ledger = await tx.doc(WorkflowsDoc, runtime.conversationId);
        const row = ledger.items[workflowId];

        if (row !== undefined) {
          endApprovedRow(row, "run-stopped", runtime.now());
        }

        return {
          status: "terminal",
          outcome: { status: "completed", result: null },
        };
      }, context);
    },
  },
  abort: async (_task, runtime, context) => {
    await runtime.commit(
      () => ({ status: "terminal", outcome: { status: "aborted" } }),
      context
    );
  },
});

export const launchAnswered = async (
  tx: Tx,
  conversationId: ConversationId,
  record: ApprovalRecord
): Promise<void> => {
  const launch = isLaunchRecord(record) ? launchOf(record) : Option.none();

  if (Option.isNone(launch)) {
    return;
  }

  const ledger = await tx.doc(WorkflowsDoc, conversationId);
  const runs = await tx.doc(LaunchRunsDoc, conversationId);
  const row = ledger.items[launch.value.workflowId];

  if (row === undefined || !applyLaunchAnswer(row, record)) {
    return;
  }

  if (row.state !== "approved") {
    return;
  }

  const at = record.answeredAt ?? record.askedAt;
  const run = boundRunOf(runs, row.id);

  for (const other of Object.values(ledger.items)) {
    const sameRun = Option.exists(run, (own) =>
      Option.contains(boundRunOf(runs, other.id), own)
    );

    if (
      other.id !== row.id &&
      other.scriptHash === row.scriptHash &&
      !sameRun
    ) {
      endApprovedRow(other, "superseded", at);
    }
  }

  if (Option.isSome(run)) {
    await tx.createTask(
      LaunchWatch,
      { workflowId: row.id },
      { ownership: { kind: "conversation" }, conversationId, background: true }
    );
  }
};

const MODE_WIDTH: Readonly<Record<RuntimeMode, number>> = {
  "approval-required": 0,
  "auto-accept-edits": 1,
  auto: 2,
  "full-access": 3,
};

export interface NodeAsk {
  readonly model: ModelRef;
  readonly readonly: boolean;
  readonly mode: RuntimeMode;
  readonly dispatched: number;
}

export interface Outside {
  readonly refusal: NodeRefusal;
  readonly why: string;
}

export const briefWithin = (
  envelope: Envelope,
  node: NodeAsk
): Option.Option<Outside> => {
  if (node.dispatched >= envelope.maxNodes) {
    return Option.some({
      refusal: "node_cap",
      why: `the launch covered ${String(envelope.maxNodes)} node${envelope.maxNodes === 1 ? "" : "s"}, and this is one more`,
    });
  }

  const wanted = modelText(node.model);

  const grants = envelope.models.filter(
    (entry) =>
      entry.arms === "host" &&
      Option.exists(
        modelOfSpec(entry.spec),
        (model) => modelText(model) === wanted
      )
  );

  if (grants.length === 0) {
    return Option.some({
      refusal: "outside_grant",
      why: `the launch did not show model ${wanted}`,
    });
  }

  if (!node.readonly && grants.every((entry) => entry.readonly)) {
    return Option.some({
      refusal: "outside_grant",
      why: `the launch showed ${wanted} reading only, and this node may write`,
    });
  }

  const widest = Math.max(
    ...envelope.modes.map((mode) => MODE_WIDTH[mode]),
    -1
  );

  if (envelope.modes.length > 0 && MODE_WIDTH[node.mode] > widest) {
    return Option.some({
      refusal: "outside_grant",
      why: `the thread now runs in ${node.mode}, wider than the launch granted (${envelope.modes.join(", ")})`,
    });
  }

  return Option.none();
};

export interface NodeBriefInput {
  readonly workflowName: string;
  readonly label: string;
  readonly prompt: string;
  readonly spec: Option.Option<string>;
  readonly effort: Option.Option<string>;
  readonly readonly: boolean;
  readonly mode: RuntimeMode;
  readonly budget: Budget;
  readonly resultSchema: Option.Option<JsonRecord>;
  readonly outside: Option.Option<Outside>;
}

const isThinkingLevel = Schema.is(ThinkingLevel);

const decodeSpec = Schema.decodeOption(ModelSpec);

const cut = (text: string, limit: number) =>
  text.length > limit ? `${text.slice(0, limit - 1)}…` : text;

const COVERED_TASK_LIMIT = 280;

export const nodeBriefPayload = (
  input: NodeBriefInput
): ApprovalPayloadState => {
  const why = Option.match(input.outside, {
    onNone: () =>
      `A node of workflow ${input.workflowName}, covered by its launch's envelope.`,
    onSome: (outside) =>
      `Workflow ${input.workflowName} reached a node its launch did not cover: ${outside.why}. Go runs this one node; Decline skips it, and the script goes on without its result.`,
  });

  const thinking = Option.filter(input.effort, isThinkingLevel);

  return plainCopy(
    encodeBrief(
      Brief.make({
        type: "brief",
        title: cut(
          input.label.trim() === "" ? "Workflow node" : input.label,
          80
        ),
        task: cut(
          input.prompt,
          Option.isNone(input.outside) ? COVERED_TASK_LIMIT : 4096
        ),
        why: cut(why, 4096),
        avoid: [],
        doneWhen: [
          {
            text: "The workflow script accepts the result.",
            judge: { kind: "user" },
          },
        ],
        workspace: "shared",
        base: null,
        writes: [],
        model: Option.getOrNull(Option.flatMap(input.spec, decodeSpec)),
        thinking: Option.getOrNull(thinking),
        mode: input.mode,
        mayCommit: !input.readonly,
        budget: input.budget,
        resultSchema: Option.getOrNull(input.resultSchema),
        wake: "quiet",
        decisions: [],
      })
    )
  );
};

export interface NodeRecordInput {
  readonly id: string;
  readonly toolTaskId: number;
  readonly tool: string;
  readonly summary: string;
  readonly at: number;
  readonly payload: ApprovalPayloadState | null;
  readonly envelope: Option.Option<string>;
}

export const nodeBriefRecord = (input: NodeRecordInput): ApprovalRecord => {
  const accepted = Option.isSome(input.envelope);

  return {
    id: input.id,
    toolTaskId: input.toolTaskId,
    tool: input.tool,
    kind: "brief",
    summary: input.summary,
    status: accepted ? "accepted" : "pending",
    askedAt: input.at,
    expiresAt: input.at + LAUNCH_TTL_MILLIS,
    answeredAt: accepted ? input.at : null,
    run: null,
    executorRequestId: null,
    ...UNDECIDED,
    payload: input.payload,
    answer: accepted
      ? { decision: "accept", answers: null, note: null, launch: null }
      : null,
    decidedBy: Option.match(input.envelope, {
      onNone: () => null,
      onSome: (approvalId) => ({
        kind: "envelope",
        approvalId: ApprovalId.make(approvalId),
      }),
    }),
    reason: accepted ? "Covered by the workflow's launch." : null,
  };
};

export const isNodeBrief = (record: ApprovalRecord): boolean =>
  record.kind === "brief" && NODE_BRIEF_TOOLS.has(record.tool);

export const isWaitingNode = (node: Readonly<NodeItemState>): boolean =>
  node.state === "reserved" &&
  node.conversationId === null &&
  node.briefId !== null;

export const closeWaiting = async (
  tx: Tx,
  conversationId: ConversationId,
  row: WorkflowItemState,
  node: NodeItemState,
  at: number
): Promise<void> => {
  if (!isWaitingNode(node)) {
    return;
  }

  const approvals = await tx.doc(Approvals, conversationId);
  const record = approvals.items[node.briefId ?? ""];

  if (record?.status === "pending") {
    cancelRecord(record, at, "run-stopped");
  }

  node.state = "stopped";
  node.endedAt = at;
  node.error = "stopped while it waited for its own brief";

  await emit(tx, {
    name: "workflow.node.stopped",
    data: { workflowId: row.id, nodeId: node.id, state: node.state },
    at,
    context: Option.none(),
  });
};
