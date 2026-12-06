import {
  APPROVALS_DOCUMENT,
  APPROVALS_VERSION,
  ApprovalStatus,
  DEFAULT_RUNTIME_MODE,
  PERMISSIONS_DOCUMENT,
  RuntimeRequestKind,
} from "@cairn/protocol/Policy";
import type {
  ApprovalAnswer,
  ApprovalPayload,
  ApprovalRecord as ApprovalRecordSchema,
  ApprovalsDocument,
  Decider,
  PermissionsDocument,
  RuntimeMode,
} from "@cairn/protocol/Policy";
import type { DocumentState } from "@cairn/protocol/Thread";
import type { JsonValue } from "@earendil-works/chord/json";
import type { ConversationId, Tx } from "@earendil-works/pi-durable";
import {
  defineDoc,
  defineDocFamily,
  defineEntry,
} from "@earendil-works/pi-durable";
import { Option, Predicate, Schema } from "effect";

import { approvalsFromV2 } from "./RolesRetired.ts";

export interface ThreadReceiptState {
  [key: string]: JsonValue;
  conversationId: number;
}

export const ThreadReceipt = defineDocFamily<
  ThreadReceiptState,
  ThreadReceiptState
>({
  kind: "cairn.thread",
  version: 1,
  scope: "session",
  family: true,
  initial: (seed) => ({ conversationId: seed.conversationId }),
  checkpointWhen: () => false,
});

export interface ThreadMetaState {
  [key: string]: JsonValue;
  threadId: string;
  projectId: string;
}

export const ThreadMeta = defineDoc<ThreadMetaState>({
  kind: "cairn.thread-meta",
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  initial: () => ({ threadId: "", projectId: "" }),
  checkpointWhen: () => false,
});

export interface JsonRecord {
  [key: string]: JsonValue;
}

export type ApprovalPayloadState = DocumentState<typeof ApprovalPayload>;

export type ApprovalAnswerState = DocumentState<typeof ApprovalAnswer>;

export type ApprovalRecord = DocumentState<typeof ApprovalRecordSchema>;

export type ApprovalsState = DocumentState<typeof ApprovalsDocument>;

const isJsonRecord = (value: JsonValue | undefined): value is JsonRecord =>
  Predicate.isObject(value) && !Array.isArray(value);

const ApprovalRecordV1 = Schema.Struct({
  id: Schema.String,
  toolTaskId: Schema.Finite,
  tool: Schema.String,
  kind: RuntimeRequestKind,
  summary: Schema.String,
  status: ApprovalStatus,
  askedAt: Schema.Finite,
  expiresAt: Schema.Finite,
  answeredAt: Schema.NullOr(Schema.Finite),
  run: Schema.NullOr(Schema.Literals(["started", "done"])),
  executorRequestId: Schema.NullOr(Schema.String),
});

type ApprovalRecordV1 = typeof ApprovalRecordV1.Type;

const decodeRecordV1 = Schema.decodeUnknownOption(ApprovalRecordV1);

const v1Decider = (record: ApprovalRecordV1): Decider | null => {
  const deciders: Record<ApprovalStatus, Decider | null> = {
    pending: null,
    accepted:
      record.answeredAt === record.askedAt
        ? { kind: "mode", mode: "full-access" }
        : { kind: "user" },
    declined: { kind: "user" },
    revised: { kind: "user" },
    expired: { kind: "expiry" },
    cancelled: { kind: "system", why: "run-stopped" },
  };

  return deciders[record.status];
};

const v1Answer = (record: ApprovalRecordV1): ApprovalAnswerState | null =>
  record.status === "accepted" || record.status === "declined"
    ? {
        decision: record.status === "accepted" ? "accept" : "decline",
        answers: null,
        note: null,
        launch: null,
      }
    : null;

const V1_GAINS = {
  payload: null,
  reason: null,
  route: "user",
  escalatedAt: null,
  supersedes: null,
  started: null,
  briefHash: null,
  mirrorOf: null,
} as const satisfies Partial<ApprovalRecord>;

const fromV1 = (record: ApprovalRecordV1): ApprovalRecord => ({
  ...record,
  ...V1_GAINS,
  answer: v1Answer(record),
  decidedBy: v1Decider(record),
});

const UNREADABLE_SUMMARY_MAX = 500;

const decodeAskedAt = Schema.decodeUnknownOption(
  Schema.Struct({ askedAt: Schema.Finite })
);

const unreadable = (id: string, raw: JsonValue | undefined): ApprovalRecord => {
  const at = Option.match(decodeAskedAt(raw), {
    onNone: () => 0,
    onSome: (kept) => kept.askedAt,
  });

  return {
    id,
    toolTaskId: 0,
    tool: "unknown",
    kind: "tool-call",
    summary:
      `Unreadable record kept at migration: ${JSON.stringify(raw ?? null)}`.slice(
        0,
        UNREADABLE_SUMMARY_MAX
      ),
    status: "cancelled",
    askedAt: at,
    expiresAt: at,
    answeredAt: at,
    run: null,
    executorRequestId: null,
    ...V1_GAINS,
    answer: null,
    decidedBy: { kind: "system", why: "boot" },
  };
};

export const migrateApprovals = (
  value: JsonRecord,
  fromVersion: number
): ApprovalsState => {
  if (fromVersion === 2) {
    return approvalsFromV2(value);
  }

  if (fromVersion !== 1) {
    throw new Error(
      `cairn.approvals has no migration from version ${fromVersion} to ${APPROVALS_VERSION}`
    );
  }

  const items: ApprovalsState["items"] = {};
  const stored = isJsonRecord(value.items) ? value.items : {};

  for (const [id, raw] of Object.entries(stored)) {
    items[id] = Option.match(decodeRecordV1(raw), {
      onNone: () => unreadable(id, raw),
      onSome: fromV1,
    });
  }

  return { items };
};

export const Approvals = defineDoc<ApprovalsState>({
  kind: APPROVALS_DOCUMENT,
  version: APPROVALS_VERSION,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  initial: () => ({ items: {} }),
  migrate: migrateApprovals,
  checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 50,
});

export type PermissionsState = DocumentState<typeof PermissionsDocument>;

export const Permissions = defineDoc<PermissionsState>({
  kind: PERMISSIONS_DOCUMENT,
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  initial: () => ({ mode: DEFAULT_RUNTIME_MODE, allow: [] }),
  checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 20,
});

export const writeMode = async (
  tx: Tx,
  conversationId: ConversationId,
  mode: RuntimeMode
): Promise<void> => {
  const doc = await tx.doc(Permissions, conversationId);

  if (doc.mode !== mode) {
    doc.mode = mode;
  }
};

export const allowTool = async (
  tx: Tx,
  conversationId: ConversationId,
  tool: string
): Promise<void> => {
  const doc = await tx.doc(Permissions, conversationId);

  if (!doc.allow.includes(tool)) {
    doc.allow.push(tool);
  }
};

export type CairnUserData = Readonly<{
  from: string;
  attachments: Array<{ [key: string]: JsonValue }>;
}>;

export const CairnUserEntry = defineEntry<CairnUserData>("cairn.user");

export const CairnCheckpointEntry = defineEntry<{
  ref: string;
  turn: number;
}>("cairn.checkpoint");
