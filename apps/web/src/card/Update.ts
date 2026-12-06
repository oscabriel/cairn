import {
  goBlockOf,
  modelQuestionOf,
  proposedBudgetOf,
  takesBudgetEdit,
  takesRunOnOne,
  takesSendBack,
} from "@cairn/client-logic/BriefGo";
import {
  initialTypingGuard,
  TypingGuardEvent,
  updateTypingGuard,
} from "@cairn/client-logic/ComposerTypingGuard";
import { budgetDraftOf, budgetEditOf } from "@cairn/client-logic/Meters";
import type { BudgetDraft } from "@cairn/client-logic/Meters";
import {
  answersProblem,
  approvalRecordsOf,
  pendingRequests,
  RequestBody,
  settledLineOf,
} from "@cairn/client-logic/PendingRequests";
import type { PendingRequest } from "@cairn/client-logic/PendingRequests";
import {
  buildAnswers,
  deriveProgress,
  draftKey,
  EMPTY_DRAFT,
  pruneResolvedDrafts,
  setCustomAnswer,
  toggleOption,
} from "@cairn/client-logic/PendingUserInput";
import type { DraftAnswers } from "@cairn/client-logic/PendingUserInput";
import type { ApprovalId, ThreadId } from "@cairn/protocol/Ids";
import type {
  ApprovalDecision,
  ApprovalRecord,
  Brief,
  LaunchEdits,
  Question,
  WorkflowLaunch,
} from "@cairn/protocol/Policy";
import type { Budget } from "@cairn/protocol/Spend";
import { Array, Equal, Option, Predicate, Result } from "effect";
import type { Schema } from "effect";
import type { Command } from "effect/ui";
import { UiStruct } from "effect/ui";

import {
  CheckModels,
  RespondToRequest,
  WaitToAdvance,
  WaitToSend,
  WaitTypingPause,
} from "./Command.ts";
import type { RequestCardCommands } from "./Command.ts";
import { RequestCardEvents, RequestCardMessage } from "./Message.ts";
import type { Decision } from "./Message.ts";
import {
  contextOf,
  initialRequestCardModel,
  ModelCheckState,
} from "./Model.ts";
import type {
  CardAnswer,
  CardContext,
  ComposerActivity,
  RequestCardModel,
  RequestCardProps,
} from "./Model.ts";

type Model = RequestCardModel;

export type CardCommand = Command.Command<
  RequestCardMessage,
  RequestCardCommands
>;

export interface CardStep {
  readonly model: Model;
  readonly commands: ReadonlyArray<CardCommand>;
  readonly events: ReadonlyArray<RequestCardEvents>;
}

const stay = (model: Model): CardStep => ({ model, commands: [], events: [] });

const running = (
  model: Model,
  ...commands: ReadonlyArray<CardCommand>
): CardStep => ({ model, commands, events: [] });

const andThen = (
  result: CardStep,
  step: (model: Model) => CardStep
): CardStep => {
  const after = step(result.model);

  return {
    model: after.model,
    commands: Array.appendAll(result.commands, after.commands),
    events: Array.appendAll(result.events, after.events),
  };
};

const NO_RECORDS: ReadonlyArray<ApprovalRecord> = [];

const decoded = new WeakMap<object, ReadonlyArray<ApprovalRecord>>();

export const recordsOf = (
  approvals: Schema.Json
): ReadonlyArray<ApprovalRecord> => {
  if (!Predicate.isObject(approvals)) {
    return NO_RECORDS;
  }

  const known = decoded.get(approvals);

  if (known !== undefined) {
    return known;
  }

  const records = approvalRecordsOf(approvals);

  decoded.set(approvals, records);

  return records;
};

export const visibleRequests = (
  model: Pick<Model, "approvals" | "answered" | "typing">
): ReadonlyArray<PendingRequest> => {
  const open = pendingRequests(recordsOf(model.approvals)).filter(
    (request) =>
      !model.answered.includes(request.record.id) &&
      !model.typing.held.includes(request.record.id)
  );

  return open.map((request, index) => ({
    ...request,
    position: index + 1,
    total: open.length,
  }));
};

export const shownRequest = (
  model: Pick<Model, "approvals" | "answered" | "typing">
): Option.Option<PendingRequest> =>
  Option.fromUndefinedOr(visibleRequests(model)[0]);

