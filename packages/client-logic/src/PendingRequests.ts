import type {
  ApprovalPayload,
  ApprovalStatus,
  Brief,
  BudgetRaisePayload,
  CriterionProposal,
  Decider,
  ProgramPayload,
  Question,
  QuestionAnswer,
  RuntimeRequestKind,
  WorkflowLaunch,
} from "@cairn/protocol/Policy";
import { ApprovalRecord } from "@cairn/protocol/Policy";
import { Data, Match, Option, Predicate, Schema } from "effect";

import { runtimeModePresentation } from "./RuntimeMode.ts";

export type RequestBody = Data.TaggedEnum<{
  Approval: {
    readonly summary: string;
    readonly payload: Option.Option<BudgetRaisePayload | ProgramPayload>;
  };
  Question: { readonly questions: ReadonlyArray<Question> };
  Brief: { readonly payload: Brief | WorkflowLaunch };
  Criteria: { readonly criteria: ReadonlyArray<CriterionProposal> };
}>;

export const RequestBody = Data.taggedEnum<RequestBody>();

export interface PendingRequest {
  readonly record: ApprovalRecord;
  readonly body: RequestBody;
  readonly position: number;
  readonly total: number;
}

const decodeRecord = Schema.decodeUnknownOption(ApprovalRecord);

const byAge = (a: ApprovalRecord, b: ApprovalRecord) =>
  a.askedAt - b.askedAt || a.id.localeCompare(b.id);

export const approvalRecordsOf = (
  document: Schema.Json | undefined
): ReadonlyArray<ApprovalRecord> => {
  if (!Predicate.isObject(document) || Array.isArray(document)) {
    return [];
  }

  const { items } = document;

  if (!Predicate.isObject(items) || Array.isArray(items)) {
    return [];
  }

  return Object.values(items)
    .flatMap((raw) => Option.toArray(decodeRecord(raw)))
    .toSorted(byAge);
};

export const requestBodyOf = (record: ApprovalRecord): RequestBody => {
  const payload: ApprovalPayload | null = record.payload;

  if (payload?.type === "questions") {
    return RequestBody.Question({ questions: payload.questions });
  }

  if (payload?.type === "brief" || payload?.type === "workflow") {
    return RequestBody.Brief({ payload });
  }

  if (payload?.type === "criteria") {
    return RequestBody.Criteria({ criteria: payload.criteria });
  }

  return RequestBody.Approval({
    summary: record.summary,
    payload: Option.fromNullOr(payload),
  });
};

const KIND_RANK: Readonly<Record<RuntimeRequestKind, number>> = {
  "tool-call": 0,
  "executor-call": 0,
  "sign-in": 0,
  "user-input": 1,
  brief: 2,
  criteria: 3,
};

export interface RequestOrderKey {
  readonly id: string;
  readonly kind: RuntimeRequestKind;
  readonly askedAt: number;
}

export const byCardOrder = (a: RequestOrderKey, b: RequestOrderKey): number =>
  KIND_RANK[a.kind] - KIND_RANK[b.kind] ||
  a.askedAt - b.askedAt ||
  a.id.localeCompare(b.id);

export const pendingRequests = (
  records: ReadonlyArray<ApprovalRecord>
): ReadonlyArray<PendingRequest> => {
  const open = records
    .filter((record) => record.status === "pending" && record.route === "user")
    .toSorted(byCardOrder);

  return open.map((record, index) => ({
    record,
    body: requestBodyOf(record),
    position: index + 1,
    total: open.length,
  }));
};

export const questionsOf = (
  record: Pick<ApprovalRecord, "payload">
): Option.Option<ReadonlyArray<Question>> =>
  record.payload?.type === "questions"
    ? Option.some(record.payload.questions)
    : Option.none();

export const answersProblem = (
  questions: ReadonlyArray<Question>,
  answers: ReadonlyArray<QuestionAnswer>
): Option.Option<string> => {
  const seen = new Set<number>();

  for (const answer of answers) {
    const question = questions[answer.index];

    if (question === undefined) {
      return Option.some(
        `answer ${answer.index + 1} names no question; there are ${questions.length}`
      );
    }

    if (seen.has(answer.index)) {
      return Option.some(`question ${answer.index + 1} is answered twice`);
    }

    seen.add(answer.index);

    const labels = new Set(question.options.map((option) => option.label));
    const unknown = answer.picks.find((pick) => !labels.has(pick));

    if (unknown !== undefined) {
      return Option.some(
        `"${unknown}" is not an option of question ${answer.index + 1}`
      );
    }

    if (new Set(answer.picks).size !== answer.picks.length) {
      return Option.some(`question ${answer.index + 1} picks one option twice`);
    }

    if (!question.multiSelect && answer.picks.length > 1) {
      return Option.some(`question ${answer.index + 1} takes one pick`);
    }

    const custom = Option.fromNullOr(answer.custom);

    if (Option.isSome(custom) && !question.allowCustomAnswer) {
      return Option.some(
        `question ${answer.index + 1} offers only its options`
      );
    }

    if (
      answer.picks.length === 0 &&
      Option.getOrElse(
        Option.map(custom, (text) => text.trim() === ""),
        () => true
      )
    ) {
      return Option.some(`answer ${answer.index + 1} says nothing`);
    }
  }

  return Option.none();
};

export interface AnsweredQuestion {
  readonly header: string;
  readonly text: string;
}

