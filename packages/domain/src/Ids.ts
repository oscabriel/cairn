import { Schema } from "effect";

const OpaqueId = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/u)
);

export const ProjectId = OpaqueId.pipe(Schema.brand("ProjectId"));

export type ProjectId = typeof ProjectId.Type;

export const ThreadId = OpaqueId.pipe(Schema.brand("ThreadId"));

export type ThreadId = typeof ThreadId.Type;

export const ApprovalId = OpaqueId.pipe(Schema.brand("ApprovalId"));

export type ApprovalId = typeof ApprovalId.Type;

export const WorkflowId = OpaqueId.pipe(Schema.brand("WorkflowId"));

export type WorkflowId = typeof WorkflowId.Type;

export const NodeId = OpaqueId.pipe(Schema.brand("NodeId"));

export type NodeId = typeof NodeId.Type;

export const AccountId = OpaqueId.pipe(Schema.brand("AccountId"));

export type AccountId = typeof AccountId.Type;

export const DeviceId = OpaqueId.pipe(Schema.brand("DeviceId"));

export type DeviceId = typeof DeviceId.Type;

export const BrainId = OpaqueId.pipe(Schema.brand("BrainId"));

export type BrainId = typeof BrainId.Type;

export const CriterionId = OpaqueId.pipe(Schema.brand("CriterionId"));

export type CriterionId = typeof CriterionId.Type;

export const RunId = OpaqueId.pipe(Schema.brand("RunId"));

export type RunId = typeof RunId.Type;

export const JudgeRunId = OpaqueId.pipe(Schema.brand("JudgeRunId"));

export type JudgeRunId = typeof JudgeRunId.Type;

export const AttachmentId = OpaqueId.pipe(Schema.brand("AttachmentId"));

export type AttachmentId = typeof AttachmentId.Type;

export const ScheduledTaskId = OpaqueId.pipe(Schema.brand("ScheduledTaskId"));

export type ScheduledTaskId = typeof ScheduledTaskId.Type;

export const BRAIN_KEY = "brain" as const;

export const BrainSingletonKey = Schema.Literal(BRAIN_KEY);

export type BrainSingletonKey = typeof BrainSingletonKey.Type;
