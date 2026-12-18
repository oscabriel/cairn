import type { WorkflowEnd } from "@cairn/domain/aggregates/Workflow";
import { ApprovalId, ThreadId, WorkflowId } from "@cairn/domain/Ids";
import {
  isReadOnlyMode,
  ScriptHash,
  TrimmedNonEmptyString,
} from "@cairn/domain/Types";
import type { Context as ChordContext } from "@earendil-works/chord/context";
import { CodemodeSandbox } from "@earendil-works/pi-codemode";
import type { CodemodeSandboxBase } from "@earendil-works/pi-codemode/portable";
import {
  defineDoc,
  defineExtension,
  hook,
  ToolTask,
} from "@earendil-works/pi-durable";
import type {
  Extension,
  Harness,
  HarnessInspection,
  HookApi,
  JsonObject,
  TaskId,
  ToolExecutionApi,
  ToolExecutionResult,
  ToolHookCall,
  ToolPark,
  ToolRegistration,
} from "@earendil-works/pi-durable";
import {
  CODEMODE_TOOL_NAME,
  createCodemodeTool,
} from "@earendil-works/pi-durable/codemode";
import {
  Context,
  Effect,
  FileSystem,
  Layer,
  Option,
  Predicate,
  Result,
  Schema,
} from "effect";

import { durable, durableRunner } from "../pi/Durable.ts";
import type { DurableRunner, PiDurableError } from "../pi/Durable.ts";
import { piTaskId } from "../pi/PiIds.ts";
import { readThreadBinding } from "../pi/ThreadDoc.ts";
import {
  ApprovalAnswered,
  ApprovalAnsweredSignal,
  ApprovalRequester,
  approvalIdOf,
  GATE_REQUESTED_MEMO,
  PLAN_MODE_TEXT,
  READ_ONLY_TEXT,
} from "../tools/ApprovalGate.ts";
import {
  jsonSchemaOf,
  toJsonValue,
  toolArgumentsDecoder,
  toolParameters,
} from "../tools/SchemaParams.ts";
import {
  ASK_CHOICE_MAX_LENGTH,
  ASK_MAX_CHOICES,
  ASK_QUESTION_MAX_LENGTH,
  ASK_TIMEOUT_MAX_MINUTES,
  isRewrittenWorkflow,
  NODE_AGENT,
  NODE_ASK,
  NODE_APPROVE,
  NODE_BUDGET,
  NODE_LOG,
  NODE_PHASE,
  NODE_TOOLS,
  NODE_VERIFY,
  PreludeBake,
  rewriteScript,
  WORKFLOW_BEGIN,
  workflowSourceOf,
} from "./Prelude.ts";
import {
  WorkflowProposer,
  workflowPlanTool,
  workflowStatusTool,
} from "./WorkflowPlanTool.ts";

export const CODEMODE_EXTENSION = "cairn.codemode";

export const GATE_MEMO = "cairn.workflow-gate";

export const PLAN_GATE_MEMO = "cairn.workflow-gate.plan";

export const SANDBOX_MEMORY_LIMIT_BYTES = 256 * 1024 * 1024;

export const CODEMODE_INLINE_BUDGET = 1500;

export const UNAPPROVED_TEXT =
  "This workflow script has no approved launch on this thread. Propose it and wait for approval before running it.";

export const HASH_MISMATCH_TEXT =
  "This workflow script differs from the approved proposal. Run the approved script exactly, or propose the new one.";

export const REWRITTEN_TEXT =
  "This script already carries the Cairn workflow prelude. Run the workflow source itself.";

export const UNGATED_NODE_TEXT = (name: string) =>
  `${name} runs only inside an approved workflow script.`;

export const WORKFLOW_ASK_REQUESTED_MEMO = "cairn.workflow.ask.requested";

export const ApprovedLaunch = Schema.Struct({
  workflowId: WorkflowId,
  scriptHash: ScriptHash,
  args: Schema.Json,
  budgetTokens: Schema.Option(Schema.Finite),
  sample: Schema.Option(Schema.Finite),
});

