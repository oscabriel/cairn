import {
  ConversationId as StoredConversationId,
  ThreadId,
} from "@cairn/protocol/Ids";
import { Brief, BudgetRaisePayload, LaunchEdits } from "@cairn/protocol/Policy";
import { Budget } from "@cairn/protocol/Spend";
import { NOTICE_ENTRY_KIND } from "@cairn/protocol/Thread";
import type { DocumentState, NoticeEntryData } from "@cairn/protocol/Thread";
import type { JsonValue } from "@earendil-works/chord/json";
import type {
  ConversationId,
  Cursor,
  Harness,
} from "@earendil-works/pi-durable";
import { defineDoc, InboxDoc } from "@earendil-works/pi-durable";
import { Context, Effect, Layer, Option, Schema } from "effect";

import {
  UNDECIDED,
  applyAnswer,
  emitAnswered,
  cancelAbandonedApprovals,
} from "../approvals/ApprovalLedger.ts";
import { Brain } from "../brain/Brain.ts";
import type { BrainSession } from "../brain/Brain.ts";
import { Approvals, ThreadMeta, ThreadReceipt } from "../brain/CairnDocs.ts";
import type {
  ApprovalPayloadState,
  ApprovalRecord,
  JsonRecord,
} from "../brain/CairnDocs.ts";
import { RUN_TASK } from "../brain/CommitFeed.ts";
import { durable } from "../brain/Durable.ts";
import type { DurableCallError } from "../brain/Durable.ts";
import { applyNote, hasQueuedReset, readNote } from "../brain/NoteAdmission.ts";
import { piConversationId } from "../brain/PiIds.ts";
import {
  ChildDoc,
  isLinked,
  plainCopy,
  SubagentsDoc,
} from "../brain/SubagentDocs.ts";
import { hasLimits } from "./BudgetBook.ts";
import type { BudgetMode, ScopeLimit } from "./BudgetBook.ts";

export const RAISE_TOOL = "budget_raise";

const RAISE_TTL_MILLIS = 7 * 24 * 3_600_000;

export const raiseIdOf = (epoch: number) => `budget-raise-${epoch}`;

export class BudgetSourceError extends Schema.TaggedError<BudgetSourceError>()(
  "BudgetSourceError",
  {
    message: Schema.String,
    operation: Schema.String,
    cause: Schema.Defect(),
  }
) {}

export interface RaiseFacts {
  readonly title: Option.Option<string>;
  readonly spent: { readonly tokens: number; readonly listMicros: number };
}

export interface ChildSample {
  readonly spec: string;
  readonly threadId: ThreadId;
}

interface DeclaredState {
  [key: string]: JsonValue;
  budget: JsonRecord | null;
  mode: BudgetMode;
  declares: number | null;
  raisesBefore: number | null;
}

const BudgetDoc = defineDoc<DeclaredState>({
  kind: "cairn.budget",
  version: 1,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  initial: () => ({
    budget: null,
    mode: "drain",
    declares: null,
    raisesBefore: null,
  }),
  checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 20,
});

export const RAISE_REPLACED =
  "A new budget was set for this thread, so this raise no longer applies.";

const decodeBudget = Schema.decodeUnknownOption(Budget);

const decodeBrief = Schema.decodeUnknownOption(Brief);

const decodeRaise = Schema.decodeUnknownOption(BudgetRaisePayload);

const decodeEdits = Schema.decodeUnknownOption(LaunchEdits);

const encodeBudget = Schema.encodeSync(Budget);

const decodeThreadId = Schema.decodeUnknownOption(ThreadId);

const SCAN_PAGE = 200;

export const budgetJson = (budget: Budget): DocumentState<typeof Budget> =>
  plainCopy(encodeBudget(budget));

const acceptedRaises = (records: ReadonlyArray<ApprovalRecord>) =>
  records
    .filter(
      (record) => record.tool === RAISE_TOOL && record.status === "accepted"
    )
    .toSorted((a, b) => a.askedAt - b.askedAt)
    .flatMap((record) => Option.toArray(decodeRaise(record.payload)))
    .filter((raise) => !raise.scope.startsWith("wf-"));

const failed = (operation: string) => (failure: DurableCallError) =>
  new BudgetSourceError({
    message: `${operation} could not reach the brain's store (${failure.message}). Nothing partial was committed; it runs again.`,
    operation,
    cause: failure,
  });

