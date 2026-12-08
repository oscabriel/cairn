import { Schema } from "effect";

import { ApprovalState, SubagentId, ThreadId } from "./SpikeModel.ts";
import { CrashPoint } from "./SpikePiHarness.ts";

export const LINE_PREFIX = "kill-gate:";

export const DATA_DIR_VARIABLE = "KILL_GATE_DATA_DIR";

export const CRASH_AT_VARIABLE = "KILL_GATE_CRASH_AT";

export const PAUSE_AT_VARIABLE = "KILL_GATE_PAUSE_AT";

export const PORT_VARIABLE = "KILL_GATE_PORT";

export const BOUNDARY_LOG = "boundaries.log";

export const SubagentOutcome = Schema.Literals(["answered", "failed"]);

export const WorkerRequest = Schema.Union([
  Schema.TaggedStruct("Converse", { command: Schema.String }),
  Schema.TaggedStruct("Tasks", {}),
  Schema.TaggedStruct("Task", { taskId: Schema.Int }),
  Schema.TaggedStruct("Abort", { taskId: Schema.Int }),
  Schema.TaggedStruct("ApprovalOf", { approvalId: Schema.String }),
  Schema.TaggedStruct("ThreadOf", { threadId: ThreadId }),
  Schema.TaggedStruct("StartSubagent", {
    key: SubagentId,
    threadId: ThreadId,
    task: Schema.String,
  }),
  Schema.TaggedStruct("SubagentStatus", { key: SubagentId }),
  Schema.TaggedStruct("SignalSubagent", {
    key: SubagentId,
    outcome: SubagentOutcome,
  }),
  Schema.TaggedStruct("SubagentResult", { key: SubagentId }),
  Schema.TaggedStruct("Resume", {}),
  Schema.TaggedStruct("Revoke", { deviceId: Schema.String }),
]);
export type WorkerRequest = typeof WorkerRequest.Type;

export const Envelope = Schema.Struct({
  id: Schema.Int,
  request: WorkerRequest,
});

export const PiTask = Schema.Struct({
  id: Schema.Int,
  kind: Schema.String,
  status: Schema.String,
  restarts: Schema.Int,
  conversationId: Schema.String,
  outcome: Schema.optionalKey(Schema.String),
});
export type PiTask = typeof PiTask.Type;

export const Conversed = Schema.Struct({
  conversationId: Schema.String,
  threadId: ThreadId,
});

export const ApprovalSummary = Schema.Struct({
  requested: Schema.Boolean,
  state: Schema.optionalKey(ApprovalState),
});

export const ThreadSummary = Schema.Struct({
  allow: Schema.Array(Schema.String),
  activity: Schema.String,
});

export const SubagentDone = Schema.Struct({
  childThreadId: ThreadId,
  outcome: SubagentOutcome,
});

export const WorkerLine = Schema.Union([
  Schema.TaggedStruct("Ready", {
    pid: Schema.Int,
    port: Schema.Int,
    pairingCode: Schema.String,
  }),
  Schema.TaggedStruct("Boundary", { point: CrashPoint }),
  Schema.TaggedStruct("Reply", { id: Schema.Int, value: Schema.Unknown }),
  Schema.TaggedStruct("Failed", { id: Schema.Int, message: Schema.String }),
]);
export type WorkerLine = typeof WorkerLine.Type;

export const encodeLine = (line: WorkerLine) =>
  `${LINE_PREFIX}${JSON.stringify(line)}\n`;

export const decodeLine = Schema.decodeUnknownOption(
  Schema.fromJsonString(WorkerLine)
);

export const decodeEnvelope = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Envelope)
);
