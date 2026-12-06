import { answersProblem } from "@cairn/client-logic/PendingRequests";
import {
  ConversationId as ProtocolConversationId,
  TaskId,
} from "@cairn/protocol/Ids";
import {
  LaunchEdits,
  QuestionAnswer as QuestionAnswerSchema,
  QuestionsPayload,
  WorkflowLaunch,
} from "@cairn/protocol/Policy";
import type {
  ApprovalDecision,
  Decider,
  QuestionAnswer,
  RuntimeMode,
  ApprovalStatus,
  RuntimeRequestKind,
} from "@cairn/protocol/Policy";
import type { DocumentState } from "@cairn/protocol/Thread";
import type {
  ConversationId,
  Cursor,
  Session,
  TaskId as PiTaskId,
  ToolExecutionApi,
  Tx,
  WatchCall,
} from "@earendil-works/pi-durable";
import {
  Duration,
  Effect,
  Option,
  Predicate,
  Queue,
  Schema,
  Stream,
} from "effect";

import { Brain } from "../brain/Brain.ts";
import type { BrainSession } from "../brain/Brain.ts";
import {
  Approvals,
  ThreadMeta,
  ThreadReceipt,
  allowTool,
} from "../brain/CairnDocs.ts";
import type {
  ApprovalAnswerState,
  ApprovalPayloadState,
  ApprovalRecord,
  ApprovalsState,
} from "../brain/CairnDocs.ts";
import { documentCall, durable, handOff } from "../brain/Durable.ts";
import type { DurableCallError, LineFields } from "../brain/Durable.ts";
import { emit } from "../brain/Events.ts";
import { PendingApprovals } from "../brain/PendingApprovals.ts";
import { piConversationId, piTaskId } from "../brain/PiIds.ts";
import {
  ChildDoc,
  EscalationsDoc,
  isLinked,
  markQuestion,
  plainCopy,
} from "../brain/SubagentDocs.ts";
import type { ChildState } from "../brain/SubagentDocs.ts";
import {
  WorkflowsDoc,
  declineRow,
  NODE_BRIEF_TOOLS,
  launchOf,
} from "../brain/WorkflowsDoc.ts";

export class ApprovalLedgerError extends Schema.TaggedError<ApprovalLedgerError>()(
  "ApprovalLedgerError",
  {
    message: Schema.String,
    approvalId: Schema.String,
    reason: Schema.Literals(["missing_record", "store_failed", "aborted"]),
  }
) {}

export interface ApprovalRequest {
  readonly tool: string;
  readonly kind: RuntimeRequestKind;
  readonly summary: string;
  readonly ttlMillis: number;
  readonly payload: Option.Option<ApprovalPayloadState>;
  readonly acceptedBy: Option.Option<RuntimeMode>;
}

export interface ApprovalSettlement {
  readonly status: ApprovalStatus;
  readonly decidedBy: Option.Option<DocumentState<typeof Decider>>;
  readonly reason: Option.Option<string>;
}

export const settlementOf = (record: ApprovalRecord): ApprovalSettlement => ({
  status: record.status,
  decidedBy: Option.fromNullOr(record.decidedBy),
  reason: Option.fromNullOr(record.reason),
});

export const settlementText = (settlement: ApprovalSettlement): string =>
  Option.match(settlement.reason, {
    onNone: () => settlement.status,
    onSome: (reason) => `${settlement.status}: ${reason}`,
  });

export interface ApprovalLedger {
  readonly approvalId: string;
  ask(
    request: ApprovalRequest
  ): Effect.Effect<ApprovalRecord, ApprovalLedgerError>;
  readonly awaitAnswer: Effect.Effect<ApprovalStatus, ApprovalLedgerError>;
  readonly awaitSettlement: Effect.Effect<
    ApprovalSettlement,
    ApprovalLedgerError
  >;
  readonly begin: Effect.Effect<
    Option.Option<"started" | "done">,
    ApprovalLedgerError
  >;
  noteExecutorRequest(
    requestId: string
  ): Effect.Effect<void, ApprovalLedgerError>;
  readonly finish: Effect.Effect<void, ApprovalLedgerError>;
}

const storeFailed = (approvalId: string) => (error: DurableCallError) =>
  new ApprovalLedgerError({
    message: `Recording approval ${approvalId} failed: ${error.message}. The tool call stops here.`,
    approvalId,
    reason: error.closed ? "aborted" : "store_failed",
  });

