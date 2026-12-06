import { Schema } from "effect";

import { DisplayText, ProjectId, TrimmedNonEmptyString } from "./Ids.ts";

export const SkillSummary = Schema.Struct({
  name: TrimmedNonEmptyString,
  description: DisplayText,
  source: Schema.Literals(["project", "user"]),
  modelInvocable: Schema.Boolean,
});

export type SkillSummary = typeof SkillSummary.Type;

export const SkillsInput = Schema.Struct({
  projectId: ProjectId,
});

export type SkillsInput = typeof SkillsInput.Type;

export const SkillList = Schema.Struct({
  skills: Schema.Array(SkillSummary),
});

export type SkillList = typeof SkillList.Type;
