import type {
  Budget,
  CallSite,
  EnvelopeModel,
  LaunchPlan,
  ScriptHash,
  WorkflowEstimate,
} from "@cairn/domain/Types";
import { Option, Predicate } from "effect";
import type { Schema } from "effect";
import type { Html } from "effect/ui/html";

import { RecordLines } from "../../kit/Card.ts";
import {
  classNames,
  FOCUS_RING,
  MEASURED,
  TYPE,
  WEIGHT_STRONG,
} from "../../kit/Classes.ts";
import { Icon } from "../../kit/Icons.ts";
import { budgetText } from "../Describe.ts";

export interface LaunchShown {
  readonly scriptHash: ScriptHash;
  readonly nodeCount: number;
  readonly budget: Budget;
  readonly plan: Option.Option<LaunchPlan>;
}

const tokensShort = (tokens: number): string => {
  if (tokens >= 1_000_000) {
    return `${String(Math.round(tokens / 100_000) / 10)}M`;
  }

  return tokens >= 1000
    ? `${String(Math.round(tokens / 1000))}k`
    : String(tokens);
};

export const nodesText = (count: number, unbounded: boolean): string =>
  unbounded
    ? `At least ${String(count)}; the dry run stopped at its cap, so the count depends on the data`
    : String(count);

export const estimateText = (estimate: WorkflowEstimate): string =>
  estimate.tokensLow === estimate.tokensHigh
    ? `Cost unknown; about ${tokensShort(estimate.tokensHigh)} tokens`
    : `Cost unknown; about ${tokensShort(estimate.tokensLow)} to ${tokensShort(estimate.tokensHigh)} tokens`;

const grantText = (model: EnvelopeModel): string =>
  `${model.spec} (${model.write ? "may write" : "reads only"})`;

export const coversText = (plan: LaunchPlan): string =>
  `Up to ${String(plan.nodeCap)} node${plan.nodeCap === 1 ? "" : "s"} on ${plan.models.map(grantText).join(", ")}`;

const countText = (maxCount: Option.Option<number>): string =>
  Option.match(maxCount, {
    onNone: () => "as often as the data asks",
    onSome: (count) => (count === 1 ? "once" : `up to ${String(count)} times`),
  });

const coverText = (
  site: CallSite,
  models: ReadonlyArray<EnvelopeModel>
): string => {
  if (
    Option.exists(site.model, (spec) =>
      models.every((granted) => granted.spec !== spec)
    )
  ) {
    return "not covered by Go; asks on its own card";
  }

  return site.write ? "may write" : "reads only";
};

export const callSiteText = (
  site: CallSite,
  models: ReadonlyArray<EnvelopeModel>
): string =>
  [
    `line ${String(site.line)}:${String(site.column)}`,
    Option.getOrElse(site.model, () => "the first listed model"),
    ...Option.toArray(site.phase),
    coverText(site, models),
    countText(site.maxCount),
  ].join(" · ");

export const argsText = (
  args: Option.Option<Schema.Json>
): Option.Option<string> =>
  Option.map(
    Option.filter(
      args,
      (given) =>
        !(
          Predicate.isObject(given) &&
          !Array.isArray(given) &&
          Object.keys(given).length === 0
        )
    ),
    (given) => JSON.stringify(given, null, 2)
  );

const callSites = <Msg>(h: Html.H<Msg>, plan: LaunchPlan) =>
  h.div.class("flex min-w-0 flex-col gap-(--space-1-5)", TYPE.small).children(
    h.p.attr("aria-hidden", "true").class("text-ink-3").children("Call sites"),
    h.ul
      .attrs({ "aria-label": "Call sites", "data-slot": "call-sites" })
      .class(
        "flex flex-col gap-(--space-1-5) border-s border-stroke-1 ps-(--space-3)"
      )
      .children(
        plan.callSites.map((site) =>
          h.li
            .key(
              `${String(site.line)}:${String(site.column)}:${Option.getOrElse(site.model, () => "")}`
            )
            .class("flex min-w-0 flex-col")
            .children(
              h.span
                .class("break-words text-ink-1", WEIGHT_STRONG)
                .children(site.label),
              h.span
                .class("break-words text-ink-3", MEASURED)
                .children(callSiteText(site, plan.models))
            )
        )
      )
  );

const argsFold = <Msg>(h: Html.H<Msg>, text: string) =>
  h.details
    .attr("data-slot", "launch-args")
    .class("chat-markdown-details")
    .children(
      h.summary
        .class(classNames("chat-markdown-details-summary", FOCUS_RING))
        .children(
          Icon(h, "ChevronRight", "small"),
          h.span.children("Arguments")
        ),
      h.pre
        .class(
          "chat-markdown-details-body max-h-64 overflow-auto whitespace-pre-wrap break-words",
          TYPE.small,
          MEASURED
        )
        .children(text)
    );

export const LaunchPlanLines = <Msg>(h: Html.H<Msg>, shown: LaunchShown) =>
  Option.match(shown.plan, {
    onNone: () => [
      RecordLines(h, [
        ["Nodes", String(shown.nodeCount)],
        ["Script", shown.scriptHash],
        ["Budget", budgetText(shown.budget)],
      ]),
    ],
    onSome: (plan) => [
      h.p.class("break-words").children(plan.description),
      RecordLines(h, [
        ["Workflow", plan.name],
        ["Nodes", nodesText(shown.nodeCount, plan.unbounded)],
        ["Estimate", estimateText(plan.estimate)],
        ["Budget", budgetText(shown.budget)],
        ["Go covers", coversText(plan)],
        ["Script", shown.scriptHash],
      ]),
      callSites(h, plan),
      ...Option.toArray(
        Option.map(argsText(plan.args), (text) => argsFold(h, text))
      ),
    ],
  });