const NO_QUESTIONS: ReadonlyArray<Question> = [];

const questionsOfBody = (body: RequestBody): ReadonlyArray<Question> =>
  RequestBody.$match(body, {
    Question: ({ questions }) => questions,
    Approval: () => NO_QUESTIONS,
    Brief: () => NO_QUESTIONS,
    Criteria: () => NO_QUESTIONS,
  });

const requestById = (
  model: Model,
  approvalId: ApprovalId
): Option.Option<PendingRequest> =>
  Option.fromUndefinedOr(
    visibleRequests(model).find((request) => request.record.id === approvalId)
  );

export const draftsOf = (model: Model, approvalId: ApprovalId): DraftAnswers =>
  model.drafts[approvalId] ?? {};

export const questionIndexOf = (model: Model, approvalId: ApprovalId): number =>
  model.questionIndex[approvalId] ?? 0;

export const isAnswerable = (model: Model, approvalId: ApprovalId): boolean =>
  Option.isNone(model.sending) &&
  !Option.exists(model.undo, (undo) => undo.approvalId === approvalId);

export const goHeld = (model: Model, request: PendingRequest): boolean => {
  if (Option.isNone(modelQuestionOf(request.record, request.body))) {
    return false;
  }

  const state: ModelCheckState | undefined =
    model.modelChecks[request.record.id];

  return state === undefined
    ? true
    : ModelCheckState.match(state, {
        Checking: () => true,
        Checked: ({ checks }) => Option.isSome(goBlockOf(checks)),
        Unchecked: () => false,
      });
};

const typedWords = (model: Model, approvalId: ApprovalId): string =>
  [
    ...Object.values(draftsOf(model, approvalId)).map((draft) => draft.custom),
    model.reasons[approvalId] ?? "",
    model.notes[approvalId] ?? "",
  ]
    .flatMap((words) => {
      const trimmed = words.trim();

      return trimmed.length === 0 ? [] : [trimmed];
    })
    .join("\n\n");

const GUARD_NOW = 0;

interface Answer {
  readonly approvalId: ApprovalId;
  readonly decision: ApprovalDecision;
  readonly reason: Option.Option<string>;
  readonly answers: Option.Option<ReadonlyArray<CardAnswer>>;
  readonly launch: Option.Option<LaunchEdits>;
}

const respond = (model: Model, answer: Answer): CardStep => {
  if (Option.isSome(model.sending)) {
    return stay(model);
  }

  return Option.match(model.threadId, {
    onNone: () => stay(model),
    onSome: (threadId) =>
      model.hasClient
        ? running(
            UiStruct.evolve(model, {
              sending: Option.some(answer.approvalId),
              sent: (sent) => ({
                ...sent,
                [answer.approvalId]: answer.decision,
              }),
              undo: (undo) =>
                Option.filter(
                  undo,
                  (pending) => pending.approvalId !== answer.approvalId
                ),
              failure: Option.none(),
            }),
            RespondToRequest.make({
              threadId,
              approvalId: answer.approvalId,
              decision: answer.decision,
              reason: answer.reason,
              answers: answer.answers,
              launch: answer.launch,
            })
          )
        : stay(
            UiStruct.evolve(model, {
              failure: Option.some(
                "Cairn is reconnecting. Answer again once it is back."
              ),
            })
          ),
  });
};

const sendDue = (model: Model): CardStep =>
  Option.match(
    Option.filter(
      model.undo,
      (undo) =>
        undo.state === "due" && model.hasClient && Option.isNone(model.sending)
    ),
    {
      onNone: () => stay(model),
      onSome: (undo) =>
        respond(model, {
          approvalId: undo.approvalId,
          decision: "accept",
          reason: Option.none(),
          answers: Option.some(undo.answers),
          launch: Option.none(),
        }),
    }
  );

