import { ApprovalId, ThreadId } from "@cairn/domain/Ids";
import { PROPOSE_PLAN_TOOL } from "@cairn/domain/PlanTools";
import type {
  ApprovalSignalOutcome,
  ApprovalSignalRequest,
} from "@cairn/domain/Ports";
import { ASK_USER_TOOL, REPORT_TOOL } from "@cairn/domain/SubagentTools";
import {
  DisplayText,
  isReadOnlyMode,
  LaunchDecision,
  RichQuestions,
  SecretLabel,
  ToolName,
} from "@cairn/domain/Types";
import type { ThreadRole, ToolGateDecision } from "@cairn/domain/Types";
import type { Context as ChordContext } from "@earendil-works/chord/context";
import type { JsonValue } from "@earendil-works/chord/json";
import type {
  Extension,
  Harness,
  HookApi,
  JsonObject,
  TaskId,
  TaskRecord,
  ToolExecutionApi,
  ToolExecutionResult,
  ToolHookCall,
  ToolRegistration,
  Wrap,
} from "@earendil-works/pi-durable";
import {
  defineExtension,
  defineSignal,
  hook,
  ToolTask,
} from "@earendil-works/pi-durable";
import { Context, Effect, Layer, Option, Schema } from "effect";

import { durable, durableRunner } from "../pi/Durable.ts";
import type { DurableRunner, PiDurableError } from "../pi/Durable.ts";
import { piTaskId } from "../pi/PiIds.ts";
import { readThreadBinding, ThreadDoc } from "../pi/ThreadDoc.ts";
import { CodingTools, errorResult } from "./CodingTools.ts";
import { jsonSchemaOf } from "./SchemaParams.ts";
import {
  gateOutcome,
  PLAN_REFUSED_TOOLS,
  planModeRefuses,
  ToolAction,
} from "./ToolAction.ts";
import type { GatedToolSpec } from "./ToolAction.ts";

export const APPROVAL_GATE_EXTENSION = "cairn.approval-gate";

export const GATE_DECISION_MEMO = "cairn.gate";

export const GATE_REQUESTED_MEMO = "cairn.gate.requested";

export const GATE_ACCEPTED_MODE_MEMO = "cairn.gate.accepted-mode";

export const EFFECT_MEMO = "cairn.effect";

export const EFFECT_RESULT_MEMO = "cairn.effect.result";

export const EFFECT_PARKED_MEMO = "cairn.effect.parked";

export const EFFECT_RESULT_MAX_CHARS = 16 * 1024;

export const EXECUTOR_TOOL_PREFIX = "executor_";

export const GateDecision = Schema.Literals([
  "accept_once",
  "accept_for_thread",
  "decline",
  "expired",
  "cancelled",
]);

export type GateDecision = typeof GateDecision.Type;

export const READ_ONLY_ANSWER = "read_only";

export const AnsweredDecision = Schema.Literals([
  ...GateDecision.literals,
  "answer",
  READ_ONLY_ANSWER,
]);

export type AnsweredDecision = typeof AnsweredDecision.Type;

export const ApprovalAnswered = Schema.Struct({
  decision: AnsweredDecision,
  note: Schema.NullOr(Schema.String),
  launch: Schema.optionalKey(LaunchDecision),
});

export type ApprovalAnswered = typeof ApprovalAnswered.Type;

const decodeAnswered = Schema.decodeUnknownOption(ApprovalAnswered);

const decodeToolName = Schema.decodeUnknownOption(ToolName);

export const ApprovalAnsweredSignal = defineSignal({
  name: "cairn.approval-answered",
  version: 1,
  schema: jsonSchemaOf(ApprovalAnswered),
});

const TOOL_APPROVAL_PREFIX = "tool.t";

const TOOL_APPROVAL_PATTERN = /^tool\.t(?<task>\d+)$/u;

export const approvalIdOf = (taskId: TaskId): ApprovalId =>
  ApprovalId.make(`${TOOL_APPROVAL_PREFIX}${String(taskId)}`);

export const taskIdOfApproval = (
  approvalId: ApprovalId
): Option.Option<TaskId> =>
  Option.flatMap(
    Option.fromNullishOr(TOOL_APPROVAL_PATTERN.exec(approvalId)?.groups?.task),
    (task) => piTaskId(Number(task))
  );

export const ToolApprovalRequest = Schema.Struct({
  approvalId: ApprovalId,
  threadId: ThreadId,
  toolName: ToolName,
  action: ToolAction,
  summary: DisplayText,
  taskId: Schema.Int,
});

