import type {
  CallSite,
  Envelope,
  WorkflowEstimate,
  WorkflowLaunch,
} from "@cairn/protocol/Policy";
import { Option, Predicate } from "effect";

import { namedSpecText } from "./BriefGo.ts";
import { dollarsText, tokensShort } from "./Meters.ts";
import { budgetText } from "./PendingCard.ts";
import type { CardLine } from "./PendingCard.ts";

export const nodesText = (nodes: WorkflowLaunch["nodes"]): string =>
  nodes.unbounded ? `At least ${String(nodes.count)}` : String(nodes.count);

const tokenRange = (low: number, high: number): string =>
  tokensShort(low) === tokensShort(high)
    ? tokensShort(high)
    : `${tokensShort(low)} to ${tokensShort(high)}`;

const dollarRange = (low: number, high: number): string =>
  dollarsText(low) === dollarsText(high)
    ? dollarsText(high)
    : `${dollarsText(low)} to ${dollarsText(high)}`;

export const estimateTokensText = (
  estimate: Option.Option<WorkflowEstimate>
): string =>
  Option.match(
    Option.filter(estimate, (found) => found.tokensHigh > 0),
    {
      onNone: () => "Tokens unknown",
      onSome: (found) =>
        `about ${tokenRange(found.tokensLow, found.tokensHigh)} tokens`,
    }
  );

export const estimateCostText = (
  estimate: Option.Option<WorkflowEstimate>
): string =>
  Option.match(
    Option.filter(estimate, (found) => found.tokensHigh > 0),
    {
      onNone: () => "Cost unknown",
      onSome: (found) =>
        found.listMicrosLow === null || found.listMicrosHigh === null
          ? "Cost unknown (a model it runs on has no list price)"
          : `${dollarRange(found.listMicrosLow, found.listMicrosHigh)} at API list price`,
    }
  );

export const estimateText = (
  estimate: Option.Option<WorkflowEstimate>
): string =>
  Option.isNone(Option.filter(estimate, (found) => found.tokensHigh > 0))
    ? "No estimate yet: cost unknown"
    : `${estimateCostText(estimate)}; ${estimateTokensText(estimate)}`;

export const coversText = (envelope: Envelope): string =>
  `Up to ${String(envelope.maxNodes)} node${envelope.maxNodes === 1 ? "" : "s"}, ${String(envelope.maxConcurrent)} at once`;

export const specText = (spec: string): string => namedSpecText(spec);

const grantText = (entry: Envelope["models"][number]): string =>
  `${specText(entry.spec)}, ${entry.readonly ? "reads only" : "may write"}`;

export const grantsText = (envelope: Envelope): string =>
  envelope.models.length === 0
    ? "No models"
    : `Any node may run on ${envelope.models.map(grantText).join("; ")}`;

export const launchNumbers = (
  launch: WorkflowLaunch
): ReadonlyArray<CardLine> => {
  const lines: Array<CardLine> = [
    ["Nodes", nodesText(launch.nodes)],
    ["Estimate", estimateText(Option.fromNullOr(launch.estimate))],
    ["Budget", budgetText(launch.envelope.budget)],
    ["Go covers", coversText(launch.envelope)],
    ["Models", grantsText(launch.envelope)],
  ];

  if (launch.phases.length > 0) {
    lines.push([
      "Phases",
      launch.phases.map((phase) => phase.title).join(", "),
    ]);
  }

  return lines;
};

export interface CallSiteRow {
  readonly label: string;
  readonly model: string;
  readonly detail: string;
}

const countText = (maxCount: CallSite["maxCount"]): string => {
  if (maxCount === null) {
    return "depends on the data";
  }

  return maxCount === 1 ? "once" : `up to ${String(maxCount)}`;
};

export const callSiteRows = (
  launch: WorkflowLaunch
): ReadonlyArray<CallSiteRow> =>
  launch.callSites.map((site) => {
    const parts = [
      specText(site.spec),
      site.readonly ? "reads only" : "writes",
      countText(site.maxCount),
    ];

    if (site.phase !== null) {
      parts.unshift(site.phase);
    }

    return {
      label: site.label.trim() === "" ? "Node" : site.label,
      model: specText(site.spec),
      detail: parts.join(" · "),
    };
  });

export const argsText = (
  args: WorkflowLaunch["args"]
): Option.Option<string> => {
  if (
    args === null ||
    (Predicate.isObject(args) &&
      !Array.isArray(args) &&
      Object.keys(args).length === 0)
  ) {
    return Option.none();
  }

  return Option.some(JSON.stringify(args, null, 2));
};
