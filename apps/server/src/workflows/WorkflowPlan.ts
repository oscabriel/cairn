import { DisplayText } from "@cairn/protocol/Ids";
import { ThinkingLevel } from "@cairn/protocol/Models";
import type { ModelRef } from "@cairn/protocol/Models";
import { ModelSpec } from "@cairn/protocol/ModelSpecs";
import { CallSite, Envelope, WorkflowLaunch } from "@cairn/protocol/Policy";
import type {
  NodeArms,
  RuntimeMode,
  WorkflowEstimate,
} from "@cairn/protocol/Policy";
import type { Budget } from "@cairn/protocol/Spend";
import { WIRE_STRING_LIMIT_BYTES } from "@cairn/protocol/Thread";
import {
  MAX_CONCURRENT_NODES,
  MAX_WORKFLOW_NODES,
} from "@cairn/protocol/Workflows";
import { CodemodeSandbox } from "@earendil-works/pi-codemode";
import type { CodemodeResult, CodemodeTool } from "@earendil-works/pi-codemode";
import {
  Array as Arr,
  Context,
  Effect,
  Layer,
  Option,
  Predicate,
  Schema,
} from "effect";

import {
  modelOfSpec,
  modelText,
  parseModelSpec,
  specOf,
} from "../models/ModelSpecs.ts";
import {
  AgentCall,
  ApproveCall,
  isObjectRootSchema,
  preludeLineOf,
  rewriteScript,
  TOO_MANY_ITEMS,
  VerifyCall,
} from "./Prelude.ts";
import type { ApproveAnswer, NodeOutcome } from "./Prelude.ts";
import {
  parseWorkflowScript,
  resolveRecipe,
  WorkflowRefusal,
} from "./WorkflowScript.ts";
import type { WorkflowScript } from "./WorkflowScript.ts";

export class DryRunUnavailable extends Schema.TaggedError<DryRunUnavailable>()(
  "DryRunUnavailable",
  {
    message: Schema.String,
    cause: Schema.Defect(),
  }
) {}

export interface DryRunLimits {
  readonly nodeCap: number;
  readonly callCap: number;
  readonly timeoutMs: number;
  readonly memoryLimitBytes: number;
}

export const DryRunLimits = Context.Reference<DryRunLimits>(
  "cairn/server/workflows/WorkflowPlan/DryRunLimits",
  {
    defaultValue: () => ({
      nodeCap: MAX_WORKFLOW_NODES,
      callCap: 20 * MAX_WORKFLOW_NODES,
      timeoutMs: 10_000,
      memoryLimitBytes: 64 * 1024 * 1024,
    }),
  }
);

export interface PlanInput {
  readonly args: Schema.Json;
  readonly budget: Budget;
  readonly sample: Option.Option<number>;
  readonly threadModel: Option.Option<ThreadModel>;
}

export interface ThreadModel {
  readonly model: ModelRef;
  readonly thinkingLevel: Option.Option<ThinkingLevel>;
}

export const threadSpecOf = (thread: ThreadModel): string =>
  specOf(thread.model, thread.thinkingLevel);

export interface DryRun {
  readonly script: WorkflowScript;
  readonly callSites: ReadonlyArray<CallSite>;
  readonly nodes: { readonly count: number; readonly unbounded: boolean };
  readonly sitesComplete: boolean;
  readonly byModel: ReadonlyArray<{
    readonly model: ModelRef;
    readonly count: number;
  }>;
  readonly undeclaredPhases: ReadonlyArray<string>;
  readonly output: ReadonlyArray<string>;
}

export interface NodeHistory {
  readonly model: ModelRef;
  readonly totalTokens: number;
  readonly listMicros: Option.Option<number>;
}

export const historyTokens = (receipt: {
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
  readonly totalTokens: number;
}): number =>
  Math.max(
    receipt.totalTokens,
    receipt.input + receipt.output + receipt.cacheRead + receipt.cacheWrite
  );

export const HISTORY_WINDOW = 20;

export const FALLBACK_NODE_TOKENS = { low: 100_000, high: 1_000_000 } as const;

export const LARGE_WORKFLOW = { nodes: 25, tokens: 15_000_000 } as const;

