import { NonNegativeInt } from "@cairn/protocol/Ids";
import { MAX_ITEMS_PER_CALL } from "@cairn/protocol/Workflows";
import { Option, Schema } from "effect";

import { PRELUDE_MARK } from "../brain/CodeMode.ts";
import type { WorkflowScript } from "./WorkflowScript.ts";

export const PRELUDE_VERSION = 4;

export const RUNNABLE_PRELUDE_VERSIONS: ReadonlySet<number> = new Set([3, 4]);

export const NODE_TOOLS = [
  "workflow_begin",
  "agent",
  "verify",
  "approve",
  "phase",
  "log",
  "budget",
] as const;

export const TOO_MANY_ITEMS = "Too many items";

export const AGENT_OPTIONS: ReadonlyArray<string> = [
  "label",
  "phase",
  "model",
  "schema",
  "key",
  "readonly",
  "resume",
  "effort",
];

export const BeginCall = Schema.Struct({
  workflowId: Schema.String,
  scriptHash: Schema.String,
  preludeVersion: NonNegativeInt,
});

export type BeginCall = typeof BeginCall.Type;

export const AgentCall = Schema.Struct({
  workflowId: Schema.String,
  prompt: Schema.String,
  site: Schema.OptionFromNullOr(Schema.String),
  label: Schema.OptionFromNullOr(Schema.String),
  phase: Schema.OptionFromNullOr(Schema.String),
  model: Schema.OptionFromNullOr(Schema.String),
  schema: Schema.OptionFromNullOr(Schema.Json),
  key: Schema.OptionFromNullOr(Schema.String),
  readonly: Schema.Boolean,
  resume: Schema.OptionFromNullOr(Schema.String),
  effort: Schema.OptionFromNullOr(Schema.String),
  unknownOptions: Schema.Array(Schema.String),
});

export type AgentCall = typeof AgentCall.Type;

export const VerifyCall = Schema.Struct({
  workflowId: Schema.String,
  result: Schema.Json,
  claim: Schema.OptionFromNullOr(Schema.String),
  site: Schema.OptionFromNullOr(Schema.String),
  label: Schema.OptionFromNullOr(Schema.String),
  phase: Schema.OptionFromNullOr(Schema.String),
  model: Schema.OptionFromNullOr(Schema.String),
});

export type VerifyCall = typeof VerifyCall.Type;

export const ApproveCall = Schema.Struct({
  workflowId: Schema.String,
  summary: Schema.String,
  options: Schema.OptionFromNullOr(Schema.Array(Schema.String)),
});

export type ApproveCall = typeof ApproveCall.Type;

export const ApproveAnswer = Schema.Struct({
  accepted: Schema.Boolean,
  choice: Schema.NullOr(Schema.String),
});

export type ApproveAnswer = typeof ApproveAnswer.Type;

export const PhaseCall = Schema.Struct({
  workflowId: Schema.String,
  title: Schema.String,
});

export type PhaseCall = typeof PhaseCall.Type;

export const LogCall = Schema.Struct({
  workflowId: Schema.String,
  text: Schema.String,
});

export type LogCall = typeof LogCall.Type;

export const BudgetCall = Schema.Struct({ workflowId: Schema.String });

export type BudgetCall = typeof BudgetCall.Type;

export const BudgetReading = Schema.Struct({
  spent: NonNegativeInt,
  remaining: Schema.NullOr(NonNegativeInt),
});

export type BudgetReading = typeof BudgetReading.Type;

export const NodeOutcome = Schema.Struct({
  status: Schema.Literals(["ok", "failed", "stopped", "refused"]),
  value: Schema.Json,
  reason: Schema.NullOr(Schema.String),
  nodeId: Schema.NullOr(Schema.String),
});

export type NodeOutcome = typeof NodeOutcome.Type;

export const isObjectRootSchema = Schema.is(
  Schema.Struct({ type: Schema.Literal("object") })
);

