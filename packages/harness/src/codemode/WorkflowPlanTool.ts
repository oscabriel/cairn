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
  WorkflowEstimate,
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
import type { FileSystem } from "effect";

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
import {
  isRewrittenWorkflow,
  scriptHash,
  workflowSourceOf,
} from "./Prelude.ts";
import type { WorkflowSource } from "./Prelude.ts";
import { RecipeName, resolveRecipe } from "./Recipes.ts";
import type { Recipe, RecipeNotFound } from "./Recipes.ts";
import { DryRunSite, dryRunLimits, dryRunWorkflow } from "./WorkflowDryRun.ts";
import type { DryRunPlan } from "./WorkflowDryRun.ts";

export const PLAN_REQUESTED_MEMO = "cairn.workflow.plan.requested";

export const SCRIPT_MAX_LENGTH = 65_536;

export const PLAN_MAX_MODELS = 16;

export const PLAN_MAX_NODES = 1000;

export const ARGS_MAX_CHARS = 16_384;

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
  args: Schema.Option(Schema.Json),
  models: Schema.Array(EnvelopeModel),
  maxNodes: Schema.Option(NonNegativeInt),
  maxListMicros: Schema.Option(NonNegativeInt),
  maxTokens: Schema.Option(NonNegativeInt),
  callSites: Schema.Array(DryRunSite),
  nodeCount: NonNegativeInt,
  unbounded: Schema.Boolean,
  estimate: WorkflowEstimate,
});

export type WorkflowProposal = typeof WorkflowProposal.Type;

