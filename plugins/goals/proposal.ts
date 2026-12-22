import type { ModelChoice } from "@earendil-works/pi-roam/v1/harness";

import type { Criterion, Goal, Proposal } from "./contract.ts";
import { CRITERIA_MAX } from "./contract.ts";

export const problemWith = (
  { criteria }: Proposal,
  {
    judge,
    own,
  }: { readonly judge: ModelChoice | null; readonly own: string | undefined }
): string | undefined => {
  if (criteria.length === 0 || criteria.length > CRITERIA_MAX) {
    return `A goal has 1 to ${CRITERIA_MAX} criteria.`;
  }

  if (new Set(criteria.map(({ id }) => id)).size !== criteria.length) {
    return "Each criterion needs an id of its own.";
  }

  if (
    criteria.some(
      (each) => each.judge.kind === "command" && each.judge.argv.length === 0
    )
  ) {
    return "A command criterion needs a command.";
  }

  if (!criteria.some((each) => each.judge.kind === "model")) {
    return undefined;
  }

  if (judge === null) {
    return "No judge model is chosen. Ask the person to choose one under Goals, or let a command or the person decide.";
  }

  return judge.model === own
    ? "The judge model is the model you run on, so it would judge its own work. Ask the person to choose another under Goals, or let a command or the person decide."
    : undefined;
};

const WHO: Readonly<Record<Criterion["judge"]["kind"], string>> = {
  user: "the person decides",
  model: "another model decides",
  command: "a command decides",
};

const verdictText = ({ verdict }: Criterion): string => {
  if (verdict === null) {
    return "not checked";
  }

  const how = verdict.met ? "met" : "not met";

  return verdict.evidence === ""
    ? how
    : `${how}: ${verdict.evidence.slice(0, 300)}`;
};

export const goalText = (goal: Goal): string =>
  [
    `Goal: ${goal.objective}`,
    ...goal.criteria.map(
      (each) =>
        `- ${each.id} (${WHO[each.judge.kind]}): ${each.text} [${verdictText(each)}]`
    ),
    ...(goal.paused ? ["The person paused this goal."] : []),
    "You never decide whether a criterion is met. Ask for a check when you think one is.",
  ].join("\n");
