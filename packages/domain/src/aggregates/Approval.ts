import * as Domain from "@alchemy.run/domain";
import { Effect, Option, Schema } from "effect";

import { AuthMiddleware, CurrentActor, Forbidden } from "../Auth.ts";
import { commandThreadFrom, deciderFor } from "../CommandAccess.ts";
import { ApprovalId, ThreadId } from "../Ids.ts";
import {
  answerNeedsDecision,
  ApprovalAnswer,
  ApprovalKind,
  ApprovalPayload,
  ApprovalRoute,
  Decider,
  PeerOrigin,
  richAnswersFit,
  richAnswerText,
} from "../Types.ts";

export const ApprovalStatus = Schema.Literals([
  "pending",
  "answered",
  "cancelled",
  "expired",
]);

export type ApprovalStatus = typeof ApprovalStatus.Type;

export const EscalationReason = Schema.Literals([
  "parent_chose",
  "parent_stopped",
  "parent_failed",
  "run_ended",
  "parent_archived",
  "timed_out",
]);

export type EscalationReason = typeof EscalationReason.Type;

export const CancelReason = Schema.Literals([
  "run_stopped",
  "thread_archived",
  "superseded",
  "boot",
]);

export type CancelReason = typeof CancelReason.Type;

export const RequestedApproval = Schema.TaggedStruct("Requested", {
  threadId: ThreadId,
  parentThreadId: Schema.OptionFromNullOr(ThreadId),
  rootThreadId: ThreadId,
  origin: PeerOrigin,
  route: ApprovalRoute,
  kind: ApprovalKind,
  payload: ApprovalPayload,
  status: ApprovalStatus,
  answer: Schema.OptionFromNullOr(ApprovalAnswer),
  decider: Schema.OptionFromNullOr(Decider),
  escalation: Schema.OptionFromNullOr(EscalationReason),
  cancelReason: Schema.OptionFromNullOr(CancelReason),
  requestedAt: Schema.DateTimeUtc,
  settledAt: Schema.OptionFromNullOr(Schema.DateTimeUtc),
});

export type RequestedApproval = typeof RequestedApproval.Type;

export const ApprovalState = Schema.Union([
  Schema.TaggedStruct("Absent", {}),
  RequestedApproval,
]);

export type ApprovalState = typeof ApprovalState.Type;

export class ApprovalRequested extends Domain.Event("ApprovalRequested", {
  threadId: ThreadId,
  parentThreadId: Schema.OptionFromNullOr(ThreadId),
  rootThreadId: ThreadId,
  origin: PeerOrigin,
  route: ApprovalRoute,
  kind: ApprovalKind,
  payload: ApprovalPayload,
}) {}

export class ApprovalEscalated extends Domain.Event("ApprovalEscalated", {
  threadId: ThreadId,
  reason: EscalationReason,
}) {}

export class ApprovalAnswered extends Domain.Event("ApprovalAnswered", {
  threadId: ThreadId,
  kind: ApprovalKind,
  answer: ApprovalAnswer,
  decider: Decider,
}) {}

export class ApprovalCancelled extends Domain.Event("ApprovalCancelled", {
  threadId: ThreadId,
  reason: CancelReason,
}) {}

export class ApprovalExpired extends Domain.Event("ApprovalExpired", {
  threadId: ThreadId,
}) {}

export class ApprovalExists extends Domain.Rejection(
  "ApprovalExists",
  { approvalId: ApprovalId },
  { httpApiStatus: 409 }
) {}

export class ApprovalNotFound extends Domain.Rejection(
  "ApprovalNotFound",
  { approvalId: ApprovalId },
  { httpApiStatus: 404 }
) {}

export class AlreadySettled extends Domain.Rejection(
  "AlreadySettled",
  { approvalId: ApprovalId, status: ApprovalStatus },
  { httpApiStatus: 409 }
) {}

export const InvalidDecisionReason = Schema.Literals([
  "kind_mismatch",
  "thread_mismatch",
  "workflow_mismatch",
  "missing_note",
  "budget_without_go",
  "route_mismatch",
  "needs_decision",
  "stale_budget",
  "once_only",
  "user_only",
  "secret_through_brain",
  "answers_misfit",
]);