export type ApprovedLaunch = typeof ApprovedLaunch.Type;

export class WorkflowGatePort extends Context.Service<
  WorkflowGatePort,
  {
    approvedLaunch(
      threadId: ThreadId
    ): Effect.Effect<Option.Option<ApprovedLaunch>>;
    bind(
      workflowId: WorkflowId,
      conversationId: number,
      taskId: number
    ): Effect.Effect<void>;
    finish(workflowId: WorkflowId, end: WorkflowEnd): Effect.Effect<void>;
  }
>()("cairn/harness/codemode/Codemode/WorkflowGatePort") {}

export const NodeStatus = Schema.Literals([
  "ok",
  "failed",
  "stopped",
  "refused",
]);

export const NodeOutcome = Schema.Struct({
  status: NodeStatus,
  value: Schema.Json,
  reason: Schema.NullOr(Schema.String),
  node: Schema.optionalKey(Schema.String),
});

export type NodeOutcome = typeof NodeOutcome.Type;

export const NodeCall = Schema.Struct({
  name: Schema.String,
  workflowId: WorkflowId,
  threadId: Schema.Option(ThreadId),
  taskId: Schema.Finite,
  args: Schema.Json,
});

export type NodeCall = typeof NodeCall.Type;

export class WorkflowNodes extends Context.Service<
  WorkflowNodes,
  {
    run(call: NodeCall): Effect.Effect<NodeOutcome>;
  }
>()("cairn/harness/codemode/Codemode/WorkflowNodes") {}

const WorkflowArgs = Schema.StructWithRest(
  Schema.Struct({ workflowId: Schema.String }),
  [Schema.Record(Schema.String, Schema.Json)]
);

const ApproveArgs = Schema.Struct({
  workflowId: Schema.String,
  summary: Schema.String,
});

export const AskQuestion = TrimmedNonEmptyString.check(
  Schema.isMaxLength(ASK_QUESTION_MAX_LENGTH)
);

export const AskChoices = Schema.Array(
  TrimmedNonEmptyString.check(Schema.isMaxLength(ASK_CHOICE_MAX_LENGTH))
).check(Schema.isMaxLength(ASK_MAX_CHOICES));

const AskReasonFor = AskChoices.pipe(
  Schema.withDecodingDefaultKey(Effect.succeed([]))
);

export const AskTimeoutMinutes = Schema.Finite.check(
  Schema.isGreaterThan(0),
  Schema.isLessThanOrEqualTo(ASK_TIMEOUT_MAX_MINUTES)
);

const AskArgs = Schema.Struct({
  workflowId: Schema.String,
  question: AskQuestion,
  choices: AskChoices,
  reasonFor: AskReasonFor,
  timeoutMinutes: Schema.NullOr(AskTimeoutMinutes),
});

type AskArgs = typeof AskArgs.Type;

export const AskNodeStep = Schema.Union([
  Schema.TaggedStruct("Raise", {
    approvalId: ApprovalId,
    question: AskQuestion,
    choices: AskChoices,
    reasonFor: AskReasonFor,
    timeoutMinutes: Schema.OptionFromNullOr(AskTimeoutMinutes),
  }),
  Schema.TaggedStruct("Read", { approvalId: ApprovalId }),
  Schema.TaggedStruct("Withdraw", { approvalId: ApprovalId }),
]);

export type AskNodeStep = typeof AskNodeStep.Type;

export const AskStamp = Schema.Struct({
  reason: Schema.NullOr(Schema.String),
  decider: Schema.NullOr(Schema.String),
  at: Schema.NullOr(Schema.String),
});

export type AskStamp = typeof AskStamp.Type;

const NestedInput = Schema.Struct({
  kind: Schema.Literal("nested"),
  parent: Schema.Finite,
});

const decodeNestedInput = Schema.decodeUnknownOption(NestedInput);

const decodeBake = Schema.decodeUnknownOption(PreludeBake);