export interface LaunchInput {
  readonly workflowId: string;
  readonly scriptRef: string;
  readonly args: Schema.Json;
  readonly budget: Budget;
  readonly estimate: Option.Option<WorkflowEstimate>;
  readonly maxNodes: Option.Option<number>;
  readonly modes: ReadonlyArray<RuntimeMode>;
  readonly writes: ReadonlyArray<string>;
}

const decodeAgentCall = Schema.decodeUnknownOption(AgentCall);

const decodeVerifyCall = Schema.decodeUnknownOption(VerifyCall);

const decodeApproveCall = Schema.decodeUnknownOption(ApproveCall);

const decodeModelSpec = Schema.decodeUnknownOption(ModelSpec);

const decodeCallSites = Schema.decodeUnknownEffect(Schema.Array(CallSite));

const isThinkingLevel = Schema.is(ThinkingLevel);

const isDisplayText = Schema.is(DisplayText);

const ARMS: NodeArms = "host";

const LABEL_MAX = 80;

const PHASE_TITLE_MAX = 120;

const NO_ANSWER = "(dry run: no answer)";

interface SchemaNode {
  readonly const?: Schema.Json;
  readonly default?: Schema.Json;
  readonly enum?: ReadonlyArray<Schema.Json>;
  readonly examples?: ReadonlyArray<Schema.Json>;
  readonly anyOf?: ReadonlyArray<SchemaNode>;
  readonly oneOf?: ReadonlyArray<SchemaNode>;
  readonly type?: string | ReadonlyArray<string>;
  readonly properties?: { readonly [key: string]: SchemaNode };
  readonly items?: SchemaNode;
  readonly minItems?: number;
  readonly minimum?: number;
  readonly title?: string;
}

const SchemaNode: Schema.Codec<SchemaNode> = Schema.Struct({
  const: Schema.optionalKey(Schema.Json),
  default: Schema.optionalKey(Schema.Json),
  enum: Schema.optionalKey(Schema.Array(Schema.Json)),
  examples: Schema.optionalKey(Schema.Array(Schema.Json)),
  anyOf: Schema.optionalKey(Schema.Array(Schema.suspend(() => SchemaNode))),
  oneOf: Schema.optionalKey(Schema.Array(Schema.suspend(() => SchemaNode))),
  type: Schema.optionalKey(
    Schema.Union([Schema.String, Schema.Array(Schema.String)])
  ),
  properties: Schema.optionalKey(
    Schema.Record(
      Schema.String,
      Schema.suspend(() => SchemaNode)
    )
  ),
  items: Schema.optionalKey(Schema.suspend(() => SchemaNode)),
  minItems: Schema.optionalKey(Schema.Finite),
  minimum: Schema.optionalKey(Schema.Finite),
  title: Schema.optionalKey(Schema.String),
});

const decodeSchemaNode = Schema.decodeUnknownOption(SchemaNode);

const typeOf = (node: SchemaNode) =>
  Predicate.isString(node.type)
    ? node.type
    : node.type?.find((entry) => entry !== "null");

const stubOfType = (
  node: SchemaNode,
  depth: number,
  stubOf: (inner: SchemaNode, depth: number) => Schema.Json
): Schema.Json => {
  switch (typeOf(node) ?? "null") {
    case "object": {
      return Object.fromEntries(
        Object.entries(node.properties ?? {}).map(([key, property]) => [
          key,
          stubOf(property, depth + 1),
        ])
      );
    }

    case "array": {
      const count = Math.min(3, Math.max(1, Math.floor(node.minItems ?? 1)));
      const { items } = node;

      return Arr.makeBy(count, () =>
        items === undefined ? null : stubOf(items, depth + 1)
      );
    }

    case "string": {
      return "(dry run)";
    }

    case "integer":
    case "number": {
      return node.minimum ?? 0;
    }

    case "boolean": {
      return false;
    }

    default: {
      return null;
    }
  }
};

const stubOf = (node: SchemaNode, depth: number): Schema.Json => {
  if (depth > 8) {
    return null;
  }

  const choices = node.enum ?? node.examples ?? [];
  const [branch] = node.anyOf ?? node.oneOf ?? [];

  if (node.const !== undefined) {
    return node.const;
  }

  if (node.default !== undefined) {
    return node.default;
  }

  if (choices.length > 0) {
    return choices[0] ?? null;
  }

  return branch === undefined
    ? stubOfType(node, depth, stubOf)
    : stubOf(branch, depth + 1);
};

