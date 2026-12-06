import { DEFAULT_RUNTIME_MODE } from "@cairn/protocol/Policy";
import {
  CHILD_DOCUMENT,
  ESCALATIONS_DOCUMENT,
  SUBAGENTS_DOCUMENT,
} from "@cairn/protocol/Subagents";
import type {
  ChildDocument,
  EscalationsDocument,
  RunMark,
  SettlementMark,
  SubagentQuestionState,
  SubagentRecord,
  SubagentsDocument,
} from "@cairn/protocol/Subagents";
import type { DocumentState, PlainJson } from "@cairn/protocol/Thread";
import type { JsonValue } from "@earendil-works/chord/json";
import { copyJson } from "@earendil-works/chord/json";
import type { ConversationId, Tx } from "@earendil-works/pi-durable";
import { defineDoc } from "@earendil-works/pi-durable";
import { Option, Predicate } from "effect";
import type { Schema } from "effect";

import { migrateSubagents } from "./RolesRetired.ts";

export interface JsonRecord {
  [key: string]: JsonValue;
}

export type SettlementMarkState = DocumentState<typeof SettlementMark>;

export type RunMarkState = DocumentState<typeof RunMark>;

export const markInputs = (
  item: SubagentItemState,
  mark: RunMarkState
): ReadonlyArray<string> =>
  mark.phase === "nudge"
    ? mark.inputs
    : (item.settlements.find((settled) => settled.seq === mark.seq)?.inputs ??
      []);

export type SubagentItemState = DocumentState<typeof SubagentRecord>;

export const isJsonRecord = (
  value: JsonValue | undefined
): value is JsonRecord => Predicate.isObject(value) && !Array.isArray(value);

export const jsonRecordOf = (value: Schema.Json): JsonRecord | null => {
  const copied = copyJson(value);

  return isJsonRecord(copied) ? copied : null;
};

export const plainCopy = <T>(value: T): PlainJson<T> =>
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion
  copyJson(value) as PlainJson<T>;

export type SubagentsState = DocumentState<typeof SubagentsDocument>;

export const SubagentsDoc = defineDoc<SubagentsState>({
  kind: SUBAGENTS_DOCUMENT,
  version: 2,
  migrate: migrateSubagents,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  initial: () => ({ items: {} }),
  checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 50,
});

export interface SubagentParentsState {
  [key: string]: JsonValue;
  parents: { [conversationId: string]: boolean };
}

export const SubagentParentsDoc = defineDoc<SubagentParentsState>({
  kind: "cairn.subagent-parents",
  version: 1,
  scope: "session",
  initial: () => ({ parents: {} }),
  checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 50,
});

export type ChildState = DocumentState<typeof ChildDocument>;

export const ChildDoc = defineDoc<ChildState>({
  kind: CHILD_DOCUMENT,
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  initial: () => ({
    key: "",
    parentThreadId: "",
    parentConversationId: 0,
    rootThreadId: "",
    depth: 1,
    briefApprovalId: "",
    resultSchema: null,
    attempts: 0,
    report: null,
    permissionMode: DEFAULT_RUNTIME_MODE,
  }),
  checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 20,
});

export type EscalationsState = DocumentState<typeof EscalationsDocument>;

export const EscalationsDoc = defineDoc<EscalationsState>({
  kind: ESCALATIONS_DOCUMENT,
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  initial: () => ({ items: {} }),
  checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 50,
});

export interface WakeHoldState {
  [key: string]: JsonValue;
  held: boolean;
  afterRun: number | null;
}

export const WakeHoldDoc = defineDoc<WakeHoldState>({
  kind: "cairn.wake-hold",
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  initial: () => ({ held: false, afterRun: null }),
  checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 20,
});

export const isLinked = (
  child: Readonly<ChildState> | undefined
): child is Readonly<ChildState> =>
  child !== undefined && child.parentConversationId > 0;

export const markQuestion = async (
  tx: Tx,
  parentConversationId: ConversationId,
  childConversationId: ConversationId,
  approvalId: string,
  state: SubagentQuestionState,
  at: Option.Option<number>
): Promise<void> => {
  const link = await tx.doc(ChildDoc, childConversationId);

  if (!isLinked(link)) {
    return;
  }

  const registry = await tx.doc(SubagentsDoc, parentConversationId);
  const item = registry.items[link.key];

  const escalated =
    (item?.questions[approvalId]?.escalatedAt ?? null) !== null ||
    Option.isSome(at);

  const ends = state === "answered" || state === "cancelled";

  if (
    item !== undefined &&
    (!ends || item.questions[approvalId] !== undefined)
  ) {
    item.questions[approvalId] = {
      state,
      escalatedAt: Option.getOrElse(
        at,
        () => item.questions[approvalId]?.escalatedAt ?? null
      ),
    };
  }

  if (escalated && (state === "answered" || state === "cancelled")) {
    const index = await tx.doc(EscalationsDoc, parentConversationId);
    const entry = index.items[approvalId];

    if (entry?.status === "open") {
      entry.status = "resolved";
    }
  }
};
