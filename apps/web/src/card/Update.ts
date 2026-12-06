// The request card's update (plan wave 6, 6A). The behaviour is t3code's composer panels at
// fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92 (`ComposerPendingApprovalPanel.tsx`,
// `ComposerPendingUserInputPanel.tsx`), with Cairn's additions from the briefs note, section 4:
//
// - One request at a time, the first in card order (`pendingRequests`: approvals, then questions,
//   briefs and criteria), with its place among them ("2/3").
// - A question card shows one question at a time. A pick on a single-select question advances
//   after `ADVANCE_MS` (200 ms) unless the user picks again, goes back or the card moves; a
//   multi-select pick toggles. The last question's advance, or Send, opens an undo window of
//   `UNDO_MS` (3 s, Ultimate's undo bar) before `thread.respond`, so an answer taken back never
//   reaches the brain. The answers are checked with `answersProblem` first, as the brain checks
//   them. A window that ends while Cairn is reconnecting, or while another answer is in flight,
//   leaves its answers due, and they go as soon as neither holds.
// - Approve, Allow for this thread and Go answer at once; Decline (on every body, a question's
//   too) opens a reason field first, and the reason (when there is one) reaches the model.
// - A brief or a workflow's launch (6B, `BriefGo.ts`): the models it names are checked with
//   `models.check` when it shows, again when the connection comes back (a brain restart) and on
//   Check again. Go and Run on 1 first are held while the check is out and blocked while a named
//   model does not resolve; a check that could not be made holds nothing, since the brain checks
//   again at Go. A request that names no model runs on its parent's and is not checked. Send back
//   (a subagent's brief only) opens a notes field and needs notes; Run on 1 first (a launch of more
//   than one node only) answers `accept_sample`.
// - A subagent's brief or a workflow's launch takes a changed budget (ADR 0047): Change budget
//   opens dollars and tokens fields from the proposal's budget, and Go (or Run on 1 first) sends
//   the changed budget as the answer's `launch`; a field that is not a budget sends nothing and
//   says why. Keep proposed closes the fields.
// - One answer in flight at a time. An answer the brain took is hidden at once and stays hidden
//   until the stream shows it settled, so a slow stream never shows it twice.
// - A request that leaves the card without this device answering it (another device, the parent,
//   a stop) closes with its settled line, keeps any words the user typed on it in the closed
//   notice, and hands them to the parent (`CarriedTypedWords`), which puts them in the thread's
//   composer draft (t3code's `carryDisplacedCustomAnswerIntoPrompt`; look track L7), so nothing
//   typed is lost.
// - A request that arrives while the user is typing in the focused composer waits (t3code's
//   composer typing guard, `ComposerTypingGuard.ts`; W-1): the card shows it once the user pauses
//   for `COMPOSER_TYPING_IDLE_MS` (1.5 s), sends or leaves the composer, so it never takes the
//   composer's slot mid-word on the phone. Only the card waits: the thread's row and header show
//   the request from the stream at once. A request that showed once is never held again while its
//   thread stays open. The composer leaves only once a press on it ends (`Editor.ts`), so a press
//   on Send is not lost to a card that takes the slot under the pointer.
//
// Every transition is a pure function from the Model to a `CardStep` (the Model, the Commands to
// run and the Events for the parent), so the component's `update` (`View.ts`) only adapts it, and
// a test can drive the logic without a runtime. The parent's context and the composer's activity
// arrive as props (`RequestCardProps`): a change of either sends `ChangedContext` or
// `ChangedComposer`, which run `inform` and the composer hooks on the props as they are now.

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

/** A Command the card runs. */
export type CardCommand = Command.Command<
  RequestCardMessage,
  RequestCardCommands
>;

/** What a transition returns: the Model, the Commands to run, and the Events for the parent. */
export interface CardStep {
  readonly model: Model;
  readonly commands: ReadonlyArray<CardCommand>;
  readonly events: ReadonlyArray<RequestCardEvents>;
}

/** `model` with no Commands and no Events. */
const stay = (model: Model): CardStep => ({ model, commands: [], events: [] });

/** `model` with `commands` to run. */
const running = (
  model: Model,
  ...commands: ReadonlyArray<CardCommand>
): CardStep => ({ model, commands, events: [] });

/** Runs `step` on `result`'s model, keeping both steps' Commands and Events in order. */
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

// Decoded records by the document object they came from: the thread's stream replaces a document
// only when it changes, so a streamed token decodes nothing.
const decoded = new WeakMap<object, ReadonlyArray<ApprovalRecord>>();

/** The decision records of a `cairn.approvals` document, oldest first; the same array while unchanged. */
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

/**
 * The requests the card can show, in card order, numbered among themselves: not one this device
 * answered, nor one the typing guard holds back while the user types.
 */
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

/** The request the card shows: the first one the user can answer. */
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

/** A request's question drafts. */
export const draftsOf = (model: Model, approvalId: ApprovalId): DraftAnswers =>
  model.drafts[approvalId] ?? {};

/** The question a question card is on. */
export const questionIndexOf = (model: Model, approvalId: ApprovalId): number =>
  model.questionIndex[approvalId] ?? 0;

/** Whether the card takes an answer to `approvalId` now: none in flight, none waiting to send. */
export const isAnswerable = (model: Model, approvalId: ApprovalId): boolean =>
  Option.isNone(model.sending) &&
  !Option.exists(model.undo, (undo) => undo.approvalId === approvalId);

/**
 * Whether Go (and Run on 1 first) waits on the models a request names: not checked yet, being
 * checked, or checked with one that does not resolve. A request that names no model never waits; a
 * check that could not be made does not hold Go, since the brain checks the model again at Go.
 */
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

