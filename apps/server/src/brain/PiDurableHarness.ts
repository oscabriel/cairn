import { Buffer } from "node:buffer";

import { isWiderThan } from "@cairn/client-logic/EffectiveMode";
import {
  ApprovalId,
  ConversationId,
  EntryId,
  RunId,
  SubmissionId,
  ThreadId,
} from "@cairn/protocol/Ids";
import {
  FULL_ENTRY_LIMIT_BYTES,
  ThreadOpsItem,
  ThreadSnapshotItem,
} from "@cairn/protocol/Thread";
import type {
  AgentChange,
  Conversation,
  ConversationDocToken,
  ConversationId as PiConversationId,
  ConversationView as PiConversationView,
  ConversationWindow,
  Cursor,
  InputSubmissionDraft,
  JsonObject,
  LiveState,
  TaskId as PiTaskId,
  WatchCall,
} from "@earendil-works/pi-durable";
import {
  ConversationBusy,
  configure,
  InboxDoc,
  LiveDoc,
} from "@earendil-works/pi-durable";
import {
  Cause,
  Context,
  DateTime,
  Duration,
  Effect,
  Fiber,
  Layer,
  Option,
  Predicate,
  PubSub,
  Queue,
  Ref,
  Result,
  Schema,
  Semaphore,
  Stream,
} from "effect";

import {
  refusalText,
  relayedQuestion,
  cancelStoppedApprovals,
  answerApproval,
} from "../approvals/ApprovalLedger.ts";
import { Arms } from "./Arms.ts";
import { Brain } from "./Brain.ts";
import type { BrainSession, BrainUnavailable } from "./Brain.ts";
import { BrainStore } from "./BrainStore.ts";
import {
  Approvals,
  Permissions,
  ThreadMeta,
  ThreadReceipt,
  writeMode,
} from "./CairnDocs.ts";
import type { ApprovalRecord } from "./CairnDocs.ts";
import { CommitFeed, documentValue, RUN_TASK } from "./CommitFeed.ts";
import { documentCall, durable, handOff } from "./Durable.ts";
import type { DurableCallError } from "./Durable.ts";
import { Extensions } from "./Extensions.ts";
import { HarnessError, HarnessSeam } from "./HarnessSeam.ts";
import type {
  ApprovalAnswerInput,
  EnsureThread,
  HarnessTurnInput,
  HistoryQuery,
  LastRunFailure,
  LiveThreadState,
  PassiveEntry,
  PassiveNote,
  StopOptions,
  ThreadAgentChange,
  ThreadFrame,
} from "./HarnessSeam.ts";
import { admitNote, placeQueuedWrites } from "./NoteAdmission.ts";
import { PendingApprovals } from "./PendingApprovals.ts";
import { parentCeiling } from "./Permissions.ts";
import { piConversationId, piEntryId, piSubmissionId } from "./PiIds.ts";
import { RunEnds } from "./RunEnds.ts";
import {
  classifyRecordedRunFailure,
  recordedRunFailureOf,
  reportsFailed,
} from "./RunFailure.ts";
import { EscalationsDoc, SubagentsDoc } from "./SubagentDocs.ts";
import { SubagentCrashes, SubagentFaults } from "./SubagentFaults.ts";
import {
  WINDOW_POLICY,
  WindowFrame,
  windowedProjector,
} from "./ThreadWindow.ts";
import type { WindowedView } from "./ThreadWindow.ts";
import {
  entryImages,
  isStreamDocument,
  projectDocument,
  projectEntry,
} from "./ThreadWire.ts";
import type { ThreadWireError } from "./ThreadWire.ts";

const decodeThreadId = Schema.decodeUnknownOption(ThreadId);

interface PendingIndex {
  known: Option.Option<Set<PiConversationId>>;
  session: Option.Option<BrainSession>;
  readonly during: Map<PiConversationId, boolean>;
}

const holdsPending = (value: JsonObject | null): boolean => {
  const items = value?.items;

  return (
    Predicate.isObject(items) &&
    !Array.isArray(items) &&
    Object.values(items).some(
      (item) =>
        Predicate.isObject(item) &&
        !Array.isArray(item) &&
        item.status === "pending"
    )
  );
};

type Writable<A> = { -readonly [K in keyof A]: A[K] };

export const THREAD_DOCUMENTS: ReadonlyArray<ConversationDocToken<JsonObject>> =
  [Approvals, Permissions];

const encoder = new TextEncoder();

const failure = (
  reason: HarnessError["reason"],
  threadId: Option.Option<ThreadId>,
  message: string
) =>
  new HarnessError({
    message,
    reason,
    retryable: reason === "unavailable",
    threadId,
  });

const fromDurable =
  (threadId: Option.Option<ThreadId>) =>
  (error: DurableCallError): HarnessError => {
    if (error.cause instanceof ConversationBusy) {
      return failure(
        "thread_busy",
        threadId,
        "The thread is running and the input asked not to queue. Send it again when the run ends, or let it queue."
      );
    }

    if (error.closed) {
      return failure(
        "unavailable",
        threadId,
        "The brain is restarting. Nothing new was committed; send again in a moment."
      );
    }

    return new HarnessError({
      message: error.message,
      reason: "internal",
      retryable: false,
      threadId,
      cause: error.cause,
    });
  };

const fromUnavailable =
  (threadId: Option.Option<ThreadId>) => (error: BrainUnavailable) =>
    failure("unavailable", threadId, error.message);

const fromWire =
  (threadId: Option.Option<ThreadId>) => (error: ThreadWireError) =>
    failure("internal", threadId, error.message);

const STOP_HANDOVERS = 4;