const decodeAnswered = Schema.decodeUnknownOption(ApprovalAnswered);

const encodeOutcome = toJsonValue(NodeOutcome);

const encodeAskStep = toJsonValue(AskNodeStep);

const decodeAskStamp = Schema.decodeUnknownOption(AskStamp);

const refused = (reason: string): NodeOutcome => ({
  status: "refused",
  value: null,
  reason,
});

const outcomeResult = (outcome: NodeOutcome): ToolExecutionResult => ({
  output: [
    {
      type: "text",
      text:
        outcome.status === "ok"
          ? JSON.stringify(outcome.value)
          : `${outcome.status}: ${outcome.reason ?? ""}`,
    },
  ],
  structuredOutput: encodeOutcome(outcome),
  isError: outcome.status !== "ok",
});

const NODE_DESCRIPTIONS: Readonly<Record<string, string>> = {
  [WORKFLOW_BEGIN]: "Mark the start of an approved workflow run.",
  [NODE_AGENT]: "Run one subagent node of the workflow.",
  [NODE_VERIFY]: "Check a node's result against a claim.",
  [NODE_APPROVE]: "Ask the user to approve a step of the workflow.",
  [NODE_PHASE]: "Name the workflow's current phase.",
  [NODE_LOG]: "Add a line to the workflow's log.",
  [NODE_BUDGET]: "Read the workflow's token budget.",
  [NODE_ASK]: "Ask the user a question with choices and wait for the answer.",
};

const gateOfParent = async (
  api: ToolExecutionApi,
  context: ChordContext
): Promise<Option.Option<PreludeBake>> => {
  const own = await api.getTask(api.taskId, context);
  const parent = decodeNestedInput(own?.input);

  if (Option.isNone(parent)) {
    return Option.none();
  }

  const parentId = piTaskId(parent.value.parent);

  if (Option.isNone(parentId)) {
    return Option.none();
  }

  const record = await api.getTask(parentId.value, context);

  return record?.kind === ToolTask.definition.name
    ? decodeBake(record.memos?.[GATE_MEMO])
    : Option.none();
};

const isAccepted = (answer: ApprovalAnswered): boolean =>
  answer.decision === "accept_once" || answer.decision === "accept_for_thread";

const approveNode = async (
  summary: string,
  api: ToolExecutionApi,
  context: ChordContext,
  requester: ApprovalRequester["Service"],
  runner: DurableRunner
): Promise<ToolExecutionResult | ToolPark> => {
  const approvalId = approvalIdOf(api.taskId);
  const answer = await api.readSignal(
    ApprovalAnsweredSignal,
    approvalId,
    context
  );

  if (answer !== undefined) {
    const accepted =
      answer.kind === "value" &&
      Option.exists(decodeAnswered(answer.value), isAccepted);

    return outcomeResult({ status: "ok", value: accepted, reason: null });
  }

  const binding = await readThreadBinding(api, api.conversationId, context);

  if (Option.isNone(binding.threadId)) {
    return outcomeResult(refused(UNGATED_NODE_TEXT(NODE_APPROVE)));
  }

  const requested = await api.memo<string>(GATE_REQUESTED_MEMO, context);

  if (requested === undefined) {
    await runner.run(
      requester.request({
        approvalId,
        threadId: binding.threadId.value,
        toolName: NODE_APPROVE,
        action: "execute",
        summary,
        taskId: Number(api.taskId),
      }),
      context
    );
    await api.memo(GATE_REQUESTED_MEMO, NODE_APPROVE, context);
  }

  return {
    kind: "sleep",
    signals: [ApprovalAnsweredSignal.key(approvalId)],
  };
};

const decodeWorkflowArgs = toolArgumentsDecoder("workflow node", WorkflowArgs);

const decodeApproveArgs = toolArgumentsDecoder(NODE_APPROVE, ApproveArgs);

const decodeAskArgs = toolArgumentsDecoder(NODE_ASK, AskArgs);

const NO_STAMP: AskStamp = { reason: null, decider: null, at: null };

