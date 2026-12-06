import { ConversationId, ThreadId } from "@cairn/protocol/Ids";
import { NodeRecord } from "@cairn/protocol/Workflows";
import type { AssistantMessage, Message, Usage } from "@earendil-works/pi-ai";
import type {
  CommitPublication,
  ConversationId as PiConversationId,
  Cursor,
  EntryRecord,
  JsonObject,
  UsageState,
} from "@earendil-works/pi-durable";
import { UsageDoc } from "@earendil-works/pi-durable";
import { Context, Effect, Layer, Option, Queue, Schema, Stream } from "effect";

import { Brain } from "./Brain.ts";
import type { BrainSession } from "./Brain.ts";
import { ThreadMeta, ThreadReceipt } from "./CairnDocs.ts";
import { durable } from "./Durable.ts";
import { piConversationId } from "./PiIds.ts";
import { WorkflowsDoc } from "./WorkflowsDoc.ts";
import type { WorkflowsState } from "./WorkflowsDoc.ts";

const SCAN_PAGE = 200;

const ASSISTANT_ENTRY = "pi.assistant";

export interface RecordedUsage {
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
  readonly cacheWrite1h: number;
  readonly reasoning: Option.Option<number>;
  readonly costTotal: number;
}

export interface UsageTotals {
  readonly models: ReadonlyMap<string, RecordedUsage>;
  readonly tools: ReadonlyMap<string, RecordedUsage>;
}

export interface ResponseUsage {
  readonly entryId: number;
  readonly modelKey: string;
  readonly usage: RecordedUsage;
}

export interface UsageReading {
  readonly conversationId: ConversationId;
  readonly threadId: Option.Option<ThreadId>;
  readonly seq: number;
  readonly totals: UsageTotals;
  readonly responses: ReadonlyArray<ResponseUsage>;
}

export class SpendFeedError extends Schema.TaggedError<SpendFeedError>()(
  "SpendFeedError",
  {
    message: Schema.String,
    operation: Schema.Literals([
      "SpendFeed.current",
      "SpendFeed.responses",
      "SpendFeed.workflowThreads",
    ]),
    cause: Schema.Defect(),
  }
) {}

const UsageJson = Schema.Struct({
  input: Schema.Finite,
  output: Schema.Finite,
  cacheRead: Schema.Finite,
  cacheWrite: Schema.Finite,
  cacheWrite1h: Schema.optionalKey(Schema.Finite),
  reasoning: Schema.optionalKey(Schema.Finite),
  cost: Schema.Struct({ total: Schema.Finite }),
});

const UsageDocJson = Schema.Struct({
  models: Schema.Record(Schema.String, UsageJson),
  tools: Schema.Record(Schema.String, UsageJson),
});

const decodeUsageDoc = Schema.decodeUnknownOption(UsageDocJson);

const decodeThreadId = Schema.decodeUnknownOption(ThreadId);

const WorkflowChildren = Schema.Struct({
  items: Schema.Record(
    Schema.String,
    Schema.Struct({
      nodes: Schema.Record(
        Schema.String,
        Schema.Struct({ childThreadId: NodeRecord.fields.childThreadId })
      ),
    })
  ),
});

const decodeWorkflows = Schema.decodeUnknownOption(WorkflowChildren);

export const workflowChildThreads = (
  ledger: Readonly<WorkflowsState> | undefined,
  workflowId: string
): Option.Option<ReadonlyArray<ThreadId>> =>
  Option.map(
    Option.flatMap(decodeWorkflows(ledger), (doc) =>
      Option.fromUndefinedOr(doc.items[workflowId])
    ),
    (found) =>
      Object.values(found.nodes).flatMap((node) =>
        node.childThreadId === null ? [] : [node.childThreadId]
      )
  );

const recorded = (usage: typeof UsageJson.Type): RecordedUsage => ({
  input: usage.input,
  output: usage.output,
  cacheRead: usage.cacheRead,
  cacheWrite: usage.cacheWrite,
  cacheWrite1h: usage.cacheWrite1h ?? 0,
  reasoning: Option.fromUndefinedOr(usage.reasoning),
  costTotal: usage.cost.total,
});

export const recordedUsageOf = (usage: Usage): RecordedUsage => ({
  input: usage.input,
  output: usage.output,
  cacheRead: usage.cacheRead,
  cacheWrite: usage.cacheWrite,
  cacheWrite1h: usage.cacheWrite1h ?? 0,
  reasoning: Option.fromUndefinedOr(usage.reasoning),
  costTotal: usage.cost.total,
});

const totalsOf = (
  value: Readonly<JsonObject> | Readonly<UsageState>
): Option.Option<UsageTotals> =>
  Option.map(decodeUsageDoc(value), (doc) => ({
    models: new Map(
      Object.entries(doc.models).map(([key, usage]) => [key, recorded(usage)])
    ),
    tools: new Map(
      Object.entries(doc.tools).map(([key, usage]) => [key, recorded(usage)])
    ),
  }));