const missing = (approvalId: string) =>
  new ApprovalLedgerError({
    message: `Approval ${approvalId} has no record. Ask for it before using it.`,
    approvalId,
    reason: "missing_record",
  });

export const copyRecord = (record: Readonly<ApprovalRecord>): ApprovalRecord =>
  plainCopy(record);

export const UNDECIDED = {
  payload: null,
  answer: null,
  decidedBy: null,
  reason: null,
  route: "user",
  escalatedAt: null,
  supersedes: null,
  started: null,
  briefHash: null,
  mirrorOf: null,
} as const satisfies Partial<ApprovalRecord>;

const ACCEPTED_AT_ASK: ApprovalAnswerState = {
  decision: "accept",
  answers: null,
  note: null,
  launch: null,
};

export const approvalIdOf = (taskId: number) => `call-${taskId}`;

const STATUS_OF: Readonly<Record<ApprovalDecision, ApprovalStatus>> = {
  accept: "accepted",
  accept_for_thread: "accepted",
  accept_sample: "accepted",
  decline: "declined",
  revise: "revised",
};

const encodeLaunchEdits = Schema.encodeSync(LaunchEdits);

const encodeAnswers = Schema.encodeSync(Schema.Array(QuestionAnswerSchema));

export type SettleMove =
  | { readonly kind: "answer"; readonly answer: RecordAnswer }
  | { readonly kind: "expire" }
  | {
      readonly kind: "cancel";
      readonly why: CancelWhy;
      readonly reason: Option.Option<string>;
    }
  | { readonly kind: "follow"; readonly settled: Readonly<ApprovalRecord> };

export const settleRecord = (
  record: ApprovalRecord,
  move: SettleMove,
  now: number
): boolean => {
  if (record.status !== "pending") {
    return false;
  }

  if (move.kind === "follow") {
    if (move.settled.status === "pending") {
      return false;
    }

    record.status = move.settled.status;
    record.decidedBy =
      move.settled.decidedBy === null ? null : { ...move.settled.decidedBy };
  } else if (move.kind === "expire") {
    record.status = "expired";
    record.decidedBy = { kind: "expiry" };
  } else if (move.kind === "cancel") {
    record.status = "cancelled";
    record.decidedBy = { kind: "system", why: move.why };
    record.reason = Option.getOrElse(move.reason, () => record.reason);
  } else {
    const { answer } = move;

    record.status = STATUS_OF[answer.decision];
    record.decidedBy = { ...answer.by };
    record.reason = Option.getOrNull(answer.reason);
    record.answer = {
      decision: answer.decision,
      answers: Option.match(answer.answers, {
        onNone: () => null,
        onSome: (answers) => plainCopy(encodeAnswers(answers)),
      }),
      note: null,
      launch: Option.match(answer.launch, {
        onNone: () => null,
        onSome: (edits) => plainCopy(encodeLaunchEdits(edits)),
      }),
    };
  }

  record.answeredAt = now;

  return true;
};

export const expirePending = (record: ApprovalRecord, now: number) => {
  settleRecord(record, { kind: "expire" }, now);
};

export const waiterless = (record: ApprovalRecord): boolean =>
  record.status === "pending" &&
  record.mirrorOf === null &&
  (record.kind === "criteria" || record.toolTaskId === 0);

const BUDGET_RAISE_TOOL = "budget_raise";

const neverLapses = (record: ApprovalRecord): boolean =>
  record.toolTaskId === 0 && record.tool === BUDGET_RAISE_TOOL;

const pendingMirror = (record: ApprovalRecord): boolean =>
  record.status === "pending" && record.mirrorOf !== null;