const answeredText = (
  answer: Option.Option<ApprovalAnswered>
): Option.Option<string> =>
  Option.map(
    Option.filter(answer, (found) => found.decision === "answer"),
    (found) => found.note ?? ""
  );

const askNode = async (
  ask: AskArgs,
  workflowId: WorkflowId,
  api: ToolExecutionApi,
  context: ChordContext,
  nodes: WorkflowNodes["Service"],
  runner: DurableRunner
): Promise<ToolExecutionResult | ToolPark> => {
  const approvalId = approvalIdOf(api.taskId);
  const binding = await readThreadBinding(api, api.conversationId, context);
  const step = async (askStep: AskNodeStep) =>
    await runner.run(
      nodes.run({
        name: NODE_ASK,
        workflowId,
        threadId: binding.threadId,
        taskId: Number(api.taskId),
        args: encodeAskStep(askStep),
      }),
      context
    );
  const signal = await api.readSignal(
    ApprovalAnsweredSignal,
    approvalId,
    context
  );

  if (signal !== undefined) {
    const text = answeredText(
      signal.kind === "value" ? decodeAnswered(signal.value) : Option.none()
    );

    if (Option.isNone(text)) {
      return outcomeResult({ status: "ok", value: null, reason: null });
    }

    const read = await step({ _tag: "Read", approvalId });
    const stamp =
      read.status === "ok"
        ? Option.getOrElse(decodeAskStamp(read.value), () => NO_STAMP)
        : NO_STAMP;

    return outcomeResult({
      status: "ok",
      value: {
        choice: ask.choices.includes(text.value) ? text.value : null,
        text: text.value,
        reason: stamp.reason,
        decider: stamp.decider,
        at: stamp.at,
      },
      reason: null,
    });
  }

  if (Option.isNone(binding.threadId)) {
    return outcomeResult(refused(UNGATED_NODE_TEXT(NODE_ASK)));
  }

  const requested = await api.memo<string>(
    WORKFLOW_ASK_REQUESTED_MEMO,
    context
  );

  if (requested === undefined) {
    const raised = await step({
      _tag: "Raise",
      approvalId,
      question: ask.question,
      choices: ask.choices,
      reasonFor: ask.reasonFor,
      timeoutMinutes: Option.fromNullOr(ask.timeoutMinutes),
    });

    if (raised.status !== "ok") {
      return outcomeResult(raised);
    }

    await api.memo(WORKFLOW_ASK_REQUESTED_MEMO, NODE_ASK, context);
  }

  return {
    kind: "sleep",
    signals: [ApprovalAnsweredSignal.key(approvalId)],
  };
};

const withdrawAsk = async (
  args: unknown,
  api: ToolExecutionApi,
  context: ChordContext,
  nodes: WorkflowNodes["Service"],
  runner: DurableRunner
): Promise<void> => {
  const decoded = decodeWorkflowArgs(args);
  const requested = await api.memo<string>(
    WORKFLOW_ASK_REQUESTED_MEMO,
    context
  );

  if (Result.isFailure(decoded) || requested === undefined) {
    return;
  }

  await runner.run(
    nodes.run({
      name: NODE_ASK,
      workflowId: WorkflowId.make(decoded.success.workflowId),
      threadId: Option.none(),
      taskId: Number(api.taskId),
      args: encodeAskStep({
        _tag: "Withdraw",
        approvalId: approvalIdOf(api.taskId),
      }),
    }),
    context
  );
};