const startSend = (model: Model, approvalId: ApprovalId): CardStep =>
  Option.match(requestById(model, approvalId), {
    onNone: () => stay(model),
    onSome: (request) => {
      const questions = questionsOfBody(request.body);

      return Option.match(
        buildAnswers(questions, draftsOf(model, approvalId)),
        {
          onNone: () => stay(model),
          onSome: (answers) =>
            Option.match(answersProblem(questions, answers), {
              onSome: (problem) =>
                stay(
                  UiStruct.evolve(model, {
                    failure: Option.some(`Not sent: ${problem}.`),
                  })
                ),
              onNone: () => {
                const timer = model.timer + 1;

                return running(
                  UiStruct.evolve(model, {
                    timer,
                    undo: Option.some({
                      approvalId,
                      answers,
                      timer,
                      state: "waiting" as const,
                    }),
                    failure: Option.none(),
                  }),
                  WaitToSend.make({ approvalId, timer })
                );
              },
            }),
        }
      );
    },
  });

const advance = (model: Model, approvalId: ApprovalId): CardStep =>
  Option.match(requestById(model, approvalId), {
    onNone: () => stay(model),
    onSome: (request) => {
      const questions = questionsOfBody(request.body);

      const progress = deriveProgress(
        questions,
        draftsOf(model, approvalId),
        questionIndexOf(model, approvalId)
      );

      if (!progress.canAdvance) {
        return stay(model);
      }

      if (progress.isLastQuestion) {
        return progress.isComplete ? startSend(model, approvalId) : stay(model);
      }

      return stay(
        UiStruct.evolve(model, {
          timer: (timer) => timer + 1,
          questionIndex: (indexes) => ({
            ...indexes,
            [approvalId]: progress.questionIndex + 1,
          }),
        })
      );
    },
  });

const withDraft = (
  model: Model,
  approvalId: ApprovalId,
  index: number,
  change: (question: Question, drafts: DraftAnswers) => DraftAnswers
): Option.Option<{ readonly model: Model; readonly question: Question }> =>
  Option.flatMap(requestById(model, approvalId), (request) =>
    Option.map(
      Option.fromUndefinedOr(questionsOfBody(request.body)[index]),
      (question) => ({
        question,
        model: UiStruct.evolve(model, {
          drafts: (drafts) => ({
            ...drafts,
            [approvalId]: change(question, draftsOf(model, approvalId)),
          }),
          failure: Option.none(),
        }),
      })
    )
  );

const pick = (
  model: Model,
  approvalId: ApprovalId,
  index: number,
  label: string
): CardStep => {
  if (
    !isAnswerable(model, approvalId) ||
    questionIndexOf(model, approvalId) !== index
  ) {
    return stay(model);
  }

  return Option.match(
    withDraft(model, approvalId, index, (question, drafts) => ({
      ...drafts,
      [draftKey(index)]: toggleOption(
        question,
        drafts[draftKey(index)] ?? EMPTY_DRAFT,
        label
      ),
    })),
    {
      onNone: () => stay(model),
      onSome: ({ model: picked, question }) => {
        if (question.multiSelect) {
          return stay(picked);
        }

        const timer = picked.timer + 1;

        return running(
          UiStruct.evolve(picked, { timer }),
          WaitToAdvance.make({ approvalId, index, timer })
        );
      },
    }
  );
};

const askModels = (model: Model, request: PendingRequest): CardStep =>
  Option.match(modelQuestionOf(request.record, request.body), {
    onNone: () => stay(model),
    onSome: (question) => {
      const generation = model.checkGeneration + 1;
      const approvalId = request.record.id;

      return running(
        UiStruct.evolve(model, {
          checkGeneration: generation,
          modelChecks: (checks) => ({
            ...checks,
            [approvalId]: ModelCheckState.Checking({ generation }),
          }),
        }),
        CheckModels.make({ approvalId, generation, specs: question.specs })
      );
    },
  });

const checkShown = (result: CardStep, again: boolean): CardStep => {
  const { model } = result;

  return Option.match(
    Option.filter(
      shownRequest(model),
      (request) =>
        model.hasClient &&
        (again || model.modelChecks[request.record.id] === undefined)
    ),
    {
      onNone: () => result,
      onSome: (request) => andThen(result, (next) => askModels(next, request)),
    }
  );
};

const settleCheck = (
  model: Model,
  approvalId: ApprovalId,
  generation: number,
  settled: ModelCheckState
): CardStep => {
  const state = model.modelChecks[approvalId];

  const isOut =
    state !== undefined &&
    ModelCheckState.is("Checking")(state) &&
    state.generation === generation;

  return isOut
    ? stay(
        UiStruct.evolve(model, {
          modelChecks: (checks) => ({ ...checks, [approvalId]: settled }),
        })
      )
    : stay(model);
};