export const approvalLedger = (api: ToolExecutionApi): ApprovalLedger => {
  const approvalId = approvalIdOf(api.taskId);
  const { conversationId } = api;
  const fail = storeFailed(approvalId);

  const line = (message: string, fields: LineFields) =>
    Effect.logInfo(message).pipe(
      Effect.annotateLogs({
        conversationId,
        taskId: api.taskId,
        approvalId,
        ...fields,
      })
    );

  const change = <A>(
    operation: string,
    apply: (items: ApprovalsState["items"]) => A
  ) =>
    durable(
      operation,
      async (context) =>
        await api.commit(async (tx) => {
          const doc = await tx.doc(Approvals, conversationId);

          return apply(doc.items);
        }, context)
    ).pipe(Effect.mapError(fail));

  const ask = (request: ApprovalRequest) => {
    let again = false;

    return change("approvals.ask", (items) => {
      const existing = items[approvalId];

      again = existing !== undefined;

      if (existing !== undefined) {
        return copyRecord(existing);
      }

      const askedAt = api.now();
      const accepted = Option.isSome(request.acceptedBy);

      const record: ApprovalRecord = {
        id: approvalId,
        toolTaskId: api.taskId,
        tool: request.tool,
        kind: request.kind,
        summary: request.summary,
        status: accepted ? "accepted" : "pending",
        askedAt,
        expiresAt: askedAt + request.ttlMillis,
        answeredAt: accepted ? askedAt : null,
        run: null,
        executorRequestId: null,
        ...UNDECIDED,
        payload: Option.getOrNull(Option.map(request.payload, plainCopy)),
        answer: accepted ? ACCEPTED_AT_ASK : null,
        decidedBy: Option.match(request.acceptedBy, {
          onNone: () => null,
          onSome: (mode): Decider => ({ kind: "mode", mode }),
        }),
      };

      items[approvalId] = record;

      return copyRecord(record);
    }).pipe(
      Effect.tap((record) =>
        line(again ? "approval asked again" : "approval asked", {
          event: "approval_asked",
          tool: record.tool,
          kind: record.kind,
          status: record.status,
          again,
        })
      )
    );
  };

  const expire = change("approvals.expire", (items) => {
    const current = items[approvalId];

    if (current === undefined) {
      return Option.none<ApprovalSettlement>();
    }

    expirePending(current, api.now());

    return Option.some(settlementOf(current));
  });

  const answered = Stream.callback<ApprovalSettlement, ApprovalLedgerError>(
    (queue) => {
      const offer = (value: Readonly<ApprovalsState> | null) => {
        const record = value?.items[approvalId];

        if (record !== undefined && record.status !== "pending") {
          Queue.offerUnsafe(queue, settlementOf(record));
        }
      };

      return Effect.gen(function* () {
        const watch = yield* Effect.acquireRelease(
          durable(
            "approvals.watch",
            async (context) =>
              await api.watchDoc(Approvals, conversationId, context)
          ).pipe(
            Effect.mapError(fail),
            Effect.filterOrFail(Predicate.isNotUndefined, () =>
              missing(approvalId)
            )
          ),
          (handle) => Effect.promise(async () => await handle.stop())
        );

        offer(watch.value);
        watch.start(
          handOff((call: WatchCall<Readonly<ApprovalsState>>) => {
            for (const value of Option.toArray(documentCall(call))) {
              offer(value);
            }
          })
        );
      });
    },
    { bufferSize: 1, strategy: "sliding" }
  );

  const read = durable(
    "approvals.read",
    async (context) => await api.snapshot(Approvals, conversationId, context)
  ).pipe(
    Effect.mapError(fail),
    Effect.map((doc) => Option.fromUndefinedOr(doc?.items[approvalId]))
  );

  const settled = (settlement: ApprovalSettlement, how: string) =>
    Effect.as(
      line("approval settled", {
        event: "approval_settled",
        status: settlement.status,
        how,
      }),
      settlement
    );

  const awaitSettlement = Effect.gen(function* () {
    const record = yield* read;

    if (Option.isNone(record)) {
      return yield* missing(approvalId);
    }

    if (record.value.status !== "pending") {
      return yield* settled(settlementOf(record.value), "found-settled");
    }

    const remaining = Math.max(0, record.value.expiresAt - api.now());

    const answer = yield* answered.pipe(
      Stream.runHead,
      Effect.timeoutOption(Duration.millis(remaining)),
      Effect.map(Option.flatten)
    );

    if (Option.isSome(answer)) {
      return yield* settled(answer.value, "answered");
    }

    const expired = yield* expire;

    return yield* Effect.fromOption(expired).pipe(
      Effect.mapError(() => missing(approvalId)),
      Effect.flatMap((settlement) => settled(settlement, "expired"))
    );
  });

  const awaitAnswer = Effect.map(
    awaitSettlement,
    (settlement) => settlement.status
  );

  const update = <A>(operation: string, apply: (record: ApprovalRecord) => A) =>
    change(operation, (items) => {
      const record = items[approvalId];

      return record === undefined
        ? Option.none<A>()
        : Option.some(apply(record));
    }).pipe(
      Effect.flatMap((result) =>
        Effect.fromOption(result).pipe(
          Effect.mapError(() => missing(approvalId))
        )
      )
    );

  const begin = update("approvals.begin", (record) => {
    const before = record.run;

    record.run ??= "started";

    return Option.fromNullOr(before);
  });

  const noteExecutorRequest = (requestId: string) =>
    update("approvals.note-request", (record) => {
      record.executorRequestId = requestId;
    });

  const finish = update("approvals.finish", (record) => {
    record.run = "done";
  });

  return {
    approvalId,
    ask,
    awaitAnswer,
    awaitSettlement,
    begin,
    noteExecutorRequest,
    finish,
  };
};