export const PRELUDE_SOURCE = `${PRELUDE_MARK}${PRELUDE_VERSION} */
function __cairnSite() {
  var lines = String(new Error().stack || "").split("\\n");
  for (var i = 0; i < lines.length; i++) {
    var m = /codemode\\.js:(\\d+):(\\d+)/.exec(lines[i]);
    if (m && Number(m[1]) < __cairnPreludeLine) return m[1] + ":" + m[2];
  }
  return null;
}
function __cairnText(value) {
  return value === undefined || value === null ? null : String(value);
}
function __cairnMessage(error) {
  return error && error.message ? String(error.message) : String(error);
}
function __cairnFreeze(value) {
  if (value !== null && typeof value === "object") {
    Object.values(value).forEach(__cairnFreeze);
    Object.freeze(value);
  }
  return value;
}
function __cairnQuiet(promise) {
  var settled = promise.then(function () { return undefined; }, function () { return undefined; });
  __cairnPending.push(settled);
  return settled;
}
async function __cairnRun(body) {
  try {
    return await body();
  } finally {
    await Promise.all(__cairnPending);
  }
}
function __cairnCheckItems(name, items) {
  if (!Array.isArray(items)) throw new TypeError(name + "() takes an array");
  if (items.length > ${MAX_ITEMS_PER_CALL}) {
    throw new RangeError("${TOO_MANY_ITEMS}: " + name + "() takes at most ${MAX_ITEMS_PER_CALL} items and got " + items.length + "; split the list");
  }
}
function __cairnOptions(name, opts) {
  if (opts === undefined || opts === null) return {};
  if (typeof opts !== "object" || Array.isArray(opts)) throw new TypeError(name + "(): options must be an object");
  return opts;
}
async function __cairnAgentFull(prompt, opts) {
  var o = __cairnOptions("agent", opts);
  if (typeof prompt !== "string" || prompt.trim() === "") throw new TypeError("agent(prompt): prompt must be a non-empty string");
  var known = ${JSON.stringify(AGENT_OPTIONS)};
  var call = {
    workflowId: WORKFLOW,
    prompt: prompt,
    site: __cairnSite(),
    label: __cairnText(o.label),
    phase: o.phase === undefined || o.phase === null ? __cairnPhase : String(o.phase),
    model: __cairnText(o.model),
    schema: o.schema === undefined ? null : o.schema,
    key: __cairnText(o.key),
    readonly: o.readonly === true,
    resume: __cairnText(o.resume),
    effort: __cairnText(o.effort),
    unknownOptions: Object.keys(o).filter(function (k) { return known.indexOf(k) === -1; })
  };
  try {
    return await tools.agent(call);
  } catch (error) {
    var reason = __cairnMessage(error);
    return { status: /aborted/.test(reason) ? "stopped" : "failed", value: null, reason: reason, nodeId: null };
  }
}
async function agent(prompt, opts) {
  var outcome = await __cairnAgentFull(prompt, opts);
  return outcome && outcome.status === "ok" ? outcome.value : null;
}
async function verify(result, opts) {
  var o = __cairnOptions("verify", opts);
  try {
    var outcome = await tools.verify({
      workflowId: WORKFLOW,
      result: result === undefined ? null : result,
      claim: __cairnText(o.claim),
      site: __cairnSite(),
      label: __cairnText(o.label),
      phase: o.phase === undefined || o.phase === null ? __cairnPhase : String(o.phase),
      model: __cairnText(o.model)
    });
    if (outcome && outcome.status === "ok") return outcome.value;
    return { verdict: "unverified", reason: outcome ? outcome.reason : null };
  } catch (error) {
    return { verdict: "unverified", reason: __cairnMessage(error) };
  }
}
async function approve(request) {
  var o = __cairnOptions("approve", request);
  try {
    return await tools.approve({
      workflowId: WORKFLOW,
      summary: String(o.summary),
      options: Array.isArray(o.options) ? o.options.map(String) : null
    });
  } catch (error) {
    return null;
  }
}
async function parallel(thunks) {
  __cairnCheckItems("parallel", thunks);
  return await Promise.all(thunks.map(async function (thunk) {
    try {
      return await thunk();
    } catch (error) {
      return null;
    }
  }));
}
async function pipeline(items) {
  var stages = Array.prototype.slice.call(arguments, 1);
  __cairnCheckItems("pipeline", items);
  var taken = items;
  if (SAMPLE !== null && items.length > SAMPLE) {
    taken = items.slice(0, SAMPLE);
    log("Run on " + SAMPLE + " first: pipeline() took " + SAMPLE + " of " + items.length + " items and left the rest.");
  }
  return await Promise.all(taken.map(async function (item, index) {
    var value = item;
    for (var s = 0; s < stages.length; s++) {
      try {
        value = await stages[s](value, item, index);
      } catch (error) {
        return null;
      }
    }
    return value;
  }));
}
function phase(title) {
  __cairnPhase = String(title);
  return __cairnQuiet(tools.phase({ workflowId: WORKFLOW, title: __cairnPhase }));
}
function log(message) {
  return __cairnQuiet(tools.log({ workflowId: WORKFLOW, text: String(message) }));
}
function __cairnBudget(total) {
  return Object.freeze({
    total: total,
    spent: async function () {
      return (await tools.budget({ workflowId: WORKFLOW })).spent;
    },
    remaining: async function () {
      var reading = await tools.budget({ workflowId: WORKFLOW });
      return reading.remaining === null ? Infinity : reading.remaining;
    }
  });
}
`;

export interface PreludeBake {
  readonly workflowId: string;
  readonly sample: Option.Option<number>;
  readonly budgetTokens: Option.Option<number>;
  readonly args: Schema.Json;
}

export const PRELUDE_OPENING =
  "const __cairnBaked = __cairnBake(), WORKFLOW = __cairnBaked.workflowId, SAMPLE = __cairnBaked.sample, __cairnPreludeLine = __cairnBaked.preludeLine, __cairnPending = [], args = __cairnFreeze(__cairnBaked.args), budget = __cairnBudget(__cairnBaked.budgetTokens); let __cairnPhase = null; agent.full = __cairnAgentFull; await tools.workflow_begin(__cairnBaked.begin); return await __cairnRun(async () => {";

const breaks = (text: string) => text.split("\n").length - 1;

export const BAKE_OPENING = "function __cairnBake() {\n  return JSON.parse(";

export const BAKE_CLOSING = ");\n}\n";

const parts = (script: WorkflowScript) => ({
  before: script.source.slice(0, script.exportAt),
  body: script.source.slice(script.exportAt + "export".length),
});

export const preludeLineOf = (script: WorkflowScript): number => {
  const { before, body } = parts(script);

  return breaks(`${before}${body}\n});\n`) + 1;
};

export const rewriteScript = (
  script: WorkflowScript,
  bake: PreludeBake
): string => {
  const { before, body } = parts(script);

  const begin = {
    workflowId: bake.workflowId,
    scriptHash: script.hash,
    preludeVersion: PRELUDE_VERSION,
  };

  const preludeLine = preludeLineOf(script);

  const baked = JSON.stringify({
    workflowId: bake.workflowId,
    sample: Option.getOrNull(bake.sample),
    preludeLine,
    args: bake.args,
    budgetTokens: Option.getOrNull(bake.budgetTokens),
    begin,
  });

  return `${before}${PRELUDE_OPENING}${body}\n});\n${PRELUDE_SOURCE}${BAKE_OPENING}${JSON.stringify(baked)}${BAKE_CLOSING}`;
};
