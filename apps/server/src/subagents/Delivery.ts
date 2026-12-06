import { createHash } from "node:crypto";

import { ConversationId, TaskId, ThreadId } from "@cairn/protocol/Ids";
import { SubagentCheck } from "@cairn/protocol/Subagents";
import type {
  SubagentSettlement,
  SubagentStatus,
} from "@cairn/protocol/Subagents";
import type { DocumentState } from "@cairn/protocol/Thread";
import type {
  ConversationId as PiConversationId,
  Tx,
} from "@earendil-works/pi-durable";
import { Option, Schema } from "effect";

import { RUN_TASK } from "../brain/CommitFeed.ts";
import { piConversationId, piTaskId } from "../brain/PiIds.ts";
import { WakeHoldDoc } from "../brain/SubagentDocs.ts";
import type {
  SubagentItemState,
  SubagentsState,
} from "../brain/SubagentDocs.ts";
import { EscalationWhy } from "../brain/SubagentText.ts";

export const conversationOf = (id: number): PiConversationId =>
  piConversationId(ConversationId.make(id));

export const taskOf = (id: number) => piTaskId(TaskId.make(id));

const newestRun = async (tx: Tx, conversationId: PiConversationId) => {
  const page = await tx.scanTasks(
    { conversationId, kind: RUN_TASK, order: "descending" },
    1
  );

  return page.items[0];
};

export const parentHalt = async (
  tx: Tx,
  conversationId: PiConversationId
): Promise<Option.Option<string>> => {
  const last = await newestRun(tx, conversationId);

  if (
    last !== undefined &&
    last.state.status === "terminal" &&
    last.state.outcome.status !== "completed"
  ) {
    return Option.some(EscalationWhy.parentStopped);
  }

  const hold = await tx.doc(WakeHoldDoc, conversationId);

  return hold.held && hold.afterRun === (last?.id ?? null)
    ? Option.some(EscalationWhy.parentStopped)
    : Option.none();
};

export const holdWakes = async (
  tx: Tx,
  conversationId: PiConversationId,
  stopped: Option.Option<number>
): Promise<void> => {
  const last = await newestRun(tx, conversationId);
  const hold = await tx.doc(WakeHoldDoc, conversationId);

  hold.held = true;
  hold.afterRun = Option.getOrElse(stopped, () => last?.id ?? null);
};

export const parentHalted = async (
  tx: Tx,
  conversationId: PiConversationId
): Promise<boolean> => Option.isSome(await parentHalt(tx, conversationId));

const hex = (value: number, width: number) =>
  value.toString(16).padStart(width, "0").slice(-width);

export const childThreadIdOf = (
  at: number,
  parent: PiConversationId,
  approvalId: string
): ThreadId => {
  const time = hex(at, 12);

  const tail = createHash("sha256")
    .update(`${parent}:${approvalId}`)
    .digest("hex")
    .slice(0, 18);

  return ThreadId.make(
    `${time.slice(0, 8)}-${time.slice(8, 12)}-7${tail.slice(0, 3)}-8${tail.slice(3, 6)}-${tail.slice(6, 18)}`
  );
};

export type SettlementState = DocumentState<typeof SubagentSettlement>;

const decodeCheck = Schema.decodeUnknownOption(SubagentCheck);

export const settlementOf = (state: SettlementState): SubagentSettlement => ({
  subagent: ThreadId.make(state.subagent),
  seq: state.seq,
  outcome: state.outcome,
  summary: state.summary,
  divergence: state.divergence,
  payload: state.payload,
  commit: state.commit,
  branch: state.branch,
  turns: { thisRun: state.turns.thisRun, total: state.turns.total },
  error: state.error,
  usageLimit: state.usageLimit,
  ...Option.match(decodeCheck(state.check), {
    onNone: () => ({}),
    onSome: (check) => ({ check }),
  }),
});

export const itemOfChild = (
  registry: Readonly<SubagentsState>,
  childThreadId: string
): SubagentItemState | undefined =>
  Object.values(registry.items).find((item) => item.threadId === childThreadId);

export const setStatus = (item: SubagentItemState, status: SubagentStatus) => {
  if (item.status !== status) {
    item.status = status;
  }
};