export interface RecordAnswer {
  readonly decision: ApprovalDecision;
  readonly by: Decider;
  readonly reason: Option.Option<string>;
  readonly answers: Option.Option<ReadonlyArray<QuestionAnswer>>;
  readonly launch: Option.Option<LaunchEdits>;
}

export type AnswerOutcome =
  | "answered"
  | "already_settled"
  | "not_found"
  | "refused_answers"
  | "refused_answers_invalid"
  | "refused_revise"
  | "refused_revise_reason"
  | "refused_sample"
  | "refused_launch";

export const refusalText = (
  outcome: AnswerOutcome,
  approvalId: string
): Option.Option<string> => {
  if (outcome === "refused_answers") {
    return Option.some(
      `Approval ${approvalId} asked no questions, so it takes no answers. Answer it with a decision alone.`
    );
  }

  if (outcome === "refused_answers_invalid") {
    return Option.some(
      `The answers to approval ${approvalId} do not fit its questions. Each answer names one question by its index, picks only that question's option labels (one unless it allows several), adds its own words only where the question allows them, and says something. Fix the answers and send them again.`
    );
  }

  if (outcome === "refused_revise_reason") {
    return Option.some(
      `Sending back approval ${approvalId} needs notes on what to change. Add them and send it back again.`
    );
  }

  if (outcome === "refused_sample") {
    return Option.some(
      `Approval ${approvalId} is not a workflow's launch, so it cannot run on 1 first. Approve or decline it.`
    );
  }

  if (outcome === "refused_launch") {
    return Option.some(
      `Approval ${approvalId} takes no budget edit: only Go on a subagent's brief, or Go or Run on 1 first on a workflow's launch, carries a changed budget. Answer without it.`
    );
  }

  return outcome === "refused_revise"
    ? Option.some(
        `Approval ${approvalId} is not a subagent's brief or a workflow's launch, so it cannot be sent back. Approve or decline it.`
      )
    : Option.none();
};

const SEND_BACK_TOOL = "subagent_spawn";

const decodeQuestions = Schema.decodeUnknownOption(QuestionsPayload);

const isWorkflowLaunch = Schema.is(WorkflowLaunch);

export const isLaunchRecord = (record: ApprovalRecord): boolean =>
  record.kind === "brief" && isWorkflowLaunch(record.payload);

const isSpawnBriefRecord = (record: ApprovalRecord): boolean =>
  record.kind === "brief" && record.tool === SEND_BACK_TOOL;

const launchFit = (
  record: ApprovalRecord,
  answer: RecordAnswer
): Option.Option<"refused_sample" | "refused_launch"> => {
  if (answer.decision === "accept_sample" && !isLaunchRecord(record)) {
    return Option.some("refused_sample");
  }

  const takesEdit = isLaunchRecord(record)
    ? answer.decision === "accept" || answer.decision === "accept_sample"
    : isSpawnBriefRecord(record) && answer.decision === "accept";

  return Option.isSome(answer.launch) && !takesEdit
    ? Option.some("refused_launch")
    : Option.none();
};

const answersFit = (
  record: ApprovalRecord,
  answers: ReadonlyArray<QuestionAnswer>
): "fits" | "refused_answers" | "refused_answers_invalid" =>
  Option.match(decodeQuestions(record.payload), {
    onNone: () => "refused_answers",
    onSome: (payload) =>
      Option.isSome(answersProblem(payload.questions, answers))
        ? "refused_answers_invalid"
        : "fits",
  });

