import {
  initialTypingGuard,
  TypingGuardState,
} from "@cairn/client-logic/ComposerTypingGuard";
import { ApprovalId, ThreadId } from "@cairn/protocol/Ids";
import { ModelCheck } from "@cairn/protocol/ModelSpecs";
import { Option, Schema } from "effect";
import { UiSchema } from "effect/ui";

export const CardDraft = Schema.Struct({
  picks: Schema.Array(Schema.String),
  custom: Schema.String,
});

export const CardAnswer = Schema.Struct({
  index: Schema.Int,
  picks: Schema.Array(Schema.String),
  custom: Schema.NullOr(Schema.String),
});

export type CardAnswer = typeof CardAnswer.Type;

export const CardBudgetDraft = Schema.Struct({
  dollars: Schema.String,
  tokens: Schema.String,
});

export const PendingSend = Schema.Struct({
  approvalId: ApprovalId,
  answers: Schema.Array(CardAnswer),
  timer: Schema.Int,
  state: Schema.Literals(["waiting", "due"]),
});

export type PendingSend = typeof PendingSend.Type;

export const ClosedRequest = Schema.Struct({
  approvalId: ApprovalId,
  text: Schema.String,
  typed: Schema.String,
});

export type ClosedRequest = typeof ClosedRequest.Type;

export const ModelCheckState = UiSchema.TaggedEnum({
  Checking: { generation: Schema.Int },
  Checked: { checks: Schema.Array(ModelCheck) },
  Unchecked: { message: Schema.String },
});

export type ModelCheckState = typeof ModelCheckState.Type;

export const ComposerActivity = Schema.Struct({
  focused: Schema.Boolean,
  keystrokes: Schema.Int,
  sends: Schema.Int,
});

export type ComposerActivity = typeof ComposerActivity.Type;

export const idleComposer: ComposerActivity = {
  focused: false,
  keystrokes: 0,
  sends: 0,
};

export const RequestCardProps = Schema.Struct({
  threadId: Schema.Option(ThreadId),
  approvals: Schema.Json,
  hasClient: Schema.Boolean,
  composer: ComposerActivity,
});

export type RequestCardProps = typeof RequestCardProps.Type;

export const RequestCardModel = Schema.Struct({
  threadId: Schema.Option(ThreadId),
  hasClient: Schema.Boolean,
  approvals: Schema.Json,
  drafts: Schema.Record(Schema.String, Schema.Record(Schema.String, CardDraft)),
  questionIndex: Schema.Record(Schema.String, Schema.Int),
  reasons: Schema.Record(Schema.String, Schema.String),
  declining: Schema.Option(ApprovalId),
  notes: Schema.Record(Schema.String, Schema.String),
  sendingBack: Schema.Option(ApprovalId),
  budgets: Schema.Record(Schema.String, CardBudgetDraft),
  modelChecks: Schema.Record(Schema.String, ModelCheckState),
  checkGeneration: Schema.Int,
  sending: Schema.Option(ApprovalId),
  answered: Schema.Array(ApprovalId),
  sent: Schema.Record(Schema.String, Schema.String),
  undo: Schema.Option(PendingSend),
  timer: Schema.Int,
  failure: Schema.Option(Schema.String),
  shown: Schema.Option(ApprovalId),
  closed: Schema.Option(ClosedRequest),
  typing: TypingGuardState,
  typingTimer: Schema.Int,
  composerKeystrokes: Schema.Int,
  composerSends: Schema.Int,
});

export type RequestCardModel = typeof RequestCardModel.Type;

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

export interface CardContext {
  readonly threadId: Option.Option<ThreadId>;
  readonly approvals: Schema.Json;
  readonly hasClient: boolean;
}

export const contextOf = (props: RequestCardProps): CardContext => ({
  threadId: props.threadId,
  approvals: props.approvals,
  hasClient: props.hasClient,
});

interface ViewWithDocs {
  readonly view: { readonly docs: { readonly [key: string]: Schema.Json } };
}

export const approvalsDocumentOf = (
  view: Option.Option<ViewWithDocs>
): Schema.Json =>
  Option.match(view, {
    onNone: () => null,
    onSome: (state) => state.view.docs["cairn.approvals"] ?? null,
  });
