import { ApprovalId, ThreadId, WorkflowId } from "@cairn/domain/Ids";
import {
  WORKFLOW_PLAN_TOOL,
  WORKFLOW_STATUS_TOOL,
} from "@cairn/domain/SubagentTools";
import {
  DisplayText,
  EnvelopeModel,
  ModelSpec,
  NonNegativeInt,
  ScriptHash,
  Title,
} from "@cairn/domain/Types";
import type { ThreadRole } from "@cairn/domain/Types";
import type { WorkflowStep } from "@cairn/domain/views/WorkflowStepsView";
import type { Context as ChordContext } from "@earendil-works/chord/context";
import type {
  TaskId,
  ToolExecutionApi,
  ToolExecutionResult,
  ToolPark,
  ToolRegistration,
} from "@earendil-works/pi-durable";
import {
  Context,
  Effect,
  Option,
  Result,
  Schema,
  SchemaTransformation,
} from "effect";

import type { DurableRunner } from "../pi/Durable.ts";
import { readThreadBinding } from "../pi/ThreadDoc.ts";
import type { ThreadBinding } from "../pi/ThreadDoc.ts";
import {
  ApprovalAnswered,
  ApprovalAnsweredSignal,
  approvalIdOf,
} from "../tools/ApprovalGate.ts";
import { errorResult } from "../tools/CodingTools.ts";
import { toolArgumentsDecoder, toolParameters } from "../tools/SchemaParams.ts";
import {
  DELEGATING_REFUSED_TEXT,
  DELEGATING_ROLES,
  NO_ROLE_TEXT,
  UNBOUND_TEXT,
} from "../tools/SubagentTools.ts";
import { isRewrittenWorkflow, workflowSourceOf } from "./Prelude.ts";

export const PLAN_REQUESTED_MEMO = "cairn.workflow.plan.requested";

export const SCRIPT_MAX_LENGTH = 65_536;

export const PLAN_MAX_MODELS = 16;

export const PLAN_MAX_NODES = 1000;

const WORKFLOW_ID_PREFIX = "wf-t";

export const workflowIdOf = (taskId: TaskId): WorkflowId =>
  WorkflowId.make(`${WORKFLOW_ID_PREFIX}${String(taskId)}`);

export const WorkflowProposal = Schema.Struct({
  threadId: ThreadId,
  workflowId: WorkflowId,
  approvalId: ApprovalId,
  name: Title,
  description: DisplayText,
  scriptHash: ScriptHash,
  models: Schema.Array(EnvelopeModel),
  maxNodes: Schema.Option(NonNegativeInt),
  maxListMicros: Schema.Option(NonNegativeInt),
  maxTokens: Schema.Option(NonNegativeInt),
});

export type WorkflowProposal = typeof WorkflowProposal.Type;

export const ProposalRefusedReason = Schema.Literals([
  "unknown_thread",
  "no_live_run",
  "no_model",
  "model_unavailable",
  "budget_invalid",
]);

export type ProposalRefusedReason = typeof ProposalRefusedReason.Type;

export class WorkflowProposalRefused extends Schema.TaggedError<WorkflowProposalRefused>()(
  "WorkflowProposalRefused",
  {
    workflowId: WorkflowId,
    reason: ProposalRefusedReason,
    message: Schema.String,
  }
) {}

export const WorkflowOperation = Schema.Literals(["propose", "status"]);

export class WorkflowsUnavailable extends Schema.TaggedError<WorkflowsUnavailable>()(
  "WorkflowsUnavailable",
  {
    operation: WorkflowOperation,
    retryable: Schema.Boolean,
    cause: Schema.Defect(),
  }
) {}

export class WorkflowProposer extends Context.Service<
  WorkflowProposer,
  {
    propose(
      proposal: WorkflowProposal
    ): Effect.Effect<void, WorkflowProposalRefused | WorkflowsUnavailable>;
    status(
      threadId: ThreadId
    ): Effect.Effect<ReadonlyArray<WorkflowStep>, WorkflowsUnavailable>;
  }
>()("cairn/harness/codemode/WorkflowPlanTool/WorkflowProposer") {}

const trimmed = <A>(schema: Schema.Codec<A, string>, description: string) =>
  Schema.String.annotate({ description }).pipe(
    Schema.decodeTo(schema, SchemaTransformation.trim())
  );

const PlanModel = Schema.Struct({
  spec: trimmed(
    ModelSpec,
    "An exact spec as models lists it, provider/model or provider/model:level."
  ),
  write: Schema.Boolean.annotate({
    description:
      "Whether this model's nodes change files; false marks them as readers.",
  }),
});