export const applyAnswer = (
  record: ApprovalRecord,
  answer: RecordAnswer,
  now: number
): AnswerOutcome => {
  if (record.status !== "pending") {
    return "already_settled";
  }

  if (now >= record.expiresAt && !neverLapses(record)) {
    if (waiterless(record)) {
      expirePending(record, now);
    }

    return "already_settled";
  }

  if (Option.isSome(answer.answers)) {
    const fit = answersFit(record, answer.answers.value);

    if (fit !== "fits") {
      return fit;
    }
  }

  const launch = launchFit(record, answer);

  if (Option.isSome(launch)) {
    return launch.value;
  }

  if (
    answer.decision === "revise" &&
    (record.kind !== "brief" ||
      (record.tool !== SEND_BACK_TOOL && !isLaunchRecord(record)))
  ) {
    return "refused_revise";
  }

  if (
    answer.decision === "revise" &&
    Option.isNone(
      Option.filter(answer.reason, (reason) => reason.trim() !== "")
    )
  ) {
    return "refused_revise_reason";
  }

  settleRecord(record, { kind: "answer", answer }, now);

  return "answered";
};

const piConversationOf = (id: number) =>
  piConversationId(ProtocolConversationId.make(id));

const mirroredRecord = async (
  tx: Tx,
  mirror: ApprovalRecord
): Promise<
  Option.Option<{
    readonly childId: ConversationId;
    readonly approvalId: string;
    readonly child: ApprovalRecord;
  }>
> => {
  if (mirror.mirrorOf === null) {
    return Option.none();
  }

  const { approvalId, threadId } = mirror.mirrorOf;

  const receipt = await tx.doc(ThreadReceipt, threadId, {
    conversationId: 0,
  });

  if (receipt.conversationId < 1) {
    return Option.none();
  }

  const childId = piConversationOf(receipt.conversationId);
  const childApprovals = await tx.doc(Approvals, childId);
  const child = childApprovals.items[approvalId];

  return child === undefined
    ? Option.none()
    : Option.some({ childId, approvalId, child });
};

const endedWithChild = async (
  tx: Tx,
  conversationId: ConversationId,
  mirror: ApprovalRecord,
  now: number
): Promise<boolean> => {
  const found = await mirroredRecord(tx, mirror);

  if (
    Option.isNone(found) ||
    !settleRecord(mirror, { kind: "follow", settled: found.value.child }, now)
  ) {
    return false;
  }

  const { childId, approvalId, child } = found.value;

  await markQuestion(
    tx,
    conversationId,
    childId,
    approvalId,
    child.status === "accepted" ? "answered" : "cancelled",
    Option.none()
  );

  return true;
};

const settleLinked = async (
  tx: Tx,
  conversationId: ConversationId,
  record: ApprovalRecord,
  link: Readonly<ChildState> | undefined,
  answer: RecordAnswer,
  now: number
): Promise<void> => {
  if (record.mirrorOf !== null) {
    const { approvalId, threadId } = record.mirrorOf;

    const receipt = await tx.doc(ThreadReceipt, threadId, {
      conversationId: 0,
    });

    if (receipt.conversationId < 1) {
      return;
    }

    const childId = piConversationOf(receipt.conversationId);
    const childApprovals = await tx.doc(Approvals, childId);
    const child = childApprovals.items[approvalId];

    if (child !== undefined && applyAnswer(child, answer, now) !== "answered") {
      return;
    }

    await markQuestion(
      tx,
      conversationId,
      childId,
      approvalId,
      "answered",
      Option.none()
    );

    return;
  }

  if (!isLinked(link) || record.kind !== "user-input") {
    return;
  }

  const parentId = piConversationOf(link.parentConversationId);
  const meta = await tx.doc(ThreadMeta, conversationId);
  const parent = await tx.doc(Approvals, parentId);

  for (const mirror of Object.values(parent.items)) {
    if (
      mirror.mirrorOf?.threadId === meta.threadId &&
      mirror.mirrorOf.approvalId === record.id
    ) {
      applyAnswer(mirror, answer, now);
    }
  }

  await markQuestion(
    tx,
    parentId,
    conversationId,
    record.id,
    "answered",
    Option.none()
  );
};

const decisionData = (
  conversationId: ConversationId,
  record: ApprovalRecord
) => ({
  conversationId,
  approvalId: record.id,
  kind: record.kind,
  tool: record.tool,
  status: record.status,
  decision: record.answer?.decision ?? null,
  decidedBy: record.decidedBy,
});

export const emitBriefApproved = async (
  tx: Tx,
  conversationId: ConversationId,
  record: ApprovalRecord,
  at: number
): Promise<void> => {
  await emit(tx, {
    name: "brief.approved",
    data: decisionData(conversationId, record),
    at,
    context: Option.none(),
  });
};

export const emitAnswered = async (
  tx: Tx,
  conversationId: ConversationId,
  record: ApprovalRecord,
  at: number
): Promise<void> => {
  await emit(tx, {
    name: "approval.answered",
    data: decisionData(conversationId, record),
    at,
    context: Option.none(),
  });

  if (record.kind === "brief" && record.status === "accepted") {
    await emitBriefApproved(tx, conversationId, record, at);
  }
};