const stubValue = (schema: Schema.Json): Schema.Json =>
  decodeSchemaNode(schema).pipe(
    Option.match({ onNone: () => null, onSome: (node) => stubOf(node, 0) })
  );

const schemaTitle = (schema: Schema.Json) =>
  decodeSchemaNode(schema).pipe(
    Option.flatMap((node) => Option.fromUndefinedOr(node.title)),
    Option.map((title) => title.trim()),
    Option.filter((title) => title !== "")
  );

interface RecordedNode {
  readonly site: string;
  readonly spec: ModelSpec;
  readonly label: string;
  readonly phase: Option.Option<string>;
  readonly schemaName: Option.Option<string>;
  readonly readonly: boolean;
}

const siteKey = (node: RecordedNode) =>
  `${node.site}|${node.spec}|${node.readonly}`;

const labelFrom = (prompt: string) => {
  const line = (
    prompt.split("\n").find((part) => part.trim() !== "") ?? ""
  ).trim();

  return line.length > LABEL_MAX ? `${line.slice(0, LABEL_MAX - 1)}…` : line;
};

const refusedPastCap: NodeOutcome = {
  status: "refused",
  value: null,
  reason: "the dry run's node cap is reached",
  nodeId: null,
};

class Recorder {
  readonly nodes: Array<RecordedNode> = [];
  readonly late = new Map<string, RecordedNode>();
  readonly problems: Array<string> = [];
  readonly phases: Array<string> = [];
  readonly logs: Array<string> = [];
  readonly stop = new AbortController();
  calls = 0;
  answeredText = false;
  capReached = false;
  callCapReached = false;

  readonly limits: DryRunLimits;
  readonly threadModel: Option.Option<ThreadModel>;

  constructor(limits: DryRunLimits, threadModel: Option.Option<ThreadModel>) {
    this.limits = limits;
    this.threadModel = threadModel;
  }

  count(): boolean {
    this.calls += 1;

    if (this.calls > this.limits.callCap) {
      this.callCapReached = true;
      this.stop.abort();

      return false;
    }

    return true;
  }

  node(entry: RecordedNode): Option.Option<string> {
    if (this.nodes.length >= this.limits.nodeCap) {
      this.capReached = true;
      const key = siteKey(entry);

      if (!this.late.has(key)) {
        this.late.set(key, entry);
      }

      return Option.none();
    }

    this.nodes.push(entry);

    return Option.some(`dry-${this.nodes.length}`);
  }

  issued(nodeId: string) {
    const match = /^dry-(?<index>\d+)$/u.exec(nodeId);

    return match !== null && Number(match.groups?.index) <= this.nodes.length;
  }

  problem(text: string) {
    if (this.problems.length < 10) {
      this.problems.push(text);
    }
  }

  phase(where: string, phase: Option.Option<string>): Option.Option<string> {
    return Option.filter(phase, (title) => {
      if (title.length <= PHASE_TITLE_MAX) {
        return true;
      }

      this.problem(
        `${where}: the phase \`${title.slice(0, 40)}…\` is ${title.length} characters long; a phase title is at most ${PHASE_TITLE_MAX}`
      );

      return false;
    });
  }

  spec(
    site: string,
    tool: string,
    call: Pick<AgentCall, "model">
  ): Option.Option<ModelSpec> {
    if (Option.isSome(call.model)) {
      const written = call.model.value.trim();

      const spec = Option.filter(decodeModelSpec(written), (found) =>
        Option.isSome(parseModelSpec(found))
      );

      if (Option.isNone(spec)) {
        this.problem(
          `line ${site}: model \`${written}\` is not \`provider/modelId[:level]\``
        );
      }

      return spec;
    }

    const thread = Option.flatMap(this.threadModel, (found) =>
      decodeModelSpec(threadSpecOf(found))
    );

    if (Option.isNone(thread)) {
      this.problem(
        `line ${site}: ${tool}() names no model and this thread runs on none; name one with \`model: "provider/modelId[:level]"\``
      );
    }

    return thread;
  }