export const WorkflowPlanArgs = Schema.Struct({
  name: trimmed(Title, "A short name for the workflow, shown to the user."),
  description: trimmed(
    DisplayText,
    "What the workflow does and why, in a sentence or two, shown to the user."
  ),
  script: Schema.String.check(
    Schema.isMinLength(1),
    Schema.isMaxLength(SCRIPT_MAX_LENGTH)
  ).annotate({
    description:
      "The whole workflow script, starting with `export const meta = { name: ... };`. Run exactly this text with codemode after Go.",
  }),
  models: Schema.optionalKey(
    Schema.Array(PlanModel)
      .check(Schema.isMinLength(1), Schema.isMaxLength(PLAN_MAX_MODELS))
      .annotate({
        description:
          "Optional. The models the nodes may run on; a node runs on the first unless its agent() call names another listed one. Omit it to run every node on this thread's model.",
      })
  ),
  max_nodes: Schema.optionalKey(
    Schema.Int.check(
      Schema.isBetween({ minimum: 1, maximum: PLAN_MAX_NODES })
    ).annotate({
      description:
        "Optional. The most nodes the script may start, shown on the launch card; default 10.",
    })
  ),
  max_usd: Schema.optionalKey(
    Schema.Finite.check(Schema.isGreaterThan(0)).annotate({
      description:
        "Optional. A list-price budget in US dollars for the whole workflow. Omit it for the default budget.",
    })
  ),
  max_tokens: Schema.optionalKey(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)).annotate({
      description:
        "Optional. A token budget for the whole workflow. Omit it for the default budget.",
    })
  ),
});

export type WorkflowPlanArgs = typeof WorkflowPlanArgs.Type;

export const WorkflowStatusArgs = Schema.Struct({
  workflow_id: Schema.optionalKey(
    trimmed(
      WorkflowId,
      "Optional. One workflow's id, as workflow_plan named it; omit it to list all of this thread's workflows."
    )
  ),
});

export type WorkflowStatusArgs = typeof WorkflowStatusArgs.Type;

export const DEFAULT_MAX_NODES = 10;

export const PLAN_DESCRIPTION = [
  "Propose a workflow script and wait for the user's answer before running it.",
  "A workflow fans work out to workflow nodes from code: the script starts with `export const meta = { name: ... };` and then calls agent(prompt, { label, phase, model }), verify(result, { claim }), parallel([...thunks]), pipeline(items, ...stages), phase(title), log(text), approve({ summary }) and reads budget.",
  "agent() resolves with the node's answer, or null when the node was refused, stopped or failed, so handle null.",
  "The user sees a launch card with the node cap, the script's hash and the budget. On Go, call codemode at once, in this same run, with exactly the same script: any change needs a new proposal, and the approval lapses when this run ends.",
  "Run on 1 first runs it with pipeline() taking only its first item. Send back comes with notes: propose a revised script. Decline ends it.",
].join(" ");

export const STATUS_DESCRIPTION =
  "List this thread's workflows with their status, phases, nodes and spend, or one workflow by id. It reads; it waits for nothing.";

export const NOT_A_WORKFLOW_TEXT =
  "workflow_plan takes a workflow script that starts with `export const meta = { name: ... };`. Nothing was proposed.";

export const PRELUDED_TEXT =
  "This script already carries the Cairn workflow prelude. Propose the workflow source itself. Nothing was proposed.";

export const GO_TEXT = (workflowId: WorkflowId, name: string) =>
  `Go: workflow ${workflowId} (${name}) is approved. Now call codemode with exactly the same script, unchanged, in this run.`;

export const RUN_ON_ONE_TEXT = (workflowId: WorkflowId, name: string) =>
  `Go on one item: workflow ${workflowId} (${name}) is approved to run with pipeline() taking only its first item. Now call codemode with exactly the same script, unchanged, in this run. To run on all items afterwards, propose it again.`;

const noteText = (note: Option.Option<string>): string =>
  Option.match(note, { onNone: () => "", onSome: (text) => `: ${text}` });

export const SENT_BACK_TEXT = (name: string, note: Option.Option<string>) =>
  `The user sent workflow ${name} back${noteText(note)}. Nothing ran; do not run this script. Propose a revised one with workflow_plan that does what the notes ask.`;

export const DECLINED_TEXT = (name: string, note: Option.Option<string>) =>
  `The user declined workflow ${name}${noteText(note)}. Nothing ran; do not run the script.`;

export const EXPIRED_TEXT = (name: string) =>
  `The launch of workflow ${name} expired without an answer. Nothing ran; do not run the script.`;

export const CANCELLED_TEXT = (name: string, note: Option.Option<string>) =>
  `The launch of workflow ${name} was cancelled${noteText(note)}. Nothing ran; do not run the script.`;