const conversationOf = (open: BrainSession, threadId: ThreadId) =>
  durable(
    "receipt.read",
    async (context) =>
      await open.harness.snapshot(ThreadReceipt, threadId, context)
  ).pipe(
    Effect.map((receipt) =>
      receipt === undefined || receipt.conversationId < 1
        ? Option.none<ConversationId>()
        : Option.some(
            piConversationId(StoredConversationId.make(receipt.conversationId))
          )
    )
  );

const scopeIn = (harness: Harness, conversationId: ConversationId) =>
  durable("budget.read", async (context) => {
    const meta = await harness.snapshot(ThreadMeta, conversationId, context);
    const threadId = decodeThreadId(meta?.threadId);

    if (Option.isNone(threadId)) {
      return Option.none<ScopeLimit>();
    }

    const declared = await harness.snapshot(BudgetDoc, conversationId, context);

    let base: Option.Option<{ budget: Budget; mode: BudgetMode }> = Option.map(
      decodeBudget(declared?.budget ?? null),
      (budget) => ({
        budget,
        mode: declared?.mode ?? "drain",
      })
    );

    if (Option.isNone(base)) {
      const child = await harness.snapshot(ChildDoc, conversationId, context);

      if (isLinked(child)) {
        const parent = await harness.snapshot(
          Approvals,
          piConversationId(
            StoredConversationId.make(child.parentConversationId)
          ),
          context
        );

        const record = parent?.items[child.briefApprovalId];

        const edited = Option.flatMap(
          Option.fromNullishOr(record?.answer?.launch),
          decodeEdits
        );

        base = Option.map(decodeBrief(record?.payload ?? null), (brief) => ({
          budget: Option.match(edited, {
            onNone: () => brief.budget,
            onSome: (edits) => edits.budget,
          }),
          mode: "stop" as const,
        }));
      }
    }

    const own = await harness.snapshot(Approvals, conversationId, context);
    const raises = acceptedRaises(Object.values(own?.items ?? {}));

    const replaced = Option.isSome(decodeBudget(declared?.budget ?? null))
      ? (declared?.raisesBefore ?? 0)
      : 0;

    const last = raises.slice(replaced).at(-1);

    return Option.flatMap(base, ({ budget, mode }) => {
      const raised = last === undefined ? budget : last.to;

      return hasLimits(raised)
        ? Option.some<ScopeLimit>({
            threadId: threadId.value,
            budget: raised,
            mode,
            epoch: raises.length + (declared?.declares ?? 0),
          })
        : Option.none();
    });
  });

const everyConversation = (open: BrainSession) =>
  Effect.gen(function* () {
    const ids: Array<ConversationId> = [];
    let cursor: Option.Option<Cursor> = Option.none();

    do {
      const after = Option.getOrUndefined(cursor);

      const page = yield* durable(
        "conversations.scan",
        async (context) =>
          await open.storage.scanConversations({}, SCAN_PAGE, after, context)
      );

      for (const conversation of page.items) {
        ids.push(conversation.id);
      }

      cursor = Option.fromUndefinedOr(page.next);
    } while (Option.isSome(cursor));

    return ids;
  });

export class BudgetSources extends Context.Service<
  BudgetSources,
  {
    readonly scopes: Effect.Effect<
      ReadonlyArray<ScopeLimit>,
      BudgetSourceError
    >;
    scopeOf(
      threadId: ThreadId
    ): Effect.Effect<Option.Option<ScopeLimit>, BudgetSourceError>;
    declare(
      threadId: ThreadId,
      budget: Budget,
      mode: BudgetMode
    ): Effect.Effect<void, BudgetSourceError>;
    askRaise(
      limit: ScopeLimit,
      to: Budget,
      summary: string,
      facts: RaiseFacts
    ): Effect.Effect<boolean, BudgetSourceError>;
    notice(
      threadId: ThreadId,
      requestId: string,
      data: NoticeEntryData
    ): Effect.Effect<boolean, BudgetSourceError>;
    readonly samples: Effect.Effect<
      ReadonlyArray<ChildSample>,
      BudgetSourceError
    >;
    halt(
      threads: ReadonlyArray<ThreadId>
    ): Effect.Effect<number, BudgetSourceError>;
  }
