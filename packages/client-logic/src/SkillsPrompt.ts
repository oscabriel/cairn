import type { SkillSummary } from "@cairn/protocol/Skills";

const PREAMBLE_CHARS = 380;

const PER_SKILL_CHARS = 70 + 60;

export const skillsPromptTokens = (
  skills: ReadonlyArray<SkillSummary>
): number => {
  const invocable = skills.filter((skill) => skill.modelInvocable);

  if (invocable.length === 0) {
    return 0;
  }

  const chars = invocable.reduce(
    (total, skill) =>
      total + PER_SKILL_CHARS + skill.name.length + skill.description.length,
    PREAMBLE_CHARS
  );

  return Math.round(chars / 4);
};
