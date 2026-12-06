import { setTimeout as sleep } from "node:timers/promises";

import { ThreadId } from "@cairn/protocol/Ids";
import type { QuestionSource } from "@cairn/protocol/Policy";
import type { Context as ChordContext } from "@earendil-works/chord/context";
import type {
  ConversationDocToken,
  ConversationHandle,
  ConversationId as PiConversationId,
  Cursor,
  DocumentObserver,
  JsonObject,
  Submission,
  Tx,
} from "@earendil-works/pi-durable";
import { InboxDoc, LiveDoc } from "@earendil-works/pi-durable";
import {
  Clock,
  Effect,
  Layer,
  Option,
  Predicate,
  PubSub,
  Stream,
} from "effect";

import {
  copyRecord,
  UNDECIDED,
  settleRecord,
} from "../approvals/ApprovalLedger.ts";
import { Brain } from "../brain/Brain.ts";
import type { BrainSession } from "../brain/Brain.ts";
import { Approvals, ThreadMeta, ThreadReceipt } from "../brain/CairnDocs.ts";
import type { ApprovalRecord } from "../brain/CairnDocs.ts";
import { durable, errorText } from "../brain/Durable.ts";
import type { DurableRunner } from "../brain/Durable.ts";
import { HarnessSeam } from "../brain/HarnessSeam.ts";
import {
  ChildDoc,
  EscalationsDoc,
  isLinked,
  markQuestion,
  SubagentsDoc,
} from "../brain/SubagentDocs.ts";
import {
  EscalationWhy,
  renderQuestion,
  SubagentRequestIds,
  SubagentToolText,
} from "../brain/SubagentText.ts";
import { EventStore } from "../shell/EventStore.ts";
import { ThreadRows } from "../shell/ThreadRows.ts";
import { conversationOf, parentHalt } from "./Delivery.ts";
import { decisionOptions } from "./NeedsDecision.ts";
import { awaitDoc } from "./Waits.ts";

export const QUESTION_WINDOW_MILLIS = 15 * 60 * 1000;

const SCAN_PAGE = 200;

export interface EscalationTarget {
  readonly parentConversationId: PiConversationId;
  readonly childConversationId: PiConversationId;
  readonly approvalId: string;
  readonly now: number;
  readonly why: string;
}

export const mirrorIdOf = (
  childConversationId: PiConversationId,
  approvalId: string
) => `esc-${childConversationId}-${approvalId}`;

export const escalateIn = async (
  tx: Tx,
  target: EscalationTarget
): Promise<boolean> => {
  const { items } = await tx.doc(Approvals, target.childConversationId);
  const record = items[target.approvalId];

  if (
    record === undefined ||
    record.status !== "pending" ||
    record.escalatedAt !== null
  ) {
    return false;
  }

  record.route = "user";
  record.escalatedAt = target.now;

  const meta = await tx.doc(ThreadMeta, target.childConversationId);
  const mirrorId = mirrorIdOf(target.childConversationId, target.approvalId);

  const mirror: ApprovalRecord = {
    ...copyRecord(record),
    id: mirrorId,
    toolTaskId: 0,
    askedAt: target.now,
    escalatedAt: null,
    mirrorOf: { threadId: meta.threadId, approvalId: target.approvalId },
  };

  const parent = await tx.doc(Approvals, target.parentConversationId);

  parent.items[mirrorId] = mirror;

  const index = await tx.doc(EscalationsDoc, target.parentConversationId);

  index.items[target.approvalId] = {
    childThreadId: meta.threadId,
    kind: record.kind,
    payload: copyRecord(record).payload,
    askedAt: record.askedAt,
    escalatedAt: target.now,
    why: target.why,
    status: "open",
  };

  await markQuestion(
    tx,
    target.parentConversationId,
    target.childConversationId,
    target.approvalId,
    "escalated",
    Option.some(target.now)
  );

  return true;
};