export type InvalidDecisionReason = typeof InvalidDecisionReason.Type;

export class InvalidDecision extends Domain.Rejection(
  "InvalidDecision",
  { approvalId: ApprovalId, reason: InvalidDecisionReason },
  { httpApiStatus: 400 }
) {}

export class AlreadyEscalated extends Domain.Rejection(
  "AlreadyEscalated",
  { approvalId: ApprovalId },
  { httpApiStatus: 409 }
) {}

export class InvalidRoute extends Domain.Rejection(
  "InvalidRoute",
  { approvalId: ApprovalId },
  { httpApiStatus: 400 }
) {}

export class RequestApproval extends Domain.Command("RequestApproval", {
  input: {
    approvalId: ApprovalId,
    threadId: ThreadId,
    parentThreadId: Schema.OptionFromNullOr(ThreadId),
    rootThreadId: ThreadId,
    origin: PeerOrigin,
    route: ApprovalRoute,
    payload: ApprovalPayload,
  },
  events: [ApprovalRequested],
  rejects: [ApprovalExists, InvalidRoute],
}) {}

export class EscalateApproval extends Domain.Command("EscalateApproval", {
  input: { approvalId: ApprovalId, reason: EscalationReason },
  events: [ApprovalEscalated],
  rejects: [ApprovalNotFound, AlreadySettled, AlreadyEscalated],
}) {}

export class AnswerApproval extends Domain.Command("AnswerApproval", {
  middleware: [AuthMiddleware],
  input: {
    approvalId: ApprovalId,
    answer: ApprovalAnswer,
    decider: Schema.OptionFromOptionalKey(Decider),
  },
  events: [ApprovalAnswered],
  rejects: [ApprovalNotFound, AlreadySettled, InvalidDecision, Forbidden],
}) {}

export class CancelApproval extends Domain.Command("CancelApproval", {
  input: { approvalId: ApprovalId, reason: CancelReason },
  events: [ApprovalCancelled],
}) {}

export class ExpireApproval extends Domain.Command("ExpireApproval", {
  input: { approvalId: ApprovalId },
  events: [ApprovalExpired],
}) {}

export class TimeOutQuestion extends Domain.Command("TimeOutQuestion", {
  input: { approvalId: ApprovalId },
  events: [ApprovalEscalated],
}) {}

const refusedRoute = (command: RequestApproval): boolean =>
  command.route === "parent" &&
  (Option.isNone(command.parentThreadId) ||
    command.payload._tag === "secret_request");

export const providesSecret = (answer: ApprovalAnswer): boolean =>
  answer._tag === "secret_request" && answer.decision === "provided";

const questionHeldByParent = (approval: RequestedApproval): boolean =>
  approval.status === "pending" &&
  approval.kind === "question" &&
  approval.route === "parent";

export const pendingApproval = (
  state: ApprovalState,
  approvalId: ApprovalId
): RequestedApproval | ApprovalNotFound | AlreadySettled => {
  if (state._tag === "Absent") {
    return new ApprovalNotFound({ approvalId });
  }

  return state.status === "pending"
    ? state
    : new AlreadySettled({ approvalId, status: state.status });
};

const missesNote = (answer: ApprovalAnswer): boolean =>
  (answer._tag === "subagent_brief" || answer._tag === "workflow_launch") &&
  answer.decision === "send_back" &&
  Option.isNone(answer.note);

const missesReason = (
  approval: RequestedApproval,
  answer: ApprovalAnswer
): boolean =>
  approval.payload._tag === "question" &&
  answer._tag === "question" &&
  answer.decision === "answer" &&
  approval.payload.reasonFor.includes(answer.text) &&
  Option.isNone(Option.filter(answer.reason, (reason) => reason.trim() !== ""));