/** The words the user typed on a request: its own-words answers, its Decline reason and its notes. */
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

/**
 * The time the card hands the typing guard. The card times the pause itself (`WaitTypingPause`
 * after every keystroke, of which only the last one's end counts), so the guard needs no clock: in
 * its terms every event happens at one instant, and typing lasts from a keystroke until the pause,
 * a send or a blur releases it.
 */
const GUARD_NOW = 0;

interface Answer {
  readonly approvalId: ApprovalId;
  readonly decision: ApprovalDecision;
  readonly reason: Option.Option<string>;
  readonly answers: Option.Option<ReadonlyArray<CardAnswer>>;
  readonly launch: Option.Option<LaunchEdits>;
}

/**
 * Sends one answer, unless one is in flight or there is no thread. It closes the undo window only
 * when the window holds this request's answers: another request's waiting answers stay due.
 */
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

/**
 * Sends the answers whose undo window ended, once nothing holds them: a client to send with and no
 * other answer in flight. Every transition that can lift a hold (an answer settling, the
 * connection coming back) ends here, so a due window never waits on a timer that already fired.
 */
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

/** Opens the undo window over a question card's answers, when they are complete and fit. */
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

/** Moves past the question the card is on, or opens the undo window after the last one. */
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

/** Asks `models.check` about the models one request names, superseding any check still out for it. */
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

/**
 * Asks about the shown request's models when nothing was asked for it yet, or `again` (the
 * connection came back): only while there is a client, so a check asked offline is asked on
 * reconnecting instead.
 */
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

/** Takes `models.check`'s answer (or why there is none) for the check still out, if it is that one. */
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

/** A brief's or a launch's payload; none for any other body. */
const briefPayloadOf = (
  body: RequestBody
): Option.Option<Brief | WorkflowLaunch> =>
  RequestBody.$is("Brief")(body) ? Option.some(body.payload) : Option.none();

/**
 * What the budget field of `request` says Go sends: none when it has no field, the field is closed
 * or says what was proposed; the changed budget; or why the field is not a budget (ADR 0047).
 */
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

/**
 * Go, Run on 1 first, Approve or Allow for this thread, when the shown request takes it now. Go
 * carries the budget field's budget when it changed; a field that is not a budget sends nothing
 * and says why.
 */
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

/** Changes one field of a request's open budget field. */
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

/** Sends a brief back with the notes typed; refuses without notes, as the brain does. */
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

/**
 * The card after the composer's `event`. A request the guard lets go of shows now: the card notes it
 * as shown and asks about its models, as it does for a request that shows on arrival.
 */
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

/** The composer's editor gained focus. */
export const composerFocused = (model: Model): CardStep =>
  guard(model, TypingGuardEvent.cases.Focused.make({}));

/** The composer's editor lost focus: a request held back shows now. */
export const composerBlurred = (model: Model): CardStep =>
  guard(model, TypingGuardEvent.cases.Blurred.make({}));

/** The composer sent a turn: a request held back shows now. */
export const composerSent = (model: Model): CardStep =>
  guard(model, TypingGuardEvent.cases.Sent.make({}));

/** The user typed in the composer: typing counts until the pause after this keystroke. */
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

/**
 * The card after the composer's activity became `composer`: focus gained first, then a keystroke,
 * then a sent turn, then focus lost, which is the order they can happen in between two looks.
 */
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

/** Whether `context` is what the card already holds. */
export const sameContext = (model: Model, context: CardContext): boolean =>
  model.approvals === context.approvals &&
  model.hasClient === context.hasClient &&
  sameThreadId(model.threadId, context.threadId);

/**
 * Takes the open thread's records. Another thread starts the card over. Drafts, reasons, notes,
 * model checks and question places of requests no longer pending are dropped; a request that left
 * the card without this device answering it closes with its settled line and the words typed on
 * it. The shown request's models are asked about when it first shows and again when the connection
 * comes back, since the table or a model's readiness may have changed meanwhile (a brain restart).
 */
export const inform = (model: Model, context: CardContext): CardStep => {
  const sameThread = sameThreadId(model.threadId, context.threadId);

  // The check generation and the timer carry over, so an answer to another thread's check is never
  // taken, and a pause or an undo window's wait from before the switch, which keeps running, never
  // ends a later one. The composer's focus and typing carry over, since the composer is where it
  // was, but the requests the guard saw do not: a request's id is unique only in its own thread (a
  // budget raise is `budget-raise-<epoch>` from epoch 0 in every thread), so another thread's
  // request seen here must not let this thread's request past the guard.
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

  // A request the card showed or this device answered, now settled by someone else: not by this
  // device, by this device's answer losing to another device's different one, or with no answer
  // at all (stopped or expired).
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

  // A request new to the card while the user types waits for the pause.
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

  // The words typed on a request that just closed go back into the thread's composer draft.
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

  // Answers whose window ended while Cairn was reconnecting go once it is back.
  const informed = andThen(checkShown(stay(next), reconnected), sendDue);

  return {
    ...informed,
    events: Array.appendAll(informed.events, Option.toArray(carried)),
  };
};

/**
 * The card's first step from its props: the composer's activity as the guard's starting point (so
 * the counts the parent had before the card mounted are no keystrokes), then `inform`.
 */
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

/** The card's update, given the props as they are now. */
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
    // An answer settles only the request in flight: one for a request the card let go of (another
    // thread opened meanwhile) is the stream's to show.
    SucceededRespondToRequest: ({ approvalId }) => {
      if (!Option.contains(model.sending, approvalId)) {
        return stay(model);
      }

      const stillPending = recordsOf(model.approvals).some(
        (record) => record.id === approvalId && record.status === "pending"
      );

      // The next request shows now, so its models are asked about now; answers due go now.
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