export type ToolApprovalRequest = typeof ToolApprovalRequest.Type;

export const UserQuestionRequest = Schema.Struct({
  approvalId: ApprovalId,
  threadId: ThreadId,
  question: DisplayText,
  options: Schema.Array(DisplayText),
  questions: Schema.Option(RichQuestions),
  blocking: Schema.Boolean,
});

export type UserQuestionRequest = typeof UserQuestionRequest.Type;

export const UserSecretRequest = Schema.Struct({
  approvalId: ApprovalId,
  threadId: ThreadId,
  label: SecretLabel,
  reason: DisplayText,
});

export type UserSecretRequest = typeof UserSecretRequest.Type;

export class ApprovalRequestFailed extends Schema.TaggedError<ApprovalRequestFailed>()(
  "ApprovalRequestFailed",
  {
    approvalId: ApprovalId,
    message: Schema.String,
    retryable: Schema.Boolean,
  }
) {}

export class ApprovalRequester extends Context.Service<
  ApprovalRequester,
  {
    request(
      request: ToolApprovalRequest
    ): Effect.Effect<void, ApprovalRequestFailed>;
    askUser(
      request: UserQuestionRequest
    ): Effect.Effect<void, ApprovalRequestFailed>;
    askSecret(
      request: UserSecretRequest
    ): Effect.Effect<void, ApprovalRequestFailed>;
  }
>()("cairn/harness/tools/ApprovalGate/ApprovalRequester") {}

export class ExtraGatedTools extends Context.Reference<
  ReadonlyMap<string, GatedToolSpec>
>("cairn/harness/tools/ApprovalGate/ExtraGatedTools", {
  defaultValue: () => new Map(),
}) {}

const executorSpec: GatedToolSpec = {
  action: "execute",
  summarize: () => "Executor call",
};

export const resolveGatedTool = (
  gated: ReadonlyMap<string, GatedToolSpec>,
  name: string
): Option.Option<GatedToolSpec> =>
  Option.orElse(Option.fromUndefinedOr(gated.get(name)), () =>
    name.startsWith(EXECUTOR_TOOL_PREFIX)
      ? Option.some({
          ...executorSpec,
          summarize: () =>
            `Executor ${name.slice(EXECUTOR_TOOL_PREFIX.length)}`,
        })
      : Option.none()
  );

export const DECLINED_TEXT = (summary: string) =>
  `The approval for ${summary} was declined, so it did not run. Ask the user what to do instead.`;

export const EXPIRED_TEXT = (summary: string) =>
  `No answer came for the approval of ${summary}, so it did not run.`;

export const CANCELLED_TEXT = (summary: string) =>
  `The approval for ${summary} was cancelled, so it did not run.`;

export const UNBOUND_TEXT = (toolName: string) =>
  `${toolName} needs an approval, but this conversation has no thread to ask, so it did not run.`;

const planModeScope = (role: Option.Option<ThreadRole>): string =>
  Option.contains(role, "project")
    ? "In plan mode a project thread plans from what it already holds, the conversation, settlement notes and the status tools, and starts nothing: no subagents, workflows or scheduled tasks. It has no tool that reads the project's files, so name in the plan what a subagent should read or check first."
    : "In plan mode you read and think but change nothing: no file edits, no commands, no subagents, workflows or scheduled tasks.";

export const PLAN_MODE_TEXT = (
  summary: string,
  role: Option.Option<ThreadRole>
) =>
  `This thread is in plan mode, so ${summary} did not run. ${planModeScope(role)} Finish your turn by calling ${PROPOSE_PLAN_TOOL} with your plan, which shows it to the user with Implement. They press Implement, or switch plan mode off, when they want it carried out.`;

const READ_ONLY_WAY_ON: Readonly<Record<ThreadRole, string>> = {
  project: `Its subagents start read only too. When the work must change the project, ask the user with ${ASK_USER_TOOL} to widen this thread's mode.`,
  scratch:
    "When the work must change something, ask the user to widen this thread's mode.",
  subagent: `Report what you found with ${REPORT_TOOL}; your parent starts a new subagent in a wider mode for work that changes the project.`,
  workflow_node: `Report what you found with ${REPORT_TOOL}; the workflow's thread decides what changes the project.`,
  judge: "Give your verdict from what you can read.",
};

const readOnlyWayOn = (role: Option.Option<ThreadRole>): string =>
  Option.match(role, {
    onNone: () => READ_ONLY_WAY_ON.scratch,
    onSome: (found) => READ_ONLY_WAY_ON[found],
  });