export const endUnanswered = async (
  tx: Tx,
  target: Omit<EscalationTarget, "why">
): Promise<void> => {
  const { items } = await tx.doc(Approvals, target.childConversationId);
  const record = items[target.approvalId];

  if (
    record === undefined ||
    record.status === "pending" ||
    record.status === "accepted"
  ) {
    return;
  }

  const meta = await tx.doc(ThreadMeta, target.childConversationId);
  const parent = await tx.doc(Approvals, target.parentConversationId);

  for (const mirror of Object.values(parent.items)) {
    if (
      mirror.status === "pending" &&
      mirror.mirrorOf?.threadId === meta.threadId &&
      mirror.mirrorOf.approvalId === target.approvalId
    ) {
      settleRecord(mirror, { kind: "follow", settled: record }, target.now);
    }
  }

  const registry = await tx.doc(SubagentsDoc, target.parentConversationId);
  const link = await tx.doc(ChildDoc, target.childConversationId);
  const state = registry.items[link.key]?.questions[target.approvalId]?.state;

  if (state === "pending" || state === "escalated") {
    await markQuestion(
      tx,
      target.parentConversationId,
      target.childConversationId,
      target.approvalId,
      "cancelled",
      Option.none()
    );
  }
};

export const MAX_QUESTION_OPTIONS = 9;

export const MAX_QUESTION_LENGTH = 4096;

export const MAX_ESCALATE_REASON =
  MAX_QUESTION_LENGTH - SubagentToolText.parentEscalated("").length;

export const relayedAsk = (answer: string) => {
  const options = decisionOptions(answer);

  return {
    question: answer.trim().slice(-MAX_QUESTION_LENGTH),
    options:
      options.length <= MAX_QUESTION_OPTIONS &&
      options.every((label) => label.length <= MAX_QUESTION_LENGTH)
        ? options
        : [],
  };
};

export interface AskedQuestion {
  readonly approvalId: string;
  readonly toolTaskId: number;
  readonly tool: string;
  readonly source: QuestionSource;
  readonly askedAt: number;
  readonly question: string;
  readonly options: ReadonlyArray<string>;
}

export const questionRecord = (
  asked: AskedQuestion,
  ttlMillis: number
): ApprovalRecord => ({
  id: asked.approvalId,
  toolTaskId: asked.toolTaskId,
  tool: asked.tool,
  kind: "user-input",
  summary: asked.question,
  status: "pending",
  askedAt: asked.askedAt,
  expiresAt: asked.askedAt + ttlMillis,
  answeredAt: null,
  run: null,
  executorRequestId: null,
  ...UNDECIDED,
  payload: {
    type: "questions",
    questions: [
      {
        header: "Question",
        question: asked.question,
        options: asked.options.map((label) => ({
          label,
          description: null,
          recommended: false,
        })),
        multiSelect: false,
        allowCustomAnswer: true,
      },
    ],
    source: asked.source,
  },
  route: "parent",
});

export const escalateOpenQuestions = async (
  tx: Tx,
  parent: PiConversationId,
  why: string,
  now: number
): Promise<number> => {
  const registry = await tx.doc(SubagentsDoc, parent);
  let escalated = 0;

  for (const item of Object.values(registry.items)) {
    for (const [approvalId, mark] of Object.entries(item.questions)) {
      if (mark.state === "pending") {
        // oxlint-disable-next-line no-await-in-loop
        const turned = await escalateIn(tx, {
          parentConversationId: parent,
          childConversationId: conversationOf(item.conversationId),
          approvalId,
          now,
          why,
        });

        escalated += turned ? 1 : 0;
      }
    }
  }

  return escalated;
};

export interface RouteIo {
  readonly run: DurableRunner;
  readonly observer: DocumentObserver;
  readonly now: () => number;
  readonly placedAt: (approvalId: string, candidate: number) => Promise<number>;
  readonly conversation: (
    id: PiConversationId
  ) => Promise<ConversationHandle | undefined>;
  readonly commitDocs: (change: (tx: Tx) => Promise<void>) => Promise<void>;
  readonly offered: () => void;
}

export const placedMemoOf = (approvalId: string) =>
  `cairn.question-placed:${approvalId}`;

export interface Route {
  readonly parent: PiConversationId;
  readonly child: PiConversationId;
  readonly childThreadId: string;
  readonly approvalId: string;
  readonly description: string;
  readonly question: string;
  readonly windowMillis: number;
  readonly settled: Promise<unknown>;
  readonly offerHalted: boolean;
  readonly freshId: boolean;
}

type RaceEnd = "answered" | "escalated" | "ended" | "idle" | "window" | "cut";