const briefPayloadOf = (
  body: RequestBody
): Option.Option<Brief | WorkflowLaunch> =>
  RequestBody.$is("Brief")(body) ? Option.some(body.payload) : Option.none();

export const budgetEdit = (
  model: Pick<Model, "budgets">,
  request: PendingRequest
): Result.Result<Option.Option<Budget>, string> =>
  Option.match(
    Option.filter(briefPayloadOf(request.body), () =>
      takesBudgetEdit(request.record, request.body)
    ),
    {
      onNone: () => Result.succeed(Option.none()),
      onSome: (payload) =>
        budgetEditOf(
          proposedBudgetOf(payload),
          Option.fromUndefinedOr(model.budgets[request.record.id])
        ),
    }
  );

const accept = (
  model: Model,
  approvalId: ApprovalId,
  decision: Decision
): CardStep =>
  Option.match(requestById(model, approvalId), {
    onNone: () => stay(model),
    onSome: (request) => {
      if (
        (request.record.kind === "brief" && goHeld(model, request)) ||
        (decision === "accept_sample" && !takesRunOnOne(request.body))
      ) {
        return stay(model);
      }

      const edit = budgetEdit(model, request);

      if (Result.isFailure(edit)) {
        return stay(
          UiStruct.evolve(model, {
            failure: Option.some(`Not sent: ${edit.failure}`),
          })
        );
      }

      return respond(model, {
        approvalId,
        decision,
        reason: Option.none(),
        answers: Option.none(),
        launch: Option.map(edit.success, (budget) => ({ budget })),
      });
    },
  });

const typeBudget = (
  model: Model,
  approvalId: ApprovalId,
  change: (draft: BudgetDraft) => BudgetDraft
): CardStep => {
  const draft = model.budgets[approvalId];

  return draft === undefined || !isAnswerable(model, approvalId)
    ? stay(model)
    : stay(
        UiStruct.evolve(model, {
          budgets: (budgets) => ({ ...budgets, [approvalId]: change(draft) }),
          failure: Option.none(),
        })
      );
};

const sendBack = (model: Model, approvalId: ApprovalId): CardStep => {
  const notes = (model.notes[approvalId] ?? "").trim();

  if (notes === "") {
    return stay(
      UiStruct.evolve(model, {
        failure: Option.some("Say what should change before sending it back."),
      })
    );
  }

  return respond(model, {
    approvalId,
    decision: "revise",
    reason: Option.some(notes),
    answers: Option.none(),
    launch: Option.none(),
  });
};

const guard = (model: Model, event: TypingGuardEvent): CardStep => {
  const typing = updateTypingGuard(model.typing, event);
  const next = UiStruct.evolve(model, { typing });

  if (typing.held.length === model.typing.held.length) {
    return stay(next);
  }

  return checkShown(
    stay(
      UiStruct.evolve(next, {
        shown: Option.map(shownRequest(next), (request) => request.record.id),
      })
    ),
    false
  );
};

export const composerFocused = (model: Model): CardStep =>
  guard(model, TypingGuardEvent.cases.Focused.make({}));

export const composerBlurred = (model: Model): CardStep =>
  guard(model, TypingGuardEvent.cases.Blurred.make({}));

export const composerSent = (model: Model): CardStep =>
  guard(model, TypingGuardEvent.cases.Sent.make({}));

export const composerTyped = (model: Model): CardStep => {
  const typingTimer = model.typingTimer + 1;

  return running(
    UiStruct.evolve(model, {
      typing: (typing) =>
        updateTypingGuard(
          typing,
          TypingGuardEvent.cases.Typed.make({ now: GUARD_NOW })
        ),
      typingTimer,
    }),
    WaitTypingPause.make({ timer: typingTimer })
  );
};