  agent(call: AgentCall): NodeOutcome {
    const site = Option.getOrElse(call.site, () => "?");

    const unknown = call.unknownOptions;

    if (unknown.length > 0) {
      this.problem(
        `line ${site}: agent() does not take ${unknown.map((key) => `\`${key}\``).join(", ")}; its options are label, phase, model, schema, key, readonly, resume and effort`
      );
    }

    const schema = Option.filter(call.schema, (value) => value !== null);

    if (Option.isSome(schema) && !isObjectRootSchema(schema.value)) {
      this.problem(
        `line ${site}: agent()'s schema must be a JSON Schema with \`type: "object"\` at its root`
      );
    }

    if (Option.isSome(call.effort) && !isThinkingLevel(call.effort.value)) {
      this.problem(
        `line ${site}: effort \`${call.effort.value}\` is not one of off, minimal, low, medium, high, xhigh, max`
      );
    }

    if (Option.isSome(call.resume) && !this.issued(call.resume.value)) {
      this.problem(
        `line ${site}: resume names \`${call.resume.value}\`, which is not an earlier node's id (\`agent.full()\` answers it)`
      );
    }

    const spec = this.spec(site, "agent", call);

    if (Option.isNone(spec)) {
      return {
        status: "refused",
        value: null,
        reason: "invalid model",
        nodeId: null,
      };
    }

    const nodeId = this.node({
      site,
      spec: spec.value,
      label: Option.getOrElse(call.label, () => labelFrom(call.prompt)),
      phase: this.phase(`line ${site}`, call.phase),
      schemaName: Option.flatMap(schema, schemaTitle),
      readonly: call.readonly,
    });

    if (Option.isNone(nodeId)) {
      return refusedPastCap;
    }

    this.answeredText ||= Option.isNone(schema);

    return {
      status: "ok",
      value: Option.isSome(schema) ? stubValue(schema.value) : NO_ANSWER,
      reason: null,
      nodeId: nodeId.value,
    };
  }

  verify(call: VerifyCall): NodeOutcome {
    const site = Option.getOrElse(call.site, () => "?");
    const spec = this.spec(site, "verify", call);

    if (Option.isNone(spec)) {
      return {
        status: "refused",
        value: null,
        reason: "invalid model",
        nodeId: null,
      };
    }

    const nodeId = this.node({
      site,
      spec: spec.value,
      label: Option.getOrElse(call.label, () =>
        labelFrom(`Verify: ${Option.getOrElse(call.claim, () => "result")}`)
      ),
      phase: this.phase(`line ${site}`, call.phase),
      schemaName: Option.some("verdict"),
      readonly: true,
    });

    if (Option.isNone(nodeId)) {
      return refusedPastCap;
    }

    return {
      status: "ok",
      value: { verdict: "verified", reason: "(dry run)" },
      reason: null,
      nodeId: nodeId.value,
    };
  }

  tools(): Array<CodemodeTool> {
    const malformed = (name: string) => {
      this.problem(
        `tools.${name} was called with arguments the prelude never sends; call agent(), verify() and approve() instead`
      );

      return {
        status: "refused",
        value: null,
        reason: "malformed call",
        nodeId: null,
      } satisfies NodeOutcome;
    };

    return [
      {
        name: "workflow_begin",
        execute: () => (this.count() ? { ok: true } : null),
      },
      {
        name: "agent",
        execute: (args) => {
          if (!this.count()) {
            return null;
          }

          return Option.match(decodeAgentCall(args), {
            onNone: () => malformed("agent"),
            onSome: (call) => this.agent(call),
          });
        },
      },
      {
        name: "verify",
        execute: (args) => {
          if (!this.count()) {
            return null;
          }

          return Option.match(decodeVerifyCall(args), {
            onNone: () => malformed("verify"),
            onSome: (call) => this.verify(call),
          });
        },
      },
      {
        name: "approve",
        execute: (args) => {
          if (!this.count()) {
            return null;
          }

          return Option.match(decodeApproveCall(args), {
            onNone: () => malformed("approve"),
            onSome: (call): ApproveAnswer => ({
              accepted: true,
              choice: call.options.pipe(
                Option.flatMap(Arr.head),
                Option.getOrNull
              ),
            }),
          });
        },
      },
      {
        name: "phase",
        execute: (args) => {
          if (
            this.count() &&
            Schema.is(Schema.Struct({ title: Schema.String }))(args)
          ) {
            this.phases.push(
              ...Option.toArray(this.phase("phase()", Option.some(args.title)))
            );
          }

          return null;
        },
      },
      {
        name: "log",
        execute: (args) => {
          if (
            this.count() &&
            Schema.is(Schema.Struct({ text: Schema.String }))(args)
          ) {
            this.logs.push(args.text);
          }

          return null;
        },
      },
      {
        name: "budget",
        execute: () => (this.count() ? { spent: 0, remaining: null } : null),
      },
    ];
  }
}

