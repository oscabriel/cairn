import { WorkflowLaunch } from "@cairn/protocol/Policy";
import type { DocumentState } from "@cairn/protocol/Thread";
import { WORKFLOWS_DOCUMENT } from "@cairn/protocol/Workflows";
import type {
  WorkflowRecord,
  WorkflowsDocument,
} from "@cairn/protocol/Workflows";
import { defineDoc } from "@earendil-works/pi-durable";
import { Option, Schema } from "effect";

import type { ApprovalRecord } from "./CairnDocs.ts";
import { migrateWorkflows } from "./RolesRetired.ts";

export type WorkflowItemState = DocumentState<typeof WorkflowRecord>;

export type WorkflowsState = DocumentState<typeof WorkflowsDocument>;

export const WorkflowsDoc = defineDoc<WorkflowsState>({
  kind: WORKFLOWS_DOCUMENT,
  version: 2,
  migrate: migrateWorkflows,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  initial: () => ({ items: {} }),
  checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 50,
});

export const declineRow = (
  row: WorkflowItemState,
  record: ApprovalRecord
): boolean => {
  if (row.state !== "proposed") {
    return false;
  }

  const at = record.answeredAt ?? record.askedAt;

  row.state = "declined";
  row.decidedBy = record.decidedBy === null ? null : { ...record.decidedBy };
  row.decidedAt = at;
  row.endedAt = at;

  return true;
};

export const NODE_BRIEF_TOOLS: ReadonlySet<string> = new Set([
  "agent",
  "verify",
]);

const decodeLaunch = Schema.decodeUnknownOption(WorkflowLaunch);

export const launchOf = (
  record: ApprovalRecord
): Option.Option<WorkflowLaunch> =>
  record.payload === null ? Option.none() : decodeLaunch(record.payload);