export type AnsweredHook = (
  tx: Tx,
  conversationId: ConversationId,
  record: ApprovalRecord
) => Promise<void>;

const noAnsweredHook: AnsweredHook = async () => {
  await Promise.resolve();
};

const workflowBrief = (record: ApprovalRecord) =>
  isLaunchRecord(record) || NODE_BRIEF_TOOLS.has(record.tool);

export const heldByRun = (record: ApprovalRecord) =>
  record.status === "pending" &&
  record.toolTaskId > 0 &&
  (record.kind !== "brief" || workflowBrief(record)) &&
  record.kind !== "criteria" &&
  record.mirrorOf === null;

const declineCancelledLaunches = async (
  tx: Tx,
  conversationId: ConversationId,
  cancelled: ReadonlyArray<ApprovalRecord>
): Promise<void> => {
  const launches = cancelled.flatMap((record) =>
    Option.toArray(
      Option.map(launchOf(record), (launch) => ({ record, launch }))
    )
  );

  if (launches.length === 0) {
    return;
  }

  const ledger = await tx.doc(WorkflowsDoc, conversationId);

  for (const { record, launch } of launches) {
    const row = ledger.items[launch.workflowId];

    if (row !== undefined) {
      declineRow(row, record);
    }
  }
};

export const RELAYED_QUESTION_TOOL = "subagent_answer";

export const relayedQuestion = (record: ApprovalRecord) =>
  record.status === "pending" &&
  record.tool === RELAYED_QUESTION_TOOL &&
  record.mirrorOf === null;

const piTaskOf = (id: number) => piTaskId(TaskId.make(id));

const cancelledLine =
  (conversationId: ConversationId, why: CancelWhy) =>
  (ids: ReadonlyArray<string>) =>
    ids.length === 0
      ? Effect.void
      : Effect.logInfo("approvals cancelled").pipe(
          Effect.annotateLogs({
            event: "approvals_cancelled",
            conversationId,
            why,
            cancelled: ids.length,
            approvalIds: ids.join(","),
          })
        );

export type CancelWhy = "run-stopped" | "boot";

export const cancelRecord = (
  record: ApprovalRecord,
  now: number,
  why: CancelWhy,
  reason: Option.Option<string> = Option.none()
) => {
  settleRecord(record, { kind: "cancel", why, reason }, now);
};

const cancelLinkedQuestions = async (
  tx: Tx,
  conversationId: ConversationId,
  cancelled: ReadonlyArray<ApprovalRecord>,
  now: number,
  why: CancelWhy
): Promise<void> => {
  const questions = cancelled.filter(
    (record) =>
      record.kind === "user-input" &&
      (record.route === "parent" || record.escalatedAt !== null)
  );

  if (questions.length === 0) {
    return;
  }

  const link = await tx.doc(ChildDoc, conversationId);

  if (!isLinked(link)) {
    return;
  }

  const parentId = piConversationOf(link.parentConversationId);
  const meta = await tx.doc(ThreadMeta, conversationId);
  const parent = await tx.doc(Approvals, parentId);

  for (const question of questions) {
    for (const mirror of Object.values(parent.items)) {
      if (
        mirror.status === "pending" &&
        mirror.mirrorOf?.threadId === meta.threadId &&
        mirror.mirrorOf.approvalId === question.id
      ) {
        cancelRecord(mirror, now, why);
      }
    }

    // oxlint-disable-next-line no-await-in-loop
    await markQuestion(
      tx,
      parentId,
      conversationId,
      question.id,
      "cancelled",
      Option.none()
    );
  }
};

const OWNER_HOPS = 8;

const ownedByStopped = async (
  tx: Tx,
  taskId: number,
  stopped: ReadonlySet<number>
): Promise<boolean> => {
  let current: Option.Option<number> = Option.some(taskId);

  for (let hop = 0; hop <= OWNER_HOPS && Option.isSome(current); hop += 1) {
    if (stopped.has(current.value)) {
      return true;
    }

    // oxlint-disable-next-line no-await-in-loop
    const task = await tx.task(piTaskOf(current.value));

    current = Option.map(Option.fromUndefinedOr(task?.owner), Number);
  }

  return false;
};

