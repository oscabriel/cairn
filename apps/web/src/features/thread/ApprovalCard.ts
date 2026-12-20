import { RequestedApproval } from "@cairn/domain/aggregates/Approval";
import { ApprovalId, BRAIN_KEY, BrainId, ThreadId } from "@cairn/domain/Ids";
import {
  AcceptDecision,
  BriefDecision,
  HAND_EDIT_TOOL,
  LaunchDecision,
  ToolGateDecision,
  toolGateOffers,
  toolGateTakesNote,
} from "@cairn/domain/Types";
import type {
  Budget,
  DisplayText,
  Judge,
  QuestionPayload,
  RichQuestion,
} from "@cairn/domain/Types";
import type { Machines } from "@cairn/domain/views/MachinesView";
import { Match, Option, Redacted, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { Button, buttonDefaults } from "../../kit/Button.ts";
import type { ButtonVariant } from "../../kit/Button.ts";
import { Card, RecordLines } from "../../kit/Card.ts";
import { Chip } from "../../kit/Chip.ts";
import { classNames, TYPE, WEIGHT_MEDIUM } from "../../kit/Classes.ts";
import { fieldDefaults, TextField } from "../../kit/Field.ts";
import { Icon, StatusGlyph } from "../../kit/Icons.ts";
import { CairnUi } from "../../queries/CairnUi.ts";
import { MintId } from "../../queries/ClientCommands.ts";
import { ProvideSecret } from "../../queries/SecretCommands.ts";
import { TranscriptQuery } from "../../queries/TranscriptQuery.ts";
import type { TranscriptState } from "../../queries/TranscriptState.ts";
import type { CommandFailure } from "../Describe.ts";
import {
  budgetText,
  callFailureText,
  commandFailureText,
  dollarsOfMicros,
  microsOfDollars,
  modeWord,
  spentText,
  titleOr,
} from "../Describe.ts";
import { TOUCH_CONTROLS } from "../machines/MachineParts.ts";
import { machinesOf, onPlace } from "../machines/MachinePlace.ts";
import { replacedObjectiveOf } from "./GoalPanel.ts";
import { handAskOf, handAskTitle, heldWorkOf, isHandAsk } from "./HandAsk.ts";
import type { HandAsk, HeldWork } from "./HandAsk.ts";
import { LaunchPlanLines } from "./LaunchPlanLines.ts";
import {
  RichQuestionList,
  richReply,
  withCustom,
  withPick,
} from "./RichQuestionForm.ts";
import { parseTranscriptItems } from "./TranscriptParse.ts";

export const ApprovalCardMessage = UiSchema.TaggedEnum({
  UpdatedNote: { text: Schema.String },
  UpdatedAnswer: { text: Schema.String },
  UpdatedBudget: { text: Schema.String },
  ClickedToolGate: { decision: ToolGateDecision },
  ClickedBrief: { decision: BriefDecision },
  MintedChildThread: { childThreadId: Schema.String },
  ClickedOption: { text: Schema.String },
  ClickedAnswer: {},
  ClickedDeclineQuestion: {},
  ToggledPick: { question: Schema.Int, label: Schema.String },
  UpdatedCustom: { question: Schema.Int, text: Schema.String },
  ClickedSendAnswers: {},
  ClickedLaunch: { decision: LaunchDecision },
  ClickedBudgetRaise: { decision: AcceptDecision },
  ClickedGoalCriteria: { decision: AcceptDecision },
  UpdatedSecret: { value: Schema.Redacted(Schema.String) },
  ClickedProvideSecret: {},
  ClickedDeclineSecret: {},
  ToggledReading: {},
  SucceededAnswer: {},
  FailedAnswer: { reason: Schema.String },
});

export type ApprovalCardMessage = typeof ApprovalCardMessage.Type;

export const ApprovalCardEvents = UiSchema.TaggedEnum({
  Answered: { approvalId: ApprovalId },
});

export const ApprovalCardProps = Schema.Struct({
  threadId: ThreadId,
  approvalId: ApprovalId,
  approval: RequestedApproval,
  brainId: Schema.optionalKey(BrainId),
  pinsActions: Schema.optionalKey(Schema.Boolean),
});

export type ApprovalCardProps = typeof ApprovalCardProps.Type;

export const ApprovalCardModel = Schema.Struct({
  note: Schema.String,
  answer: Schema.String,
  budget: Schema.String,
  secret: Schema.Redacted(Schema.String),
  picks: Schema.Array(Schema.Array(Schema.String)),
  customs: Schema.Array(Schema.String),
  reading: Schema.Boolean,
  error: Schema.Option(Schema.String),
});

export type ApprovalCardModel = typeof ApprovalCardModel.Type;

const answered = <R>(
  command: Command.Unmatched<unknown, CommandFailure, R, "Effect">
) =>
  command.pipe(
    Command.match({
      onSuccess: () => ApprovalCardMessage.SucceededAnswer(),
      onFailure: (failure: CommandFailure) =>
        ApprovalCardMessage.FailedAnswer({
          reason: commandFailureText(failure),
        }),
    })
  );

const noteOf = (model: ApprovalCardModel): Option.Option<DisplayText> =>
  model.note.trim() === "" ? Option.none() : Option.some(model.note.trim());

const budgetOverride = (
  model: ApprovalCardModel,
  base: Budget
): Option.Option<Budget> =>
  Option.map(microsOfDollars(model.budget), (micros) => ({
    ...base,
    maxListMicros: Option.some(micros),
  }));

export const BUDGET_UNREADABLE = "Write the budget in dollars, such as 12.50.";

const budgetUnreadable = (model: ApprovalCardModel, base: Budget): boolean =>
  model.budget.trim() !== "" && Option.isNone(budgetOverride(model, base));

const titleOfKind = (
  approval: RequestedApproval,
  machines: Option.Option<Machines>
): string =>
  Option.match(handAskOf(approval, machines), {
    onNone: () => TITLE[approval.kind],
    onSome: handAskTitle,
  });

const TITLE: Readonly<Record<RequestedApproval["kind"], string>> = {
  tool_gate: "Allow a tool?",
  subagent_brief: "Start a subagent?",
  question: "A question for you",
  workflow_launch: "Launch a workflow?",
  budget_raise: "Raise the budget?",
  goal_criteria: "Agree on the goal?",
  secret_request: "A secret for the agent",
};

const NO_SECRET = Redacted.make("");

export const SECRET_HINT =
  "It goes to a file only the agent's commands read, and never into the chat.";

const heldByParent = (approval: RequestedApproval): boolean =>
  approval.kind === "question" && approval.route === "parent";

const NO_MACHINES: Option.Option<Machines> = Option.none();

const askedPlace = (h: Html.H<ApprovalCardMessage>, ask: HandAsk) => [
  ask.where !== "" &&
    h.span
      .attr("data-slot", "gated-asked-place")
      .class("block wrap-anywhere text-ink-2")
      .children(ask.where),
  Option.isSome(ask.workingDirectory) &&
    h.span
      .attr("data-slot", "gated-working-directory")
      .class("block wrap-anywhere text-ink-2")
      .children(
        "Working directory: ",
        h.span
          .class("font-(family-name:--font-code)")
          .children(ask.workingDirectory.value)
      ),
];

const placeLine = (h: Html.H<ApprovalCardMessage>, ask: HandAsk) =>
  h.p
    .attr("data-slot", "gated-place")
    .class(
      "mb-(--space-2) flex min-w-0 items-start gap-(--space-1-5) text-ink-1",
      TYPE.small
    )
    .children(
      h.span
        .class("flex h-5 shrink-0 items-center text-ink-3")
        .children(Icon(h, "Desktop", "small")),
      Option.match(ask.place, {
        onNone: () => h.span.class("wrap-anywhere").children(ask.where),
        onSome: (place) =>
          h.span
            .class("min-w-0")
            .children(
              h.span.class(WEIGHT_MEDIUM).children(onPlace(place)),
              Option.isSome(place.folder) && [
                " · ",
                h.span
                  .class("wrap-anywhere font-(family-name:--font-code)")
                  .children(place.folder.value),
              ],
              askedPlace(h, ask)
            ),
      })
    );

type Read = AsyncResult.AsyncResult<TranscriptState, unknown>;

export const NOT_FOUND_WHOLE =
  "All of it is in the thread. Open the thread to read it before you allow this.";

interface CutWords {
  readonly start: string;
  readonly open: string;
  readonly close: string;
  readonly loading: string;
  readonly absent: string;
}

const CUT_WORDS: Readonly<Record<"everywhere" | "in_thread", CutWords>> = {
  in_thread: {
    start: "Only the start is shown. Read all of it before you allow this.",
    open: "Read all of it",
    close: "Show the start",
    loading: "Loading all of it.",
    absent: NOT_FOUND_WHOLE,
  },
  everywhere: {
    start: "Only the start is shown.",
    open: "Show more of it",
    close: "Show less",
    loading: "Loading more of it.",
    absent: "The thread holds no more of it.",
  },
};

const heldNote = (
  words: CutWords,
  held: Option.Option<HeldWork>,
  read: Read
): string => {
  if (Option.isSome(held)) {
    return held.value.whole
      ? "This is all of it."
      : "This is more of it, but not all. The thread does not hold the rest.";
  }

  return AsyncResult.isInitial(read) ? words.loading : words.absent;
};

const UNREADABLE_TEXT: Readonly<Record<string, string>> = {
  [HAND_EDIT_TOOL]:
    "These changes are too long for Cairn to show in full. You see only the start, so allowing them means allowing something you cannot read in full.",
};

const UNREADABLE_COMMAND_TEXT =
  "This command is too long for Cairn to show in full. You see only the start, so allowing it means allowing something you cannot read in full.";

const unreadableWarning = (h: Html.H<ApprovalCardMessage>, ask: HandAsk) =>
  h.p
    .attrs({ role: "note", "data-slot": "gated-unreadable" })
    .class(
      "flex items-start gap-(--space-2) rounded-(--radius-small) bg-tone-waiting-wash px-3 py-2 text-ink-1",
      TYPE.small,
      WEIGHT_MEDIUM
    )
    .children(
      h.span
        .class("flex h-5 shrink-0 items-center text-tone-waiting")
        .children(StatusGlyph(h, "warning", "small")),
      h.span
        .class("min-w-0")
        .children(UNREADABLE_TEXT[ask.tool] ?? UNREADABLE_COMMAND_TEXT)
    );

const cutControl = (
  h: Html.H<ApprovalCardMessage>,
  words: CutWords,
  reading: boolean,
  held: Option.Option<HeldWork>,
  read: Read
) =>
  h.div
    .attr("data-slot", "gated-cut")
    .class(
      "mb-(--space-2) flex flex-wrap items-center justify-between gap-(--space-2)",
      TYPE.small
    )
    .children(
      h.span
        .attr("role", "status")
        .class("min-w-0 flex-1 basis-40 text-ink-2")
        .children(reading ? heldNote(words, held, read) : words.start),
      Button(
        h,
        {
          ...buttonDefaults<ApprovalCardMessage>(),
          size: "small",
          variant: "secondary",
          onPress: Option.some(ApprovalCardMessage.ToggledReading()),
        },
        [reading ? words.close : words.open]
      )
    );

const handAskBody = (
  h: Html.H<ApprovalCardMessage>,
  ask: HandAsk,
  reading: boolean,
  canRead: boolean,
  read: Read,
  scrolls: boolean
) => {
  const held = Option.filter(
    reading && AsyncResult.isSuccess(read)
      ? heldWorkOf(ask, parseTranscriptItems(read.value.items))
      : Option.none(),
    ({ text, whole }) => whole || text !== ask.work
  );
  const focusable = scrolls ? { tabindex: "0" } : {};

  return [
    placeLine(h, ask),
    ask.facts !== "" &&
      h.p
        .attrs({ "data-slot": "gated-facts", ...focusable })
        .class(
          "mb-(--space-2) whitespace-pre-wrap wrap-anywhere text-ink-1",
          scrolls && "max-h-32 overflow-y-auto",
          TYPE.small,
          WEIGHT_MEDIUM
        )
        .children(ask.facts),
    Option.isSome(ask.reason) &&
      h.p
        .attrs({ "data-slot": "gated-reason", ...focusable })
        .class(
          "mb-(--space-2) whitespace-pre-wrap wrap-anywhere text-ink-2",
          scrolls && "max-h-16 overflow-y-auto",
          TYPE.small
        )
        .children(`The agent's reason: ${ask.reason.value}`),
    ask.cut !== "none" &&
      canRead &&
      cutControl(h, CUT_WORDS[ask.cut], reading, held, read),
    ask.cut === "in_thread" &&
      !canRead &&
      h.p.class("mb-(--space-2)", TYPE.small).children(NOT_FOUND_WHOLE),
    ask.work !== "" &&
      h.pre
        .attrs({ "data-slot": "gated-work", ...focusable })
        .class(
          "mb-(--space-2) rounded-(--radius-small) bg-select-1 px-3 py-2 whitespace-pre-wrap wrap-anywhere font-(family-name:--font-code) text-ink-1",
          scrolls &&
            "max-h-[min(20rem,28vh)] overflow-auto overscroll-contain supports-[height:1dvh]:max-h-[min(20rem,28dvh)]",
          TYPE.small
        )
        .children(
          Option.match(held, {
            onNone: () => ask.work,
            onSome: ({ text }) => text,
          })
        ),
  ];
};

export const approvalTitle = (
  approval: RequestedApproval,
  machines = NO_MACHINES
): string =>
  heldByParent(approval) ? "Asked its parent" : titleOfKind(approval, machines);

const HAND_ASK_CONTROLS = classNames(
  TOUCH_CONTROLS,
  "max-md:[&_footer]:gap-(--space-3) max-md:[&_footer>button]:flex-1 max-md:[&_header>:not(h3)]:hidden"
);

const ApprovalCardDef = Html.component({
  name: "ApprovalCard",
  props: ApprovalCardProps,
  model: ApprovalCardModel,
  message: ApprovalCardMessage,
  events: ApprovalCardEvents,
  queries: {
    goal: {
      query: CairnUi.GoalPanelView,
      args: ({ props }) =>
        props.approval.payload._tag === "goal_criteria"
          ? { key: props.threadId }
          : undefined,
    },
    machines: {
      query: CairnUi.MachinesView,
      args: ({ props }) =>
        isHandAsk(props.approval) ? { key: BRAIN_KEY } : undefined,
    },
    transcript: {
      query: TranscriptQuery,
      args: ({ model, props }) =>
        model.reading && props.brainId !== undefined
          ? { brainId: props.brainId, threadId: props.threadId }
          : undefined,
    },
  },
});

const NO_DECIDER = { decider: Option.none() };

const handleToolGate = ApprovalCardDef.update(
  "ClickedToolGate",
  ($, { decision }) =>
    $.evolve({ error: Option.none() }).run(
      answered(
        CairnUi.AnswerToolApproval.make({
          input: {
            approvalId: $.props.approvalId,
            threadId: $.props.threadId,
            decision,
            note: noteOf($.model),
            ...NO_DECIDER,
          },
        })
      )
    )
);

const handleBrief = ApprovalCardDef.update(
  "ClickedBrief",
  ($, { decision }) => {
    if (decision === "go") {
      const { payload } = $.props.approval;

      if (
        payload._tag === "subagent_brief" &&
        budgetUnreadable($.model, payload.budget)
      ) {
        return $.evolve({ error: Option.some(BUDGET_UNREADABLE) });
      }

      return $.evolve({ error: Option.none() }).run(
        MintId.make({ prefix: "subagent" }).pipe(
          Command.map((childThreadId) =>
            ApprovalCardMessage.MintedChildThread({ childThreadId })
          )
        )
      );
    }

    return $.evolve({ error: Option.none() }).run(
      answered(
        CairnUi.AnswerApproval.make({
          input: {
            approvalId: $.props.approvalId,
            answer: {
              _tag: "subagent_brief",
              decision,
              note: noteOf($.model),
              budget: Option.none(),
            },
            ...NO_DECIDER,
          },
        })
      )
    );
  }
);

const handleMinted = ApprovalCardDef.update(
  "MintedChildThread",
  ($, { childThreadId }) => {
    const { payload } = $.props.approval;
    const budget =
      payload._tag === "subagent_brief"
        ? budgetOverride($.model, payload.budget)
        : Option.none();

    if (
      payload._tag === "subagent_brief" &&
      budgetUnreadable($.model, payload.budget)
    ) {
      return $.evolve({ error: Option.some(BUDGET_UNREADABLE) });
    }

    return $.run(
      answered(
        CairnUi.ApproveAndReserveSubagent.make({
          input: {
            approvalId: $.props.approvalId,
            parentThreadId: $.props.threadId,
            childThreadId: ThreadId.make(childThreadId),
            note: noteOf($.model),
            budget,
            ...NO_DECIDER,
          },
        })
      )
    );
  }
);

export const reasonHint = (choices: ReadonlyArray<string>): string =>
  `Write a reason here before choosing ${choices.join(" or ")}.`;

const handleOption = ApprovalCardDef.update("ClickedOption", ($, { text }) => {
  const { payload } = $.props.approval;
  const written = $.model.answer.trim();
  const needsReason =
    payload._tag === "question" && payload.reasonFor.includes(text);

  if (needsReason && written === "") {
    return $.evolve({ error: Option.some(reasonHint([text])) });
  }

  return $.evolve({ error: Option.none() }).run(
    answered(
      CairnUi.AnswerApproval.make({
        input: {
          approvalId: $.props.approvalId,
          answer: {
            _tag: "question",
            decision: "answer",
            text,
            reason: needsReason ? Option.some(written) : Option.none(),
            answers: Option.none(),
          },
          ...NO_DECIDER,
        },
      })
    )
  );
});

const handleAnswer = ApprovalCardDef.update("ClickedAnswer", ($) =>
  $.model.answer.trim() === ""
    ? $.evolve({ error: Option.some("Write an answer first.") })
    : $.evolve({ error: Option.none() }).run(
        answered(
          CairnUi.AnswerApproval.make({
            input: {
              approvalId: $.props.approvalId,
              answer: {
                _tag: "question",
                decision: "answer",
                text: $.model.answer.trim(),
                reason: Option.none(),
                answers: Option.none(),
              },
              ...NO_DECIDER,
            },
          })
        )
      )
);

const richQuestionsOf = (approval: RequestedApproval) =>
  approval.payload._tag === "question"
    ? approval.payload.questions
    : Option.none();

const handleDeclineQuestion = ApprovalCardDef.update(
  "ClickedDeclineQuestion",
  ($) =>
    $.evolve({ error: Option.none() }).run(
      answered(
        CairnUi.AnswerApproval.make({
          input: {
            approvalId: $.props.approvalId,
            answer: {
              _tag: "question",
              decision: "decline",
              text: Option.isSome(richQuestionsOf($.props.approval))
                ? $.model.note.trim()
                : "",
              reason: Option.none(),
              answers: Option.none(),
            },
            ...NO_DECIDER,
          },
        })
      )
    )
);

const handlePick = ApprovalCardDef.update(
  "ToggledPick",
  ($, { question, label }) =>
    Option.match(richQuestionsOf($.props.approval), {
      onNone: () => $.model,
      onSome: (questions) =>
        $.evolve({
          ...withPick($.model, questions, question, label),
          error: Option.none(),
        }),
    })
);

const handleCustom = ApprovalCardDef.update(
  "UpdatedCustom",
  ($, { question, text }) =>
    Option.match(richQuestionsOf($.props.approval), {
      onNone: () => $.model,
      onSome: (questions) =>
        $.evolve({ ...withCustom($.model, questions, question, text) }),
    })
);

const handleSendAnswers = ApprovalCardDef.update("ClickedSendAnswers", ($) =>
  Option.match(richQuestionsOf($.props.approval), {
    onNone: () => $.model,
    onSome: (questions) => {
      const reply = richReply(questions, $.model);

      if (reply._tag === "Unanswered") {
        return $.evolve({
          error: Option.some(`Answer "${reply.header}" first.`),
        });
      }

      return $.evolve({ error: Option.none() }).run(
        answered(
          CairnUi.AnswerApproval.make({
            input: {
              approvalId: $.props.approvalId,
              answer: {
                _tag: "question",
                decision: "answer",
                text: reply.text,
                reason: Option.none(),
                answers: Option.some(reply.answers),
              },
              ...NO_DECIDER,
            },
          })
        )
      );
    },
  })
);

const handleLaunch = ApprovalCardDef.update(
  "ClickedLaunch",
  ($, { decision }) => {
    const { payload } = $.props.approval;

    if (payload._tag !== "workflow_launch") {
      return $.model;
    }

    const takesBudget = decision === "go" || decision === "run_on_one";
    const budget = takesBudget
      ? budgetOverride($.model, payload.budget)
      : Option.none();

    if (takesBudget && budgetUnreadable($.model, payload.budget)) {
      return $.evolve({ error: Option.some(BUDGET_UNREADABLE) });
    }

    if (decision === "send_back" && Option.isNone(noteOf($.model))) {
      return $.evolve({
        error: Option.some("Say what to change before sending it back."),
      });
    }

    return $.evolve({ error: Option.none() }).run(
      answered(
        CairnUi.AnswerWorkflowLaunch.make({
          input: {
            approvalId: $.props.approvalId,
            workflowId: payload.workflowId,
            decision,
            note: noteOf($.model),
            budget,
            ...NO_DECIDER,
          },
        })
      )
    );
  }
);

const handleBudgetRaise = ApprovalCardDef.update(
  "ClickedBudgetRaise",
  ($, { decision }) =>
    $.evolve({ error: Option.none() }).run(
      answered(
        CairnUi.AnswerBudgetRaise.make({
          input: {
            approvalId: $.props.approvalId,
            threadId: $.props.threadId,
            decision,
            note: noteOf($.model),
            ...NO_DECIDER,
          },
        })
      )
    )
);

const handleGoalCriteria = ApprovalCardDef.update(
  "ClickedGoalCriteria",
  ($, { decision }) =>
    $.evolve({ error: Option.none() }).run(
      answered(
        CairnUi.AnswerGoalCriteria.make({
          input: {
            approvalId: $.props.approvalId,
            threadId: $.props.threadId,
            decision,
            note: noteOf($.model),
            ...NO_DECIDER,
          },
        })
      )
    )
);

const handleProvideSecret = ApprovalCardDef.update(
  "ClickedProvideSecret",
  ($) => {
    const value = Redacted.value($.model.secret).trim();

    if (value === "") {
      return $.evolve({ error: Option.some("Enter the secret first.") });
    }

    return $.evolve({ secret: NO_SECRET, error: Option.none() }).run(
      ProvideSecret.make({
        threadId: $.props.threadId,
        approvalId: $.props.approvalId,
        value: Redacted.make(value),
      }).pipe(
        Command.match({
          onSuccess: () => ApprovalCardMessage.SucceededAnswer(),
          onFailure: (failure) =>
            ApprovalCardMessage.FailedAnswer({
              reason: callFailureText(failure),
            }),
        })
      )
    );
  }
);

const handleDeclineSecret = ApprovalCardDef.update(
  "ClickedDeclineSecret",
  ($) =>
    $.evolve({ secret: NO_SECRET, error: Option.none() }).run(
      answered(
        CairnUi.AnswerApproval.make({
          input: {
            approvalId: $.props.approvalId,
            answer: { _tag: "secret_request", decision: "declined" },
            ...NO_DECIDER,
          },
        })
      )
    )
);

const choice = (
  h: Html.H<ApprovalCardMessage>,
  label: string,
  message: ApprovalCardMessage,
  variant: ButtonVariant,
  options: { readonly busy: boolean; readonly disabled: boolean }
) =>
  Button(
    h,
    {
      ...buttonDefaults<ApprovalCardMessage>(),
      variant,
      size: "small",
      onPress: Option.some(message),
      isDisabled: options.busy || options.disabled,
    },
    [label]
  );

const TOOL_GATE_CHOICES: ReadonlyArray<{
  readonly label: string;
  readonly decision: ToolGateDecision;
  readonly variant: ButtonVariant;
}> = [
  { label: "Decline", decision: "decline", variant: "danger" },
  { label: "Always allow", decision: "accept_always", variant: "secondary" },
  {
    label: "Allow for this thread",
    decision: "accept_for_thread",
    variant: "secondary",
  },
  { label: "Allow once", decision: "accept_once", variant: "primary" },
];

const noteField = (
  h: Html.H<ApprovalCardMessage>,
  model: ApprovalCardModel,
  label: string
) =>
  TextField(h, {
    ...fieldDefaults("note", label, model.note, (text) =>
      ApprovalCardMessage.UpdatedNote({ text })
    ),
  });

const argvText = (argv: ReadonlyArray<string>): string =>
  argv
    .map((arg) => (/[\s"']/u.test(arg) ? JSON.stringify(arg) : arg))
    .join(" ");

const judgeLines = (h: Html.H<ApprovalCardMessage>, judge: Judge) =>
  Match.valueTags(judge, {
    user: () => [],
    model: (shown) => [
      RecordLines(h, [
        [
          "Judge model",
          Option.getOrElse(shown.spec, () => "The judge model in Settings"),
        ],
        ["Rubric", shown.rubric],
      ]),
    ],
    command: (shown) => [
      RecordLines(h, [
        ["Command", argvText(shown.argv)],
        ["Met when it exits with", String(shown.expectExit)],
        ["Time limit", `${String(shown.timeoutSec)} seconds`],
      ]),
    ],
  });

const budgetField = (
  h: Html.H<ApprovalCardMessage>,
  model: ApprovalCardModel,
  current: Budget
) =>
  TextField(h, {
    ...fieldDefaults("budget", "Budget override ($)", model.budget, (text) =>
      ApprovalCardMessage.UpdatedBudget({ text })
    ),
    placeholder: Option.some(dollarsOfMicros(current.maxListMicros)),
    hint: Option.some(
      `Approved as ${budgetText(current)} unless you change it.`
    ),
  });

export const UNBLOCKED_HINT =
  "The agent keeps working while you decide; your answer reaches it as a note.";

const richQuestionBody = (
  h: Html.H<ApprovalCardMessage>,
  model: ApprovalCardModel,
  shown: QuestionPayload,
  questions: ReadonlyArray<RichQuestion>
) => [
  h.p.children(shown.question),
  RichQuestionList(h, {
    questions,
    state: model,
    onPick: (question, label) =>
      ApprovalCardMessage.ToggledPick({ question, label }),
    onCustom: (question, text) =>
      ApprovalCardMessage.UpdatedCustom({ question, text }),
  }),
  noteField(h, model, "Reason, if you decline (optional)"),
  !shown.blocking && h.p.class("text-ink-3").children(UNBLOCKED_HINT),
];

export const ApprovalCardNoDeps = ApprovalCardDef.make({
  init: () => ({
    note: "",
    answer: "",
    budget: "",
    secret: NO_SECRET,
    picks: [],
    customs: [],
    reading: false,
    error: Option.none(),
  }),
  update: {
    ToggledReading: ($) => $.evolve({ reading: !$.model.reading }),
    UpdatedNote: ($, { text }) => $.evolve({ note: text }),
    UpdatedAnswer: ($, { text }) => $.evolve({ answer: text }),
    UpdatedBudget: ($, { text }) => $.evolve({ budget: text }),
    ClickedToolGate: handleToolGate,
    ClickedBrief: handleBrief,
    MintedChildThread: handleMinted,
    ClickedOption: handleOption,
    ClickedAnswer: handleAnswer,
    ClickedDeclineQuestion: handleDeclineQuestion,
    ToggledPick: handlePick,
    UpdatedCustom: handleCustom,
    ClickedSendAnswers: handleSendAnswers,
    ClickedLaunch: handleLaunch,
    ClickedBudgetRaise: handleBudgetRaise,
    ClickedGoalCriteria: handleGoalCriteria,
    UpdatedSecret: ($, { value }) => $.evolve({ secret: value }),
    ClickedProvideSecret: handleProvideSecret,
    ClickedDeclineSecret: handleDeclineSecret,
    SucceededAnswer: ($) =>
      $.evolve({
        note: "",
        answer: "",
        budget: "",
        secret: NO_SECRET,
        picks: [],
        customs: [],
      }).emit(ApprovalCardEvents.Answered({ approvalId: $.props.approvalId })),
    FailedAnswer: ($, { reason }) => $.evolve({ error: Option.some(reason) }),
  },
  view: (h, model) => {
    const { approval } = h.props;
    const { payload } = approval;
    const pinsActions = h.props.pinsActions ?? false;
    const machines = machinesOf(h.queries.machines);
    const handAsk = handAskOf(approval, machines);
    const title = approvalTitle(approval, machines);
    const busy =
      h.isRunning(CairnUi.AnswerToolApproval) ||
      h.isRunning(CairnUi.AnswerApproval) ||
      h.isRunning(CairnUi.ApproveAndReserveSubagent) ||
      h.isRunning(CairnUi.AnswerWorkflowLaunch) ||
      h.isRunning(CairnUi.AnswerBudgetRaise) ||
      h.isRunning(CairnUi.AnswerGoalCriteria) ||
      h.isRunning(ProvideSecret) ||
      h.isRunning(MintId);
    const idle = { busy, disabled: false };

    const body = Match.valueTags(payload, {
      tool_gate: (shown) =>
        Option.match(handAsk, {
          onNone: () => [
            h.p.children(shown.summary),
            RecordLines(h, [["Tool", shown.toolName]]),
            toolGateTakesNote(shown.toolName) &&
              noteField(h, model, "Note (optional)"),
          ],
          onSome: (ask) => [
            ...handAskBody(
              h,
              ask,
              model.reading,
              h.props.brainId !== undefined,
              h.queries.transcript,
              !pinsActions
            ),
            toolGateTakesNote(shown.toolName) &&
              noteField(h, model, "Note (optional)"),
          ],
        }),
      subagent_brief: (shown) => [
        h.p.children(shown.task),
        RecordLines(h, [
          ["Title", shown.title],
          ["Model", titleOr(shown.model, "The parent's model")],
          ["Mode", modeWord(shown.mode)],
          ["Budget", budgetText(shown.budget)],
        ]),
        noteField(h, model, "Note"),
        budgetField(h, model, shown.budget),
      ],
      question: (shown) =>
        Option.isSome(shown.questions)
          ? richQuestionBody(h, model, shown, shown.questions.value)
          : [
              h.p.children(shown.question),
              TextField(h, {
                ...fieldDefaults(
                  "answer",
                  "Your answer",
                  model.answer,
                  (text) => ApprovalCardMessage.UpdatedAnswer({ text })
                ),
                hint:
                  shown.reasonFor.length === 0
                    ? Option.none()
                    : Option.some(reasonHint(shown.reasonFor)),
              }),
              !shown.blocking &&
                h.p.class("text-ink-3").children(UNBLOCKED_HINT),
            ],
      workflow_launch: (shown) => [
        ...LaunchPlanLines(h, shown),
        noteField(h, model, "Note"),
        budgetField(h, model, shown.budget),
      ],
      budget_raise: (shown) => [
        RecordLines(h, [
          ["From", budgetText(shown.from)],
          ["To", budgetText(shown.to)],
          ["Spent", spentText(shown.spent)],
        ]),
        noteField(h, model, "Note (optional)"),
      ],
      goal_criteria: (shown) => [
        h.p.children(shown.objective),
        ...Option.match(
          AsyncResult.isSuccess(h.queries.goal)
            ? Option.flatMap(h.queries.goal.value.state, replacedObjectiveOf)
            : Option.none(),
          {
            onNone: () => [],
            onSome: (objective) => [
              h.p
                .attr("data-slot", "goal-replaces")
                .class("text-tone-waiting", TYPE.small)
                .children(`Accept replaces this thread's goal: ${objective}`),
            ],
          }
        ),
        h.ul
          .attr("aria-label", "Criteria")
          .class("flex flex-col gap-(--space-1)")
          .children(
            shown.criteria.map((criterion) =>
              h.li
                .key(criterion.id)
                .class("flex flex-col gap-(--space-1)")
                .children(
                  h.div.class("flex items-center gap-(--space-2)").children(
                    Chip(h, "neutral", {
                      glyph: Option.none(),
                      label: `${criterion.judge._tag} judge`,
                      count: Option.none(),
                    }),
                    h.span.children(criterion.text)
                  ),
                  judgeLines(h, criterion.judge)
                )
            )
          ),
        noteField(h, model, "Note (optional)"),
      ],
      secret_request: (shown) => [
        h.p.children(shown.reason),
        TextField(h, {
          ...fieldDefaults(
            "secret",
            shown.label,
            Redacted.value(model.secret),
            (value) =>
              ApprovalCardMessage.UpdatedSecret({
                value: Redacted.make(value),
              })
          ),
          kind: "password",
          isDisabled: busy,
          keepsOutOfPasswordManagers: true,
          hint: Option.some(SECRET_HINT),
        }),
      ],
    });

    const actions = Match.valueTags(payload, {
      tool_gate: (shown) =>
        TOOL_GATE_CHOICES.filter((offered) =>
          toolGateOffers(shown.toolName, offered.decision)
        ).map((offered) =>
          choice(
            h,
            offered.label,
            ApprovalCardMessage.ClickedToolGate({
              decision: offered.decision,
            }),
            offered.variant,
            idle
          )
        ),
      subagent_brief: () => [
        choice(
          h,
          "Decline",
          ApprovalCardMessage.ClickedBrief({ decision: "decline" }),
          "danger",
          idle
        ),
        choice(
          h,
          "Send back",
          ApprovalCardMessage.ClickedBrief({ decision: "send_back" }),
          "secondary",
          { busy, disabled: model.note.trim() === "" }
        ),
        choice(
          h,
          "Go",
          ApprovalCardMessage.ClickedBrief({ decision: "go" }),
          "primary",
          idle
        ),
      ],
      question: (shown) =>
        Option.isSome(shown.questions)
          ? [
              choice(
                h,
                "Decline",
                ApprovalCardMessage.ClickedDeclineQuestion(),
                "danger",
                idle
              ),
              choice(
                h,
                "Send answers",
                ApprovalCardMessage.ClickedSendAnswers(),
                "primary",
                {
                  busy,
                  disabled:
                    richReply(shown.questions.value, model)._tag ===
                    "Unanswered",
                }
              ),
            ]
          : [
              choice(
                h,
                "Decline",
                ApprovalCardMessage.ClickedDeclineQuestion(),
                "danger",
                idle
              ),
              ...shown.options.map((option) =>
                choice(
                  h,
                  option,
                  ApprovalCardMessage.ClickedOption({ text: option }),
                  "secondary",
                  {
                    busy,
                    disabled:
                      shown.reasonFor.includes(option) &&
                      model.answer.trim() === "",
                  }
                )
              ),
              choice(
                h,
                "Answer",
                ApprovalCardMessage.ClickedAnswer(),
                "primary",
                {
                  busy,
                  disabled: model.answer.trim() === "",
                }
              ),
            ],
      workflow_launch: () => [
        choice(
          h,
          "Decline",
          ApprovalCardMessage.ClickedLaunch({ decision: "decline" }),
          "danger",
          idle
        ),
        choice(
          h,
          "Send back",
          ApprovalCardMessage.ClickedLaunch({ decision: "send_back" }),
          "secondary",
          { busy, disabled: model.note.trim() === "" }
        ),
        choice(
          h,
          "Run on 1 first",
          ApprovalCardMessage.ClickedLaunch({ decision: "run_on_one" }),
          "secondary",
          idle
        ),
        choice(
          h,
          "Go",
          ApprovalCardMessage.ClickedLaunch({ decision: "go" }),
          "primary",
          idle
        ),
      ],
      budget_raise: () => [
        choice(
          h,
          "Decline",
          ApprovalCardMessage.ClickedBudgetRaise({ decision: "decline" }),
          "danger",
          idle
        ),
        choice(
          h,
          "Raise",
          ApprovalCardMessage.ClickedBudgetRaise({ decision: "accept" }),
          "primary",
          idle
        ),
      ],
      goal_criteria: () => [
        choice(
          h,
          "Decline",
          ApprovalCardMessage.ClickedGoalCriteria({ decision: "decline" }),
          "danger",
          idle
        ),
        choice(
          h,
          "Accept",
          ApprovalCardMessage.ClickedGoalCriteria({ decision: "accept" }),
          "primary",
          idle
        ),
      ],
      secret_request: () => [
        choice(
          h,
          "Decline",
          ApprovalCardMessage.ClickedDeclineSecret(),
          "danger",
          idle
        ),
        choice(
          h,
          "Give secret",
          ApprovalCardMessage.ClickedProvideSecret(),
          "primary",
          { busy, disabled: Redacted.value(model.secret).trim() === "" }
        ),
      ],
    });

    return h.div
      .attrs({
        "data-slot": "approval-card",
        "data-kind": approval.kind,
        "aria-label": title,
        role: "group",
      })
      .class(
        Option.isSome(handAsk) && HAND_ASK_CONTROLS,
        pinsActions && "flex min-h-0 flex-col short:shrink-0"
      )
      .children(
        Card(h, {
          tone: heldByParent(approval) ? "neutral" : "waiting",
          rule: true,
          pinsActions,
          title,
          aside: [
            heldByParent(approval)
              ? Chip(h, "neutral", {
                  glyph: Option.none(),
                  label: "With its parent",
                  count: Option.none(),
                })
              : Chip(h, "waiting", {
                  glyph: Option.none(),
                  label: "Needs you",
                  count: Option.none(),
                }),
          ],
          body: [
            ...body,
            Option.isSome(model.error) &&
              h.p
                .attr("role", "alert")
                .class("text-tone-failed")
                .children(model.error.value),
          ],
          notice: Option.toArray(
            Option.filter(handAsk, ({ cut }) => cut === "everywhere")
          ).map((ask) => unreadableWarning(h, ask)),
          actions,
        })
      );
  },
});