const untilCut = async (signal: AbortSignal): Promise<RaceEnd> => {
  if (signal.aborted) {
    return "cut";
  }

  const { promise, resolve } = Promise.withResolvers<RaceEnd>();

  signal.addEventListener(
    "abort",
    () => {
      resolve("cut");
    },
    { once: true }
  );

  return await promise;
};

const sideFailed = async (
  run: DurableRunner,
  side: string,
  why: string,
  signal: AbortSignal
): Promise<RaceEnd> => {
  if (signal.aborted) {
    return "cut";
  }

  run.fork(
    Effect.logWarning("question route side failed").pipe(
      Effect.annotateLogs({
        event: "question_route_side_failed",
        side,
        cause: why,
      })
    )
  );

  return await untilCut(signal);
};

export const watchFor = async <T extends JsonObject>(
  run: DurableRunner,
  observer: DocumentObserver,
  token: ConversationDocToken<T>,
  conversationId: PiConversationId,
  pick: (value: Readonly<T> | null) => boolean,
  end: RaceEnd,
  signal: AbortSignal
): Promise<RaceEnd> => {
  let found: Option.Option<boolean>;

  try {
    found = await run.promise(
      awaitDoc(observer, token, conversationId, (value) =>
        pick(value) ? Option.some(true) : Option.none()
      ),
      { signal }
    );
  } catch (error) {
    return await sideFailed(run, `watch ${end}`, errorText(error), signal);
  }

  return Option.isSome(found) ? end : await untilCut(signal);
};

const endsAs = async (
  run: DurableRunner,
  promise: Promise<unknown>,
  end: RaceEnd,
  signal: AbortSignal
): Promise<RaceEnd> => {
  try {
    await promise;
  } catch (error) {
    return await sideFailed(run, end, errorText(error), signal);
  }

  return end;
};

const windowPassed = async (
  io: RouteIo,
  route: Route,
  submission: Submission,
  context: ChordContext,
  signal: AbortSignal
): Promise<RaceEnd> => {
  const left = await watchFor(
    io.run,
    io.observer,
    InboxDoc,
    route.parent,
    (inbox) => !(inbox?.items ?? []).some((item) => item.id === submission.id),
    "window",
    signal
  );

  if (left === "cut") {
    return "cut";
  }

  let placed: boolean;

  try {
    const status = await submission.status(context);

    placed = status.status === "placed" || status.status === "done";

    if (placed) {
      const placedAt = await io.placedAt(route.approvalId, io.now());
      const wait = Math.max(0, placedAt + route.windowMillis - io.now());

      await sleep(wait, undefined, { signal });
    }
  } catch (error) {
    return await sideFailed(io.run, "window", errorText(error), signal);
  }

  return placed ? "window" : await untilCut(signal);
};