const nodeTool = (
  name: string,
  nodes: WorkflowNodes["Service"],
  requester: ApprovalRequester["Service"],
  runner: DurableRunner
): ToolRegistration => ({
  name,
  description: NODE_DESCRIPTIONS[name] ?? name,
  parameters: toolParameters(WorkflowArgs),
  structuredOutputSchema: jsonSchemaOf(NodeOutcome),
  callers: ["tools"],
  replay: "safe",
  execute: async (args, api, context) => {
    const gate = await gateOfParent(api, context);

    if (Option.isNone(gate)) {
      return outcomeResult(refused(UNGATED_NODE_TEXT(name)));
    }

    const decoded = decodeWorkflowArgs(args);

    if (
      Result.isFailure(decoded) ||
      decoded.success.workflowId !== gate.value.workflowId
    ) {
      return outcomeResult(refused(UNGATED_NODE_TEXT(name)));
    }

    if (name === NODE_APPROVE) {
      return await Result.match(decodeApproveArgs(args), {
        onFailure: async (failure) =>
          await Promise.resolve(outcomeResult(refused(failure.message))),
        onSuccess: async (approve) =>
          await approveNode(approve.summary, api, context, requester, runner),
      });
    }

    if (name === NODE_ASK) {
      return await Result.match(decodeAskArgs(args), {
        onFailure: async (failure) =>
          await Promise.resolve(outcomeResult(refused(failure.message))),
        onSuccess: async (ask) =>
          await askNode(
            ask,
            WorkflowId.make(gate.value.workflowId),
            api,
            context,
            nodes,
            runner
          ),
      });
    }

    const binding = await readThreadBinding(api, api.conversationId, context);
    const outcome = await runner.run(
      nodes.run({
        name,
        workflowId: WorkflowId.make(gate.value.workflowId),
        threadId: binding.threadId,
        taskId: Number(api.taskId),
        args: decoded.success,
      }),
      context
    );

    return outcomeResult(outcome);
  },
  ...(name === NODE_ASK
    ? {
        cancel: async (args, api, context) => {
          await withdrawAsk(args, api, context, nodes, runner);
        },
      }
    : {}),
});

type GateResult =
  | undefined
  | { readonly block: string }
  | { readonly arguments: { code: string } };

const gateWorkflow = async (
  call: ToolHookCall,
  api: HookApi,
  context: ChordContext,
  gate: WorkflowGatePort["Service"],
  runner: DurableRunner
): Promise<GateResult> => {
  if (NODE_TOOLS.includes(call.name)) {
    return call.parent === undefined
      ? { block: UNGATED_NODE_TEXT(call.name) }
      : undefined;
  }

  if (call.name !== CODEMODE_TOOL_NAME) {
    return undefined;
  }

  const { code } = call.arguments;

  if (typeof code !== "string") {
    return undefined;
  }

  if (isRewrittenWorkflow(code)) {
    return { block: REWRITTEN_TEXT };
  }

  const workflow = workflowSourceOf(code);

  if (Option.isNone(workflow)) {
    return undefined;
  }

  const stored = decodeBake(await api.memo(GATE_MEMO, context));

  if (Option.isSome(stored)) {
    return { arguments: { code: rewriteScript(workflow.value, stored.value) } };
  }

  const binding = await readThreadBinding(api, api.conversationId, context);

  if (isReadOnlyMode(binding.permissions.mode)) {
    return { block: READ_ONLY_TEXT("this workflow", binding.role) };
  }

  const planned = await api.memo(
    PLAN_GATE_MEMO,
    binding.interaction === "plan",
    context
  );

  if (planned) {
    return { block: PLAN_MODE_TEXT("this workflow", binding.role) };
  }

  if (Option.isNone(binding.threadId)) {
    return { block: UNAPPROVED_TEXT };
  }

  const launch = await runner.run(
    gate.approvedLaunch(binding.threadId.value),
    context
  );

  if (Option.isNone(launch)) {
    return { block: UNAPPROVED_TEXT };
  }

  if (launch.value.scriptHash !== workflow.value.hash) {
    return { block: HASH_MISMATCH_TEXT };
  }

  const bake = await api.memo(
    GATE_MEMO,
    {
      workflowId: launch.value.workflowId,
      scriptHash: launch.value.scriptHash,
      args: toJsonValue(Schema.Json)(launch.value.args),
      budgetTokens: Option.getOrNull(launch.value.budgetTokens),
      sample: Option.getOrNull(launch.value.sample),
    },
    context
  );

  await runner.run(
    gate.bind(
      launch.value.workflowId,
      Number(api.conversationId),
      Number(api.taskId)
    ),
    context
  );

  return Option.match(decodeBake(bake), {
    onNone: () => ({ block: UNAPPROVED_TEXT }),
    onSome: (baked) => ({
      arguments: { code: rewriteScript(workflow.value, baked) },
    }),
  });
};

