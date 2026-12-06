// The request card's state (plan wave 6, 6A and 6B; surfaces note S3 and W1; briefs note section
// 4): the open thread's `cairn.approvals` document as its stream holds it, and what the user has
// started on the card: a question's drafts and the question they are on, a Decline's reason, a
// Send back's notes, a brief's or a launch's budget field, an answer waiting out its undo window,
// an answer in flight, what the models a brief names resolve to now, and a request that closed
// under them because it was answered somewhere else. The document comes from the thread page's
// view through the card's props, never from the card. It also holds the composer's typing guard
// (`ComposerTypingGuard.ts`): a request that arrives while the user types in the focused composer
// waits there until they pause, send or leave the composer (W-1).
//
// The parent passes the card its context and the composer's activity as props
// (`RequestCardProps`); the card holds the document as plain JSON and decodes it in its update and
// view (`Update.ts`, `View.ts`).

import {
  initialTypingGuard,
  TypingGuardState,
} from "@cairn/client-logic/ComposerTypingGuard";
import { ApprovalId, ThreadId } from "@cairn/protocol/Ids";
import { ModelCheck } from "@cairn/protocol/ModelSpecs";
import { Option, Schema } from "effect";
import { UiSchema } from "effect/ui";

/** One question's draft: client-logic's `DraftAnswer` (`PendingUserInput.ts`) as a schema. */
export const CardDraft = Schema.Struct({
  picks: Schema.Array(Schema.String),
  custom: Schema.String,
});

/** One question's answer as the card sends it: the protocol's `QuestionAnswer`, in plain types. */
export const CardAnswer = Schema.Struct({
  index: Schema.Int,
  picks: Schema.Array(Schema.String),
  custom: Schema.NullOr(Schema.String),
});

export type CardAnswer = typeof CardAnswer.Type;

/** A budget field as typed: client-logic's `BudgetDraft` (`PendingCard.ts`) as a schema. */
export const CardBudgetDraft = Schema.Struct({
  dollars: Schema.String,
  tokens: Schema.String,
});

/** A question card's answers, sent once its undo window ends unless the user takes them back. */
export const PendingSend = Schema.Struct({
  approvalId: ApprovalId,
  answers: Schema.Array(CardAnswer),
  /** The timer generation the window's end belongs to. */
  timer: Schema.Int,
  /**
   * `waiting` while the window runs; `due` once it ended with the answers still here, because
   * Cairn was reconnecting or another answer was in flight: they go as soon as neither holds.
   */
  state: Schema.Literals(["waiting", "due"]),
});

export type PendingSend = typeof PendingSend.Type;

/** A request that left the card without this device answering it: how it ended. */
export const ClosedRequest = Schema.Struct({
  approvalId: ApprovalId,
  /** The settled line: "Approved by you", "Declined: not now", "Stopped". */
  text: Schema.String,
  /** What the user had typed on it (own-words answers, a Decline reason), kept for them; may be empty. */
  typed: Schema.String,
});

export type ClosedRequest = typeof ClosedRequest.Type;

/**
 * What `models.check` said about the models a brief or a launch names (6B, ADR 0043): asked and not
 * answered yet (`generation` tells a stale answer from a fresh one), answered, or not checkable now.
 */
export const ModelCheckState = UiSchema.TaggedEnum({
  Checking: { generation: Schema.Int },
  Checked: { checks: Schema.Array(ModelCheck) },
  Unchecked: { message: Schema.String },
});

export type ModelCheckState = typeof ModelCheckState.Type;

/**
 * What the composer has done, as its parent counts it: whether its editor has focus, and how many
 * keystrokes and sent turns it has seen. The card reads a change of any of them as one composer
 * event (focused, typed, sent, left), so the counts only ever grow.
 */
export const ComposerActivity = Schema.Struct({
  focused: Schema.Boolean,
  keystrokes: Schema.Int,
  sends: Schema.Int,
});

export type ComposerActivity = typeof ComposerActivity.Type;

/** No focus, no keystroke and no turn sent yet. */
export const idleComposer: ComposerActivity = {
  focused: false,
  keystrokes: 0,
  sends: 0,
};

/** What the parent tells the card: the open thread, its decision records, its connection and composer. */
export const RequestCardProps = Schema.Struct({
  threadId: Schema.Option(ThreadId),
  /** The thread's `cairn.approvals` document; the same object while it is unchanged. */
  approvals: Schema.Json,
  /** Whether a client exists: Live, not while the connection is Syncing. */
  hasClient: Schema.Boolean,
  composer: ComposerActivity,
});

export type RequestCardProps = typeof RequestCardProps.Type;

