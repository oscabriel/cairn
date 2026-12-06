import type { ModelRef, ThinkingLevel } from "@cairn/protocol/Models";
import { ModelCheck } from "@cairn/protocol/ModelSpecs";
import type {
  ApprovalRecord,
  Brief,
  WorkflowLaunch,
} from "@cairn/protocol/Policy";
import type { Budget } from "@cairn/protocol/Spend";
import { Match, Option, Schema } from "effect";

import { RequestBody } from "./PendingRequests.ts";

export const SPAWN_TOOL = "subagent_spawn";

export const modelText = (model: ModelRef): string =>
  `${model.provider}/${model.modelId}`;

export const judgeModelText = (spec: string | null): string =>
  spec ?? "this thread's";

const LEVELS: ReadonlySet<string> = new Set([
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
]);

export const namedSpecText = (spec: string): string => {
  const colon = spec.lastIndexOf(":");
  const tail = colon === -1 ? "" : spec.slice(colon + 1);

  return LEVELS.has(tail) ? `${spec.slice(0, colon)} at ${tail}` : spec;
};

export interface ModelQuestion {
  readonly specs: ReadonlyArray<string>;
}

const namedSpecs = (specs: ReadonlyArray<string>): ReadonlyArray<string> => [
  ...new Set(specs.filter((spec) => spec.trim() !== "")),
];

const questionOf = (
  specs: ReadonlyArray<string>
): Option.Option<ModelQuestion> => {
  const named = namedSpecs(specs);

  return named.length === 0 ? Option.none() : Option.some({ specs: named });
};

export const briefSpec = (brief: Brief): Option.Option<string> =>
  Option.fromNullOr(brief.model);

const launchQuestion = (launch: WorkflowLaunch): Option.Option<ModelQuestion> =>
  questionOf([
    ...launch.callSites.map((site) => site.spec),
    ...launch.envelope.models.map((entry) => entry.spec),
  ]);

export const NODE_BRIEF_TOOLS: ReadonlySet<string> = new Set([
  "agent",
  "verify",
]);

export const modelQuestionOf = (
  record: Pick<ApprovalRecord, "tool">,
  body: RequestBody
): Option.Option<ModelQuestion> =>
  RequestBody.$match(body, {
    Brief: ({ payload }) => {
      if (payload.type === "workflow") {
        return launchQuestion(payload);
      }

      return record.tool === SPAWN_TOOL || NODE_BRIEF_TOOLS.has(record.tool)
        ? questionOf(Option.toArray(briefSpec(payload)))
        : Option.none();
    },
    Approval: () => Option.none(),
    Question: () => Option.none(),
    Criteria: () => Option.none(),
  });

export const LAUNCH_TOOL = "workflow_plan";

export const takesSendBack = (
  record: Pick<ApprovalRecord, "kind" | "tool">,
  body: RequestBody
): boolean =>
  record.kind === "brief" &&
  RequestBody.$is("Brief")(body) &&
  ((record.tool === SPAWN_TOOL && body.payload.type === "brief") ||
    (record.tool === LAUNCH_TOOL && body.payload.type === "workflow"));

export const takesRunOnOne = (body: RequestBody): boolean =>
  RequestBody.$is("Brief")(body) &&
  body.payload.type === "workflow" &&
  (body.payload.nodes.unbounded || body.payload.nodes.count > 1);

export const takesBudgetEdit = (
  record: Pick<ApprovalRecord, "kind" | "tool">,
  body: RequestBody
): boolean =>
  record.kind === "brief" &&
  RequestBody.$is("Brief")(body) &&
  (body.payload.type === "workflow" || record.tool === SPAWN_TOOL);

export const proposedBudgetOf = (payload: Brief | WorkflowLaunch): Budget =>
  payload.type === "workflow" ? payload.envelope.budget : payload.budget;

export interface GoBlock {
  readonly spec: string;
  readonly title: string;
  readonly detail: string;
}

export const Resolution = ModelCheck.fields.resolution.pipe(
  Schema.toTaggedUnion("_tag")
);

type Unresolved = Extract<
  ModelCheck["resolution"],
  { readonly _tag: "Unresolved" }
>;

const NOT_READY_WORDS: Readonly<
  Record<Exclude<Unresolved["reason"], "invalid_spec">, string>
> = {
  unknown_model: "it is not in the model catalog",
  missing_credential: "its provider has no usable credential",
  limited: "its plan limit is reached",
  failing: "its provider is failing",
};

const blockOf = (spec: string, unresolved: Unresolved): GoBlock =>
  Match.value(unresolved.reason).pipe(
    Match.when("invalid_spec", () => ({
      spec,
      title: `Go is blocked: ${spec} is not a model (provider/modelId).`,
      detail: "Send it back for one that names a model, or none.",
    })),
    Match.orElse((reason) => ({
      spec,
      title: `Go is blocked: ${spec} is not ready, as ${NOT_READY_WORDS[reason]}.`,
      detail: "Check again once it is ready, or send it back.",
    }))
  );

export const goBlockOf = (
  checks: ReadonlyArray<ModelCheck>
): Option.Option<GoBlock> =>
  Option.fromUndefinedOr(
    checks.flatMap((check) =>
      Resolution.match(check.resolution, {
        Resolved: () => [],
        Unresolved: (unresolved) => [blockOf(check.spec, unresolved)],
      })
    )[0]
  );

const UNRESOLVED_WORDS: Readonly<Record<Unresolved["reason"], string>> = {
  invalid_spec: "not a model",
  unknown_model: "not in the catalog",
  missing_credential: "no usable credential",
  limited: "at its plan limit",
  failing: "provider failing",
};

export const modelAtText = (
  model: ModelRef,
  level: Option.Option<ThinkingLevel>
): string =>
  Option.match(level, {
    onNone: () => modelText(model),
    onSome: (found) => `${modelText(model)} at ${found}`,
  });

export const runsOnText = (check: ModelCheck): string =>
  Resolution.match(check.resolution, {
    Unresolved: ({ reason }) => `${check.spec}: ${UNRESOLVED_WORDS[reason]}`,
    Resolved: ({ resolved }) =>
      modelAtText(resolved.model, Option.fromNullOr(resolved.thinkingLevel)),
  });

export const runsOnLine = (checks: ReadonlyArray<ModelCheck>): string =>
  checks.map(runsOnText).join("; ");

export const PARENT_MODEL_TEXT = "The parent thread's model";