export const READ_ONLY_REFUSAL = "This thread is read only";

export const READ_ONLY_TEXT = (
  summary: string,
  role: Option.Option<ThreadRole>
) =>
  `${READ_ONLY_REFUSAL}, so ${summary} did not run. A read-only thread changes nothing: it edits no files, runs no commands and calls no Executor tools or other tools that act, and nobody is asked to allow them. ${readOnlyWayOn(role)}`;

export const CUT_OFF_TEXT = (toolName: string) =>
  `${toolName} was cut off after it started and is not run again: it may have taken effect. Check the current state with a read before running anything again.`;

type GateResult =
  | undefined
  | { readonly block: string }
  | {
      readonly sleep: {
        readonly signals: ReadonlyArray<
          ReturnType<typeof ApprovalAnsweredSignal.key>
        >;
      };
    };

const VERDICTS: Readonly<
  Record<
    AnsweredDecision,
    (summary: string, role: Option.Option<ThreadRole>) => Option.Option<string>
  >
> = {
  accept_once: () => Option.none(),
  accept_for_thread: () => Option.none(),
  decline: (summary) => Option.some(DECLINED_TEXT(summary)),
  expired: (summary) => Option.some(EXPIRED_TEXT(summary)),
  cancelled: (summary) => Option.some(CANCELLED_TEXT(summary)),
  answer: (summary) => Option.some(CANCELLED_TEXT(summary)),
  read_only: (summary, role) => Option.some(READ_ONLY_TEXT(summary, role)),
};

const cut = (text: string, max: number): string =>
  text.length <= max ? text : `${text.slice(0, max - 3)}...`;

const summaryText = (spec: GatedToolSpec, args: unknown): string =>
  cut(spec.summarize(args), 4000);

const READ_ONLY_DECISION = "read_only";

const PLAN_DECISION = "plan";

const ALLOWED_DECISION = "allowed";

const ASK_DECISION = "ask";

const gateDecisionOf = (planned: boolean, asks: boolean) => {
  if (planned) {
    return PLAN_DECISION;
  }

  return asks ? ASK_DECISION : ALLOWED_DECISION;
};

const decidedBlock = (
  gate: string,
  summary: string,
  role: Option.Option<ThreadRole>
): GateResult => {
  if (gate === READ_ONLY_DECISION) {
    return { block: READ_ONLY_TEXT(summary, role) };
  }

  return gate === PLAN_DECISION
    ? { block: PLAN_MODE_TEXT(summary, role) }
    : undefined;
};

const gateUngated = async (
  call: ToolHookCall,
  api: HookApi,
  context: ChordContext
): Promise<GateResult> => {
  const binding = await readThreadBinding(api, api.conversationId, context);

  if (
    gateOutcome(binding.permissions, call.name, Option.none()) === "refused"
  ) {
    return { block: READ_ONLY_TEXT(call.name, binding.role) };
  }

  if (!PLAN_REFUSED_TOOLS.includes(call.name)) {
    return undefined;
  }

  const gate = await api.memo(
    GATE_DECISION_MEMO,
    planModeRefuses(binding.interaction, call.name, Option.none())
      ? PLAN_DECISION
      : ALLOWED_DECISION,
    context
  );

  return decidedBlock(gate, call.name, binding.role);
};

const acceptedModeCheck = async (
  summary: string,
  api: HookApi,
  context: ChordContext
): Promise<GateResult> => {
  const stored = await api.memo<string>(GATE_ACCEPTED_MODE_MEMO, context);
  const binding = await readThreadBinding(api, api.conversationId, context);
  const gate =
    stored ??
    (await api.memo(
      GATE_ACCEPTED_MODE_MEMO,
      isReadOnlyMode(binding.permissions.mode)
        ? READ_ONLY_DECISION
        : ALLOWED_DECISION,
      context
    ));

  return decidedBlock(gate, summary, binding.role);
};

