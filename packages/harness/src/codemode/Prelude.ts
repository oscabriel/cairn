import { createHash } from "node:crypto";

import {
  APPROVE_STEP_TOOL,
  QUESTION_PAYLOAD_MAX_OPTIONS,
  ScriptHash,
} from "@cairn/domain/Types";
import { Option, Schema } from "effect";

export const PRELUDE_VERSION = 6;

export const PRELUDE_MARK = "const __cairnPreludeVersion = ";

export const MAX_ITEMS_PER_CALL = 4096;

export const TOO_MANY_ITEMS = "Too many items";

export const WORKFLOW_BEGIN = "workflow_begin";
export const NODE_AGENT = "agent";
export const NODE_VERIFY = "verify";
export const NODE_APPROVE = APPROVE_STEP_TOOL;
export const NODE_PHASE = "phase";
export const NODE_LOG = "log";
export const NODE_BUDGET = "budget";
export const NODE_ASK = "ask";

export const ASK_MAX_CHOICES = QUESTION_PAYLOAD_MAX_OPTIONS;

export const ASK_QUESTION_MAX_LENGTH = 3000;

export const ASK_CHOICE_MAX_LENGTH = 200;

export const ASK_TIMEOUT_MAX_MINUTES = 7 * 24 * 60;

export const NODE_TIMEOUT_MAX_MINUTES = 7 * 24 * 60;

export const ASK_DRY_RUN_TEXT = "(dry run: no answer)";

export const NODE_DRY_RUN_ID = "(dry run node)";

export const NODE_TOOLS: ReadonlyArray<string> = [
  WORKFLOW_BEGIN,
  NODE_AGENT,
  NODE_VERIFY,
  NODE_APPROVE,
  NODE_PHASE,
  NODE_LOG,
  NODE_BUDGET,
  NODE_ASK,
];

const META_OPENING = /^\s*export\s+const\s+meta\b/u;

export interface WorkflowSource {
  readonly source: string;
  readonly exportAt: number;
  readonly hash: ScriptHash;
}

export const scriptHash = (source: string): ScriptHash =>
  ScriptHash.make(
    `sha256-${createHash("sha256").update(source).digest("hex")}`
  );

export const workflowSourceOf = (
  source: string
): Option.Option<WorkflowSource> => {
  const opening = META_OPENING.exec(source);

  if (opening === null) {
    return Option.none();
  }

  return Option.some({
    source,
    exportAt: source.indexOf("export"),
    hash: scriptHash(source),
  });
};

export const isWorkflowSource = (source: string): boolean =>
  META_OPENING.test(source);

export const PreludeBake = Schema.Struct({
  workflowId: Schema.String,
  scriptHash: Schema.String,
  args: Schema.Json,
  budgetTokens: Schema.NullOr(Schema.Finite),
  sample: Schema.NullOr(Schema.Finite),
});

export type PreludeBake = typeof PreludeBake.Type;

export const SOURCE_END_FUNCTION = "__cairnSourceEnd";

export const DRY_RUN_FUNCTION = "__cairnDryRun";