const STOP_SETTLE = Duration.seconds(2);

const INSPECT_SCAN_PAGE = 200;

type LiveRun = NonNullable<LiveState["run"]>;

const isHandover = (run: LiveRun, next: LiveRun) =>
  next.taskId !== run.taskId &&
  run.inputs.length > 0 &&
  next.inputs[0] === run.inputs[0];

const call = <A>(
  threadId: Option.Option<ThreadId>,
  operation: string,
  run: Parameters<typeof durable<A>>[1]
) => durable(operation, run).pipe(Effect.mapError(fromDurable(threadId)));

const STREAM_WINDOW: ConversationWindow = {
  min: WINDOW_POLICY.maxEntries,
  max: Number.MAX_SAFE_INTEGER,
};

const snapshotItem = (
  seq: Ref.Ref<number>,
  windowed: WindowedView,
  current: PiConversationView
) =>
  Effect.gen(function* () {
    const hasMoreHistory =
      windowed.entriesOffset > 0 || current.before !== undefined;

    return ThreadSnapshotItem.make({
      seq: yield* Ref.getAndUpdate(seq, (n) => n + 1),
      view: windowed.view,
      entriesOffset: windowed.entriesOffset,
      hasMoreHistory,
    });
  });

const firstAgent = (input: EnsureThread) => {
  const agent: Writable<AgentChange> = {
    model: input.model,
    thinkingLevel: input.thinkingLevel,
    cwd: input.cwd,
  };

  if (Option.isSome(input.instructions)) {
    agent.instructions = input.instructions.value;
  }

  return agent;
};

const agentChange = (change: ThreadAgentChange) => {
  const agent: Writable<AgentChange> = {};

  if (Option.isSome(change.model)) {
    agent.model = change.model.value;
  }

  if (Option.isSome(change.thinkingLevel)) {
    agent.thinkingLevel = change.thinkingLevel.value;
  }

  if (Option.isSome(change.cwd)) {
    agent.cwd = change.cwd.value;
  }

  return agent;
};

const bound = (
  threadId: ThreadId,
  conversationId: number,
  how: "created" | "ensured" | "found"
) =>
  Effect.logInfo("thread bound to its conversation").pipe(
    Effect.annotateLogs({
      event: "thread_bound",
      threadId,
      conversationId,
      how,
    })
  );