const callSitesOf = (
  nodes: ReadonlyArray<RecordedNode>,
  late: ReadonlyMap<string, RecordedNode>,
  unbounded: boolean
) => {
  const groups = new Map<
    string,
    { readonly first: RecordedNode; count: number; open: boolean }
  >();

  for (const node of nodes) {
    const key = siteKey(node);
    const group = groups.get(key);

    if (group === undefined) {
      groups.set(key, { first: node, count: 1, open: false });
    } else {
      group.count += 1;
    }
  }

  for (const [key, node] of late) {
    const group = groups.get(key);

    if (group === undefined) {
      groups.set(key, { first: node, count: 1, open: true });
    } else {
      group.open = true;
    }
  }

  return decodeCallSites(
    [...groups.values()].map(({ first, count, open }) => ({
      spec: first.spec,
      label: first.label.slice(0, LABEL_MAX),
      phase: Option.getOrNull(first.phase),
      schemaName: Option.getOrNull(first.schemaName),
      readonly: first.readonly,
      arms: ARMS,
      maxCount: open || (unbounded && count > 1) ? null : count,
    }))
  );
};

const byModelOf = (nodes: ReadonlyArray<RecordedNode>) => {
  const counts = new Map<string, { model: ModelRef; count: number }>();

  for (const node of nodes) {
    for (const model of Option.toArray(modelOfSpec(node.spec))) {
      const key = modelText(model);
      const entry = counts.get(key) ?? { model, count: 0 };

      entry.count += 1;
      counts.set(key, entry);
    }
  }

  return [...counts.values()];
};

const failedLine = (result: CodemodeResult, preludeLine: number) => {
  if (result.ok) {
    return Option.none<number>();
  }

  return Arr.findFirst(
    (result.error.stack ?? "").matchAll(/codemode\.js:(?<line>\d+):\d+/gu),
    (match) => {
      const line = Number(match.groups?.line);

      return line < preludeLine ? Option.some(line) : Option.none();
    }
  );
};

const outputOf = (result: CodemodeResult, logs: ReadonlyArray<string>) => [
  ...logs,
  ...result.output.flatMap((item) => (item.type === "text" ? [item.text] : [])),
];

const quantile = (sorted: ReadonlyArray<number>, q: number) =>
  sorted[
    Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1))
  ] ?? 0;

const tokenText = (tokens: number) =>
  tokens >= 1_000_000
    ? `${Math.round(tokens / 100_000) / 10}M`
    : `${Math.round(tokens / 1000)}k`;

export const estimateRun = (
  run: DryRun,
  history: ReadonlyArray<NodeHistory>
): WorkflowEstimate => {
  const nodes = run.byModel.reduce((sum, entry) => sum + entry.count, 0);
  let tokensLow = 0;
  let tokensHigh = 0;
  let microsLow = 0;
  let microsHigh = 0;
  let priced = true;
  const notes: Array<string> = [];

  for (const { model, count: share } of run.byModel) {
    const spec = modelText(model);

    const samples = history
      .filter((entry) => modelText(entry.model) === spec)
      .slice(-HISTORY_WINDOW);

    if (samples.length === 0) {
      tokensLow += share * FALLBACK_NODE_TOKENS.low;
      tokensHigh += share * FALLBACK_NODE_TOKENS.high;
      priced = false;
      notes.push(
        `${spec}: no history, ${tokenText(FALLBACK_NODE_TOKENS.low)} to ${tokenText(FALLBACK_NODE_TOKENS.high)} tokens a node assumed, cache reads included`
      );
      continue;
    }

    const tokens = samples
      .map((entry) => entry.totalTokens)
      .toSorted((a, b) => a - b);

    tokensLow += share * quantile(tokens, 0.25);
    tokensHigh += share * quantile(tokens, 0.75);
    notes.push(
      `${spec}: from its last ${samples.length} node${samples.length === 1 ? "" : "s"}, cache reads included`
    );

    const micros = samples.flatMap((entry) => Option.toArray(entry.listMicros));

    if (micros.length === samples.length) {
      const sorted = micros.toSorted((a, b) => a - b);

      microsLow += share * quantile(sorted, 0.25);
      microsHigh += share * quantile(sorted, 0.75);
    } else {
      priced = false;
    }
  }

  const head = run.nodes.unbounded
    ? `At least ${nodes} nodes (the dry run stopped at its node cap; the real count depends on the data)`
    : `${nodes} node${nodes === 1 ? "" : "s"}`;

  return {
    nodes,
    tokensLow: Math.round(tokensLow),
    tokensHigh: Math.round(tokensHigh),
    listMicrosLow: priced && nodes > 0 ? Math.round(microsLow) : null,
    listMicrosHigh: priced && nodes > 0 ? Math.round(microsHigh) : null,
    basis: `${[head, ...notes].join("; ")}.`.slice(0, 4096),
  };
};