export const cancelStoppedApprovals = (
  session: Pick<Session, "commit">,
  conversationId: ConversationId,
  stopped: ReadonlyArray<PiTaskId>,
  now: number
): Effect.Effect<ReadonlyArray<string>, DurableCallError> =>
  durable(
    "approvals.cancel",
    async (context) =>
      await session.commit(async (tx) => {
        const { items } = await tx.doc(Approvals, conversationId);
        const runTasks = new Set(stopped.map(Number));

        const held = Object.values(items).filter(heldByRun);

        const owned = await Promise.all(
          held.map(
            async (record) =>
              await ownedByStopped(tx, record.toolTaskId, runTasks)
          )
        );

        const cancelled = held.filter(
          (record, index) => owned[index] === true || relayedQuestion(record)
        );

        for (const record of cancelled) {
          cancelRecord(record, now, "run-stopped");
        }

        await cancelLinkedQuestions(
          tx,
          conversationId,
          cancelled,
          now,
          "run-stopped"
        );
        await declineCancelledLaunches(tx, conversationId, cancelled);

        return cancelled.map((record) => record.id);
      }, context)
  ).pipe(Effect.tap(cancelledLine(conversationId, "run-stopped")));

const abandonedTask = async (
  tx: Tx,
  taskId: number,
  gone = true
): Promise<boolean> => {
  let current: Option.Option<number> = Option.some(taskId);

  for (let hop = 0; hop <= OWNER_HOPS && Option.isSome(current); hop += 1) {
    // oxlint-disable-next-line no-await-in-loop
    const task = await tx.task(piTaskOf(current.value));

    if (task === undefined) {
      return gone;
    }

    if (
      task.abortRequested ||
      task.state.status === "completing" ||
      task.state.status === "terminal"
    ) {
      return true;
    }

    current = Option.map(Option.fromUndefinedOr(task.owner), Number);
  }

  return false;
};

export const answerApproval = (
  session: Pick<Session, "commit" | "snapshot">,
  conversationId: ConversationId,
  approvalId: string,
  answer: RecordAnswer,
  now: number,
  answered: AnsweredHook = noAnsweredHook
): Effect.Effect<AnswerOutcome, DurableCallError> =>
  durable("approvals.answer", async (context) => {
    const link = await session.snapshot(ChildDoc, conversationId, context);
    let status: string | null = null;

    const taken = await session.commit(async (tx): Promise<AnswerOutcome> => {
      status = null;

      const { items } = await tx.doc(Approvals, conversationId);
      const record = items[approvalId];

      if (record === undefined) {
        return "not_found";
      }

      ({ status } = record);

      if (record.mirrorOf !== null && record.status === "pending") {
        const index = await tx.doc(EscalationsDoc, conversationId);

        if (index.items[record.mirrorOf.approvalId]?.status !== "open") {
          return "not_found";
        }

        if (await endedWithChild(tx, conversationId, record, now)) {
          return "already_settled";
        }

        const mirrored = await mirroredRecord(tx, record);

        if (
          Option.isSome(mirrored) &&
          heldByRun(mirrored.value.child) &&
          (await abandonedTask(tx, mirrored.value.child.toolTaskId, false))
        ) {
          return "already_settled";
        }
      }

      if (
        heldByRun(record) &&
        (await abandonedTask(tx, record.toolTaskId, false))
      ) {
        return "already_settled";
      }

      const outcome = applyAnswer(record, answer, now);

      ({ status } = record);

      if (outcome !== "answered") {
        return outcome;
      }

      if (answer.decision === "accept_for_thread") {
        await allowTool(tx, conversationId, record.tool);
      }

      await settleLinked(tx, conversationId, record, link, answer, now);
      await answered(tx, conversationId, record);
      await emitAnswered(tx, conversationId, record, now);

      return outcome;
    }, context);

    return { outcome: taken, status };
  }).pipe(
    Effect.tap(({ outcome, status }) =>
      Effect.logInfo(
        outcome === "answered"
          ? "approval answered"
          : "approval answer not taken"
      ).pipe(
        Effect.annotateLogs({
          event: "approval_answered",
          conversationId,
          approvalId,
          outcome,
          status,
          decision: answer.decision,
          decidedBy: answer.by.kind,
        })
      )
    ),
    Effect.map(({ outcome }) => outcome)
  );