const isAssistant = (
  message: Message | undefined
): message is AssistantMessage =>
  message !== undefined && message.role === "assistant";

const responseOf = (entry: EntryRecord): Option.Option<ResponseUsage> => {
  if (entry.kind !== ASSISTANT_ENTRY) {
    return Option.none();
  }

  const message = entry.model?.[0];

  if (!isAssistant(message)) {
    return Option.none();
  }

  return Option.some({
    entryId: entry.id,
    modelKey: `${message.provider}/${message.model}`,
    usage: recordedUsageOf(message.usage),
  });
};

const usageKind = UsageDoc.definition.kind;

interface Pending {
  readonly conversationId: PiConversationId;
  readonly seq: number;
  readonly totals: UsageTotals;
  readonly responses: ReadonlyArray<ResponseUsage>;
}

const pendingOf = (publication: CommitPublication): Array<Pending> => {
  const responses = new Map<PiConversationId, Array<ResponseUsage>>();

  for (const change of publication.changes) {
    if (change.type === "entry") {
      const response = responseOf(change.value);

      if (Option.isSome(response)) {
        const list = responses.get(change.value.conversationId) ?? [];

        list.push(response.value);
        responses.set(change.value.conversationId, list);
      }
    }
  }

  const pending: Array<Pending> = [];

  for (const change of publication.changes) {
    if (
      change.type === "document" &&
      change.record.kind === usageKind &&
      change.conversationId !== undefined &&
      change.kind === "change"
    ) {
      const totals = totalsOf(change.value);

      if (Option.isSome(totals)) {
        pending.push({
          conversationId: change.conversationId,
          seq: Number(publication.seq),
          totals: totals.value,
          responses: responses.get(change.conversationId) ?? [],
        });
      }
    }
  }

  return pending;
};

const threadsNamedIn = (publication: CommitPublication) => {
  const named = new Map<PiConversationId, ThreadId>();

  for (const change of publication.changes) {
    if (
      change.type === "document" &&
      change.record.kind === ThreadMeta.definition.kind &&
      change.conversationId !== undefined
    ) {
      const threadId = decodeThreadId(
        change.kind === "change" ? change.value.threadId : undefined
      );

      if (Option.isSome(threadId)) {
        named.set(change.conversationId, threadId.value);
      }
    }
  }

  return named;
};

const threadOfMeta = (meta: Readonly<JsonObject> | undefined) =>
  Option.flatMap(Option.fromUndefinedOr(meta), (found) =>
    decodeThreadId(found.threadId)
  );

export class SpendFeed extends Context.Service<
  SpendFeed,
  {
    readonly readings: Stream.Stream<UsageReading>;
    readonly current: Stream.Stream<UsageReading, SpendFeedError>;
    responses(
      conversationId: ConversationId,
      atSeq: Option.Option<number>
    ): Effect.Effect<ReadonlyArray<ResponseUsage>, SpendFeedError>;
    workflowThreads(
      threadId: ThreadId,
      workflowId: string
    ): Effect.Effect<Option.Option<ReadonlyArray<ThreadId>>, SpendFeedError>;
  }