const CUT_OFF_CODES: ReadonlySet<string> = new Set([
  "aborted",
  "interrupted",
  "abandoned",
  "restart_limit",
  "tool_unavailable",
]);

export const scriptEndOf = (result: ToolExecutionResult): WorkflowEnd => {
  if (result.isError !== true) {
    return "finished";
  }

  return (result.diagnostics ?? []).some(
    (diagnostic) =>
      Predicate.isString(diagnostic.code) && CUT_OFF_CODES.has(diagnostic.code)
  )
    ? "stopped"
    : "failed";
};

const finishWorkflow = async (
  call: ToolHookCall,
  result: ToolExecutionResult,
  api: HookApi,
  context: ChordContext,
  gate: WorkflowGatePort["Service"],
  runner: DurableRunner
): Promise<void> => {
  if (call.name !== CODEMODE_TOOL_NAME) {
    return;
  }

  const bake = decodeBake(await api.memo(GATE_MEMO, context));

  if (Option.isSome(bake)) {
    await runner.run(
      gate.finish(WorkflowId.make(bake.value.workflowId), scriptEndOf(result)),
      context
    );
  }
};

type InspectedTask = HarnessInspection["tasks"][number]["record"];

export const workflowOfTask = (record: InspectedTask): Option.Option<string> =>
  Option.map(decodeBake(record.memos?.[GATE_MEMO]), (bake) => bake.workflowId);

export const tasksOfWorkflow = (
  inspection: HarnessInspection,
  workflowId: string
): ReadonlyArray<TaskId> =>
  inspection.tasks
    .map((task) => task.record)
    .filter((record) =>
      Option.exists(workflowOfTask(record), (found) => found === workflowId)
    )
    .map((record) => record.id);

export interface CodemodeGuardReport {
  readonly preserved: ReadonlyArray<TaskId>;
  readonly ended: ReadonlyArray<TaskId>;
}

const PARKED = new Set(["sleeping", "waiting"]);

const LIVE = new Set(["pending", "running", "sleeping", "waiting"]);

const parentOf = (record: InspectedTask): Option.Option<TaskId> =>
  record.kind === ToolTask.definition.name
    ? Option.flatMap(decodeNestedInput(record.input), (input) =>
        piTaskId(input.parent)
      )
    : Option.none();

export const preservedByParkedWaits = (
  inspection: HarnessInspection
): ReadonlySet<TaskId> => {
  const records = new Map<number, InspectedTask>(
    inspection.tasks.map((task) => [Number(task.record.id), task.record])
  );
  const preserved = new Set<TaskId>();

  for (const record of records.values()) {
    if (!PARKED.has(record.state.status)) {
      continue;
    }

    let parent = parentOf(record);

    while (Option.isSome(parent) && !preserved.has(parent.value)) {
      const owner = records.get(Number(parent.value));

      if (owner === undefined || !LIVE.has(owner.state.status)) {
        break;
      }

      preserved.add(parent.value);
      parent = parentOf(owner);
    }
  }

  return preserved;
};

export type CrashGuardState = JsonObject & {
  baselines: Record<string, number>;
};

export const CrashGuardDoc = defineDoc<CrashGuardState>({
  kind: "cairn.crash-guard",
  version: 1,
  scope: "session",
  initial: () => ({ baselines: {} }),
  checkpointWhen: (_value, _ops, { deltasSinceBase }) => deltasSinceBase >= 64,
});

export interface CrashGuardVerdict {
  readonly ended: ReadonlyArray<TaskId>;
  readonly baselines: Readonly<Record<string, number>>;
}

