import type { WorkflowRecord } from "@cairn/protocol/Workflows";
import { Option } from "effect";

import { specText } from "./LaunchCard.ts";
import { dollarsText, tokensShort, tokensText } from "./Meters.ts";
import type { StepsNode, WorkflowGroup } from "./WorkflowSteps.ts";
import { isLiveNodeStatus, workflowTotals } from "./WorkflowSteps.ts";

export const isStoppableWorkflow = (workflow: WorkflowRecord): boolean =>
  workflow.state === "approved" || workflow.state === "running";

export const isStoppableNode = (
  member: StepsNode,
  workflow: WorkflowRecord
): boolean => workflow.state === "running" && isLiveNodeStatus(member.status);

const REFUSAL_WORDS: Readonly<
  Record<NonNullable<StepsNode["node"]["refusal"]>, string>
> = {
  budget_spent: "refused: the budget is spent",
  outside_grant: "refused: outside what Go covered",
  node_cap: "refused: past the node cap",
  no_provider: "refused: its model is not ready",
};

const outcomeOf = (member: StepsNode): Option.Option<string> => {
  const { node } = member;

  if (node.refusal !== null) {
    return Option.some(REFUSAL_WORDS[node.refusal]);
  }

  if (node.error !== null && member.status === "failed") {
    return Option.some(node.error);
  }

  return Option.fromNullOr(node.resultSummary);
};

export const nodeDetailText = (member: StepsNode): string => {
  const { node } = member;

  const level =
    node.thinkingLevel === undefined || node.thinkingLevel === null
      ? ""
      : ` at ${node.thinkingLevel}`;

  const model =
    node.provider === null || node.modelId === null
      ? Option.toArray(Option.map(Option.fromNullOr(node.model), specText))
      : [`${node.provider}/${node.modelId}${level}`];

  const used =
    node.receipt === null ? [] : [tokensText(node.receipt.totalTokens)];

  return [...model, ...used, ...Option.toArray(outcomeOf(member))].join(" · ");
};

export const spentText = (group: WorkflowGroup): string => {
  const totals = workflowTotals(group);
  const { tokens } = totals.spent;

  if (tokens === 0) {
    return "Nothing spent yet";
  }

  const tokenPart = Option.match(totals.tokenBudget, {
    onNone: () => `Spent ${tokensText(tokens)}`,
    onSome: (line) =>
      `Spent ${tokensShort(tokens)} of ${tokensShort(line.limit)} tokens`,
  });

  const dollars = Option.match(totals.listMicros, {
    onNone: () => "cost unknown",
    onSome: (micros) =>
      totals.spent.unpricedTokens > 0
        ? `${dollarsText(micros)} at API list price, some unpriced`
        : `${dollarsText(micros)} at API list price`,
  });

  return `${tokenPart} · ${dollars}`;
};