export const routeQuestion = async (
  io: RouteIo,
  route: Route,
  context: ChordContext
): Promise<void> => {
  const decided = (how: string) => {
    io.run.line("question route decided", {
      event: "question_routed",
      conversationId: route.parent,
      childThreadId: route.childThreadId,
      approvalId: route.approvalId,
      how,
    });
  };

  const escalateWith = async (why: string) => {
    await io.commitDocs(async (tx) => {
      await escalateIn(tx, {
        parentConversationId: route.parent,
        childConversationId: route.child,
        approvalId: route.approvalId,
        now: io.now(),
        why,
      });
    });
  };

  let offer = false;
  const held = { halted: false };

  await io.commitDocs(async (tx) => {
    const halt = await parentHalt(tx, route.parent);
    const { items } = await tx.doc(Approvals, route.child);
    const record = items[route.approvalId];

    if (
      record === undefined ||
      record.status !== "pending" ||
      record.escalatedAt !== null
    ) {
      return;
    }

    if (Option.isSome(halt) && !route.offerHalted) {
      held.halted = true;

      await escalateIn(tx, {
        parentConversationId: route.parent,
        childConversationId: route.child,
        approvalId: route.approvalId,
        now: io.now(),
        why: halt.value,
      });

      return;
    }

    offer = true;
  });

  if (!offer) {
    decided(held.halted ? "escalated-parent-halted" : "already-settled");

    return;
  }

  const conversation = await io.conversation(route.parent);

  const submission = await conversation?.submit(
    {
      type: "input",
      requestId: route.freshId
        ? `${SubagentRequestIds.question(route.childThreadId, route.approvalId)}-${String(io.now())}`
        : SubagentRequestIds.question(route.childThreadId, route.approvalId),
      content: renderQuestion(route.description, route.question),
      whenBusy: "followUp",
    },
    context
  );

  if (submission === undefined) {
    decided("parent-gone");

    return;
  }

  decided("offered-to-parent");
  io.offered();

  const race = new AbortController();

  const signal = AbortSignal.any(
    [context.abortSignal, race.signal].filter(Predicate.isNotUndefined)
  );

  const answered = endsAs(io.run, route.settled, "answered", signal);

  const ended = endsAs(io.run, submission.wait(context), "ended", signal);

  const idle = watchFor(
    io.run,
    io.observer,
    LiveDoc,
    route.parent,
    (live) => live?.run === undefined,
    "idle",
    signal
  );

  const escalated = watchFor(
    io.run,
    io.observer,
    Approvals,
    route.child,
    (approvals) =>
      (approvals?.items[route.approvalId]?.escalatedAt ?? null) !== null,
    "escalated",
    signal
  );

  const window = windowPassed(io, route, submission, context, signal);

  const first = await Promise.race([answered, ended, idle, escalated, window]);

  race.abort();

  if (first === "answered" || first === "cut") {
    decided(first);

    return;
  }

  if (first === "escalated") {
    await submission.abort(context);
    decided("escalated-elsewhere");

    return;
  }

  if (first === "window") {
    await escalateWith(EscalationWhy.parentSlow(route.windowMillis));
    decided("escalated-window-passed");

    return;
  }

  if (first === "idle") {
    const withdrawn = await submission.abort(context);

    if (withdrawn !== "aborted") {
      const after = await Promise.race([answered, ended]);

      if (after !== "ended") {
        decided(after);

        return;
      }
    }
  }

  await escalateWith(EscalationWhy.parentRunEnded);
  decided(first === "idle" ? "escalated-parent-idle" : "escalated-run-ended");
};

const escalateForThread = (
  session: BrainSession,
  threadId: ThreadId,
  why: (tx: Tx, parent: PiConversationId) => Promise<Option.Option<string>>,
  now: number
) =>
  durable("questions.escalate-parent", async (context) => {
    const receipt = await session.harness.snapshot(
      ThreadReceipt,
      threadId,
      context
    );

    if (
      receipt === null ||
      receipt === undefined ||
      receipt.conversationId < 1
    ) {
      return 0;
    }

    const parent = conversationOf(receipt.conversationId);
    let escalated = 0;

    await session.harness.commit(async (tx) => {
      const reason = await why(tx, parent);

      if (Option.isSome(reason)) {
        escalated = await escalateOpenQuestions(tx, parent, reason.value, now);
      }
    }, context);

    return escalated;
  });

const goneWhy = (threadId: ThreadId) =>
  Effect.gen(function* () {
    const rows = yield* ThreadRows;
    const row = yield* rows.get(threadId);

    return Option.flatMap(row, (found) => {
      if (Option.isSome(found.deletedAt)) {
        return Option.some(EscalationWhy.parentDeleted);
      }

      return Option.isSome(found.shell.archivedAt)
        ? Option.some(EscalationWhy.parentArchived)
        : Option.none();
    });
  });

const parentThreadOf = (session: BrainSession, childThreadId: ThreadId) =>
  durable("questions.parent-of", async (context) => {
    const receipt = await session.harness.snapshot(
      ThreadReceipt,
      childThreadId,
      context
    );

    if (
      receipt === null ||
      receipt === undefined ||
      receipt.conversationId < 1
    ) {
      return Option.none<ThreadId>();
    }

    const link = await session.harness.snapshot(
      ChildDoc,
      conversationOf(receipt.conversationId),
      context
    );

    if (!isLinked(link)) {
      return Option.none<ThreadId>();
    }

    const meta = await session.harness.snapshot(
      ThreadMeta,
      conversationOf(link.parentConversationId),
      context
    );

    return meta === null || meta === undefined
      ? Option.none<ThreadId>()
      : Option.some(ThreadId.make(meta.threadId));
  });