export const isLargeWorkflow = (
  run: DryRun,
  estimate: WorkflowEstimate,
  budget: Budget
) =>
  run.nodes.unbounded ||
  run.nodes.count > LARGE_WORKFLOW.nodes ||
  estimate.tokensHigh > LARGE_WORKFLOW.tokens ||
  (budget.maxTokens !== null && estimate.tokensHigh > budget.maxTokens) ||
  (budget.maxListMicros !== null &&
    estimate.listMicrosHigh !== null &&
    estimate.listMicrosHigh > budget.maxListMicros);

export const toLaunch = (run: DryRun, input: LaunchInput): WorkflowLaunch => {
  const models = new Map<string, { spec: ModelSpec; readonly: boolean }>();

  for (const site of run.callSites) {
    const key = `${site.spec}|${site.readonly}`;

    if (!models.has(key)) {
      models.set(key, { spec: site.spec, readonly: site.readonly });
    }
  }

  const counted = run.nodes.unbounded
    ? MAX_WORKFLOW_NODES
    : Math.max(1, run.nodes.count);

  return WorkflowLaunch.make({
    type: "workflow",
    workflowId: input.workflowId,
    name: run.script.meta.name,
    description: run.script.meta.description,
    phases: run.script.meta.phases,
    scriptHash: run.script.hash,
    scriptRef: input.scriptRef,
    args: input.args,
    callSites: run.callSites,
    nodes: run.nodes,
    estimate: Option.getOrNull(input.estimate),
    envelope: Envelope.make({
      scriptHash: run.script.hash,
      maxNodes: Math.min(
        MAX_WORKFLOW_NODES,
        Option.getOrElse(input.maxNodes, () => counted)
      ),
      maxConcurrent: MAX_CONCURRENT_NODES,
      models: [...models.values()].map((model) => ({ ...model, arms: ARMS })),
      modes: input.modes,
      writes: input.writes,
      budget: input.budget,
    }),
  });
};

const refuse = (reason: WorkflowRefusal["reason"], message: string) =>
  new WorkflowRefusal({ reason, message });

export class WorkflowPlan extends Context.Service<
  WorkflowPlan,
  {
    dryRun(
      script: WorkflowScript,
      input: PlanInput
    ): Effect.Effect<DryRun, WorkflowRefusal | DryRunUnavailable>;
    validate(
      source: string,
      input: PlanInput
    ): Effect.Effect<DryRun, WorkflowRefusal | DryRunUnavailable>;
  }