>()("cairn/server/brain/SpendFeed") {
  static readonly layer = Layer.effect(
    SpendFeed,
    Effect.gen(function* () {
      const brain = yield* Brain;

      const inbox = yield* Queue.unbounded<{
        readonly session: BrainSession;
        readonly publication: CommitPublication;
      }>();

      const threads = new Map<PiConversationId, ThreadId>();

      const threadOf = Effect.fnUntraced(function* (
        session: BrainSession,
        conversationId: PiConversationId
      ) {
        const known = threads.get(conversationId);

        if (known !== undefined) {
          return Option.some(known);
        }

        const threadId = yield* durable(
          "thread-meta.read",
          async (context) =>
            await session.harness.snapshot(ThreadMeta, conversationId, context)
        ).pipe(
          Effect.map(threadOfMeta),
          Effect.catchTag("DurableCallError", (error) =>
            Effect.logWarning("spend feed could not read thread metadata").pipe(
              Effect.annotateLogs({
                event: "spend_feed_meta_failed",
                conversationId: String(conversationId),
                error: error.message,
              }),
              Effect.as(Option.none<ThreadId>())
            )
          )
        );

        if (Option.isSome(threadId)) {
          threads.set(conversationId, threadId.value);
        }

        return threadId;
      });

      const readingsOf = Effect.fnUntraced(function* (
        session: BrainSession,
        publication: CommitPublication
      ) {
        for (const [id, threadId] of threadsNamedIn(publication)) {
          threads.set(id, threadId);
        }

        const readings: Array<UsageReading> = [];

        for (const pending of pendingOf(publication)) {
          readings.push({
            conversationId: ConversationId.make(pending.conversationId),
            threadId: yield* threadOf(session, pending.conversationId),
            seq: pending.seq,
            totals: pending.totals,
            responses: pending.responses,
          });
        }

        return readings;
      });

      const readings = Stream.fromQueue(inbox).pipe(
        Stream.mapEffect(({ session, publication }) =>
          readingsOf(session, publication)
        ),
        Stream.flattenIterable
      );

      const { session } = brain;

      const current = Stream.paginate(
        Option.none<Cursor>(),
        Effect.fnUntraced(function* (cursor: Option.Option<Cursor>) {
          const open = yield* session;

          const page = yield* durable(
            "conversations.scan",
            async (context) =>
              await open.storage.scanConversations(
                {},
                SCAN_PAGE,
                Option.getOrUndefined(cursor),
                context
              )
          );

          const found: Array<UsageReading> = [];

          for (const conversation of page.items) {
            const usage = yield* durable(
              "usage.read",
              async (context) =>
                await open.harness.snapshot(UsageDoc, conversation.id, context)
            );

            const totals = Option.flatMap(
              Option.fromUndefinedOr(usage),
              totalsOf
            );

            if (Option.isSome(totals)) {
              const meta = yield* durable(
                "thread-meta.read",
                async (context) =>
                  await open.harness.snapshot(
                    ThreadMeta,
                    conversation.id,
                    context
                  )
              );

              found.push({
                conversationId: ConversationId.make(conversation.id),
                threadId: threadOfMeta(meta),
                seq: 0,
                totals: totals.value,
                responses: [],
              });
            }
          }

          const next = Option.fromUndefinedOr(page.next);

          return [found, Option.map(next, Option.some)] as const;
        })
      ).pipe(
        Stream.mapError(
          (cause) =>
            new SpendFeedError({
              message: `SpendFeed.current could not read the brain's conversations: ${cause.message}. Nothing was changed; run the reconcile again.`,
              operation: "SpendFeed.current",
              cause,
            })
        )
      );

      const responses = Effect.fn("SpendFeed.responses")(
        function* (
          conversationId: ConversationId,
          atSeq: Option.Option<number>
        ) {
          const open = yield* session;
          const id = piConversationId(conversationId);
          const found: Array<ResponseUsage> = [];
          let cursor: Option.Option<Cursor> = Option.none();
          let settled = Option.isNone(atSeq);

          do {
            const after = Option.getOrUndefined(cursor);

            const page = yield* durable(
              "entries.scan",
              async (context) =>
                await open.storage.scanEntries(
                  { conversationId: id, order: "descending" },
                  SCAN_PAGE,
                  after,
                  context
                )
            );

            for (const entry of page.items) {
              const response = Option.filter(
                responseOf(entry),
                () => entry.conversationId === id
              );

              if (Option.isSome(response)) {
                if (!settled && Option.isSome(atSeq)) {
                  const stored = yield* durable(
                    "entry.read",
                    async (context) =>
                      await open.storage.entry(entry.id, context)
                  );

                  if (
                    stored === undefined ||
                    Number(stored.commitSeq) > atSeq.value
                  ) {
                    continue;
                  }

                  settled = true;
                }

                found.push(response.value);
              }
            }

            cursor = Option.fromUndefinedOr(page.next);
          } while (Option.isSome(cursor));

          return found.toReversed();
        },
        (effect, conversationId) =>
          effect.pipe(
            Effect.mapError(
              (cause) =>
                new SpendFeedError({
                  message: `SpendFeed.responses could not read the responses of conversation ${conversationId}: ${cause.message}. Nothing was changed; read again.`,
                  operation: "SpendFeed.responses",
                  cause,
                })
            )
          )
      );

      const workflowThreads = Effect.fn("SpendFeed.workflowThreads")(
        function* (threadId: ThreadId, workflowId: string) {
          const open = yield* session;

          const receipt = yield* durable(
            "receipt.read",
            async (context) =>
              await open.harness.snapshot(ThreadReceipt, threadId, context)
          );

          if (receipt === undefined || receipt.conversationId < 1) {
            return Option.none<ReadonlyArray<ThreadId>>();
          }

          const conversationId = piConversationId(
            ConversationId.make(receipt.conversationId)
          );

          const ledger = yield* durable(
            "workflows.read",
            async (context) =>
              await open.harness.snapshot(WorkflowsDoc, conversationId, context)
          );

          return workflowChildThreads(ledger, workflowId);
        },
        (effect, threadId) =>
          effect.pipe(
            Effect.mapError(
              (cause) =>
                new SpendFeedError({
                  message: `SpendFeed.workflowThreads could not read the workflows of thread ${threadId}: ${cause.message}. Nothing was changed; read again.`,
                  operation: "SpendFeed.workflowThreads",
                  cause,
                })
            )
          )
      );

      yield* brain.subscribeCommits((open, publication) => {
        Queue.offerUnsafe(inbox, { session: open, publication });
      });

      return SpendFeed.of({
        readings,
        current,
        responses,
        workflowThreads,
      });
    })
  );

  static readonly layerOff = Layer.succeed(
    SpendFeed,
    SpendFeed.of({
      readings: Stream.never,
      current: Stream.empty,
      responses: () => Effect.succeed([]),
      workflowThreads: () => Effect.succeedNone,
    })
  );
}