/** The card's Model. */
export const RequestCardModel = Schema.Struct({
  threadId: Schema.Option(ThreadId),
  hasClient: Schema.Boolean,
  /** The thread's `cairn.approvals` document, as plain JSON; null when it has none. */
  approvals: Schema.Json,
  /** Question drafts, by approval id. */
  drafts: Schema.Record(Schema.String, Schema.Record(Schema.String, CardDraft)),
  /** The question each question card is on, by approval id; 0 when absent. */
  questionIndex: Schema.Record(Schema.String, Schema.Int),
  /** A Decline's reason as typed, by approval id. */
  reasons: Schema.Record(Schema.String, Schema.String),
  /** The request whose Decline reason field is open. */
  declining: Schema.Option(ApprovalId),
  /** A Send back's notes as typed, by approval id (6B). */
  notes: Schema.Record(Schema.String, Schema.String),
  /** The brief whose Send back notes field is open (6B). */
  sendingBack: Schema.Option(ApprovalId),
  /**
   * The budget field of a brief or a launch the user opened, as typed, by approval id (ADR 0047):
   * Go sends its budget when it differs from the proposal's.
   */
  budgets: Schema.Record(Schema.String, CardBudgetDraft),
  /** What the models each shown brief or launch names resolve to now, by approval id (6B). */
  modelChecks: Schema.Record(Schema.String, ModelCheckState),
  /** Bumped by every model check asked, so an answer to an earlier one does nothing. */
  checkGeneration: Schema.Int,
  /** The request whose answer is in flight; the card takes no second answer meanwhile. */
  sending: Schema.Option(ApprovalId),
  /** Requests this device answered, hidden until the stream shows them settled. */
  answered: Schema.Array(ApprovalId),
  /**
   * The decision this device sent, by approval id, so a request another device settled first
   * with another decision closes with that device's line rather than silently.
   */
  sent: Schema.Record(Schema.String, Schema.String),
  undo: Schema.Option(PendingSend),
  /**
   * Bumped by every pick, Undo and Send, so a timer from an earlier one does nothing; carried over a
   * thread switch, since a switch stops no timer.
   */
  timer: Schema.Int,
  /** Why the last answer did not go. */
  failure: Schema.Option(Schema.String),
  /** The request the card showed last, to tell when it closes under the user. */
  shown: Schema.Option(ApprovalId),
  closed: Schema.Option(ClosedRequest),
  /**
   * The composer's typing guard: the requests seen, those held back while the user types, and the
   * composer's focus. Its focus and typing carry over a thread switch, since the composer stays
   * where it is; the requests it saw and holds do not, since a request's id is unique only in its
   * own thread.
   */
  typing: TypingGuardState,
  /** Bumped by every keystroke in the composer, so only the last one's pause releases the guard. */
  typingTimer: Schema.Int,
  /** The composer's keystroke count the guard has seen (`ComposerActivity.keystrokes`). */
  composerKeystrokes: Schema.Int,
  /** The composer's sent-turn count the guard has seen (`ComposerActivity.sends`). */
  composerSends: Schema.Int,
});

export type RequestCardModel = typeof RequestCardModel.Type;

/** No thread open. */
export const initialRequestCardModel: RequestCardModel = {
  threadId: Option.none(),
  hasClient: false,
  approvals: null,
  drafts: {},
  questionIndex: {},
  reasons: {},
  declining: Option.none(),
  notes: {},
  sendingBack: Option.none(),
  budgets: {},
  modelChecks: {},
  checkGeneration: 0,
  sending: Option.none(),
  answered: [],
  sent: {},
  undo: Option.none(),
  timer: 0,
  failure: Option.none(),
  shown: Option.none(),
  closed: Option.none(),
  typing: initialTypingGuard,
  typingTimer: 0,
  composerKeystrokes: 0,
  composerSends: 0,
};

/** The open thread, its decision records, and whether a client exists: what `inform` takes. */
export interface CardContext {
  readonly threadId: Option.Option<ThreadId>;
  /** The thread's `cairn.approvals` document; the same object while it is unchanged. */
  readonly approvals: Schema.Json;
  readonly hasClient: boolean;
}

/** The context in the card's props. */
export const contextOf = (props: RequestCardProps): CardContext => ({
  threadId: props.threadId,
  approvals: props.approvals,
  hasClient: props.hasClient,
});

/** A thread page's view, as far as the card reads it: its documents by key. */
interface ViewWithDocs {
  readonly view: { readonly docs: { readonly [key: string]: Schema.Json } };
}

/** The `cairn.approvals` document of a thread page's view; null when there is none. */
export const approvalsDocumentOf = (
  view: Option.Option<ViewWithDocs>
): Schema.Json =>
  Option.match(view, {
    onNone: () => null,
    onSome: (state) => state.view.docs["cairn.approvals"] ?? null,
  });