const REFUSED_TEXT = (refused: WorkflowProposalRefused) =>
  `${refused.message} Nothing was proposed.`;

const unavailableText = (error: WorkflowsUnavailable): string =>
  error.retryable
    ? "Cairn could not reach its workflows just now. Try once more; if it fails again, tell the user."
    : "Cairn could not reach its workflows, so nothing was done. Tell the user.";

const decodeAnswered = Schema.decodeUnknownOption(ApprovalAnswered);

const decodePlanArgs = toolArgumentsDecoder(
  WORKFLOW_PLAN_TOOL,
  WorkflowPlanArgs
);

const decodeStatusArgs = toolArgumentsDecoder(
  WORKFLOW_STATUS_TOOL,
  WorkflowStatusArgs
);

const callerThreadOf = (
  tool: string,
  roles: ReadonlyArray<ThreadRole>,
  binding: ThreadBinding
): Result.Result<ThreadId, string> => {
  if (Option.isNone(binding.threadId)) {
    return Result.fail(UNBOUND_TEXT(tool));
  }

  if (Option.isNone(binding.role)) {
    return Result.fail(NO_ROLE_TEXT(tool));
  }

  return roles.includes(binding.role.value)
    ? Result.succeed(binding.threadId.value)
    : Result.fail(DELEGATING_REFUSED_TEXT(tool, binding.role.value));
};

const said = (
  text: string,
  details: { readonly [key: string]: string | number | null }
): ToolExecutionResult => ({
  output: [{ type: "text", text }],
  details,
});

export const launchAnswerText = (
  workflowId: WorkflowId,
  name: string,
  answer: Option.Option<ApprovalAnswered>
): string =>
  Option.match(answer, {
    onNone: () => CANCELLED_TEXT(name, Option.none()),
    onSome: (found) => {
      const note = Option.fromNullishOr(found.note);

      switch (found.launch) {
        case "go": {
          return GO_TEXT(workflowId, name);
        }
        case "run_on_one": {
          return RUN_ON_ONE_TEXT(workflowId, name);
        }
        case "send_back": {
          return SENT_BACK_TEXT(name, note);
        }
        case "decline": {
          return DECLINED_TEXT(name, note);
        }
        case undefined: {
          return found.decision === "expired"
            ? EXPIRED_TEXT(name)
            : CANCELLED_TEXT(name, note);
        }
        default: {
          return found.launch satisfies never;
        }
      }
    },
  });

const outcomeWord = (answer: Option.Option<ApprovalAnswered>): string =>
  Option.match(answer, {
    onNone: () => "cancelled",
    onSome: (found) =>
      found.launch ?? (found.decision === "expired" ? "expired" : "cancelled"),
  });

const answered = async (
  api: ToolExecutionApi,
  approvalId: ApprovalId,
  workflowId: WorkflowId,
  name: string,
  context: ChordContext
): Promise<Option.Option<ToolExecutionResult>> => {
  const signal = await api.readSignal(
    ApprovalAnsweredSignal,
    approvalId,
    context
  );

  if (signal === undefined) {
    return Option.none();
  }

  const answer =
    signal.kind === "expired"
      ? Option.some<ApprovalAnswered>({ decision: "expired", note: null })
      : decodeAnswered(signal.value);

  return Option.some(
    said(launchAnswerText(workflowId, name, answer), {
      workflowId,
      approvalId,
      outcome: outcomeWord(answer),
    })
  );
};

const budgetMicros = (usd: number | undefined): Option.Option<number> =>
  Option.map(Option.fromUndefinedOr(usd), (dollars) =>
    Math.round(dollars * 1_000_000)
  );

export const proposalOf = (
  args: WorkflowPlanArgs,
  threadId: ThreadId,
  taskId: TaskId,
  scriptHash: ScriptHash
): WorkflowProposal => ({
  threadId,
  workflowId: workflowIdOf(taskId),
  approvalId: approvalIdOf(taskId),
  name: args.name,
  description: args.description,
  scriptHash,
  models: args.models ?? [],
  maxNodes: Option.fromUndefinedOr(args.max_nodes),
  maxListMicros: budgetMicros(args.max_usd),
  maxTokens: Option.fromUndefinedOr(args.max_tokens),
});

const parkOnLaunch = (approvalId: ApprovalId): ToolPark => ({
  kind: "sleep",
  signals: [ApprovalAnsweredSignal.key(approvalId)],
});

const propose = async (
  proposer: WorkflowProposer["Service"],
  runner: DurableRunner,
  proposal: WorkflowProposal,
  context: ChordContext
): Promise<Option.Option<string>> =>
  await runner.run(
    proposer.propose(proposal).pipe(
      Effect.as(Option.none<string>()),
      Effect.catchTags({
        WorkflowProposalRefused: (refused) =>
          Effect.succeedSome(REFUSED_TEXT(refused)),
        WorkflowsUnavailable: (error) =>
          Effect.succeedSome(unavailableText(error)),
      })
    ),
    context
  );