export const crashGuardVerdict = (
  inspection: HarnessInspection,
  preserved: ReadonlySet<TaskId>,
  baselines: Readonly<Record<string, number>>,
  limit: number
): CrashGuardVerdict => {
  const ended: Array<TaskId> = [];
  const next: Record<string, number> = {};

  for (const { record } of inspection.tasks) {
    if (!LIVE.has(record.state.status) || record.abortRequested) {
      continue;
    }

    const key = String(record.id);
    const restarts = record.restarts ?? 0;

    if (preserved.has(record.id)) {
      next[key] = restarts;
      continue;
    }

    const prior = baselines[key] ?? 0;
    const baseline = restarts < prior ? 0 : prior;

    if (baseline > 0) {
      next[key] = baseline;
    }

    if (restarts - baseline >= limit) {
      ended.push(record.id);
    }
  }

  return { ended, baselines: next };
};

export const guardParkedCodemodeWaits = (
  harness: Harness,
  limit: number
): Effect.Effect<CodemodeGuardReport, PiDurableError> =>
  durable("guard-codemode-waits", async (context) => {
    const inspection = await harness.inspect(context);
    const preserved = preservedByParkedWaits(inspection);

    const verdict = await harness.commit(async (tx) => {
      const doc = await tx.doc(CrashGuardDoc);
      const decided = crashGuardVerdict(
        inspection,
        preserved,
        { ...doc.baselines },
        limit
      );

      for (const key of Object.keys(doc.baselines)) {
        if (!(key in decided.baselines)) {
          Reflect.deleteProperty(doc.baselines, key);
        }
      }

      for (const [key, value] of Object.entries(decided.baselines)) {
        doc.baselines[key] = value;
      }

      return decided;
    }, context);

    await Promise.all(
      verdict.ended.map(async (id) => await harness.abortTask(id, context))
    );

    return { preserved: [...preserved], ended: verdict.ended };
  });

export class Codemode extends Context.Service<
  Codemode,
  {
    readonly extension: Extension;
  }
>()("cairn/harness/codemode/Codemode") {
  static readonly layerWithSandbox = (sandbox: CodemodeSandboxBase) =>
    Layer.effect(
      Codemode,
      Effect.gen(function* () {
        const gate = yield* WorkflowGatePort;
        const nodes = yield* WorkflowNodes;
        const requester = yield* ApprovalRequester;
        const proposer = yield* WorkflowProposer;
        const files = yield* FileSystem.FileSystem;
        const runner = yield* durableRunner;

        return Codemode.of({
          extension: defineExtension({
            name: CODEMODE_EXTENSION,
            tools: [
              createCodemodeTool({
                sandbox,
                models: false,
                inlineBudget: CODEMODE_INLINE_BUDGET,
              }),
              ...NODE_TOOLS.map((name) =>
                nodeTool(name, nodes, requester, runner)
              ),
              workflowPlanTool(proposer, runner, {
                files,
                sandboxMemoryBytes: SANDBOX_MEMORY_LIMIT_BYTES,
              }),
              workflowStatusTool(proposer, runner),
            ],
            hooks: [
              hook(ToolTask, {
                beforeTool: async (call, api, context) =>
                  await gateWorkflow(call, api, context, gate, runner),
                afterTool: async (call, result, api, context) => {
                  await finishWorkflow(
                    call,
                    result,
                    api,
                    context,
                    gate,
                    runner
                  );
                },
              }),
            ],
          }),
        });
      })
    );

  static readonly layerNoDeps = Layer.unwrap(
    Effect.map(
      Effect.acquireRelease(
        Effect.sync(
          () =>
            new CodemodeSandbox({
              memoryLimitBytes: SANDBOX_MEMORY_LIMIT_BYTES,
            })
        ),
        (sandbox) =>
          Effect.ignore(
            Effect.tryPromise(async () => {
              await sandbox.close();
            })
          )
      ),
      (sandbox) => Codemode.layerWithSandbox(sandbox)
    )
  );
}