const gateCall = async (
  call: ToolHookCall,
  api: HookApi,
  context: ChordContext,
  resolve: (name: string) => Option.Option<GatedToolSpec>,
  requester: ApprovalRequester["Service"],
  runner: DurableRunner
): Promise<GateResult> => {
  const spec = resolve(call.name);

  if (Option.isNone(spec)) {
    return await gateUngated(call, api, context);
  }

  const summary = summaryText(spec.value, call.arguments);
  const approvalId = approvalIdOf(api.taskId);
  const answer = await api.readSignal(
    ApprovalAnsweredSignal,
    approvalId,
    context
  );

  if (answer !== undefined) {
    if (answer.kind === "expired") {
      return { block: EXPIRED_TEXT(summary) };
    }

    const decoded = decodeAnswered(answer.value);

    if (Option.isNone(decoded)) {
      return { block: CANCELLED_TEXT(summary) };
    }

    const answered = await readThreadBinding(api, api.conversationId, context);
    const verdict = VERDICTS[decoded.value.decision](summary, answered.role);

    return Option.isSome(verdict)
      ? { block: verdict.value }
      : await acceptedModeCheck(summary, api, context);
  }

  const binding = await readThreadBinding(api, api.conversationId, context);
  const outcome = gateOutcome(
    binding.permissions,
    call.name,
    Option.some(spec.value.action)
  );
  const requested = await api.memo<string>(GATE_REQUESTED_MEMO, context);

  if (outcome === "refused" && requested === undefined) {
    return { block: READ_ONLY_TEXT(summary, binding.role) };
  }

  const planned = planModeRefuses(
    binding.interaction,
    call.name,
    Option.some(spec.value.action)
  );
  const gate = await api.memo(
    GATE_DECISION_MEMO,
    gateDecisionOf(planned, outcome === "ask"),
    context
  );

  if (gate === ALLOWED_DECISION) {
    return undefined;
  }

  if (gate !== ASK_DECISION) {
    return decidedBlock(gate, summary, binding.role);
  }

  if (Option.isNone(binding.threadId)) {
    return { block: UNBOUND_TEXT(call.name) };
  }

  if (requested === undefined) {
    await runner.run(
      requester.request({
        approvalId,
        threadId: binding.threadId.value,
        toolName: call.name,
        action: spec.value.action,
        summary,
        taskId: Number(api.taskId),
      }),
      context
    );
    await api.memo(GATE_REQUESTED_MEMO, call.name, context);
  }

  return { sleep: { signals: [ApprovalAnsweredSignal.key(approvalId)] } };
};

const StoredResult = Schema.Struct({
  text: Schema.String,
  isError: Schema.Boolean,
});

const decodeStoredResult = Schema.decodeUnknownOption(StoredResult);

const textOfResult = (result: ToolExecutionResult): string =>
  (result.output ?? [])
    .flatMap((part) => (part.type === "text" ? [part.text] : []))
    .join("\n");

const storedOf = (result: ToolExecutionResult): JsonObject => ({
  text: cut(textOfResult(result), EFFECT_RESULT_MAX_CHARS),
  isError: result.isError === true,
});

const parkMemoOf = (run: number): string => `${EFFECT_PARKED_MEMO}.${run}`;

const startedMemoOf = (run: number): string =>
  run === 0 ? EFFECT_MEMO : `${EFFECT_MEMO}.${run}`;

const firstUnparkedRun = async (
  api: ToolExecutionApi,
  context: ChordContext,
  run: number
): Promise<number> =>
  (await api.memo<boolean>(parkMemoOf(run), context)) === undefined
    ? run
    : await firstUnparkedRun(api, context, run + 1);

const runIndexOf = async (
  api: ToolExecutionApi,
  context: ChordContext
): Promise<number> =>
  api.wake === undefined ? 0 : await firstUnparkedRun(api, context, 0);

export const atMostOnce = (tool: ToolRegistration): ToolRegistration => ({
  ...tool,
  replay: "safe",
  execute: async (args, api, context) => {
    const run = await runIndexOf(api, context);
    const started = await api.memo<string>(startedMemoOf(run), context);

    if (started !== undefined) {
      const stored = decodeStoredResult(
        await api.memo<JsonObject>(EFFECT_RESULT_MEMO, context)
      );

      return Option.match(stored, {
        onNone: () => errorResult(CUT_OFF_TEXT(tool.name)),
        onSome: (found): ToolExecutionResult => ({
          output: [{ type: "text", text: found.text }],
          isError: found.isError,
        }),
      });
    }

    await api.memo(
      startedMemoOf(run),
      `${tool.name}:${String(api.taskId)}`,
      context
    );

    const result = await tool.execute(args, api, context);

    if (result.kind === "sleep" || result.kind === "wait") {
      await api.memo(parkMemoOf(run), true, context);

      return result;
    }

    await api.memo(EFFECT_RESULT_MEMO, storedOf(result), context);

    return result;
  },
});

const atMostOnceWrap = (name: string): Wrap => ({
  kind: "tool",
  tool: name,
  wrap: atMostOnce,
});