export const answeredQuestions = (
  questions: ReadonlyArray<Question>,
  answers: ReadonlyArray<QuestionAnswer>
): ReadonlyArray<AnsweredQuestion> =>
  questions.map((question, index) => {
    const answer = answers.find((found) => found.index === index);

    const parts: Array<string> = [];

    if (answer !== undefined) {
      parts.push(...answer.picks);

      if (answer.custom !== null && answer.custom.trim() !== "") {
        parts.push(answer.custom);
      }
    }

    return {
      header: question.header,
      text: parts.length === 0 ? "(no answer)" : parts.join(", "),
    };
  });

export const answerText = (
  by: "user" | "parent",
  questions: ReadonlyArray<Question>,
  answers: ReadonlyArray<QuestionAnswer>
): string =>
  [
    `The ${by} answered:`,
    ...answeredQuestions(questions, answers).map(
      (answered, index) => `${index + 1}. ${answered.header}: ${answered.text}`
    ),
  ].join("\n");

export type SettledStatus = Exclude<ApprovalStatus, "pending">;

export interface SettledLine {
  readonly id: string;
  readonly kind: RuntimeRequestKind;
  readonly tool: string;
  readonly summary: string;
  readonly status: SettledStatus;
  readonly askedAt: number;
  readonly answeredAt: Option.Option<number>;
  readonly decidedBy: Option.Option<Decider>;
  readonly reason: Option.Option<string>;
  readonly text: string;
  readonly answers: ReadonlyArray<AnsweredQuestion>;
}

const acceptedVerb = (record: ApprovalRecord): string => {
  const decision = record.answer?.decision;

  return RequestBody.$match(requestBodyOf(record), {
    Question: () => "Answered",
    Brief: () => (decision === "accept_sample" ? "Run on 1 first" : "Go"),
    Criteria: () => "Approved",
    Approval: () =>
      decision === "accept_for_thread" ? "Allowed for this thread" : "Approved",
  });
};

const deciderName = (decider: Decider): string =>
  Match.value(decider).pipe(
    Match.discriminatorsExhaustive("kind")({
      user: () => "you",
      thread: () => "its parent thread",
      mode: (found) => runtimeModePresentation[found.mode].label.toLowerCase(),
      envelope: () => "the workflow's launch approval",
      judge: () => "a judge",
      expiry: () => "expiry",
      system: () => "Cairn",
    })
  );

const withReason = (text: string, reason: Option.Option<string>) =>
  Option.match(reason, {
    onNone: () => text,
    onSome: (said) => `${text}: ${said}`,
  });

const decidedByKind = (
  decider: Option.Option<Decider>,
  kind: Decider["kind"]
) => Option.exists(decider, (found) => found.kind === kind);

const named = (decider: Option.Option<Decider>, joiner: "by" | "from") =>
  Option.match(decider, {
    onNone: () => "",
    onSome: (found) => ` ${joiner} ${deciderName(found)}`,
  });

const acceptedText = (
  record: ApprovalRecord,
  reason: Option.Option<string>
) => {
  const decider = Option.fromNullOr(record.decidedBy);

  if (decidedByKind(decider, "mode")) {
    return withReason(`Accepted${named(decider, "by")}`, reason);
  }

  const joiner = RequestBody.$is("Brief")(requestBodyOf(record))
    ? "from"
    : "by";

  return withReason(`${acceptedVerb(record)}${named(decider, joiner)}`, reason);
};

const cancelledAtBoot = (decider: Option.Option<Decider>) =>
  Option.exists(
    decider,
    (found) => found.kind === "system" && found.why === "boot"
  );

const lineText = (
  record: ApprovalRecord,
  status: SettledStatus,
  reason: Option.Option<string>
): string => {
  const decider = Option.fromNullOr(record.decidedBy);

  const texts: Readonly<Record<SettledStatus, () => string>> = {
    accepted: () => acceptedText(record, reason),
    declined: () =>
      Option.isSome(reason) && decidedByKind(decider, "user")
        ? `Declined: ${reason.value}`
        : withReason(`Declined${named(decider, "by")}`, reason),
    revised: () => withReason("Sent back", reason),
    expired: () => "Expired",
    cancelled: () =>
      cancelledAtBoot(decider) ? "Cancelled at restart" : "Stopped",
  };

  return texts[status]();
};

export const settledLineOf = (
  record: ApprovalRecord
): Option.Option<SettledLine> => {
  const { status } = record;

  if (status === "pending") {
    return Option.none();
  }

  const reason = Option.fromNullOr(record.reason);

  return Option.some({
    id: record.id,
    kind: record.kind,
    tool: record.tool,
    summary: record.summary,
    status,
    askedAt: record.askedAt,
    answeredAt: Option.fromNullOr(record.answeredAt),
    decidedBy: Option.fromNullOr(record.decidedBy),
    reason,
    text: lineText(record, status, reason),
    answers: Option.match(questionsOf(record), {
      onNone: () => [],
      onSome: (questions) =>
        status === "accepted"
          ? answeredQuestions(questions, record.answer?.answers ?? [])
          : [],
    }),
  });
};

export const settledLines = (
  records: ReadonlyArray<ApprovalRecord>
): ReadonlyArray<SettledLine> =>
  records
    .toSorted(byAge)
    .flatMap((record) => Option.toArray(settledLineOf(record)));
