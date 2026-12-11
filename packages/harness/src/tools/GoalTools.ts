import { ApprovalId, CriterionId, ThreadId } from "@cairn/domain/Ids";
import { PROPOSE_GOAL_TOOL } from "@cairn/domain/SubagentTools";
import { CriterionSpec, DisplayText, ModelSpec } from "@cairn/domain/Types";
import type { Judge, ThreadRole } from "@cairn/domain/Types";
import type { Context as ChordContext } from "@earendil-works/chord/context";
import type {
  Extension,
  ToolExecutionApi,
  ToolExecutionResult,
  ToolPark,
  ToolRegistration,
} from "@earendil-works/pi-durable";
import { defineExtension } from "@earendil-works/pi-durable";
import {
  Array as Arr,
  Context,
  Effect,
  Layer,
  Option,
  Result,
  Schema,
  SchemaTransformation,
} from "effect";

import { durableRunner } from "../pi/Durable.ts";
import type { DurableRunner } from "../pi/Durable.ts";
import { readThreadBinding } from "../pi/ThreadDoc.ts";
import type { ThreadBinding } from "../pi/ThreadDoc.ts";
import {
  ApprovalAnswered,
  ApprovalAnsweredSignal,
  approvalIdOf,
} from "./ApprovalGate.ts";
import { errorResult } from "./CodingTools.ts";
import {
  toJsonValue,
  toolArgumentsDecoder,
  toolParameters,
} from "./SchemaParams.ts";

export const GOAL_TOOLS_EXTENSION = "cairn.goal-tools";

export const GOAL_REQUESTED_MEMO = "cairn.goal.requested";

export const GOAL_MAX_CRITERIA = 32;

export const GOAL_COMMAND_MAX_ARGS = 64;

export const GOAL_COMMAND_DEFAULT_TIMEOUT_SEC = 600;

export const GOAL_COMMAND_MAX_TIMEOUT_SEC = 3600;

export const ProposedJudge = Schema.Literals(["user", "model", "command"]);

export type ProposedJudge = typeof ProposedJudge.Type;

const trimmed = <A>(schema: Schema.Codec<A, string>, description: string) =>
  Schema.String.annotate({ description }).pipe(
    Schema.decodeTo(schema, SchemaTransformation.trim())
  );

const StatedText = DisplayText.check(Schema.isMinLength(1));

export const GoalCriterionArgs = Schema.Struct({
  id: trimmed(
    CriterionId,
    "A short id for the criterion, unique in this goal, such as tests or docs."
  ),
  text: trimmed(StatedText, "The condition, stated so its judge can check it."),
  judge: ProposedJudge.annotate({
    description:
      "Who decides it. user: the user marks it met or not on the goal panel. model: a model judge reads the work against the rubric. command: a command whose exit code decides.",
  }),
  model: Schema.optionalKey(
    trimmed(
      ModelSpec,
      "Model judges only. The judge's model, provider/model as the models tool lists it. Leave it out to judge on the judge model the user set in Settings. Never name this thread's own model: a judge on it would grade its own work."
    )
  ),
  rubric: Schema.optionalKey(
    trimmed(
      StatedText,
      "Model judges only, and required for them: what evidence meets the criterion."
    )
  ),
  argv: Schema.optionalKey(
    Schema.Array(Schema.String.check(Schema.isMinLength(1)))
      .check(Schema.isMinLength(1), Schema.isMaxLength(GOAL_COMMAND_MAX_ARGS))
      .annotate({
        description:
          'Command judges only, and required for them: the command as an argv list, run without a shell in the thread\'s folder, such as ["pnpm", "test"].',
      })
  ),
  expect_exit: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 255 })).annotate({
      description:
        "Command judges only. The exit code that means met. Default 0.",
    })
  ),
  timeout_sec: Schema.optionalKey(
    Schema.Int.check(
      Schema.isBetween({ minimum: 1, maximum: GOAL_COMMAND_MAX_TIMEOUT_SEC })
    ).annotate({
      description: `Command judges only. Seconds before the command is cut off. Default ${String(GOAL_COMMAND_DEFAULT_TIMEOUT_SEC)}, at most ${String(GOAL_COMMAND_MAX_TIMEOUT_SEC)}.`,
    })
  ),
});