export const composerChanged = (
  model: Model,
  composer: ComposerActivity
): CardStep => {
  const focused = (current: Model): CardStep =>
    composer.focused && !current.typing.focused
      ? composerFocused(current)
      : stay(current);

  const typed = (current: Model): CardStep =>
    composer.keystrokes === current.composerKeystrokes
      ? stay(current)
      : composerTyped(
          UiStruct.evolve(current, { composerKeystrokes: composer.keystrokes })
        );

  const sent = (current: Model): CardStep =>
    composer.sends === current.composerSends
      ? stay(current)
      : composerSent(
          UiStruct.evolve(current, { composerSends: composer.sends })
        );

  const blurred = (current: Model): CardStep =>
    !composer.focused && current.typing.focused
      ? composerBlurred(current)
      : stay(current);

  return Array.reduce([focused, typed, sent, blurred], stay(model), andThen);
};

const sameThreadId = Option.makeEquivalence<ThreadId>(Equal.equals);

export const sameContext = (model: Model, context: CardContext): boolean =>
  model.approvals === context.approvals &&
  model.hasClient === context.hasClient &&
  sameThreadId(model.threadId, context.threadId);

export const inform = (model: Model, context: CardContext): CardStep => {
  const sameThread = sameThreadId(model.threadId, context.threadId);

  const base: Model = sameThread
    ? model
    : {
        ...initialRequestCardModel,
        checkGeneration: model.checkGeneration,
        timer: model.timer,
        typing: {
          ...initialTypingGuard,
          focused: model.typing.focused,
          lastTypedAt: model.typing.lastTypedAt,
        },
        typingTimer: model.typingTimer,
        composerKeystrokes: model.composerKeystrokes,
        composerSends: model.composerSends,
      };

  const reconnected = sameThread && !model.hasClient && context.hasClient;

  const records = recordsOf(context.approvals);

  const pendingIds = records
    .filter((record) => record.status === "pending")
    .map((record) => record.id);

  const isPending = (id: ApprovalId) => pendingIds.includes(id);

  const candidates = new Set<string>([
    ...Option.toArray(base.shown),
    ...base.answered,
    ...Option.toArray(base.sending),
  ]);

  const settledElsewhere = Option.fromUndefinedOr(
    records.find(
      (record) =>
        sameThread &&
        candidates.has(record.id) &&
        record.status !== "pending" &&
        (record.answer === null ||
          base.sent[record.id] !== record.answer.decision)
    )
  );

  const closed = Option.match(settledElsewhere, {
    onNone: () => base.closed,
    onSome: (record) =>
      Option.map(settledLineOf(record), (line) => ({
        approvalId: record.id,
        text: line.text,
        typed: typedWords(base, record.id),
      })),
  });

  const answered = base.answered.filter(isPending);

  const typing = updateTypingGuard(
    base.typing,
    TypingGuardEvent.cases.Requests.make({
      requestIds: pendingIds,
      now: GUARD_NOW,
    })
  );

  const next: Model = UiStruct.evolve(base, {
    threadId: context.threadId,
    hasClient: context.hasClient,
    approvals: context.approvals,
    drafts: (drafts) => pruneResolvedDrafts(drafts, pendingIds),
    questionIndex: (indexes) => pruneResolvedDrafts(indexes, pendingIds),
    reasons: (reasons) => pruneResolvedDrafts(reasons, pendingIds),
    sent: (sent) =>
      pruneResolvedDrafts(sent, [
        ...pendingIds,
        ...Option.toArray(base.sending),
      ]),
    notes: (notes) => pruneResolvedDrafts(notes, pendingIds),
    budgets: (budgets) => pruneResolvedDrafts(budgets, pendingIds),
    modelChecks: (checks) => pruneResolvedDrafts(checks, pendingIds),
    declining: (declining) => Option.filter(declining, isPending),
    sendingBack: (sendingBack) => Option.filter(sendingBack, isPending),
    undo: (undo) => Option.filter(undo, (found) => isPending(found.approvalId)),
    answered,
    typing,
    shown: Option.map(
      shownRequest({ approvals: context.approvals, answered, typing }),
      (request) => request.record.id
    ),
    closed,
  });

  const carried = Option.flatMap(
    Option.filter(
      Option.filter(closed, (found) => found.typed !== ""),
      (found) =>
        !Option.exists(
          base.closed,
          (before) => before.approvalId === found.approvalId
        )
    ),
    (found) =>
      Option.map(context.threadId, (threadId) =>
        RequestCardEvents.CarriedTypedWords({ threadId, text: found.typed })
      )
  );

  const informed = andThen(checkShown(stay(next), reconnected), sendDue);

  return {
    ...informed,
    events: Array.appendAll(informed.events, Option.toArray(carried)),
  };
};