const answersMisfit = (
  approval: RequestedApproval,
  answer: ApprovalAnswer
): boolean => {
  if (
    approval.payload._tag !== "question" ||
    answer._tag !== "question" ||
    Option.isNone(answer.answers)
  ) {
    return false;
  }

  const answers = answer.answers.value;

  return Option.match(approval.payload.questions, {
    onNone: () => true,
    onSome: (questions) =>
      answer.decision !== "answer" ||
      !richAnswersFit(questions, answers) ||
      answer.text !== richAnswerText(questions, answers),
  });
};

const raisesBudgetWithoutGo = (answer: ApprovalAnswer): boolean =>
  (answer._tag === "subagent_brief" &&
    Option.isSome(answer.budget) &&
    answer.decision !== "go") ||
  (answer._tag === "workflow_launch" &&
    Option.isSome(answer.budget) &&
    answer.decision !== "go" &&
    answer.decision !== "run_on_one");

const deciderOffRoute = (
  approval: RequestedApproval,
  decider: Decider
): boolean =>
  decider._tag === "ParentThread" &&
  (approval.route !== "parent" ||
    Option.isNone(approval.parentThreadId) ||
    approval.parentThreadId.value !== decider.threadId);

export const answerProblem = (
  approval: RequestedApproval,
  answer: ApprovalAnswer,
  decider: Decider
): Option.Option<InvalidDecisionReason> => {
  if (answer._tag !== approval.kind) {
    return Option.some("kind_mismatch");
  }

  if (missesNote(answer) || missesReason(approval, answer)) {
    return Option.some("missing_note");
  }

  if (answersMisfit(approval, answer)) {
    return Option.some("answers_misfit");
  }

  if (raisesBudgetWithoutGo(answer)) {
    return Option.some("budget_without_go");
  }

  if (approval.kind === "secret_request" && decider._tag !== "User") {
    return Option.some("user_only");
  }

  return deciderOffRoute(approval, decider)
    ? Option.some("route_mismatch")
    : Option.none();
};

export const answerFor = (
  approvalId: ApprovalId,
  approval: RequestedApproval,
  answer: ApprovalAnswer,
  decider: Decider
): ApprovalAnswered | InvalidDecision => {
  const problem = answerProblem(approval, answer, decider);

  return Option.isSome(problem)
    ? new InvalidDecision({ approvalId, reason: problem.value })
    : new ApprovalAnswered({
        threadId: approval.threadId,
        kind: approval.kind,
        answer,
        decider,
      });
};

export const answeredBy = Effect.fn("Approval.answeredBy")(function* (
  approvalId: ApprovalId,
  approval: RequestedApproval,
  answer: ApprovalAnswer,
  claimed: Option.Option<Decider>
) {
  yield* commandThreadFrom(approval.origin);

  const decider = yield* deciderFor(claimed);
  const answered = answerFor(approvalId, approval, answer, decider);

  return answered._tag === "ApprovalAnswered" ? answered : yield* answered;
});