export const PRELUDE_SOURCE = `${PRELUDE_MARK}${PRELUDE_VERSION};
function __cairnSite() {
  if (typeof ${DRY_RUN_FUNCTION} === "function" && ${DRY_RUN_FUNCTION}.site !== undefined) return ${DRY_RUN_FUNCTION}.site;
  var frames = String(new Error().stack || "").split("\\n");
  for (var i = 0; i < frames.length; i++) {
    var found = /codemode\\.js:(\\d+):(\\d+)\\)?$/.exec(frames[i]);
    if (found && Number(found[1]) <= ${SOURCE_END_FUNCTION}()) return found[1] + ":" + found[2];
  }
  return null;
}
function __cairnStageFailed(error) {
  if (typeof ${DRY_RUN_FUNCTION} === "function") throw error;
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
    throw new RangeError("${TOO_MANY_ITEMS}: " + name + "() takes at most ${MAX_ITEMS_PER_CALL} items and got " + items.length);
  }
}
function __cairnOptions(name, opts) {
  if (opts === undefined || opts === null) return {};
  if (typeof opts !== "object" || Array.isArray(opts)) throw new TypeError(name + "(): options must be an object");
  return opts;
}
function __cairnAgentCall(prompt, opts) {
  var o = __cairnOptions("agent", opts);
  if (typeof prompt !== "string" || prompt.trim() === "") throw new TypeError("agent(prompt): prompt must be a non-empty string");
  var returns = o.returns === undefined || o.returns === null ? null : o.returns;
  if (returns !== null && (typeof returns !== "object" || Array.isArray(returns))) {
    throw new TypeError("agent(prompt, { returns }): returns must be a JSON Schema object");
  }
  var resume = o.resume === undefined || o.resume === null ? null : o.resume;
  if (resume !== null && (typeof resume !== "string" || resume === "")) {
    throw new TypeError("agent(prompt, { resume }): resume must be the node id agent.try() gave");
  }
  if (resume !== null && o.model !== undefined && o.model !== null) {
    throw new TypeError("agent(prompt, { resume }): a resumed node keeps the model of the node it continues, so drop model");
  }
  var timeout = o.timeoutMinutes === undefined || o.timeoutMinutes === null ? null : o.timeoutMinutes;
  if (timeout !== null && !(typeof timeout === "number" && timeout > 0 && timeout <= ${NODE_TIMEOUT_MAX_MINUTES})) {
    throw new RangeError("agent(prompt, { timeoutMinutes }): timeoutMinutes must be a number of minutes above 0 and at most ${NODE_TIMEOUT_MAX_MINUTES}");
  }
  return {
    workflowId: WORKFLOW,
    site: __cairnSite(),
    prompt: prompt,
    label: __cairnText(o.label),
    phase: o.phase === undefined || o.phase === null ? __cairnPhase : String(o.phase),
    model: __cairnText(o.model),
    returns: returns,
    resume: resume,
    timeoutMinutes: timeout
  };
}
async function __cairnAgentOutcome(prompt, opts) {
  var call = __cairnAgentCall(prompt, opts);
  var dry = typeof ${DRY_RUN_FUNCTION} === "function";
  try {
    var outcome = await tools.${NODE_AGENT}(call);
    if (!outcome) return { status: "failed", value: null, reason: null, node: null };
    var ok = outcome.status === "ok";
    return {
      status: outcome.status,
      value: ok && !(dry && call.returns !== null) ? outcome.value : null,
      reason: outcome.reason === undefined ? null : outcome.reason,
      node: typeof outcome.node === "string" ? outcome.node : dry && ok ? ${JSON.stringify(NODE_DRY_RUN_ID)} : null
    };
  } catch (error) {
    return { status: "failed", value: null, reason: __cairnMessage(error), node: null };
  }
}
async function agent(prompt, opts) {
  var outcome = await __cairnAgentOutcome(prompt, opts);
  return outcome.status === "ok" ? outcome.value : null;
}
async function __cairnAgentTry(prompt, opts) {
  return await __cairnAgentOutcome(prompt, opts);
}
async function verify(result, opts) {
  var o = __cairnOptions("verify", opts);
  try {
    var outcome = await tools.${NODE_VERIFY}({
      workflowId: WORKFLOW,
      result: result === undefined ? null : result,
      claim: __cairnText(o.claim)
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
    var outcome = await tools.${NODE_APPROVE}({ workflowId: WORKFLOW, summary: String(o.summary) });
    return outcome && outcome.status === "ok" ? outcome.value : null;
  } catch (error) {
    return null;
  }
}
function __cairnAsked(request) {
  var o = __cairnOptions("ask", request);
  var question = typeof o.question === "string" ? o.question.trim() : "";
  if (question === "") throw new TypeError("ask({ question }): question must be a non-empty string");
  if (question.length > ${ASK_QUESTION_MAX_LENGTH}) {
    throw new RangeError("ask({ question }): a question takes at most ${ASK_QUESTION_MAX_LENGTH} characters and got " + question.length);
  }
  var given = o.choices === undefined || o.choices === null ? [] : o.choices;
  if (!Array.isArray(given)) throw new TypeError("ask({ choices }): choices must be an array of strings");
  if (given.length > ${ASK_MAX_CHOICES}) {
    throw new RangeError("ask({ choices }): the question card shows at most ${ASK_MAX_CHOICES} choices and got " + given.length);
  }
  var choices = given.map(function (choice) {
    var text = typeof choice === "string" ? choice.trim() : "";
    if (text === "" || text.length > ${ASK_CHOICE_MAX_LENGTH}) {
      throw new TypeError("ask({ choices }): each choice must be a string of 1 to ${ASK_CHOICE_MAX_LENGTH} characters");
    }
    return text;
  });
  var required = o.reasonRequired === undefined || o.reasonRequired === null || o.reasonRequired === false ? [] : o.reasonRequired === true ? choices : o.reasonRequired;
  if (!Array.isArray(required) || !required.every(function (choice) { return choices.indexOf(choice) !== -1; })) {
    throw new TypeError("ask({ reasonRequired }): reasonRequired is true or a list of the question's own choices");
  }
  var timeout = o.timeoutMinutes === undefined || o.timeoutMinutes === null ? null : o.timeoutMinutes;
  if (timeout !== null && !(typeof timeout === "number" && timeout > 0 && timeout <= ${ASK_TIMEOUT_MAX_MINUTES})) {
    throw new RangeError("ask({ timeoutMinutes }): timeoutMinutes must be a number of minutes above 0 and at most ${ASK_TIMEOUT_MAX_MINUTES}");
  }
  return { question: question, choices: choices, reasonFor: required.slice(), timeoutMinutes: timeout };
}
async function ask(request) {
  var asked = __cairnAsked(request);
  if (typeof ${DRY_RUN_FUNCTION} === "function") {
    var first = asked.choices.length > 0 ? asked.choices[0] : null;
    var reason = first !== null && asked.reasonFor.indexOf(first) !== -1 ? ${JSON.stringify(ASK_DRY_RUN_TEXT)} : null;
    return { choice: first, text: first === null ? ${JSON.stringify(ASK_DRY_RUN_TEXT)} : first, reason: reason, decider: "user", at: null };
  }
  try {
    var outcome = await tools.${NODE_ASK}({
      workflowId: WORKFLOW,
      question: asked.question,
      choices: asked.choices,
      reasonFor: asked.reasonFor,
      timeoutMinutes: asked.timeoutMinutes
    });
    return outcome && outcome.status === "ok" ? outcome.value : null;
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
      return __cairnStageFailed(error);
    }
  }));
}
async function pipeline(items) {
  var stages = Array.prototype.slice.call(arguments, 1);
  __cairnCheckItems("pipeline", items);
  var taken = SAMPLE !== null && items.length > SAMPLE ? items.slice(0, SAMPLE) : items;
  return await Promise.all(taken.map(async function (item, index) {
    var value = item;
    for (var s = 0; s < stages.length; s++) {
      try {
        value = await stages[s](value, item, index);
      } catch (error) {
        return __cairnStageFailed(error);
      }
    }
    return value;
  }));
}
function phase(title) {
  __cairnPhase = String(title);
  return __cairnQuiet(tools.${NODE_PHASE}({ workflowId: WORKFLOW, title: __cairnPhase }));
}
function log(message) {
  return __cairnQuiet(tools.${NODE_LOG}({ workflowId: WORKFLOW, text: String(message) }));
}
function __cairnBudget(total) {
  return Object.freeze({
    total: total,
    spent: async function () {
      var outcome = await tools.${NODE_BUDGET}({ workflowId: WORKFLOW });
      return outcome.value.spent;
    },
    remaining: async function () {
      var outcome = await tools.${NODE_BUDGET}({ workflowId: WORKFLOW });
      return outcome.value.remaining === null ? Infinity : outcome.value.remaining;
    }
  });
}
`;