export const cancelAbandonedApprovals = (
  session: Pick<Session, "commit">,
  conversationId: ConversationId,
  now: number,
  why: CancelWhy
): Effect.Effect<ReadonlyArray<string>, DurableCallError> =>
  durable(
    "approvals.cancel-abandoned",
    async (context) =>
      await session.commit(async (tx) => {
        const { items } = await tx.doc(Approvals, conversationId);
        const held = Object.values(items).filter(heldByRun);

        const abandoned = await Promise.all(
          held.map(async (record) => await abandonedTask(tx, record.toolTaskId))
        );

        const cancelled = held.filter(
          (record, index) =>
            abandoned[index] === true ||
            (why === "run-stopped" && relayedQuestion(record))
        );

        for (const record of cancelled) {
          cancelRecord(record, now, why);
        }

        await cancelLinkedQuestions(tx, conversationId, cancelled, now, why);
        await declineCancelledLaunches(tx, conversationId, cancelled);

        return cancelled.map((record) => record.id);
      }, context)
  ).pipe(Effect.tap(cancelledLine(conversationId, why)));

const SCAN_PAGE = 200;

const sweepApprovals = (
  session: BrainSession,
  visit: (
    conversationId: ConversationId,
    items: ApprovalsState["items"]
  ) => Effect.Effect<number, DurableCallError>
) =>
  Effect.gen(function* () {
    const { harness, storage } = session;
    let cursor: Option.Option<Cursor> = Option.none();
    let changed = 0;

    const index = yield* Effect.serviceOption(PendingApprovals);

    if (Option.isSome(index)) {
      for (const conversationId of yield* index.value.conversations) {
        const approvals = yield* durable(
          "approvals.read",
          async (context) =>
            await harness.snapshot(Approvals, conversationId, context)
        );

        changed += yield* visit(conversationId, approvals?.items ?? {});
      }

      return changed;
    }

    do {
      const after = Option.getOrUndefined(cursor);

      const page = yield* durable(
        "conversations.scan",
        async (context) =>
          await storage.scanConversations({}, SCAN_PAGE, after, context)
      );

      for (const conversation of page.items) {
        const approvals = yield* durable(
          "approvals.read",
          async (context) =>
            await harness.snapshot(Approvals, conversation.id, context)
        );

        changed += yield* visit(conversation.id, approvals?.items ?? {});
      }

      cursor = Option.fromUndefinedOr(page.next);
    } while (Option.isSome(cursor));

    return changed;
  });

export const cancelAbandonedApprovalsAtBoot = Effect.gen(function* () {
  const found = yield* Effect.serviceOption(Brain);

  if (Option.isNone(found)) {
    return 0;
  }

  const brain = found.value;
  const session = yield* brain.session;

  const cancelled = yield* sweepApprovals(session, (conversationId, items) =>
    Object.values(items).some(heldByRun)
      ? Effect.map(
          cancelAbandonedApprovals(
            session.harness,
            conversationId,
            brain.now(),
            "boot"
          ),
          (ids) => ids.length
        )
      : Effect.succeed(0)
  );

  yield* Effect.logInfo(`cancelled ${cancelled} abandoned approvals`).pipe(
    Effect.annotateLogs({ event: "boot_cancelled_approvals", cancelled })
  );

  return cancelled;
});

export const expireLapsedApprovalsAtBoot = Effect.gen(function* () {
  const found = yield* Effect.serviceOption(Brain);

  if (Option.isNone(found)) {
    return 0;
  }

  const brain = found.value;
  const session = yield* brain.session;
  const now = brain.now();

  const lapsed = (record: ApprovalRecord) =>
    waiterless(record) && !neverLapses(record) && now >= record.expiresAt;

  const expired = yield* sweepApprovals(session, (conversationId, items) =>
    Object.values(items).some(
      (record) => lapsed(record) || pendingMirror(record)
    )
      ? durable(
          "approvals.expire-lapsed",
          async (context) =>
            await session.harness.commit(async (tx) => {
              const doc = await tx.doc(Approvals, conversationId);
              const ending = Object.values(doc.items).filter(lapsed);

              for (const record of ending) {
                expirePending(record, now);
              }

              let ended = ending.length;

              for (const mirror of Object.values(doc.items).filter(
                pendingMirror
              )) {
                // oxlint-disable-next-line no-await-in-loop
                if (await endedWithChild(tx, conversationId, mirror, now)) {
                  ended += 1;
                }
              }

              return ended;
            }, context)
        )
      : Effect.succeed(0)
  );

  yield* Effect.logInfo(`expired ${expired} lapsed approvals`).pipe(
    Effect.annotateLogs({ event: "boot_expired_approvals", expired })
  );

  return expired;
});