export type GoalCriterionArgs = typeof GoalCriterionArgs.Type;

export const ProposeGoalArgs = Schema.Struct({
  objective: trimmed(
    StatedText,
    "What the goal is, in a sentence, shown to the user on the goal card and panel."
  ),
  criteria: Schema.Array(GoalCriterionArgs)
    .check(Schema.isMinLength(1), Schema.isMaxLength(GOAL_MAX_CRITERIA))
    .annotate({
      description: `The checkable conditions that together mean the goal is met, 1 to ${String(GOAL_MAX_CRITERIA)}, each with the judge that decides it.`,
    }),
});

export type ProposeGoalArgs = typeof ProposeGoalArgs.Type;

export const GoalProposal = Schema.Struct({
  threadId: ThreadId,
  approvalId: ApprovalId,
  objective: DisplayText,
  criteria: Schema.NonEmptyArray(CriterionSpec),
});

export type GoalProposal = typeof GoalProposal.Type;

export const GoalProposalRefusedReason = Schema.Literals([
  "unknown_thread",
  "own_model",
  "no_judge_model",
  "model_unavailable",
]);

export type GoalProposalRefusedReason = typeof GoalProposalRefusedReason.Type;

export class GoalProposalRefused extends Schema.TaggedError<GoalProposalRefused>()(
  "GoalProposalRefused",
  {
    approvalId: ApprovalId,
    reason: GoalProposalRefusedReason,
    message: Schema.String,
  }
) {}

export class GoalsUnavailable extends Schema.TaggedError<GoalsUnavailable>()(
  "GoalsUnavailable",
  {
    operation: Schema.Literals(["propose"]),
    cause: Schema.Defect(),
  }
) {}

export class GoalOperations extends Context.Service<
  GoalOperations,
  {
    propose(
      proposal: GoalProposal
    ): Effect.Effect<void, GoalProposalRefused | GoalsUnavailable>;
  }
>()("cairn/harness/tools/GoalTools/GoalOperations") {}

export const GoalOutcome = Schema.Literals([
  "accepted",
  "declined",
  "expired",
  "cancelled",
]);

export type GoalOutcome = typeof GoalOutcome.Type;

export const GoalProposalDetails = Schema.Struct({
  approvalId: ApprovalId,
  outcome: GoalOutcome,
});

export type GoalProposalDetails = typeof GoalProposalDetails.Type;

export const PROPOSE_GOAL_DESCRIPTION = `Propose a goal for this project thread: an objective and the criteria that together mean it is met, each with the outside judge that decides it: the user, a model judge or a command. The user reads it on a goal card and accepts or declines it; your run waits for the answer. Accepting makes it this thread's goal, in place of any goal it had, and the goal panel then shows each criterion's state. Propose a goal when the user asks for one or agrees to work toward a stated outcome, not for a single small task.`;

const ROLE_NAMES: Readonly<Record<ThreadRole, string>> = {
  project: "a project thread",
  scratch: "a scratch thread",
  subagent: "a subagent",
  workflow_node: "a workflow node",
  judge: "a judge",
};

export const GOAL_UNBOUND_TEXT = `${PROPOSE_GOAL_TOOL} works only in a Cairn thread, and this conversation is not bound to one, so nothing was proposed.`;

export const GOAL_NO_ROLE_TEXT = `${PROPOSE_GOAL_TOOL} needs to know this thread's role, and this conversation does not record one, so nothing was proposed.`;

export const GOAL_REFUSED_ROLE_TEXT = (role: ThreadRole): string => {
  if (role === "judge") {
    return `${PROPOSE_GOAL_TOOL} is not available to a judge, so nothing was proposed.`;
  }

  return role === "scratch"
    ? `${PROPOSE_GOAL_TOOL} is for project threads: a goal belongs to a project's project thread, and this is a scratch thread, so nothing was proposed. Tell the user to set the goal from a project.`
    : `${PROPOSE_GOAL_TOOL} is for project threads: a goal belongs to the project thread the user talks to, and this thread is ${ROLE_NAMES[role]}, so nothing was proposed. Report your result instead; your parent accepts it.`;
};