const logged = <A, E extends { readonly message: string }, R>(
  threadId: string,
  effect: Effect.Effect<A, E, R>
) =>
  effect.pipe(
    Effect.tapError((failure) =>
      Effect.logWarning("questions not escalated").pipe(
        Effect.annotateLogs({
          event: "question_escalation_failed",
          threadId,
          error: failure.message,
        })
      )
    ),
    Effect.option
  );

export const escalateStrandedQuestions = Effect.gen(function* () {
  const found = yield* Effect.serviceOption(Brain);

  if (Option.isNone(found)) {
    return 0;
  }

  const session = yield* found.value.session;
  let after: Option.Option<Cursor> = Option.none();
  let escalated = 0;

  do {
    const cursor = Option.getOrUndefined(after);

    const page = yield* durable(
      "conversations.scan",
      async (context) =>
        await session.storage.scanConversations({}, SCAN_PAGE, cursor, context)
    );

    for (const conversation of page.items) {
      const open = yield* durable("questions.open", async (context) => {
        const registry = await session.harness.snapshot(
          SubagentsDoc,
          conversation.id,
          context
        );

        const meta = await session.harness.snapshot(
          ThreadMeta,
          conversation.id,
          context
        );

        const asking = Object.values(registry?.items ?? {}).some((item) =>
          Object.values(item.questions).some((mark) => mark.state === "pending")
        );

        return asking && meta !== null && meta !== undefined
          ? Option.some(ThreadId.make(meta.threadId))
          : Option.none();
      });

      for (const threadId of Option.toArray(open)) {
        const gone = yield* Effect.option(goneWhy(threadId)).pipe(
          Effect.map(Option.flatten)
        );

        if (Option.isNone(gone)) {
          continue;
        }

        const now = yield* Clock.currentTimeMillis;

        const count = yield* logged(
          threadId,
          escalateForThread(
            session,
            threadId,
            async () => await Promise.resolve(gone),
            now
          )
        );

        escalated += Option.getOrElse(count, () => 0);
      }
    }

    after = Option.fromUndefinedOr(page.next);
  } while (Option.isSome(after));

  return escalated;
});

export const QuestionRoutes = Layer.effectDiscard(
  Effect.gen(function* () {
    const harness = yield* HarnessSeam;
    const brain = yield* Effect.serviceOption(Brain);
    const store = yield* EventStore;
    const context = yield* Effect.context<ThreadRows>();

    if (Option.isNone(brain)) {
      return;
    }

    const now = Clock.currentTimeMillis;

    const onGone = (threadId: ThreadId, why: string) =>
      Effect.gen(function* () {
        const session = yield* brain.value.session;

        return yield* escalateForThread(
          session,
          threadId,
          async () => await Promise.resolve(Option.some(why)),
          yield* now
        );
      }).pipe((effect) => logged(threadId, effect));

    const onAsked = (childThreadId: ThreadId) =>
      Effect.gen(function* () {
        const session = yield* brain.value.session;
        const parent = yield* parentThreadOf(session, childThreadId);

        for (const threadId of Option.toArray(parent)) {
          const gone = yield* goneWhy(threadId);

          if (Option.isSome(gone)) {
            yield* escalateForThread(
              session,
              threadId,
              async () => await Promise.resolve(gone),
              yield* now
            );
          }
        }
      }).pipe(Effect.provideContext(context), (effect) =>
        logged(childThreadId, effect)
      );

    const subscription = yield* store.subscribe;

    yield* Stream.fromEffectRepeat(PubSub.take(subscription)).pipe(
      Stream.runForEach((event) =>
        event.aggregateKind === "thread" &&
        (event.type === "thread.archived" || event.type === "thread.deleted")
          ? onGone(
              event.aggregateId,
              event.type === "thread.archived"
                ? EscalationWhy.parentArchived
                : EscalationWhy.parentDeleted
            )
          : Effect.void
      ),
      Effect.forkScoped({ startImmediately: true })
    );

    yield* Stream.runForEach(harness.events, (event) =>
      Predicate.isTagged(event, "RuntimeRequestUpdated") &&
      event.kind === "user-input" &&
      event.status === "pending"
        ? onAsked(event.threadId)
        : Effect.void
    ).pipe(Effect.forkScoped({ startImmediately: true }));

    yield* logged("all", escalateStrandedQuestions).pipe(
      Effect.provideContext(context),
      Effect.forkScoped({ startImmediately: true })
    );
  })
);