const layerNoDeps = Layer.effectContext(
  Effect.gen(function* () {
    const brain = yield* Brain;
    const feed = yield* CommitFeed;
    const crashes = yield* SubagentCrashes;
    const faults = yield* SubagentFaults;

    const { answered, steer, holdWakes, documents } = yield* Extensions;
    const streamDocuments = [...THREAD_DOCUMENTS, ...documents];

    const layerScope = yield* Effect.scope;

    const conversations = new Map<ThreadId, PiConversationId>();

    const ensured = yield* PubSub.unbounded<ThreadId>();

    const open = (threadId: Option.Option<ThreadId>) =>
      brain.session.pipe(Effect.mapError(fromUnavailable(threadId)));

    const conversationIdOf = Effect.fn("PiDurableHarness.conversationIdOf")(
      function* (session: BrainSession, threadId: ThreadId) {
        const cached = conversations.get(threadId);

        if (cached !== undefined) {
          return cached;
        }

        const receipt = yield* call(
          Option.some(threadId),
          "receipt.read",
          async (context) =>
            await session.harness.snapshot(ThreadReceipt, threadId, context)
        );

        if (receipt === undefined || receipt.conversationId < 1) {
          return yield* failure(
            "thread_not_found",
            Option.some(threadId),
            `Thread ${threadId} does not exist in the brain. Launch it before sending to it.`
          );
        }

        const id = piConversationId(
          ConversationId.make(receipt.conversationId)
        );

        conversations.set(threadId, id);
        yield* bound(threadId, id, "found");

        return id;
      }
    );

    const conversationOf = Effect.fn("PiDurableHarness.conversationOf")(
      function* (session: BrainSession, threadId: ThreadId) {
        const id = yield* conversationIdOf(session, threadId);

        const conversation = yield* call(
          Option.some(threadId),
          "conversation",
          async (context) => await session.harness.conversation(id, context)
        );

        if (conversation === undefined) {
          return yield* failure(
            "thread_not_found",
            Option.some(threadId),
            `Thread ${threadId} has a receipt but no conversation. Report this thread id.`
          );
        }

        return conversation;
      }
    );

    const threadOf = Effect.fn("PiDurableHarness.threadOf")(function* (
      session: BrainSession,
      conversationId: PiConversationId
    ) {
      const meta = yield* call(
        Option.none(),
        "thread-meta.read",
        async (context) =>
          await session.harness.snapshot(ThreadMeta, conversationId, context)
      );

      return Option.flatMap(Option.fromUndefinedOr(meta), (found) =>
        decodeThreadId(found.threadId)
      );
    });

    const ensureThread = Effect.fn("PiDurableHarness.ensureThread")(function* (
      input: EnsureThread
    ) {
      const threadId = Option.some(input.threadId);
      const session = yield* open(threadId);

      const result = yield* call(
        threadId,
        "ensure-thread",
        async (context) =>
          await session.harness.commit(async (tx) => {
            const receipt = await tx.doc(ThreadReceipt, input.threadId, {
              conversationId: 0,
            });

            if (receipt.conversationId > 0) {
              return { id: receipt.conversationId, created: false };
            }

            const record = await tx.createConversation({
              ownership: { kind: "ownerless" },
            });

            await configure(tx, record.id, firstAgent(input));

            const meta = await tx.doc(ThreadMeta, record.id);

            await tx.doc(Approvals, record.id);
            await tx.doc(SubagentsDoc, record.id);
            await tx.doc(EscalationsDoc, record.id);
            await writeMode(tx, record.id, input.runtimeMode);

            meta.threadId = input.threadId;
            meta.projectId = input.projectId;
            receipt.conversationId = record.id;

            return { id: record.id, created: true };
          }, context)
      );

      const conversationId = ConversationId.make(result.id);

      conversations.set(input.threadId, piConversationId(conversationId));
      yield* bound(
        input.threadId,
        conversationId,
        result.created ? "created" : "ensured"
      );
      yield* PubSub.publish(ensured, input.threadId);

      return {
        threadId: input.threadId,
        conversationId,
        created: result.created,
      };
    });

    const liveRun = Effect.fn("PiDurableHarness.liveRun")(function* (
      session: BrainSession,
      threadId: ThreadId,
      conversationId: PiConversationId
    ) {
      const live = yield* call(
        Option.some(threadId),
        "live.read",
        async (context) =>
          await session.harness.snapshot(LiveDoc, conversationId, context)
      );

      return Option.fromUndefinedOr(live?.run);
    });

    const configureThread = Effect.fn("PiDurableHarness.configure")(function* (
      threadId: ThreadId,
      change: ThreadAgentChange
    ) {
      const session = yield* open(Option.some(threadId));
      const conversation = yield* conversationOf(session, threadId);

      for (const mode of Option.toArray(change.runtimeMode)) {
        const ceiling = yield* call(
          Option.some(threadId),
          "permissions.ceiling",
          async (context) =>
            await parentCeiling(
              {
                snapshot: session.harness.snapshot.bind(session.harness),
                conversationId: conversation.id,
              },
              context
            )
        );

        if (Option.isSome(ceiling) && isWiderThan(mode, ceiling.value)) {
          return yield* failure(
            "invalid_input",
            Option.some(threadId),
            `A subagent's permission mode cannot be wider than its parent's (${ceiling.value}). Choose ${ceiling.value} or a narrower mode.`
          );
        }
      }

      if (Option.isSome(change.cwd) || Option.isSome(change.runtimeMode)) {
        const run = yield* liveRun(session, threadId, conversation.id);

        if (Option.isSome(run)) {
          return yield* failure(
            "invalid_input",
            Option.some(threadId),
            Option.isSome(change.cwd)
              ? `Thread ${threadId} is running, so its folder cannot change now. Stop it or wait, then change the folder.`
              : `Thread ${threadId} is running, so its permission mode cannot change now. Stop it or wait, then change the mode.`
          );
        }
      }

      if (Option.isSome(change.runtimeMode)) {
        const mode = change.runtimeMode.value;

        yield* call(
          Option.some(threadId),
          "permissions.mode",
          async (context) => {
            await session.harness.commit(async (tx) => {
              await writeMode(tx, conversation.id, mode);
            }, context);
          }
        );
      }

      const agent = agentChange(change);

      if (Object.keys(agent).length === 0) {
        return yield* Effect.void;
      }

      return yield* call(
        Option.some(threadId),
        "configure",
        async (context) => {
          await conversation.configure(agent, context);
        }
      );
    });

    const submit = Effect.fn("PiDurableHarness.submit")(function* (
      threadId: ThreadId,
      input: HarnessTurnInput
    ) {
      const session = yield* open(Option.some(threadId));
      const conversation = yield* conversationOf(session, threadId);

      const draft: InputSubmissionDraft = Option.match(input.entry, {
        onNone: () => ({
          type: "input",
          requestId: input.requestId,
          content: [...input.content],
          whenBusy: input.whenBusy,
        }),
        onSome: (entry) => ({
          type: "input",
          requestId: input.requestId,
          content: [...input.content],
          whenBusy: input.whenBusy,
          entry: { kind: entry.kind, data: entry.data },
        }),
      });

      const reported = yield* steer(
        session.harness,
        conversation.id,
        draft
      ).pipe(Effect.mapError(fromDurable(Option.some(threadId))));

      if (reported) {
        crashes.at("steer-recorded");
      }

      const submitted =
        faults.seamOwnIds && draft.requestId !== undefined
          ? { ...draft, requestId: `${draft.requestId}-seam` }
          : draft;

      const record = yield* call(
        Option.some(threadId),
        "submit",
        async (context) => {
          const submission = await conversation.submit(submitted, context);

          return await submission.status(context);
        }
      );

      return {
        submissionId: SubmissionId.make(record.id),
        status: record.status,
      };
    });

    const cancelHeld = Effect.fn("PiDurableHarness.cancelHeld")(function* (
      session: BrainSession,
      threadId: ThreadId,
      conversationId: PiConversationId,
      stopped: ReadonlyArray<PiTaskId>
    ) {
      if (stopped.length === 0) {
        const approvals = yield* call(
          Option.some(threadId),
          "read-approvals",
          async (context) =>
            await session.harness.snapshot(Approvals, conversationId, context)
        ).pipe(Effect.option);

        if (
          !Option.exists(approvals, (found) =>
            Object.values(found?.items ?? {}).some(relayedQuestion)
          )
        ) {
          return yield* Effect.void;
        }
      }

      yield* Effect.forEach(
        stopped,
        (taskId) =>
          call(
            Option.some(threadId),
            "wait-stopped",
            async (context) =>
              await session.harness.waitForTask(taskId, context)
          ).pipe(
            Effect.timeoutOption(STOP_SETTLE),
            Effect.flatMap((ended) =>
              Option.isSome(ended)
                ? Effect.void
                : Effect.logWarning("stopped task outlived the wait").pipe(
                    Effect.annotateLogs({
                      event: "stop_wait_timeout",
                      threadId,
                      taskId,
                    })
                  )
            ),
            Effect.catch((error) =>
              Effect.logWarning("stopped task wait failed").pipe(
                Effect.annotateLogs({
                  event: "stop_wait_failed",
                  threadId,
                  taskId,
                  cause: error.message,
                })
              )
            )
          ),
        { concurrency: "unbounded", discard: true }
      );

      return yield* cancelStoppedApprovals(
        session.harness,
        conversationId,
        stopped,
        brain.now()
      ).pipe(
        Effect.catch((error) =>
          Effect.logWarning("stop left approvals pending").pipe(
            Effect.annotateLogs({
              event: "stop_cancel_failed",
              threadId,
              cause: error.message,
            })
          )
        ),
        Effect.asVoid
      );
    });

    const abortAndCancel = Effect.fn("PiDurableHarness.abortAndCancel")(
      function* (
        session: BrainSession,
        threadId: ThreadId,
        conversation: Conversation,
        options: StopOptions
      ) {
        let run = yield* liveRun(session, threadId, conversation.id);

        if (options.clearQueue) {
          yield* call(Option.some(threadId), "abort", async (context) => {
            await conversation.abort(context);
          });

          yield* cancelHeld(
            session,
            threadId,
            conversation.id,
            Option.toArray(Option.map(run, (stopped) => stopped.taskId))
          );

          return Option.none<PiTaskId>();
        }

        const stopped: Array<PiTaskId> = [];
        let followed = 0;

        while (Option.isSome(run) && followed < STOP_HANDOVERS) {
          const current = run.value;

          yield* call(Option.some(threadId), "abort-task", async (context) => {
            await session.harness.abortTask(current.taskId, context);
          });
          stopped.push(current.taskId);

          run = Option.filter(
            yield* liveRun(session, threadId, conversation.id),
            (next) => isHandover(current, next)
          );
          followed += 1;
        }

        if (Option.isSome(run)) {
          yield* Effect.logWarning("run outran the stop").pipe(
            Effect.annotateLogs({
              event: "stop_outran",
              threadId,
              taskId: run.value.taskId,
            })
          );
        }

        yield* cancelHeld(session, threadId, conversation.id, stopped);

        return Option.orElse(
          Option.map(run, (outran) => outran.taskId),
          () => Option.fromUndefinedOr(stopped.at(-1))
        );
      }
    );

    const placeLeftWrites = Effect.fn("PiDurableHarness.placeLeftWrites")(
      function* (threadId: ThreadId) {
        const session = yield* open(Option.some(threadId));
        const conversationId = yield* conversationIdOf(session, threadId);

        yield* call(Option.some(threadId), "place-writes", async (context) => {
          await session.harness.commit(async (tx) => {
            const marker = await tx.latestHeadMarker(conversationId);
            const live = await tx.doc(LiveDoc, conversationId);
            const inbox = await tx.doc(InboxDoc, conversationId);

            if (
              live.run === undefined &&
              inbox.items.some((item) => item.mode === "write")
            ) {
              await placeQueuedWrites(tx, conversationId, inbox, marker?.head);
            }
          }, context);
        });
      }
    );

    const placeAfterRun = Effect.fn("PiDurableHarness.placeAfterRun")(
      function* (threadId: ThreadId) {
        const placed = yield* Effect.result(placeLeftWrites(threadId));

        if (Result.isFailure(placed)) {
          yield* Effect.logWarning("queued notes stay queued").pipe(
            Effect.annotateLogs({
              event: "place_writes_failed",
              threadId,
              cause: placed.failure.message,
            })
          );
        }
      }
    );

    yield* feed.events.pipe(
      Stream.filter(
        (event) =>
          Predicate.isTagged(event, "RunTerminal") &&
          event.status !== "completed"
      ),
      Stream.runForEach((event) =>
        placeAfterRun(event.threadId).pipe(
          Effect.catchCauseIf(
            (cause) => !Cause.hasInterruptsOnly(cause),
            (cause) =>
              Effect.logError("queued notes not placed").pipe(
                Effect.annotateLogs({
                  event: "place_writes_defect",
                  threadId: event.threadId,
                  cause: Cause.pretty(cause),
                })
              )
          )
        )
      ),
      Effect.forkIn(layerScope)
    );

    const stopTree = (
      threadId: ThreadId,
      options: StopOptions
    ): Effect.Effect<ReadonlyArray<ThreadId>, HarnessError> =>
      Effect.gen(function* () {
        const session = yield* open(Option.some(threadId));
        const conversation = yield* conversationOf(session, threadId);

        const ended = yield* abortAndCancel(
          session,
          threadId,
          conversation,
          options
        );

        yield* placeAfterRun(threadId);

        if (options.subagents !== "stop") {
          return [];
        }

        yield* call(Option.some(threadId), "wake-hold", async (context) => {
          await session.harness.commit(async (tx) => {
            await holdWakes(tx, conversation.id, ended);
          }, context);
        });

        const registry = yield* call(
          Option.some(threadId),
          "subagents.read",
          async (context) =>
            await session.harness.snapshot(
              SubagentsDoc,
              conversation.id,
              context
            )
        );

        const stopped: Array<ThreadId> = [];

        for (const item of Object.values(registry?.items ?? {})) {
          const child = decodeThreadId(item.threadId);

          const working =
            item.status !== "settled" ||
            (Option.isSome(child) &&
              Option.isSome(
                yield* liveRun(
                  session,
                  child.value,
                  piConversationId(ConversationId.make(item.conversationId))
                )
              ));

          if (working && Option.isSome(child)) {
            stopped.push(
              child.value,
              ...(yield* stopTree(child.value, {
                clearQueue: true,
                subagents: "stop",
              }))
            );
          }
        }

        return stopped;
      });

    const stop = Effect.fn("PiDurableHarness.stop")(function* (
      threadId: ThreadId,
      options: StopOptions
    ) {
      const stopping = yield* stopTree(threadId, options).pipe(
        Effect.forkIn(layerScope)
      );

      return yield* Fiber.join(stopping);
    });

    const withdraw = Effect.fn("PiDurableHarness.withdraw")(function* (
      threadId: ThreadId,
      submissionId: SubmissionId
    ) {
      const session = yield* open(Option.some(threadId));
      const conversationId = yield* conversationIdOf(session, threadId);

      const outcome = yield* call(
        Option.some(threadId),
        "abort-submission",
        async (context) =>
          await session.harness.abortSubmission(
            piSubmissionId(submissionId),
            context,
            conversationId
          )
      );

      if (outcome === "not_found") {
        return yield* failure(
          "submission_not_found",
          Option.some(threadId),
          `Input ${submissionId} is not queued on thread ${threadId}. Refresh the thread and try again.`
        );
      }

      return { withdrawn: outcome === "aborted" };
    });

    const respond = Effect.fn("PiDurableHarness.respond")(function* (
      threadId: ThreadId,
      approvalId: ApprovalId,
      answer: ApprovalAnswerInput
    ) {
      const session = yield* open(Option.some(threadId));
      const conversationId = yield* conversationIdOf(session, threadId);

      const outcome = yield* answerApproval(
        session.harness,
        conversationId,
        approvalId,
        { ...answer, by: { kind: "user" } },
        brain.now(),
        answered
      ).pipe(Effect.mapError(fromDurable(Option.some(threadId))));

      if (outcome === "not_found") {
        return yield* failure(
          "approval_not_found",
          Option.some(threadId),
          `Approval ${approvalId} is not on thread ${threadId}. Refresh the thread; it may have been answered elsewhere.`
        );
      }

      const refused = refusalText(outcome, approvalId);

      if (Option.isSome(refused)) {
        return yield* failure(
          "invalid_input",
          Option.some(threadId),
          refused.value
        );
      }

      return yield* Effect.void;
    });

    const compact = Effect.fn("PiDurableHarness.compact")(function* (
      threadId: ThreadId,
      instructions: Option.Option<string>
    ) {
      const session = yield* open(Option.some(threadId));
      const conversation = yield* conversationOf(session, threadId);

      yield* call(Option.some(threadId), "compact", async (context) => {
        await conversation.compact(
          Option.getOrUndefined(instructions),
          context
        );
      });
    });

    const write = Effect.fn("PiDurableHarness.write")(function* (
      threadId: ThreadId,
      entry: PassiveEntry | PassiveNote
    ) {
      const session = yield* open(Option.some(threadId));

      if (!("model" in entry)) {
        const conversation = yield* conversationOf(session, threadId);

        yield* call(Option.some(threadId), "write", async (context) => {
          await conversation.submit(
            {
              type: "write",
              requestId: entry.requestId,
              entry: { kind: entry.kind, data: entry.data },
            },
            context
          );
        });

        return;
      }

      const conversationId = yield* conversationIdOf(session, threadId);

      const draft = {
        kind: entry.kind,
        data: entry.data,
        model: [
          {
            role: "user" as const,
            content: entry.model.map((part) => ({
              type: "text" as const,
              text: part.text,
            })),
            timestamp: brain.now(),
          },
        ],
      };

      yield* call(Option.some(threadId), "write", async (context) => {
        await session.harness.commit(async (tx) => {
          await admitNote(tx, conversationId, entry.requestId, draft);
        }, context);
      });
    });

    const watchIn = (
      session: BrainSession,
      threadId: ThreadId,
      seq: Ref.Ref<number>
    ) =>
      Stream.callback<ThreadFrame, HarnessError>(
        (queue) =>
          Effect.gen(function* () {
            const conversation = yield* conversationOf(session, threadId);

            const watch = yield* Effect.acquireRelease(
              call(
                Option.some(threadId),
                "watch",
                async (context) =>
                  await conversation.watch(context, STREAM_WINDOW)
              ),
              (handle) =>
                Effect.promise(async () => {
                  await handle.stop();
                })
            );

            const docWatches = yield* Effect.forEach(streamDocuments, (token) =>
              Effect.acquireRelease(
                call(
                  Option.some(threadId),
                  `watch-${token.definition.kind}`,
                  async (context) =>
                    await session.harness.watchDoc(
                      token,
                      conversation.id,
                      context
                    )
                ),
                (handle) =>
                  Effect.promise(async () => {
                    await handle?.stop();
                  })
              ).pipe(
                Effect.map((handle) => ({
                  kind: token.definition.kind,
                  handle: Option.fromUndefinedOr(handle),
                }))
              )
            );

            const projector = windowedProjector();

            let latest = watch.value;

            const latestDocs = new Map<string, Readonly<JsonObject>>();

            for (const { kind, handle } of docWatches) {
              for (const value of Option.toArray(handle)) {
                latestDocs.set(kind, value.value);
              }
            }

            const withDocs = (): PiConversationView =>
              latestDocs.size === 0
                ? latest
                : {
                    ...latest,
                    docs: { ...latest.docs, ...Object.fromEntries(latestDocs) },
                  };

            const first = yield* Effect.fromResult(
              projector.snapshot(withDocs())
            ).pipe(Effect.mapError(fromWire(Option.some(threadId))));

            yield* Queue.offer(
              queue,
              yield* snapshotItem(seq, first, watch.value)
            );

            const ticks = yield* Queue.sliding<true>(1);

            watch.start(
              handOff((change: WatchCall<PiConversationView>) => {
                if (change.kind === "value") {
                  latest = change.value;
                  Queue.offerUnsafe(ticks, true);
                }
              })
            );

            for (const { kind, handle } of docWatches) {
              for (const docWatch of Option.toArray(handle)) {
                docWatch.start(
                  handOff((change: WatchCall<Readonly<JsonObject>>) => {
                    for (const value of Option.toArray(documentCall(change))) {
                      if (value === null) {
                        latestDocs.delete(kind);
                      } else {
                        latestDocs.set(kind, value);
                      }

                      Queue.offerUnsafe(ticks, true);
                    }
                  })
                );
              }
            }

            yield* Queue.take(ticks).pipe(
              Effect.flatMap(() =>
                Effect.gen(function* () {
                  const current = withDocs();

                  const frame = yield* Effect.fromResult(
                    projector.advance(current)
                  ).pipe(Effect.mapError(fromWire(Option.some(threadId))));

                  yield* WindowFrame.$match(frame, {
                    Snapshot: (windowed) =>
                      Effect.flatMap(
                        snapshotItem(seq, windowed, current),
                        (item) => Queue.offer(queue, item)
                      ),
                    Ops: ({ ops }) =>
                      ops.length === 0
                        ? Effect.void
                        : Effect.flatMap(
                            Ref.getAndUpdate(seq, (n) => n + 1),
                            (next) =>
                              Queue.offer(
                                queue,
                                ThreadOpsItem.make({ seq: next, ops })
                              )
                          ),
                  });
                })
              ),
              Effect.forever,
              Effect.catch((error) => Queue.fail(queue, error)),
              Effect.forkScoped
            );

            yield* Effect.promise(async () => await watch.closed).pipe(
              Effect.flatMap((end) =>
                end.kind === "listener_error"
                  ? Queue.fail(
                      queue,
                      failure(
                        "internal",
                        Option.some(threadId),
                        `The thread stream stopped: ${end.error.message}. Resubscribe.`
                      )
                    )
                  : Queue.end(queue)
              ),
              Effect.forkScoped
            );
          }),
        { bufferSize: 1, strategy: "suspend" }
      );

    const watchThread = (threadId: ThreadId) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const seq = yield* Ref.make(0);
          const session = yield* open(Option.some(threadId));

          yield* conversationIdOf(session, threadId);

          return brain.sessions.pipe(
            Stream.switchMap((next) => watchIn(next, threadId, seq), {
              bufferSize: 1,
            })
          );
        })
      );

    const document = Effect.fn("PiDurableHarness.document")(function* (
      threadId: ThreadId,
      kind: string
    ) {
      if (!isStreamDocument(kind)) {
        return yield* failure(
          "invalid_input",
          Option.some(threadId),
          `The thread stream does not carry ${kind}; read one of its cairn.* documents.`
        );
      }

      const session = yield* open(Option.some(threadId));
      const conversationId = yield* conversationIdOf(session, threadId);

      const token = streamDocuments.find(
        (candidate) => candidate.definition.kind === kind
      );

      if (token === undefined) {
        return Option.none();
      }

      const value = yield* call(
        Option.some(threadId),
        `read-${kind}`,
        async (context) =>
          await session.harness.snapshot(token, conversationId, context)
      );

      return Option.flatMap(Option.fromNullishOr(value), (doc) =>
        projectDocument(kind, doc)
      );
    });

    const whenEnsured = Effect.fn("PiDurableHarness.whenEnsured")(function* (
      threadId: ThreadId
    ) {
      const wake = yield* PubSub.subscribe(ensured);
      const session = yield* open(Option.some(threadId));

      const known = yield* conversationIdOf(session, threadId).pipe(
        Effect.as(true),
        Effect.catchIf(
          (error) => error.reason === "thread_not_found",
          () => Effect.succeed(false)
        )
      );

      if (known) {
        return;
      }

      yield* PubSub.take(wake).pipe(
        Effect.repeat({ until: (id) => id === threadId })
      );
    }, Effect.scoped);

    const history = Effect.fn("PiDurableHarness.history")(function* (
      threadId: ThreadId,
      query: HistoryQuery
    ) {
      if (query.before <= 1) {
        return { entries: [], hasMore: false };
      }

      const session = yield* open(Option.some(threadId));
      const conversation = yield* conversationOf(session, threadId);

      const page = yield* call(
        Option.some(threadId),
        "entries",
        async (context) =>
          await conversation.entries(
            {
              maxEntryId: piEntryId(EntryId.make(query.before - 1)),
              order: "descending",
            },
            query.limit + 1,
            undefined,
            context
          )
      );

      const kept = page.items.slice(0, query.limit).toReversed();

      const entries = yield* Effect.forEach(kept, (entry) =>
        Effect.fromResult(projectEntry(entry, "stream")).pipe(
          Effect.mapError(fromWire(Option.some(threadId)))
        )
      );

      return { entries, hasMore: page.items.length > query.limit };
    });

    const readEntry = Effect.fn("PiDurableHarness.readEntry")(function* (
      threadId: ThreadId,
      entryId: EntryId
    ) {
      const session = yield* open(Option.some(threadId));
      const conversationId = yield* conversationIdOf(session, threadId);

      const found = yield* call(
        Option.some(threadId),
        "entry",
        async (context) =>
          await session.storage.entry(
            conversationId,
            piEntryId(entryId),
            context
          )
      );

      if (found === undefined) {
        return yield* failure(
          "entry_not_found",
          Option.some(threadId),
          `Entry ${entryId} is not in thread ${threadId}.`
        );
      }

      return found.entry;
    });

    const entry = Effect.fn("PiDurableHarness.entry")(function* (
      threadId: ThreadId,
      entryId: EntryId
    ) {
      const record = yield* readEntry(threadId, entryId);

      const full = yield* Effect.fromResult(projectEntry(record, "full")).pipe(
        Effect.mapError(fromWire(Option.some(threadId)))
      );

      if (
        encoder.encode(JSON.stringify(full)).length <= FULL_ENTRY_LIMIT_BYTES
      ) {
        return { entry: full, truncated: false };
      }

      const cut = yield* Effect.fromResult(projectEntry(record, "stream")).pipe(
        Effect.mapError(fromWire(Option.some(threadId)))
      );

      return { entry: cut, truncated: true };
    });

    const entryImage = Effect.fn("PiDurableHarness.entryImage")(function* (
      threadId: ThreadId,
      entryId: EntryId,
      index: number
    ) {
      const record = yield* readEntry(threadId, entryId);
      const image = entryImages(record)[index];

      if (image === undefined) {
        return yield* failure(
          "entry_not_found",
          Option.some(threadId),
          `Entry ${entryId} has no image ${index}.`
        );
      }

      return {
        mimeType: image.mimeType,
        bytes: Uint8Array.from(Buffer.from(image.data, "base64")),
      };
    });

    const pendingIndex: PendingIndex = {
      known: Option.none(),
      session: Option.none(),
      during: new Map(),
    };

    const failedIndex: PendingIndex = {
      known: Option.none(),
      session: Option.none(),
      during: new Map(),
    };

    const noteChange = (
      index: PendingIndex,
      conversationId: PiConversationId,
      holds: boolean
    ) => {
      if (Option.isNone(index.known)) {
        index.during.set(conversationId, holds);
      } else if (holds) {
        index.known.value.add(conversationId);
      } else {
        index.known.value.delete(conversationId);
      }
    };

    yield* brain.subscribeCommits((session, publication) => {
      for (const index of [pendingIndex, failedIndex]) {
        if (Option.isSome(index.session) && index.session.value !== session) {
          index.known = Option.none();
          index.session = Option.none();
        }
      }

      for (const change of publication.changes) {
        if (change.type === "document" && change.conversationId !== undefined) {
          if (change.record.kind === Approvals.definition.kind) {
            noteChange(
              pendingIndex,
              change.conversationId,
              holdsPending(documentValue(change))
            );
          } else if (change.record.kind === LiveDoc.definition.kind) {
            noteChange(
              failedIndex,
              change.conversationId,
              Option.exists(
                recordedRunFailureOf(documentValue(change)),
                reportsFailed
              )
            );
          }
        }
      }
    });

    const scanLock = yield* Semaphore.make(1);

    const scanned = Effect.gen(function* () {
      if (
        Option.isSome(pendingIndex.known) &&
        Option.isSome(failedIndex.known)
      ) {
        return {
          pending: pendingIndex.known.value,
          failed: failedIndex.known.value,
        };
      }

      const session = yield* open(Option.none());
      const pending = new Set<PiConversationId>();
      const failed = new Set<PiConversationId>();
      let cursor: Option.Option<Cursor> = Option.none();
      let count = 0;

      pendingIndex.during.clear();
      failedIndex.during.clear();

      do {
        const after = Option.getOrUndefined(cursor);

        const page = yield* call(
          Option.none(),
          "conversations.scan",
          async (context) =>
            await session.storage.scanConversations(
              {},
              INSPECT_SCAN_PAGE,
              after,
              context
            )
        );

        for (const conversation of page.items) {
          const approvals = yield* call(
            Option.none(),
            "approvals.read",
            async (context) =>
              await session.harness.snapshot(
                Approvals,
                conversation.id,
                context
              )
          );

          const live = yield* call(
            Option.none(),
            "live.read",
            async (context) =>
              await session.harness.snapshot(LiveDoc, conversation.id, context)
          );

          count += 1;

          if (
            Object.values(approvals?.items ?? {}).some(
              (item) => item.status === "pending"
            )
          ) {
            pending.add(conversation.id);
          }

          if (Option.exists(recordedRunFailureOf(live), reportsFailed)) {
            failed.add(conversation.id);
          }
        }

        cursor = Option.fromUndefinedOr(page.next);
      } while (Option.isSome(cursor));

      for (const [index, found] of [
        [pendingIndex, pending],
        [failedIndex, failed],
      ] as const) {
        for (const [conversationId, holds] of index.during) {
          if (holds) {
            found.add(conversationId);
          } else {
            found.delete(conversationId);
          }
        }

        index.during.clear();
        index.known = Option.some(found);
        index.session = Option.some(session);
      }

      yield* Effect.logInfo("approvals scanned").pipe(
        Effect.annotateLogs({
          event: "approvals_scanned",
          conversations: count,
          pending: pending.size,
          failed: failed.size,
        })
      );

      return { pending, failed };
    });

    const pendingConversations = scanLock.withPermits(1)(
      Effect.map(scanned, ({ pending }) => new Set(pending))
    );

    const failedConversations = scanLock.withPermits(1)(
      Effect.map(scanned, ({ failed }) => new Set(failed))
    );

    const lastRunFailureOf = Effect.fnUntraced(function* (
      session: BrainSession,
      conversationId: PiConversationId
    ) {
      const live = yield* call(
        Option.none(),
        "live.read",
        async (context) =>
          await session.harness.snapshot(LiveDoc, conversationId, context)
      );

      const recorded = recordedRunFailureOf(live);

      if (Option.isNone(recorded) || !reportsFailed(recorded.value)) {
        return Option.none<LastRunFailure>();
      }

      const ended = yield* Option.match(
        Option.fromUndefinedOr(live?.runFailure?.taskId),
        {
          onNone: () => Effect.succeed(Option.none<number>()),
          onSome: (taskId) =>
            call(Option.none(), "task.read", async (context) => {
              const task = await session.harness.getTask(taskId, context);

              return Option.fromUndefinedOr(task?.endedAt);
            }),
        }
      );

      const at = Option.map(ended, (millis) => DateTime.makeUnsafe(millis));
      const now = yield* DateTime.now;

      return Option.map(
        classifyRecordedRunFailure(
          recorded.value,
          Option.getOrElse(at, () => now)
        ),
        (info): LastRunFailure => ({ failure: info, at })
      );
    });

    const runEndOf = (threadId: ThreadId, runId: RunId) =>
      Effect.gen(function* () {
        const session = yield* open(Option.some(threadId));
        const conversationId = yield* conversationIdOf(session, threadId);

        const newest = yield* call(
          Option.some(threadId),
          "tasks.scan",
          async (context) =>
            await session.storage.scanTasks(
              { conversationId, kind: RUN_TASK, order: "descending" },
              1,
              undefined,
              context
            )
        );

        return Option.flatMap(Option.fromUndefinedOr(newest.items[0]), (task) =>
          task.id >= runId && task.state.status === "terminal"
            ? Option.map(Option.fromUndefinedOr(task.endedAt), (millis) =>
                DateTime.makeUnsafe(millis)
              )
            : Option.none()
        );
      }).pipe(
        Effect.catchTag("HarnessError", (unread) =>
          Effect.logWarning("run end unread").pipe(
            Effect.annotateLogs({
              event: "run_end_unread",
              threadId,
              error: unread.message,
            }),
            Effect.as(Option.none<DateTime.Utc>())
          )
        )
      );

    const inspect = Effect.gen(function* () {
      const session = yield* open(Option.none());

      const inspection = yield* call(
        Option.none(),
        "inspect",
        async (context) => await session.harness.inspect(context)
      );

      const byConversation = new Map<
        PiConversationId,
        {
          runId: Option.Option<RunId>;
          queueLength: number;
        }
      >();

      const slot = (id: PiConversationId) => {
        const existing = byConversation.get(id);

        if (existing !== undefined) {
          return existing;
        }

        const created = {
          runId: Option.none<RunId>(),
          queueLength: 0,
        };

        byConversation.set(id, created);

        return created;
      };

      for (const task of inspection.tasks) {
        const { record } = task;

        if (record.kind === RUN_TASK) {
          slot(record.conversationId).runId = Option.some(
            RunId.make(record.id)
          );
        }
      }

      for (const submission of inspection.submissions) {
        if (submission.type === "input" && submission.status === "queued") {
          slot(submission.conversationId).queueLength += 1;
        }
      }

      const pendingOf = new Map<PiConversationId, Array<ApprovalRecord>>();

      for (const conversationId of yield* pendingConversations) {
        const approvals = yield* call(
          Option.none(),
          "approvals.read",
          async (context) =>
            await session.harness.snapshot(Approvals, conversationId, context)
        );

        const pending = Object.values(approvals?.items ?? {}).filter(
          (item) => item.status === "pending"
        );

        if (pending.length > 0) {
          pendingOf.set(conversationId, pending);
          slot(conversationId);
        }
      }

      const failureOf = new Map<PiConversationId, LastRunFailure>();

      for (const conversationId of yield* failedConversations) {
        const failed = yield* lastRunFailureOf(session, conversationId);

        if (Option.isSome(failed)) {
          failureOf.set(conversationId, failed.value);
          slot(conversationId);
        }
      }

      const states: Array<LiveThreadState> = [];

      for (const [conversationId, found] of byConversation) {
        const threadId = yield* threadOf(session, conversationId);

        if (Option.isSome(threadId)) {
          const pending = (pendingOf.get(conversationId) ?? []).map((item) => ({
            id: ApprovalId.make(item.id),
            kind: item.kind,
            askedAt: item.askedAt,
            route: item.route,
            origin: Option.map(Option.fromNullOr(item.mirrorOf), (mirror) =>
              ThreadId.make(mirror.threadId)
            ),
          }));

          states.push({
            threadId: threadId.value,
            conversationId: ConversationId.make(conversationId),
            runId: found.runId,
            queueLength: found.queueLength,
            pendingApprovals: pending,
            lastRunFailure: Option.fromUndefinedOr(
              failureOf.get(conversationId)
            ),
          });
        }
      }

      return states;
    });

    const seam = HarnessSeam.of({
      ensureThread,
      configure: configureThread,
      submit,
      stop,
      withdraw,
      respond,
      write,
      compact,
      watch: watchThread,
      document,
      whenEnsured,
      history,
      entry,
      entryImage,
      events: feed.events,
      inspect,
      capabilities: { durable: true, live: true },
    });

    return Context.make(HarnessSeam, seam).pipe(
      Context.add(
        PendingApprovals,
        PendingApprovals.of({ conversations: pendingConversations })
      ),
      Context.add(RunEnds, { endOf: runEndOf })
    );
  })
);

export const PiDurableHarness = {
  layerNoDeps,
  layer: layerNoDeps.pipe(
    Layer.provide(CommitFeed.layerNoDeps),
    Layer.provideMerge(
      Brain.layerNoDeps.pipe(
        Layer.provide(BrainStore.layer),
        Layer.provide(Arms.layer)
      )
    )
  ),
};