>()("cairn/server/usage/BudgetSources") {
  static readonly layer = Layer.effect(
    BudgetSources,
    Effect.gen(function* () {
      const brain = yield* Brain;

      const session = brain.session.pipe(
        Effect.mapError(
          (unavailable) =>
            new BudgetSourceError({
              message: `Budgets could not open the brain (${unavailable.message}). Nothing was read; try again once the brain is up.`,
              operation: "BudgetSources.session",
              cause: unavailable,
            })
        )
      );

      const scopes = Effect.gen(function* () {
        const open = yield* session;
        const found: Array<ScopeLimit> = [];

        for (const id of yield* everyConversation(open).pipe(
          Effect.mapError(failed("BudgetSources.scopes"))
        )) {
          const scope = yield* scopeIn(open.harness, id).pipe(
            Effect.mapError(failed("BudgetSources.scopes"))
          );

          found.push(...Option.toArray(scope));
        }

        return found;
      }).pipe(Effect.withSpan("BudgetSources.scopes"));

      const scopeOf = Effect.fn("BudgetSources.scopeOf")(function* (
        threadId: ThreadId
      ) {
        const open = yield* session;

        const conversation = yield* conversationOf(open, threadId).pipe(
          Effect.mapError(failed("BudgetSources.scopeOf"))
        );

        if (Option.isNone(conversation)) {
          return Option.none<ScopeLimit>();
        }

        return yield* scopeIn(open.harness, conversation.value).pipe(
          Effect.mapError(failed("BudgetSources.scopeOf"))
        );
      });

      const declare = Effect.fn("BudgetSources.declare")(function* (
        threadId: ThreadId,
        budget: Budget,
        mode: BudgetMode
      ) {
        const open = yield* session;

        const conversation = yield* conversationOf(open, threadId).pipe(
          Effect.mapError(failed("BudgetSources.declare"))
        );

        if (Option.isNone(conversation)) {
          return yield* new BudgetSourceError({
            message: `Thread ${threadId} does not exist in the brain, so no budget was declared. Launch it first.`,
            operation: "BudgetSources.declare",
            cause: null,
          });
        }

        const id = conversation.value;
        const now = brain.now();

        return yield* durable("budget.declare", async (context) => {
          await open.harness.commit(async (tx) => {
            const doc = await tx.doc(BudgetDoc, id);
            const approvals = await tx.doc(Approvals, id);
            const records = Object.values(approvals.items);
            const declined: Array<ApprovalRecord> = [];

            for (const record of records) {
              if (
                record.tool === RAISE_TOOL &&
                record.status === "pending" &&
                Option.exists(
                  decodeRaise(record.payload),
                  (raise) => !raise.scope.startsWith("wf-")
                ) &&
                applyAnswer(
                  record,
                  {
                    decision: "decline",
                    by: { kind: "user" },
                    reason: Option.some(RAISE_REPLACED),
                    answers: Option.none(),
                    launch: Option.none(),
                  },
                  now
                ) === "answered"
              ) {
                declined.push(record);
              }
            }

            doc.budget = budgetJson(budget);
            doc.mode = mode;
            doc.declares = (doc.declares ?? 0) + 1;
            doc.raisesBefore = acceptedRaises(records).length;

            for (const record of declined) {
              // oxlint-disable-next-line no-await-in-loop
              await emitAnswered(tx, id, record, now);
            }
          }, context);
        }).pipe(Effect.mapError(failed("BudgetSources.declare")));
      });

      const askRaise = Effect.fn("BudgetSources.askRaise")(function* (
        limit: ScopeLimit,
        to: Budget,
        summary: string,
        facts: RaiseFacts
      ) {
        const open = yield* session;

        const conversation = yield* conversationOf(open, limit.threadId).pipe(
          Effect.mapError(failed("BudgetSources.askRaise"))
        );

        if (Option.isNone(conversation)) {
          return false;
        }

        const id = conversation.value;
        const approvalId = raiseIdOf(limit.epoch);
        const now = brain.now();

        const payload: ApprovalPayloadState = {
          type: "budget-raise",
          scope: limit.threadId,
          ...Option.match(facts.title, {
            onNone: () => ({}),
            onSome: (title) => ({ title }),
          }),
          spent: {
            tokens: facts.spent.tokens,
            listMicros: facts.spent.listMicros,
          },
          from: budgetJson(limit.budget),
          to: budgetJson(to),
        };

        return yield* durable(
          "budget.ask-raise",
          async (context) =>
            await open.harness.commit(async (tx) => {
              const { items } = await tx.doc(Approvals, id);

              if (items[approvalId] !== undefined) {
                return false;
              }

              items[approvalId] = {
                id: approvalId,
                toolTaskId: 0,
                tool: RAISE_TOOL,
                kind: "tool-call",
                summary,
                status: "pending",
                askedAt: now,
                expiresAt: now + RAISE_TTL_MILLIS,
                answeredAt: null,
                run: null,
                executorRequestId: null,
                ...UNDECIDED,
                payload,
              };

              return true;
            }, context)
        ).pipe(Effect.mapError(failed("BudgetSources.askRaise")));
      });

      const notice = Effect.fn("BudgetSources.notice")(function* (
        threadId: ThreadId,
        requestId: string,
        data: NoticeEntryData
      ) {
        const open = yield* session;

        const conversation = yield* conversationOf(open, threadId).pipe(
          Effect.mapError(failed("BudgetSources.notice"))
        );

        if (Option.isNone(conversation)) {
          return false;
        }

        const id = conversation.value;
        const draft = { kind: NOTICE_ENTRY_KIND, data: { ...data } };

        return yield* durable(
          "budget.notice",
          async (context) =>
            await open.harness.commit(async (tx) => {
              const reads = await readNote(tx, id, requestId);

              if (reads.existing !== undefined) {
                return false;
              }

              const inbox = await tx.doc(InboxDoc, id);

              if (!hasQueuedReset(inbox)) {
                const appended = await tx.appendEntry(id, draft);

                await tx.createSubmission({
                  conversationId: id,
                  requestId,
                  type: "write",
                  status: "done",
                  entry: appended.id,
                });

                return true;
              }

              await applyNote(tx, id, requestId, reads, draft);

              return true;
            }, context)
        ).pipe(Effect.mapError(failed("BudgetSources.notice")));
      });

      const samples = Effect.gen(function* () {
        const open = yield* session;
        const found: Array<ChildSample> = [];

        for (const id of yield* everyConversation(open)) {
          const registry = yield* durable(
            "subagents.read",
            async (context) =>
              await open.harness.snapshot(SubagentsDoc, id, context)
          );

          for (const item of Object.values(registry?.items ?? {})) {
            const { spec } = item.dispatch.resolved;
            const threadId = decodeThreadId(item.threadId);

            const completed =
              item.settlements.length > 0 &&
              item.settlements.every(
                (settled) => settled.outcome === "completed"
              );

            if (
              item.status === "settled" &&
              completed &&
              Option.isSome(threadId)
            ) {
              found.push({ spec, threadId: threadId.value });
            }
          }
        }

        return found;
      }).pipe(
        Effect.catchTag("DurableCallError", (failure) =>
          Effect.fail(failed("BudgetSources.samples")(failure))
        ),
        Effect.withSpan("BudgetSources.samples")
      );

      const halt = Effect.fn("BudgetSources.halt")(function* (
        threads: ReadonlyArray<ThreadId>
      ) {
        const open = yield* session;
        const conversations = new Set<number>();

        for (const threadId of threads) {
          const found = yield* conversationOf(open, threadId).pipe(
            Effect.mapError(failed("BudgetSources.halt"))
          );

          for (const id of Option.toArray(found)) {
            conversations.add(Number(id));
          }
        }

        const inspection = yield* durable(
          "inspect",
          async (context) => await open.harness.inspect(context)
        ).pipe(Effect.mapError(failed("BudgetSources.halt")));

        let marked = 0;

        for (const task of inspection.tasks) {
          if (
            task.record.kind === RUN_TASK &&
            conversations.has(Number(task.record.conversationId))
          ) {
            yield* durable(
              "abort-task",
              async (context) =>
                await open.harness.abortTask(task.record.id, context)
            ).pipe(Effect.mapError(failed("BudgetSources.halt")));
            marked += 1;
          }
        }

        for (const submission of inspection.submissions) {
          if (
            submission.type === "input" &&
            submission.status === "queued" &&
            conversations.has(Number(submission.conversationId))
          ) {
            yield* durable(
              "abort-submission",
              async (context) =>
                await open.harness.abortSubmission(
                  submission.id,
                  context,
                  submission.conversationId
                )
            ).pipe(Effect.mapError(failed("BudgetSources.halt")));
          }
        }

        for (const id of conversations) {
          yield* cancelAbandonedApprovals(
            open.harness,
            piConversationId(StoredConversationId.make(id)),
            brain.now(),
            "boot"
          ).pipe(Effect.mapError(failed("BudgetSources.halt")));
        }

        return marked;
      });

      return BudgetSources.of({
        scopes,
        scopeOf,
        declare,
        askRaise,
        notice,
        samples,
        halt,
      });
    })
  );

  static readonly layerNone = Layer.succeed(
    BudgetSources,
    BudgetSources.of({
      scopes: Effect.succeed([]),
      scopeOf: () => Effect.succeedNone,
      declare: () => Effect.void,
      askRaise: () => Effect.succeed(false),
      notice: () => Effect.succeed(false),
      samples: Effect.succeed([]),
      halt: () => Effect.succeed(0),
    })
  );
}