export const workflowPlanTool = (
  proposer: WorkflowProposer["Service"],
  runner: DurableRunner
): ToolRegistration => ({
  name: WORKFLOW_PLAN_TOOL,
  description: PLAN_DESCRIPTION,
  parameters: toolParameters(WorkflowPlanArgs),
  replay: "safe",
  execute: async (args: unknown, api, context) => {
    const binding = await readThreadBinding(api, api.conversationId, context);
    const caller = callerThreadOf(
      WORKFLOW_PLAN_TOOL,
      DELEGATING_ROLES,
      binding
    );

    if (Result.isFailure(caller)) {
      return errorResult(caller.failure);
    }

    const decoded = decodePlanArgs(args);

    if (Result.isFailure(decoded)) {
      return errorResult(decoded.failure.message);
    }

    if (isRewrittenWorkflow(decoded.success.script)) {
      return errorResult(PRELUDED_TEXT);
    }

    const source = workflowSourceOf(decoded.success.script);

    if (Option.isNone(source)) {
      return errorResult(NOT_A_WORKFLOW_TEXT);
    }

    const proposal = proposalOf(
      decoded.success,
      caller.success,
      api.taskId,
      source.value.hash
    );
    const outcome = await answered(
      api,
      proposal.approvalId,
      proposal.workflowId,
      proposal.name,
      context
    );

    if (Option.isSome(outcome)) {
      return outcome.value;
    }

    const requested = await api.memo<string>(PLAN_REQUESTED_MEMO, context);

    if (requested === undefined) {
      const refusal = await propose(proposer, runner, proposal, context);

      if (Option.isSome(refusal)) {
        return errorResult(refusal.value);
      }

      await api.memo(PLAN_REQUESTED_MEMO, proposal.workflowId, context);
    }

    return parkOnLaunch(proposal.approvalId);
  },
});

const nodeLine = (node: WorkflowStep["workflow"]["nodes"][number]): string =>
  `  - ${node.nodeId} ${node.label}: ${node.status}${Option.match(
    node.childThreadId,
    { onNone: () => "", onSome: (child) => ` (thread ${child})` }
  )}`;

export const workflowStatusText = (
  steps: ReadonlyArray<WorkflowStep>
): string => {
  if (steps.length === 0) {
    return "This thread has no workflows.";
  }

  return steps
    .map((step) => {
      const { workflow } = step;
      const phases =
        step.phases.length === 0
          ? ""
          : ` Phases: ${step.phases.map((phase) => `${phase.title} (${phase.state})`).join(", ")}.`;
      const head = `${step.workflowId} ${workflow.name}: ${workflow.status}, ${String(step.nodeCount)} node${step.nodeCount === 1 ? "" : "s"} (${String(step.liveNodeCount)} live), ${String(workflow.spent.tokens)} tokens spent.${phases}`;

      return [head, ...workflow.nodes.map(nodeLine)].join("\n");
    })
    .join("\n\n");
};

export const workflowStatusTool = (
  proposer: WorkflowProposer["Service"],
  runner: DurableRunner
): ToolRegistration => ({
  name: WORKFLOW_STATUS_TOOL,
  description: STATUS_DESCRIPTION,
  parameters: toolParameters(WorkflowStatusArgs),
  replay: "safe",
  execute: async (args: unknown, api, context) => {
    const binding = await readThreadBinding(api, api.conversationId, context);
    const caller = callerThreadOf(
      WORKFLOW_STATUS_TOOL,
      DELEGATING_ROLES,
      binding
    );

    if (Result.isFailure(caller)) {
      return errorResult(caller.failure);
    }

    const decoded = decodeStatusArgs(args);

    if (Result.isFailure(decoded)) {
      return errorResult(decoded.failure.message);
    }

    const wanted = Option.fromUndefinedOr(decoded.success.workflow_id);

    return await runner.run(
      proposer.status(caller.success).pipe(
        Effect.map((steps) => {
          const shown = steps.filter((step) =>
            Option.match(wanted, {
              onNone: () => true,
              onSome: (workflowId) => step.workflowId === workflowId,
            })
          );

          return Option.isSome(wanted) && shown.length === 0
            ? errorResult(
                `This thread has no workflow ${wanted.value}. Call workflow_status without an id to list them.`
              )
            : said(workflowStatusText(shown), { count: shown.length });
        }),
        Effect.catchTag("WorkflowsUnavailable", (error) =>
          Effect.succeed(errorResult(unavailableText(error)))
        )
      ),
      context
    );
  },
});