>()("cairn/server/workflows/WorkflowPlan") {
  static readonly layer = Layer.effect(
    WorkflowPlan,
    Effect.gen(function* () {
      const limits = yield* DryRunLimits;

      const dryRun = Effect.fn("WorkflowPlan.dryRun")(function* (
        script: WorkflowScript,
        input: PlanInput
      ) {
        const written = JSON.stringify(input.args);

        if (Buffer.byteLength(written, "utf-8") > WIRE_STRING_LIMIT_BYTES) {
          return yield* refuse(
            "args_invalid",
            `Workflow args are ${Buffer.byteLength(written, "utf-8")} bytes written out, over the ${WIRE_STRING_LIMIT_BYTES} byte limit; pass paths or ids and let nodes read the rest.`
          );
        }

        const recorder = new Recorder(limits, input.threadModel);

        const code = rewriteScript(script, {
          workflowId: "dry-run",
          sample: input.sample,
          budgetTokens: Option.fromNullOr(input.budget.maxTokens),
          args: input.args,
        });

        const result = yield* Effect.acquireUseRelease(
          Effect.sync(
            () =>
              new CodemodeSandbox({
                tools: recorder.tools(),
                timeoutMs: limits.timeoutMs,
                memoryLimitBytes: limits.memoryLimitBytes,
              })
          ),
          (sandbox) =>
            Effect.tryPromise({
              try: async (signal) =>
                await sandbox.execute(code, {
                  signal: AbortSignal.any([signal, recorder.stop.signal]),
                }),
              catch: (cause) =>
                new DryRunUnavailable({
                  message: `The dry run of workflow ${script.meta.name} could not start its sandbox. Nothing ran; try again.`,
                  cause,
                }),
            }),
          (sandbox) =>
            Effect.promise(async () => {
              await sandbox.close();
            })
        );

        if (recorder.callCapReached && !recorder.capReached) {
          return yield* refuse(
            "dry_run_timeout",
            `The dry run of workflow ${script.meta.name} made over ${limits.callCap} tool calls without finishing. Bound its loops (a loop that only logs never ends), then propose it again.`
          );
        }

        if (!result.ok && !recorder.capReached) {
          const line = failedLine(result, preludeLineOf(script)).pipe(
            Option.match({ onNone: () => "", onSome: (at) => ` (line ${at})` })
          );

          if (result.error.kind === "timeout") {
            return yield* refuse(
              "dry_run_timeout",
              `The dry run of workflow ${script.meta.name} did not finish in ${limits.timeoutMs / 1000} s with every node answering at once. Look for a loop that never awaits a node, then propose it again.`
            );
          }

          if (result.error.kind === "sandbox") {
            return yield* new DryRunUnavailable({
              message: `The dry run of workflow ${script.meta.name} lost its sandbox: ${result.error.message}. Nothing ran; try again.`,
              cause: result.error,
            });
          }

          const textHint = recorder.answeredText
            ? ` A node without a schema answered with the text "${NO_ANSWER}"; give agent() a \`schema\` when the script reads structure from its answer.`
            : "";

          return yield* refuse(
            result.error.message.includes(TOO_MANY_ITEMS)
              ? "too_many_items"
              : "script_failed",
            `The dry run of workflow ${script.meta.name} failed${line}: ${result.error.message.replace(/\.$/u, "")}. Every node answered at once with a placeholder shaped by its schema.${textHint} Fix the script, then propose it again.`
          );
        }

        if (recorder.problems.length > 0) {
          return yield* refuse(
            "agent_options_invalid",
            `The dry run of workflow ${script.meta.name} found calls a launch would refuse: ${recorder.problems.join("; ")}.`
          );
        }

        if (recorder.nodes.length === 0) {
          return yield* refuse(
            "no_nodes",
            `Workflow ${script.meta.name} dispatched no node in its dry run. A workflow fans work out with agent() or verify(); do small work directly instead.`
          );
        }

        const declared = new Set(
          script.meta.phases.map((phase) => phase.title)
        );

        const reached = [
          ...recorder.phases,
          ...recorder.nodes.flatMap((node) => Option.toArray(node.phase)),
        ];

        const callSites = yield* callSitesOf(
          recorder.nodes,
          recorder.late,
          recorder.capReached
        ).pipe(
          Effect.mapError((issue) =>
            refuse(
              "agent_options_invalid",
              `The dry run of workflow ${script.meta.name} recorded a call the launch card cannot show: ${issue.message}.`
            )
          )
        );

        return {
          script,
          callSites,
          nodes: {
            count: recorder.nodes.length,
            unbounded: recorder.capReached,
          },
          sitesComplete: result.ok,
          undeclaredPhases: [
            ...new Set(reached.filter((title) => !declared.has(title))),
          ],
          byModel: byModelOf(recorder.nodes),
          output: outputOf(result, recorder.logs)
            .filter(isDisplayText)
            .slice(0, 50),
        } satisfies DryRun;
      });

      const validate = Effect.fn("WorkflowPlan.validate")(function* (
        source: string,
        input: PlanInput
      ) {
        const script = yield* parseWorkflowScript(yield* resolveRecipe(source));

        return yield* dryRun(script, input);
      });

      return WorkflowPlan.of({ dryRun, validate });
    })
  );
}