const argvText = (argv: ReadonlyArray<string>): string =>
  argv
    .map((arg) => (/[\s"']/u.test(arg) ? JSON.stringify(arg) : arg))
    .join(" ");

const judgeName = (judge: Judge): string => {
  switch (judge._tag) {
    case "user": {
      return "the user";
    }
    case "model": {
      return Option.match(judge.spec, {
        onNone: () => "the judge model",
        onSome: (spec) => `a model judge on ${spec}`,
      });
    }
    case "command": {
      return `the command ${argvText(judge.argv)}`;
    }
    default: {
      return judge satisfies never;
    }
  }
};

const criterionLine = (criterion: CriterionSpec): string =>
  `${criterion.id} (${judgeName(criterion.judge)}): ${criterion.text}`;

export const GOAL_ACCEPTED_TEXT = (
  objective: string,
  criteria: ReadonlyArray<CriterionSpec>
): string =>
  [
    `The user accepted the goal "${objective}". It is now this thread's goal, with ${String(criteria.length)} criteri${criteria.length === 1 ? "on" : "a"}:`,
    ...criteria.map((criterion) => `- ${criterionLine(criterion)}`),
    "Work toward it. A criterion is met only when its judge records a verdict: the user marks the ones they judge on the goal panel, so tell them when one is ready to check.",
  ].join("\n");

export const GOAL_DECLINED_TEXT = (note: Option.Option<string>): string =>
  Option.match(note, {
    onNone: () =>
      "The user declined the goal, so no goal was set. Ask the user what they want before proposing another.",
    onSome: (text) =>
      `The user declined the goal, so no goal was set. Their note: "${text}" Propose a revised goal that does what the note says, or ask the user what they want.`,
  });

export const GOAL_EXPIRED_TEXT =
  "The goal proposal expired without an answer. No goal was set.";

export const GOAL_CANCELLED_TEXT = (reason: Option.Option<string>): string =>
  `The goal proposal was cancelled before the user answered it${Option.match(
    reason,
    { onNone: () => "", onSome: (why) => ` (${why})` }
  )}. No goal was set.`;

export const GOAL_DUPLICATE_TEXT = (id: string): string =>
  `criteria: the id ${id} names more than one criterion. Give each criterion its own id. Nothing was proposed.`;

export const GOAL_NEEDS_RUBRIC_TEXT = (index: number): string =>
  `criteria[${String(index)}].rubric: a model judge needs a rubric saying what evidence meets the criterion. Nothing was proposed.`;

export const GOAL_NEEDS_ARGV_TEXT = (index: number): string =>
  `criteria[${String(index)}].argv: a command judge needs the command as an argv list, such as ["pnpm", "test"]. It runs without a shell in the thread's folder. Nothing was proposed.`;

const JUDGE_FIELDS = {
  user: [],
  model: ["model", "rubric"],
  command: ["argv", "expect_exit", "timeout_sec"],
} as const satisfies Record<
  ProposedJudge,
  ReadonlyArray<Exclude<keyof GoalCriterionArgs, "id" | "text" | "judge">>
>;

type JudgeField = (typeof JUDGE_FIELDS)[ProposedJudge][number];

const JUDGE_WORDS: Readonly<Record<ProposedJudge, string>> = {
  user: "a criterion the user judges",
  model: "a model judge",
  command: "a command judge",
};

export const GOAL_FOREIGN_FIELDS_TEXT = (
  index: number,
  judge: ProposedJudge,
  fields: Arr.NonEmptyReadonlyArray<JudgeField>
): string =>
  `criteria[${String(index)}]: ${fields.join(", ")} ${fields.length === 1 ? "is" : "are"} not for ${JUDGE_WORDS[judge]}. Drop ${fields.length === 1 ? "it" : "them"}, or change the judge. Nothing was proposed.`;

export const GOAL_NO_CRITERIA_TEXT =
  "criteria: a goal needs at least one criterion. Nothing was proposed.";

const refusedText = (refused: GoalProposalRefused): string =>
  `${refused.message} Nothing was proposed.`;

const UNAVAILABLE_TEXT =
  "Cairn could not put the goal to the user, so nothing was proposed. Tell the user.";

const encodeDetails = toJsonValue(GoalProposalDetails);

const decodeAnswered = Schema.decodeUnknownOption(ApprovalAnswered);

const decodeArgs = toolArgumentsDecoder(PROPOSE_GOAL_TOOL, ProposeGoalArgs);

const foreignFields = (
  criterion: GoalCriterionArgs
): ReadonlyArray<JudgeField> =>
  ProposedJudge.literals
    .flatMap((judge) => (judge === criterion.judge ? [] : JUDGE_FIELDS[judge]))
    .filter((field) => criterion[field] !== undefined);

const ownJudgeOf = (
  criterion: GoalCriterionArgs,
  index: number
): Result.Result<Judge, string> => {
  switch (criterion.judge) {
    case "user": {
      return Result.succeed({ _tag: "user" });
    }
    case "model": {
      return criterion.rubric === undefined
        ? Result.fail(GOAL_NEEDS_RUBRIC_TEXT(index))
        : Result.succeed({
            _tag: "model",
            spec: Option.fromUndefinedOr(criterion.model),
            rubric: criterion.rubric,
          });
    }
    case "command": {
      const argv = criterion.argv ?? [];

      return Arr.isReadonlyArrayNonEmpty(argv)
        ? Result.succeed({
            _tag: "command",
            argv,
            expectExit: criterion.expect_exit ?? 0,
            timeoutSec:
              criterion.timeout_sec ?? GOAL_COMMAND_DEFAULT_TIMEOUT_SEC,
          })
        : Result.fail(GOAL_NEEDS_ARGV_TEXT(index));
    }
    default: {
      return criterion.judge satisfies never;
    }
  }
};

const judgeOf = (
  criterion: GoalCriterionArgs,
  index: number
): Result.Result<Judge, string> => {
  const foreign = foreignFields(criterion);

  return Arr.isReadonlyArrayNonEmpty(foreign)
    ? Result.fail(GOAL_FOREIGN_FIELDS_TEXT(index, criterion.judge, foreign))
    : ownJudgeOf(criterion, index);
};

const firstDuplicate = (
  criteria: ReadonlyArray<GoalCriterionArgs>
): Option.Option<string> =>
  Option.fromUndefinedOr(
    criteria.find(
      (criterion, index) =>
        criteria.findIndex((other) => other.id === criterion.id) !== index
    )?.id
  );

export const goalProposalOf = (
  args: ProposeGoalArgs,
  threadId: ThreadId,
  approvalId: ApprovalId
): Result.Result<GoalProposal, string> => {
  const duplicate = firstDuplicate(args.criteria);

  if (Option.isSome(duplicate)) {
    return Result.fail(GOAL_DUPLICATE_TEXT(duplicate.value));
  }

  return Result.flatMap(
    Result.all(
      Arr.map(args.criteria, (criterion, index) =>
        Result.map(judgeOf(criterion, index), (judge): CriterionSpec => ({
          id: criterion.id,
          text: criterion.text,
          judge,
        }))
      )
    ),
    (criteria): Result.Result<GoalProposal, string> =>
      Arr.isReadonlyArrayNonEmpty(criteria)
        ? Result.succeed({
            threadId,
            approvalId,
            objective: args.objective,
            criteria,
          })
        : Result.fail(GOAL_NO_CRITERIA_TEXT)
  );
};

const callerThreadOf = (
  binding: ThreadBinding
): Result.Result<ThreadId, string> => {
  if (Option.isNone(binding.threadId)) {
    return Result.fail(GOAL_UNBOUND_TEXT);
  }

  if (Option.isNone(binding.role)) {
    return Result.fail(GOAL_NO_ROLE_TEXT);
  }

  return binding.role.value === "project"
    ? Result.succeed(binding.threadId.value)
    : Result.fail(GOAL_REFUSED_ROLE_TEXT(binding.role.value));
};

const said = (
  text: string,
  approvalId: ApprovalId,
  outcome: GoalOutcome
): ToolExecutionResult => ({
  output: [{ type: "text", text }],
  details: encodeDetails({ approvalId, outcome }),
});

const outcomeOf = (answer: Option.Option<ApprovalAnswered>): GoalOutcome =>
  Option.match(answer, {
    onNone: () => "cancelled",
    onSome: ({ decision }) => {
      switch (decision) {
        case "accept_once":
        case "accept_for_thread": {
          return "accepted";
        }
        case "decline": {
          return "declined";
        }
        case "expired": {
          return "expired";
        }
        case "cancelled":
        case "answer": {
          return "cancelled";
        }
        default: {
          return decision satisfies never;
        }
      }
    },
  });

export const goalAnswerText = (
  proposal: GoalProposal,
  answer: Option.Option<ApprovalAnswered>
): string => {
  const note = Option.flatMap(answer, (found) =>
    Option.fromNullishOr(found.note)
  );

  const outcome = outcomeOf(answer);

  switch (outcome) {
    case "accepted": {
      return GOAL_ACCEPTED_TEXT(proposal.objective, proposal.criteria);
    }
    case "declined": {
      return GOAL_DECLINED_TEXT(note);
    }
    case "expired": {
      return GOAL_EXPIRED_TEXT;
    }
    case "cancelled": {
      return GOAL_CANCELLED_TEXT(note);
    }
    default: {
      return outcome satisfies never;
    }
  }
};

const answered = async (
  api: ToolExecutionApi,
  proposal: GoalProposal,
  context: ChordContext
): Promise<Option.Option<ToolExecutionResult>> => {
  const signal = await api.readSignal(
    ApprovalAnsweredSignal,
    proposal.approvalId,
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
    said(
      goalAnswerText(proposal, answer),
      proposal.approvalId,
      outcomeOf(answer)
    )
  );
};

const parkOnAnswer = (approvalId: ApprovalId): ToolPark => ({
  kind: "sleep",
  signals: [ApprovalAnsweredSignal.key(approvalId)],
});

const propose = async (
  operations: GoalOperations["Service"],
  runner: DurableRunner,
  proposal: GoalProposal,
  context: ChordContext
): Promise<Option.Option<string>> =>
  await runner.run(
    operations.propose(proposal).pipe(
      Effect.as(Option.none<string>()),
      Effect.catchTags({
        GoalProposalRefused: (refused) =>
          Effect.succeedSome(refusedText(refused)),
        GoalsUnavailable: () => Effect.succeedSome(UNAVAILABLE_TEXT),
      })
    ),
    context
  );

export const proposeGoalTool = (
  operations: GoalOperations["Service"],
  runner: DurableRunner
): ToolRegistration => ({
  name: PROPOSE_GOAL_TOOL,
  description: PROPOSE_GOAL_DESCRIPTION,
  parameters: toolParameters(ProposeGoalArgs),
  replay: "safe",
  execute: async (args: unknown, api, context) => {
    const binding = await readThreadBinding(api, api.conversationId, context);
    const caller = callerThreadOf(binding);

    if (Result.isFailure(caller)) {
      return errorResult(caller.failure);
    }

    const decoded = decodeArgs(args);

    if (Result.isFailure(decoded)) {
      return errorResult(decoded.failure.message);
    }

    const proposal = goalProposalOf(
      decoded.success,
      caller.success,
      approvalIdOf(api.taskId)
    );

    if (Result.isFailure(proposal)) {
      return errorResult(proposal.failure);
    }

    const outcome = await answered(api, proposal.success, context);

    if (Option.isSome(outcome)) {
      return outcome.value;
    }

    const requested = await api.memo<string>(GOAL_REQUESTED_MEMO, context);

    if (requested === undefined) {
      const refusal = await propose(
        operations,
        runner,
        proposal.success,
        context
      );

      if (Option.isSome(refusal)) {
        return errorResult(refusal.value);
      }

      await api.memo(GOAL_REQUESTED_MEMO, proposal.success.approvalId, context);
    }

    return parkOnAnswer(proposal.success.approvalId);
  },
});

export class GoalTools extends Context.Service<
  GoalTools,
  { readonly extension: Extension }
>()("cairn/harness/tools/GoalTools") {
  static readonly layerNoDeps = Layer.effect(
    GoalTools,
    Effect.gen(function* () {
      const operations = yield* GoalOperations;
      const runner = yield* durableRunner;

      return GoalTools.of({
        extension: defineExtension({
          name: GOAL_TOOLS_EXTENSION,
          tools: [proposeGoalTool(operations, runner)],
        }),
      });
    })
  );
}