export const PRELUDE_OPENING = `const __cairnBaked = __cairnBake(), WORKFLOW = __cairnBaked.workflowId, SAMPLE = __cairnBaked.sample, __cairnPending = [], args = __cairnFreeze(__cairnBaked.args), budget = __cairnBudget(__cairnBaked.budgetTokens); let __cairnPhase = null; agent.try = __cairnAgentTry; await tools.${
  WORKFLOW_BEGIN
}({ workflowId: WORKFLOW, scriptHash: __cairnBaked.scriptHash, preludeVersion: ${String(
  PRELUDE_VERSION
)} }); return await __cairnRun(async () => {`;

const BAKE_OPENING = "function __cairnBake() {\n  return JSON.parse(";

const BAKE_CLOSING = ");\n}\n";

const lineCount = (text: string): number => text.split("\n").length;

const sourceEnd = (source: string): string =>
  `function ${SOURCE_END_FUNCTION}() {\n  return ${String(lineCount(source))};\n}\n`;

export const rewriteScript = (
  script: WorkflowSource,
  bake: PreludeBake
): string => {
  const before = script.source.slice(0, script.exportAt);
  const body = script.source.slice(script.exportAt + "export".length);
  const baked = JSON.stringify(JSON.stringify(bake));

  return `${before}${PRELUDE_OPENING}${body}\n});\n${PRELUDE_SOURCE}${sourceEnd(script.source)}${BAKE_OPENING}${baked}${BAKE_CLOSING}`;
};

export const DRY_RUN_SOURCE = `function ${DRY_RUN_FUNCTION}(site, call) {
  return function () {
    ${DRY_RUN_FUNCTION}.site = site;
    try {
      return call.apply(this, arguments);
    } finally {
      ${DRY_RUN_FUNCTION}.site = undefined;
    }
  };
}
`;

export interface SourcePosition {
  readonly line: number;
  readonly column: number;
}

export const sourcePositionOf = (
  script: WorkflowSource,
  rewritten: SourcePosition,
  wrapperColumns: number
): SourcePosition => {
  const before = script.source.slice(0, script.exportAt);
  const exportLine = lineCount(before);
  const exportColumn = script.exportAt - before.lastIndexOf("\n");
  const firstLineShift = rewritten.line === 1 ? wrapperColumns : 0;
  const column = rewritten.column - firstLineShift;
  const openingShift =
    rewritten.line === exportLine && column > exportColumn
      ? PRELUDE_OPENING.length - "export".length
      : 0;

  return { line: rewritten.line, column: column - openingShift };
};

export const isRewrittenWorkflow = (source: string): boolean =>
  source.includes(`\n});\n${PRELUDE_MARK}`);
