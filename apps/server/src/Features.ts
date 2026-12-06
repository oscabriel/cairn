import { ApprovalsFeature } from "./approvals/ApprovalsFeature.ts";
import { AttachmentsFeature } from "./attachments/AttachmentsFeature.ts";
import { ExecutorFeature } from "./executor/ExecutorFeature.ts";
import { ModelsFeature } from "./models/ModelsFeature.ts";
import { PiHostFeature } from "./pi-host/PiHostFeature.ts";
import { PushFeature } from "./push/PushFeature.ts";
import { ReachFeature } from "./reach/ReachFeature.ts";
import { SkillsFeature } from "./skills/SkillsFeature.ts";
import { SubagentsFeature } from "./subagents/SubagentsFeature.ts";
import { UsageFeature } from "./usage/UsageFeature.ts";
import { VerdictsFeature } from "./verdicts/VerdictsFeature.ts";
import { WorkflowsFeature } from "./workflows/WorkflowsFeature.ts";

export const FEATURES = [
  AttachmentsFeature,
  ExecutorFeature,
  ApprovalsFeature,
  SubagentsFeature,
  WorkflowsFeature,
  VerdictsFeature,
  UsageFeature,
  ModelsFeature,
  ReachFeature,
  PiHostFeature,
  SkillsFeature,
  PushFeature,
] as const;

export type Feature = (typeof FEATURES)[number];