export class Approval extends Domain.Aggregate(
  "Approval",
  {
    id: ApprovalId,
    state: ApprovalState,
    initial: { _tag: "Absent" },
    invariants: {
      KindMatchesPayload: (approval) =>
        approval._tag === "Absent" || approval.kind === approval.payload._tag,
      ParentRouteHasParent: (approval) =>
        approval._tag === "Absent" ||
        approval.route === "user" ||
        Option.isSome(approval.parentThreadId),
      AnsweredHasAnswer: (approval) =>
        approval._tag === "Absent" ||
        approval.status !== "answered" ||
        (Option.isSome(approval.answer) && Option.isSome(approval.decider)),
      SecretRequestStaysWithUser: (approval) =>
        approval._tag === "Absent" ||
        approval.kind !== "secret_request" ||
        approval.route === "user",
    },
    commands: [
      RequestApproval,
      EscalateApproval,
      AnswerApproval,
      CancelApproval,
      ExpireApproval,
      TimeOutQuestion,
    ],
    keyOf: (command) => command.approvalId,
    decide: {
      RequestApproval: (approval, command) => {
        if (approval._tag === "Requested") {
          return new ApprovalExists({ approvalId: command.approvalId });
        }

        return refusedRoute(command)
          ? new InvalidRoute({ approvalId: command.approvalId })
          : [
              new ApprovalRequested({
                threadId: command.threadId,
                parentThreadId: command.parentThreadId,
                rootThreadId: command.rootThreadId,
                origin: command.origin,
                route: command.route,
                kind: command.payload._tag,
                payload: command.payload,
              }),
            ];
      },
      EscalateApproval: (approval, command) => {
        const pending = pendingApproval(approval, command.approvalId);

        if (pending._tag !== "Requested") {
          return pending;
        }

        return pending.route === "user"
          ? new AlreadyEscalated({ approvalId: command.approvalId })
          : [
              new ApprovalEscalated({
                threadId: pending.threadId,
                reason: command.reason,
              }),
            ];
      },
      AnswerApproval: Effect.fn("Approval.AnswerApproval")(
        function* (approval, command) {
          const pending = pendingApproval(approval, command.approvalId);

          if (pending._tag !== "Requested") {
            return yield* pending;
          }

          yield* commandThreadFrom(pending.origin);

          const decider = yield* deciderFor(command.decider);
          const actor = yield* CurrentActor;

          if (providesSecret(command.answer) && actor._tag !== "System") {
            return yield* new InvalidDecision({
              approvalId: command.approvalId,
              reason: "secret_through_brain",
            });
          }

          if (answerNeedsDecision(command.answer)) {
            return yield* new InvalidDecision({
              approvalId: command.approvalId,
              reason: "needs_decision",
            });
          }

          const answered = answerFor(
            command.approvalId,
            pending,
            command.answer,
            decider
          );

          return answered._tag === "ApprovalAnswered"
            ? [answered]
            : yield* answered;
        }
      ),
      CancelApproval: (approval, command) =>
        approval._tag === "Requested" && approval.status === "pending"
          ? [
              new ApprovalCancelled({
                threadId: approval.threadId,
                reason: command.reason,
              }),
            ]
          : [],
      ExpireApproval: (approval) =>
        approval._tag === "Requested" && approval.status === "pending"
          ? [new ApprovalExpired({ threadId: approval.threadId })]
          : [],
      TimeOutQuestion: (approval) =>
        approval._tag === "Requested" && questionHeldByParent(approval)
          ? [
              new ApprovalEscalated({
                threadId: approval.threadId,
                reason: "timed_out",
              }),
            ]
          : [],
    },
    evolve: {
      ApprovalRequested: (approval, event, envelope) =>
        approval._tag === "Requested"
          ? approval
          : {
              _tag: "Requested" as const,
              threadId: event.threadId,
              parentThreadId: event.parentThreadId,
              rootThreadId: event.rootThreadId,
              origin: event.origin,
              route: event.route,
              kind: event.kind,
              payload: event.payload,
              status: "pending" as const,
              answer: Option.none(),
              decider: Option.none(),
              escalation: Option.none(),
              cancelReason: Option.none(),
              requestedAt: envelope.at,
              settledAt: Option.none(),
            },
      ApprovalEscalated: (approval, event) =>
        approval._tag === "Requested"
          ? {
              ...approval,
              route: "user" as const,
              escalation: Option.some(event.reason),
            }
          : approval,
      ApprovalAnswered: (approval, event, envelope) =>
        approval._tag === "Requested"
          ? {
              ...approval,
              status: "answered" as const,
              answer: Option.some(event.answer),
              decider: Option.some(event.decider),
              settledAt: Option.some(envelope.at),
            }
          : approval,
      ApprovalCancelled: (approval, event, envelope) =>
        approval._tag === "Requested"
          ? {
              ...approval,
              status: "cancelled" as const,
              cancelReason: Option.some(event.reason),
              settledAt: Option.some(envelope.at),
            }
          : approval,
      ApprovalExpired: (approval, _, envelope) =>
        approval._tag === "Requested"
          ? {
              ...approval,
              status: "expired" as const,
              settledAt: Option.some(envelope.at),
            }
          : approval,
    },
  },
  {
    description:
      "One durable decision waiting on the user or a parent thread: a tool gate, brief, question, workflow launch, budget raise, criteria proposal or secret request.",
  }
) {}