const decisionForThread = (decision: ToolGateDecision): GateDecision =>
  decision === "accept_always" ? "accept_for_thread" : decision;

export const signalValueOf = (
  request: ApprovalSignalRequest
): Option.Option<ApprovalAnswered> => {
  const { signal } = request;

  if (signal._tag === "Expired") {
    return Option.some({ decision: "expired", note: null });
  }

  if (signal._tag === "Cancelled") {
    return Option.some({ decision: "cancelled", note: signal.reason });
  }

  switch (signal.answer._tag) {
    case "tool_gate": {
      return Option.some({
        decision: signal.answer.refusedReadOnly
          ? READ_ONLY_ANSWER
          : decisionForThread(signal.answer.decision),
        note: Option.getOrNull(signal.answer.note),
      });
    }
    case "question": {
      return Option.some({
        decision: signal.answer.decision,
        note: signal.answer.text === "" ? null : signal.answer.text,
      });
    }
    case "workflow_launch": {
      const { decision } = signal.answer;

      return Option.some({
        decision:
          decision === "go" || decision === "run_on_one"
            ? "accept_once"
            : "decline",
        note: Option.getOrNull(signal.answer.note),
        launch: decision,
      });
    }
    case "secret_request": {
      return Option.some({
        decision: signal.answer.decision === "provided" ? "answer" : "decline",
        note: null,
      });
    }
    case "goal_criteria": {
      return Option.some({
        decision:
          signal.answer.decision === "accept" ? "accept_once" : "decline",
        note: Option.getOrNull(signal.answer.note),
      });
    }
    case "subagent_brief":
    case "budget_raise": {
      return Option.none();
    }
    default: {
      return signal.answer satisfies never;
    }
  }
};

const allowedToolOf = (
  record: TaskRecord<JsonValue, JsonValue, unknown> | undefined
): Option.Option<ToolName> =>
  Option.flatMap(Option.fromUndefinedOr(record?.memos), (memos) =>
    decodeToolName(memos[GATE_REQUESTED_MEMO])
  );

const rememberForThread = async (
  harness: Harness,
  taskId: TaskId,
  context: ChordContext
): Promise<void> => {
  const record = await harness.getTask(taskId, context);
  const tool = allowedToolOf(record);

  if (record === undefined || Option.isNone(tool)) {
    return;
  }

  await harness.commit(async (tx) => {
    const state = await tx.doc(ThreadDoc, record.conversationId);

    if (!state.permissions.allow.includes(tool.value)) {
      state.permissions.allow.push(tool.value);
    }
  }, context);
};

export const deliverApprovalSignal = (
  harness: Harness,
  request: ApprovalSignalRequest
): Effect.Effect<ApprovalSignalOutcome, PiDurableError> => {
  const taskId = taskIdOfApproval(request.approvalId);
  const value = signalValueOf(request);

  if (Option.isNone(taskId)) {
    return Effect.succeed("not_found");
  }

  if (Option.isNone(value)) {
    return Effect.succeed("invalid");
  }

  return durable("signal", async (context) => {
    const outcome = await harness.signal(
      taskId.value,
      ApprovalAnsweredSignal,
      request.approvalId,
      value.value,
      context
    );

    if (
      value.value.decision === "accept_for_thread" &&
      (outcome === "delivered" || outcome === "duplicate")
    ) {
      await rememberForThread(harness, taskId.value, context);
    }

    return outcome;
  });
};

export class ApprovalGate extends Context.Service<
  ApprovalGate,
  {
    readonly extension: Extension;
    resolve(name: string): Option.Option<GatedToolSpec>;
  }
>()("cairn/harness/tools/ApprovalGate") {
  static readonly layerNoDeps = Layer.effect(
    ApprovalGate,
    Effect.gen(function* () {
      const requester = yield* ApprovalRequester;
      const coding = yield* CodingTools;
      const extra = yield* ExtraGatedTools;
      const runner = yield* durableRunner;
      const gated = new Map([...coding.gated, ...extra]);

      const resolve = (name: string) => resolveGatedTool(gated, name);

      return ApprovalGate.of({
        resolve,
        extension: defineExtension({
          name: APPROVAL_GATE_EXTENSION,
          hooks: [
            hook(ToolTask, {
              beforeTool: async (call, api, context) =>
                await gateCall(call, api, context, resolve, requester, runner),
            }),
          ],
          wraps: [...gated.keys()].map(atMostOnceWrap),
        }),
      });
    })
  );
}