export const ProposalRefusedReason = Schema.Literals([
  "no_live_run",
  "no_model",
  "model_unavailable",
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
  script: Schema.optionalKey(
    Schema.String.check(
      Schema.isMinLength(1),
      Schema.isMaxLength(SCRIPT_MAX_LENGTH)
    ).annotate({
      description:
        "The whole workflow script, starting with `export const meta = { name: ... };`. Run exactly this text with codemode after Go. Give script or recipe, not both.",
    })
  ),
  recipe: Schema.optionalKey(
    trimmed(
      RecipeName,
      "A saved workflow's meta.name instead of a script: a built-in recipe (council, fan-out) or one in the project's .cairn/workflows/ folder. Give script or recipe, not both."
    )
  ),
  args: Schema.optionalKey(
    Schema.Json.annotate({
      description:
        "Optional. The workflow's arguments, read by the script as `args`: a recipe says which it takes. JSON of at most 16384 characters.",
    })
  ),
  models: Schema.optionalKey(
    Schema.Array(PlanModel)
      .check(Schema.isMinLength(1), Schema.isMaxLength(PLAN_MAX_MODELS))
      .annotate({
        description:
          "Optional. The models the nodes may run on; a node runs on the first unless its agent() call names another listed one. Go does not cover a node on a model left out of this list, such as a recipe's advisor or judge model: it asks the user on its own card. Omit it to run every node on this thread's model.",
      })
  ),
  max_nodes: Schema.optionalKey(
    Schema.Int.check(
      Schema.isBetween({ minimum: 1, maximum: PLAN_MAX_NODES })
    ).annotate({
      description:
        "Optional. The most nodes the script may start, shown on the launch card; default: the dry run's node count, at least 10, or 10 when the count depends on the data.",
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
  "Propose a workflow script, or a saved recipe by name, and wait for the user's answer before running it.",
  "A workflow fans work out to workflow nodes from code: the script starts with `export const meta = { name: ... };` and then calls agent(prompt, { label, phase, model }), verify(result, { claim }), parallel([...thunks]), pipeline(items, ...stages), phase(title), log(text), approve({ summary }), ask({ question, choices, reasonRequired, timeoutMinutes }) and reads budget and args.",
  "agent() resolves with the node's answer, or null when the node was refused, stopped or failed, so handle null.",
  "agent(prompt, { returns }) takes a JSON Schema object: the node hands back a value checked against it through submit_result, asked again once when it does not fit, and agent() resolves with that value, or null when none fit; without returns it resolves with the node's last message.",
  "agent.try(prompt, opts) resolves with { status, value, reason, node } instead, and agent(prompt, { resume: node }) starts a new node on a fork of that settled node's thread, so it continues with that node's whole context and model.",
  "agent(prompt, { timeoutMinutes }) stops the node once it runs longer than that and resolves as a failure; a node whose run fails on a provider error is tried once more, and one stopped by a usage limit waits fifteen minutes and goes on.",
  "ask() puts a question to the user on this thread, with up to 9 choices, and waits however long they take unless timeoutMinutes is given; reasonRequired is true for every choice or a list of the choices that take an answer only with a reason. It resolves with { choice, text, reason, decider, at }, where choice is null when they answered in their own words and reason is null unless the choice needed one, or with null when they declined, it timed out or the workflow stopped. In the dry run it answers at once with its first choice.",
  "Cairn first dry-runs the script with every agent() answering at once with a placeholder text (null for one with returns), so a script must not fail on a placeholder answer; a script that throws in the dry run, in a pipeline() stage and a parallel() thunk too, is refused with its line.",
  "The user sees a launch card with the dry run's call sites, node count and estimate, the node cap and the budget. On Go, call codemode at once, in this same run, with exactly the same script (for a recipe, the script the answer gives): any change needs a new proposal, and the approval lapses when this run ends.",
  "Run on 1 first runs it with pipeline() taking only its first item. Send back comes with notes: propose a revised script. Decline ends it.",
].join(" ");

export const STATUS_DESCRIPTION =
  "List this thread's workflows with their status, phases, nodes and spend, or one workflow by id. It reads; it waits for nothing.";

export const NOT_A_WORKFLOW_TEXT =
  "workflow_plan takes a workflow script that starts with `export const meta = { name: ... };`. Nothing was proposed.";

export const PRELUDED_TEXT =
  "This script already carries the Cairn workflow prelude. Propose the workflow source itself. Nothing was proposed.";

export const SCRIPT_OR_RECIPE_TEXT =
  "workflow_plan takes a script or a recipe, exactly one of them. Nothing was proposed.";

export const ARGS_TOO_LARGE_TEXT = (chars: number) =>
  `The workflow's args are ${String(chars)} characters written out, over the ${String(ARGS_MAX_CHARS)} limit. Pass paths or ids and let the nodes read the rest. Nothing was proposed.`;

export const GO_TEXT = (workflowId: WorkflowId, name: string) =>
  `Go: workflow ${workflowId} (${name}) is approved. Now call codemode with exactly the same script, unchanged, in this run.`;

export const RUN_ON_ONE_TEXT = (workflowId: WorkflowId, name: string) =>
  `Go on one item: workflow ${workflowId} (${name}) is approved to run with pipeline() taking only its first item. Now call codemode with exactly the same script, unchanged, in this run. To run on all items afterwards, propose it again.`;

const recipeScriptText = (recipe: Recipe): string =>
  ` The script of recipe ${recipe.name} follows; pass it as codemode's code exactly as it stands, from its first line to its last:\n\n${recipe.source}`;

export const GO_RECIPE_TEXT = (
  workflowId: WorkflowId,
  name: string,
  recipe: Recipe
) =>
  `Go: workflow ${workflowId} (${name}) is approved. Now call codemode with exactly this script, unchanged, in this run.${recipeScriptText(recipe)}`;

export const RUN_ON_ONE_RECIPE_TEXT = (
  workflowId: WorkflowId,
  name: string,
  recipe: Recipe
) =>
  `Go on one item: workflow ${workflowId} (${name}) is approved to run with pipeline() taking only its first item. Now call codemode with exactly this script, unchanged, in this run. To run on all items afterwards, propose it again.${recipeScriptText(recipe)}`;

export const RECIPE_CHANGED_TEXT = (name: string, recipe: Recipe) =>
  `The user approved workflow ${name}, but recipe ${recipe.name} changed after it was proposed, so its script no longer matches the approved one. Do not run anything; propose it again.`;

export const RECIPE_GONE_TEXT = (name: string, missing: RecipeNotFound) =>
  `The user approved workflow ${name}, but its recipe can no longer be read: ${missing.message} Do not run anything; propose it again.`;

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
  answer: Option.Option<ApprovalAnswered>,
  recipe: Option.Option<Recipe> = Option.none()
): string =>
  Option.match(answer, {
    onNone: () => CANCELLED_TEXT(name, Option.none()),
    onSome: (found) => {
      const note = Option.fromNullishOr(found.note);

      switch (found.launch) {
        case "go": {
          return Option.match(recipe, {
            onNone: () => GO_TEXT(workflowId, name),
            onSome: (saved) => GO_RECIPE_TEXT(workflowId, name, saved),
          });
        }
        case "run_on_one": {
          return Option.match(recipe, {
            onNone: () => RUN_ON_ONE_TEXT(workflowId, name),
            onSome: (saved) => RUN_ON_ONE_RECIPE_TEXT(workflowId, name, saved),
          });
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

const startsRun = (answer: Option.Option<ApprovalAnswered>): boolean =>
  Option.exists(
    answer,
    (found) => found.launch === "go" || found.launch === "run_on_one"
  );

const readLaunchAnswer = async (
  api: ToolExecutionApi,
  approvalId: ApprovalId,
  context: ChordContext
): Promise<Option.Option<Option.Option<ApprovalAnswered>>> => {
  const signal = await api.readSignal(
    ApprovalAnsweredSignal,
    approvalId,
    context
  );

  if (signal === undefined) {
    return Option.none();
  }

  return Option.some(
    signal.kind === "expired"
      ? Option.some<ApprovalAnswered>({ decision: "expired", note: null })
      : decodeAnswered(signal.value)
  );
};

const budgetMicros = (usd: Option.Option<number>): Option.Option<number> =>
  Option.map(usd, (dollars) => Math.round(dollars * 1_000_000));

export const proposalOf = (
  args: WorkflowPlanArgs,
  threadId: ThreadId,
  taskId: TaskId,
  hash: ScriptHash,
  plan: DryRunPlan
): WorkflowProposal => ({
  threadId,
  workflowId: workflowIdOf(taskId),
  approvalId: approvalIdOf(taskId),
  name: args.name,
  description: args.description,
  scriptHash: hash,
  args: Option.fromNullishOr(args.args),
  models: args.models ?? [],
  maxNodes: Option.fromUndefinedOr(args.max_nodes),
  maxListMicros: budgetMicros(Option.fromUndefinedOr(args.max_usd)),
  maxTokens: Option.fromUndefinedOr(args.max_tokens),
  callSites: plan.sites,
  nodeCount: plan.nodeCount,
  unbounded: plan.unbounded,
  estimate: plan.estimate,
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

export interface WorkflowPlanSupport {
  readonly files: FileSystem.FileSystem;
  readonly sandboxMemoryBytes: number;
}

type ScriptChoice =
  | { readonly _tag: "script"; readonly script: string }
  | { readonly _tag: "recipe"; readonly recipe: RecipeName };

const choiceOf = (args: WorkflowPlanArgs): Option.Option<ScriptChoice> => {
  if (args.script !== undefined && args.recipe === undefined) {
    return Option.some({ _tag: "script", script: args.script });
  }

  return args.recipe !== undefined && args.script === undefined
    ? Option.some({ _tag: "recipe", recipe: args.recipe })
    : Option.none();
};

const recipeOf = async (
  support: WorkflowPlanSupport,
  runner: DurableRunner,
  api: ToolExecutionApi,
  threadId: ThreadId,
  name: RecipeName,
  context: ChordContext
): Promise<Result.Result<Recipe, RecipeNotFound>> => {
  const agent = await api.agent(context);

  return await runner.run(
    resolveRecipe(support.files, Option.fromUndefinedOr(agent.cwd), name).pipe(
      Effect.tapErrorTag("RecipeNotFound", (missing) =>
        Effect.logInfo("workflow.recipe_refused").pipe(
          Effect.annotateLogs({ threadId, recipe: missing.recipe })
        )
      ),
      Effect.result
    ),
    context
  );
};

const answeredRecipe = async (
  choice: ScriptChoice,
  answer: Option.Option<ApprovalAnswered>,
  load: (name: RecipeName) => Promise<Result.Result<Recipe, RecipeNotFound>>
): Promise<Result.Result<Option.Option<Recipe>, RecipeNotFound>> =>
  choice._tag === "recipe" && startsRun(answer)
    ? Result.map(await load(choice.recipe), Option.some)
    : Result.succeed(Option.none());

const workflowSourceFor = async (
  choice: ScriptChoice,
  load: (name: RecipeName) => Promise<Result.Result<Recipe, RecipeNotFound>>
): Promise<Result.Result<WorkflowSource, string>> => {
  if (choice._tag === "script" && isRewrittenWorkflow(choice.script)) {
    return Result.fail(PRELUDED_TEXT);
  }

  const text =
    choice._tag === "script"
      ? Result.succeed(choice.script)
      : Result.map(
          Result.mapError(
            await load(choice.recipe),
            (missing) => `${missing.message} Nothing was proposed.`
          ),
          (recipe) => recipe.source
        );

  return Result.flatMap(text, (source) =>
    Option.match(workflowSourceOf(source), {
      onNone: () => Result.fail(NOT_A_WORKFLOW_TEXT),
      onSome: Result.succeed,
    })
  );
};

const dryRun = async (
  support: WorkflowPlanSupport,
  runner: DurableRunner,
  args: WorkflowPlanArgs,
  threadId: ThreadId,
  source: WorkflowSource,
  context: ChordContext
): Promise<Result.Result<DryRunPlan, string>> =>
  await runner.run(
    dryRunWorkflow({
      name: args.name,
      script: source,
      args: args.args ?? null,
      budgetTokens: Option.fromUndefinedOr(args.max_tokens),
      limits: dryRunLimits(support.sandboxMemoryBytes),
    }).pipe(
      Effect.tapErrorTag("DryRunRefused", (refused) =>
        Effect.logInfo("workflow.dry_run_refused").pipe(
          Effect.annotateLogs({ threadId, reason: refused.reason })
        )
      ),
      Effect.result,
      Effect.map((result) =>
        Result.mapError(
          result,
          (refused) => `${refused.message} Nothing was proposed.`
        )
      )
    ),
    context
  );

export const workflowPlanTool = (
  proposer: WorkflowProposer["Service"],
  runner: DurableRunner,
  support: WorkflowPlanSupport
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

    const plan = decoded.success;
    const choice = choiceOf(plan);

    if (Option.isNone(choice)) {
      return errorResult(SCRIPT_OR_RECIPE_TEXT);
    }

    const argsChars = JSON.stringify(plan.args ?? null).length;

    if (argsChars > ARGS_MAX_CHARS) {
      return errorResult(ARGS_TOO_LARGE_TEXT(argsChars));
    }

    const load = async (name: RecipeName) =>
      await recipeOf(support, runner, api, caller.success, name, context);
    const workflowId = workflowIdOf(api.taskId);
    const approvalId = approvalIdOf(api.taskId);
    const answer = await readLaunchAnswer(api, approvalId, context);

    const requested = Option.fromUndefinedOr(
      await api.memo<string>(PLAN_REQUESTED_MEMO, context)
    );

    if (Option.isSome(answer)) {
      const recipe = await answeredRecipe(choice.value, answer.value, load);

      if (Result.isFailure(recipe)) {
        return errorResult(RECIPE_GONE_TEXT(plan.name, recipe.failure));
      }

      const changed = Option.filter(recipe.success, (saved) =>
        Option.exists(requested, (hash) => hash !== scriptHash(saved.source))
      );

      return Option.isSome(changed)
        ? errorResult(RECIPE_CHANGED_TEXT(plan.name, changed.value))
        : said(
            launchAnswerText(
              workflowId,
              plan.name,
              answer.value,
              recipe.success
            ),
            {
              workflowId,
              approvalId,
              outcome: outcomeWord(answer.value),
            }
          );
    }

    if (Option.isNone(requested)) {
      const source = await workflowSourceFor(choice.value, load);

      if (Result.isFailure(source)) {
        return errorResult(source.failure);
      }

      const tried = await dryRun(
        support,
        runner,
        plan,
        caller.success,
        source.success,
        context
      );

      if (Result.isFailure(tried)) {
        return errorResult(tried.failure);
      }

      const refusal = await propose(
        proposer,
        runner,
        proposalOf(
          plan,
          caller.success,
          api.taskId,
          source.success.hash,
          tried.success
        ),
        context
      );

      if (Option.isSome(refusal)) {
        return errorResult(refusal.value);
      }

      await api.memo(PLAN_REQUESTED_MEMO, source.success.hash, context);
    }

    return parkOnLaunch(approvalId);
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