export const initFromProps = (props: RequestCardProps): CardStep =>
  inform(
    {
      ...initialRequestCardModel,
      typing: { ...initialTypingGuard, focused: props.composer.focused },
      composerKeystrokes: props.composer.keystrokes,
      composerSends: props.composer.sends,
    },
    contextOf(props)
  );

export const update = (
  model: Model,
  message: RequestCardMessage,
  props: RequestCardProps
): CardStep =>
  RequestCardMessage.match(message, {
    PickedOption: ({ approvalId, index, label }) =>
      pick(model, approvalId, index, label),
    ChangedCustom: ({ approvalId, index, value }) =>
      isAnswerable(model, approvalId)
        ? stay(
            Option.match(
              withDraft(model, approvalId, index, (question, drafts) => ({
                ...drafts,
                [draftKey(index)]: setCustomAnswer(
                  question,
                  drafts[draftKey(index)] ?? EMPTY_DRAFT,
                  value
                ),
              })),
              {
                onNone: () => model,
                onSome: (changed) =>
                  UiStruct.evolve(changed.model, {
                    timer: (timer) => timer + 1,
                  }),
              }
            )
          )
        : stay(model),
    CompletedWaitToAdvance: ({ approvalId, index, timer }) =>
      timer === model.timer &&
      questionIndexOf(model, approvalId) === index &&
      isAnswerable(model, approvalId)
        ? advance(model, approvalId)
        : stay(model),
    ClickedNext: ({ approvalId }) =>
      isAnswerable(model, approvalId)
        ? advance(model, approvalId)
        : stay(model),
    ClickedBack: ({ approvalId }) =>
      stay(
        UiStruct.evolve(model, {
          timer: (timer) => timer + 1,
          questionIndex: (indexes) => ({
            ...indexes,
            [approvalId]: Math.max(0, questionIndexOf(model, approvalId) - 1),
          }),
        })
      ),
    ClickedSend: ({ approvalId }) =>
      isAnswerable(model, approvalId)
        ? startSend(model, approvalId)
        : stay(model),
    ClickedUndo: () =>
      stay(
        UiStruct.evolve(model, {
          undo: Option.none(),
          timer: (timer) => timer + 1,
        })
      ),
    CompletedWaitToSend: ({ approvalId, timer }) =>
      Option.exists(
        model.undo,
        (undo) => undo.approvalId === approvalId && undo.timer === timer
      )
        ? sendDue(
            UiStruct.evolve(model, {
              undo: (undo) =>
                Option.map(undo, (pending) => ({
                  ...pending,
                  state: "due" as const,
                })),
            })
          )
        : stay(model),
    ClickedAccept: ({ approvalId, decision }) =>
      accept(model, approvalId, decision),
    ClickedDecline: ({ approvalId }) =>
      isAnswerable(model, approvalId)
        ? stay(
            UiStruct.evolve(model, {
              declining: Option.some(approvalId),
              sendingBack: Option.none(),
            })
          )
        : stay(model),
    ClickedSendBack: ({ approvalId }) =>
      isAnswerable(model, approvalId) &&
      Option.exists(requestById(model, approvalId), (request) =>
        takesSendBack(request.record, request.body)
      )
        ? stay(
            UiStruct.evolve(model, {
              sendingBack: Option.some(approvalId),
              declining: Option.none(),
            })
          )
        : stay(model),
    ChangedNotes: ({ approvalId, value }) =>
      stay(
        UiStruct.evolve(model, {
          notes: (notes) => ({ ...notes, [approvalId]: value }),
          failure: Option.none(),
        })
      ),
    ClickedCancelSendBack: () =>
      stay(
        UiStruct.evolve(model, {
          sendingBack: Option.none(),
          failure: Option.none(),
        })
      ),
    ClickedConfirmSendBack: ({ approvalId }) => sendBack(model, approvalId),
    ClickedChangeBudget: ({ approvalId }) =>
      Option.match(
        Option.flatMap(
          Option.filter(
            requestById(model, approvalId),
            (request) =>
              isAnswerable(model, approvalId) &&
              model.budgets[approvalId] === undefined &&
              takesBudgetEdit(request.record, request.body)
          ),
          (request) => briefPayloadOf(request.body)
        ),
        {
          onNone: () => stay(model),
          onSome: (payload) =>
            stay(
              UiStruct.evolve(model, {
                budgets: (budgets) => ({
                  ...budgets,
                  [approvalId]: budgetDraftOf(proposedBudgetOf(payload)),
                }),
              })
            ),
        }
      ),
    ChangedBudgetDollars: ({ approvalId, value }) =>
      typeBudget(model, approvalId, (draft) => ({ ...draft, dollars: value })),
    ChangedBudgetTokens: ({ approvalId, value }) =>
      typeBudget(model, approvalId, (draft) => ({ ...draft, tokens: value })),
    ClickedKeepBudget: ({ approvalId }) =>
      stay(
        UiStruct.evolve(model, {
          budgets: (budgets) =>
            Object.fromEntries(
              Object.entries(budgets).filter(([id]) => id !== approvalId)
            ),
          failure: Option.none(),
        })
      ),
    ClickedCheckModels: ({ approvalId }) =>
      Option.match(requestById(model, approvalId), {
        onNone: () => stay(model),
        onSome: (request) => askModels(model, request),
      }),
    SucceededCheckModels: ({ approvalId, generation, checks }) =>
      settleCheck(
        model,
        approvalId,
        generation,
        ModelCheckState.Checked({ checks })
      ),
    FailedCheckModels: ({ approvalId, generation, message: text }) =>
      settleCheck(
        model,
        approvalId,
        generation,
        ModelCheckState.Unchecked({ message: text })
      ),
    ChangedReason: ({ approvalId, value }) =>
      stay(
        UiStruct.evolve(model, {
          reasons: (reasons) => ({ ...reasons, [approvalId]: value }),
        })
      ),
    ClickedCancelDecline: () =>
      stay(UiStruct.evolve(model, { declining: Option.none() })),
    ClickedConfirmDecline: ({ approvalId }) => {
      const reason = (model.reasons[approvalId] ?? "").trim();

      return respond(model, {
        approvalId,
        decision: "decline",
        reason: reason === "" ? Option.none() : Option.some(reason),
        answers: Option.none(),
        launch: Option.none(),
      });
    },
    SucceededRespondToRequest: ({ approvalId }) => {
      if (!Option.contains(model.sending, approvalId)) {
        return stay(model);
      }

      const stillPending = recordsOf(model.approvals).some(
        (record) => record.id === approvalId && record.status === "pending"
      );

      return andThen(
        checkShown(
          stay(
            UiStruct.evolve(model, {
              sending: Option.none(),
              declining: (declining) =>
                Option.filter(declining, (id) => id !== approvalId),
              sendingBack: (sendingBack) =>
                Option.filter(sendingBack, (id) => id !== approvalId),
              answered: (answered) =>
                stillPending && !answered.includes(approvalId)
                  ? [...answered, approvalId]
                  : answered,
              shown: Option.map(
                shownRequest({
                  approvals: model.approvals,
                  answered: stillPending
                    ? [...model.answered, approvalId]
                    : model.answered,
                  typing: model.typing,
                }),
                (request) => request.record.id
              ),
            })
          ),
          false
        ),
        sendDue
      );
    },
    FailedRespondToRequest: ({ approvalId, message: text }) =>
      Option.contains(model.sending, approvalId)
        ? andThen(
            sendDue(UiStruct.evolve(model, { sending: Option.none() })),
            (sent) =>
              stay(UiStruct.evolve(sent, { failure: Option.some(text) }))
          )
        : stay(model),
    DismissedClosed: () =>
      stay(UiStruct.evolve(model, { closed: Option.none() })),
    CompletedWaitTypingPause: ({ timer }) =>
      timer === model.typingTimer
        ? guard(model, TypingGuardEvent.cases.Idled.make({}))
        : stay(model),
    ChangedContext: () => {
      const context = contextOf(props);

      return sameContext(model, context) ? stay(model) : inform(model, context);
    },
    ChangedComposer: () => composerChanged(model, props.composer),
  });
