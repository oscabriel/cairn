import { goalOf, goalTallyOf } from "@cairn/client-logic/GoalProgress";
import { tallyOfRegistry } from "@cairn/client-logic/SubagentTally";
import { isAddedUserPart } from "@cairn/protocol/Attachments";
import {
  ApprovalId,
  ConversationId,
  EntryId,
  RunId,
  TaskId,
  ThreadId,
} from "@cairn/protocol/Ids";
import {
  ApprovalStatus,
  GOAL_DOCUMENT,
  RuntimeRequestKind,
} from "@cairn/protocol/Policy";
import {
  CHILD_DOCUMENT,
  SUBAGENTS_DOCUMENT,
  SubagentStatus,
} from "@cairn/protocol/Subagents";
import type { JsonValue } from "@earendil-works/chord/json";
import type { Message } from "@earendil-works/pi-ai";
import type {
  CommitChange,
  CommitPublication,
  ConversationId as PiConversationId,
  EntryRecord,
  JsonObject,
  TaskRecord,
} from "@earendil-works/pi-durable";
import {
  Cause,
  Context,
  DateTime,
  Effect,
  Layer,
  Option,
  Predicate,
  PubSub,
  Queue,
  Schema,
  Stream,
} from "effect";

import { Brain } from "./Brain.ts";
import type { BrainSession } from "./Brain.ts";
import { ThreadMeta } from "./CairnDocs.ts";
import { durable } from "./Durable.ts";
import {
  CompactionEnded,
  CompactionStarted,
  GoalUpdated,
  MessageCommitted,
  QueueChanged,
  RunStarted,
  RunTerminal,
  RuntimeRequestUpdated,
  SubagentTallyUpdated,
  SubagentUpdated,
  ThreadEnsured,
  UsageUpdated,
} from "./HarnessSeam.ts";
import type { HarnessEvent, RunFailureInfo } from "./HarnessSeam.ts";
import { classifyRunFailure } from "./RunFailure.ts";

export const RUN_TASK = "pi.generation";

export const COMPACTION_TASK = "pi.compaction";

const decodeThreadId = Schema.decodeUnknownOption(ThreadId);

const decodeApprovalId = Schema.decodeUnknownOption(ApprovalId);

const decodeApprovalStatus = Schema.decodeUnknownOption(ApprovalStatus);

const decodeRequestKind = Schema.decodeUnknownOption(RuntimeRequestKind);

const decodeSubagentStatus = Schema.decodeUnknownOption(SubagentStatus);

export const messageText = (message: Message): string => {
  if (message.role === "user") {
    if (Predicate.isString(message.content)) {
      return message.content;
    }

    return message.content
      .flatMap((part) =>
        part.type === "text" && !isAddedUserPart(part.text) ? [part.text] : []
      )
      .join("\n\n");
  }

  if (message.role === "assistant") {
    return message.content
      .flatMap((part) => (part.type === "text" ? [part.text] : []))
      .join("");
  }

  return "";
};

const USER_KINDS: ReadonlySet<string> = new Set(["pi.user", "cairn.user"]);

const entryRole = (entry: EntryRecord): Option.Option<"user" | "assistant"> => {
  if (USER_KINDS.has(entry.kind)) {
    return Option.some("user");
  }

  return entry.kind === "pi.assistant"
    ? Option.some("assistant")
    : Option.none();
};

interface FeedState {
  readonly threads: Map<PiConversationId, Option.Option<ThreadId>>;
  readonly runs: Map<
    PiConversationId,
    { readonly runId: number; lastTaskId: number }
  >;
  readonly startedCompactions: Set<number>;
  readonly queueLengths: Map<PiConversationId, number>;
  readonly approvals: Map<string, string>;
  readonly subagents: Map<string, string>;
  readonly tallies: Map<PiConversationId, string>;
  readonly goals: Map<PiConversationId, string>;
  readonly rejected: Array<string>;
}

const isRecord = (value: JsonValue | undefined): value is JsonObject =>
  Predicate.isObject(value) && !Array.isArray(value);

const queuedInputs = (value: JsonObject | null) => {
  const items = value?.items;

  return Array.isArray(items)
    ? items.filter((item) => isRecord(item) && item.mode !== "write").length
    : 0;
};

const usageTotals = (value: JsonObject | null) => {
  let input = 0;
  let output = 0;
  const models = value?.models;

  if (isRecord(models)) {
    for (const usage of Object.values(models)) {
      if (isRecord(usage)) {
        input += Number(usage.input ?? 0);
        output += Number(usage.output ?? 0);
      }
    }
  }

  return { input, output };
};

const timeOf = (millis: number) => DateTime.make(millis);

const fitted = <A>(
  state: FeedState,
  what: string,
  event: Option.Option<A>
): Array<A> => {
  if (Option.isNone(event)) {
    state.rejected.push(what);

    return [];
  }

  return [event.value];
};

type RunStatus = (typeof RunTerminal.Type)["status"];

const isRunEnd = Predicate.isTagged("RunTerminal");

const isRunStart = Predicate.isTagged("RunStarted");

const taskEvents = (
  state: FeedState,
  threadId: ThreadId,
  task: TaskRecord<JsonValue, JsonValue, JsonValue>
): Array<HarnessEvent> => {
  const events: Array<HarnessEvent> = [];

  if (task.kind === COMPACTION_TASK) {
    const taskId = TaskId.makeOption(task.id);

    if (!state.startedCompactions.has(task.id)) {
      state.startedCompactions.add(task.id);
      events.push(
        ...fitted(
          state,
          "CompactionStarted",
          Option.flatMap(taskId, (id) =>
            CompactionStarted.makeOption({ threadId, taskId: id })
          )
        )
      );
    }

    if (task.state.status === "terminal") {
      const failed = task.state.outcome.status !== "completed";

      state.startedCompactions.delete(task.id);
      events.push(
        ...fitted(
          state,
          "CompactionEnded",
          Option.flatMap(taskId, (id) =>
            CompactionEnded.makeOption({ threadId, taskId: id, failed })
          )
        )
      );
    }
  }

  return events;
};

type AnyTask = TaskRecord<JsonValue, JsonValue, JsonValue>;

const runEnd = (
  state: FeedState,
  threadId: ThreadId,
  run: { readonly runId: number; readonly lastTaskId: number },
  ended: Option.Option<AnyTask>,
  now: number
): Array<HarnessEvent> => {
  const ending = Option.flatMap(ended, (task) =>
    task.state.status === "terminal"
      ? Option.some({ outcome: task.state.outcome, at: task.endedAt ?? now })
      : Option.none()
  );

  const at = Option.match(ending, {
    onNone: () => now,
    onSome: (terminal) => terminal.at,
  });

  const event = Option.flatMap(
    Option.all({ runId: RunId.makeOption(run.runId), time: timeOf(at) }),
    ({ runId, time }) => {
      let status: RunStatus = "completed";
      let failure = Option.none<RunFailureInfo>();

      if (Option.isSome(ending)) {
        const { outcome } = ending.value;

        if (outcome.status === "aborted") {
          status = "interrupted";
        } else if (outcome.status !== "completed") {
          const detail = outcome.error?.detail;

          const reason =
            isRecord(detail) && Predicate.isString(detail.reason)
              ? Option.some(detail.reason)
              : Option.none<string>();

          status = "failed";
          failure = Option.some(
            classifyRunFailure({
              message: outcome.error?.message ?? outcome.reason ?? "",
              reason,
              at: time,
            })
          );
        }
      }

      return RunTerminal.makeOption({
        threadId,
        runId,
        status,
        failure,
        at: time,
      });
    }
  );

  return fitted(state, "RunTerminal", event);
};

const liveEvents = (
  state: FeedState,
  threadId: ThreadId,
  conversationId: PiConversationId,
  value: JsonObject | null,
  terminal: ReadonlyMap<number, AnyTask>,
  now: number
): Array<HarnessEvent> => {
  const run = value?.run;
  const current = state.runs.get(conversationId);

  const taskId =
    isRecord(run) && Predicate.isNumber(run.taskId)
      ? Option.some(run.taskId)
      : Option.none<number>();

  if (Option.isSome(taskId)) {
    if (current === undefined) {
      state.runs.set(conversationId, {
        runId: taskId.value,
        lastTaskId: taskId.value,
      });

      return fitted(
        state,
        "RunStarted",
        Option.flatMap(
          Option.all({
            runId: RunId.makeOption(taskId.value),
            at: timeOf(now),
          }),
          ({ runId, at }) => RunStarted.makeOption({ threadId, runId, at })
        )
      );
    }

    current.lastTaskId = taskId.value;

    return [];
  }

  if (current === undefined) {
    const last = [...terminal.values()].findLast(
      (task) => task.conversationId === conversationId
    );

    return last === undefined
      ? []
      : runEnd(
          state,
          threadId,
          { runId: last.id, lastTaskId: last.id },
          Option.some(last),
          now
        );
  }

  state.runs.delete(conversationId);

  const ended = Option.orElse(
    Option.fromUndefinedOr(terminal.get(current.lastTaskId)),
    () =>
      Option.fromUndefinedOr(
        [...terminal.values()].findLast(
          (task) => task.conversationId === conversationId
        )
      )
  );

  return runEnd(state, threadId, current, ended, now);
};

const subagentEvents = (
  state: FeedState,
  threadId: ThreadId,
  conversationId: PiConversationId,
  items: JsonObject
): Array<HarnessEvent> => {
  const events: Array<HarnessEvent> = [];
  const tally = tallyOfRegistry({ items });

  for (const [key, item] of Object.entries(items)) {
    if (isRecord(item)) {
      const child = decodeThreadId(item.threadId);
      const status = decodeSubagentStatus(item.status);
      const at = `${conversationId}:${key}`;

      if (
        Option.isSome(child) &&
        Option.isSome(status) &&
        state.subagents.get(at) !== status.value
      ) {
        state.subagents.set(at, status.value);
        events.push(
          ...fitted(
            state,
            "SubagentUpdated",
            SubagentUpdated.makeOption({
              threadId,
              child: child.value,
              status: status.value,
              tally,
            })
          )
        );
      }
    }
  }

  const counted = JSON.stringify(tally);

  if (events.length === 0 && state.tallies.get(conversationId) !== counted) {
    events.push(
      ...fitted(
        state,
        "SubagentTallyUpdated",
        SubagentTallyUpdated.makeOption({ threadId, tally })
      )
    );
  }

  state.tallies.set(conversationId, counted);

  return events;
};

const goalEvents = (
  state: FeedState,
  threadId: ThreadId,
  conversationId: PiConversationId,
  value: JsonObject | null
): Array<HarnessEvent> => {
  const tally = goalTallyOf(goalOf(value ?? undefined));
  const counted = JSON.stringify(Option.getOrNull(tally));

  if (state.goals.get(conversationId) === counted) {
    return [];
  }

  state.goals.set(conversationId, counted);

  return fitted(
    state,
    "GoalUpdated",
    GoalUpdated.makeOption({ threadId, tally })
  );
};

export const documentValue = (
  change: Extract<CommitChange, { readonly type: "document" }>
): JsonObject | null => (change.kind === "change" ? change.value : null);

const documentEvents = (
  state: FeedState,
  threadId: ThreadId,
  conversationId: PiConversationId,
  change: Extract<CommitChange, { readonly type: "document" }>,
  terminal: ReadonlyMap<number, AnyTask>,
  now: number
): Array<HarnessEvent> => {
  const { kind } = change.record;
  const value = documentValue(change);

  if (kind === "pi.live") {
    return liveEvents(state, threadId, conversationId, value, terminal, now);
  }

  if (kind === "pi.inbox") {
    const length = queuedInputs(value);

    if (state.queueLengths.get(conversationId) === length) {
      return [];
    }

    state.queueLengths.set(conversationId, length);

    return fitted(
      state,
      "QueueChanged",
      QueueChanged.makeOption({ threadId, length })
    );
  }

  if (kind === "pi.usage") {
    const totals = usageTotals(value);

    return fitted(
      state,
      "UsageUpdated",
      UsageUpdated.makeOption({
        threadId,
        inputTokens: totals.input,
        outputTokens: totals.output,
      })
    );
  }

  if (kind === GOAL_DOCUMENT) {
    return goalEvents(state, threadId, conversationId, value);
  }

  if (kind === SUBAGENTS_DOCUMENT && isRecord(value?.items)) {
    return subagentEvents(state, threadId, conversationId, value.items);
  }

  if (kind === "cairn.approvals" && isRecord(value?.items)) {
    const events: Array<HarnessEvent> = [];

    for (const record of Object.values(value.items)) {
      if (isRecord(record)) {
        const id = decodeApprovalId(record.id);
        const status = decodeApprovalStatus(record.status);
        const requestKind = decodeRequestKind(record.kind);

        const toParent = record.route === "parent";

        const origin = Option.flatMap(
          Option.liftPredicate(record.mirrorOf, isRecord),
          (mirror) => decodeThreadId(mirror.threadId)
        );

        if (
          Option.isSome(id) &&
          Option.isSome(status) &&
          Option.isSome(requestKind) &&
          state.approvals.get(`${conversationId}:${id.value}`) !==
            `${status.value}:${toParent}`
        ) {
          state.approvals.set(
            `${conversationId}:${id.value}`,
            `${status.value}:${toParent}`
          );
          events.push(
            ...fitted(
              state,
              "RuntimeRequestUpdated",
              RuntimeRequestUpdated.makeOption({
                threadId,
                id: id.value,
                kind: requestKind.value,
                status: status.value,
                route: record.route === "parent" ? "parent" : undefined,
                origin: Option.getOrUndefined(origin),
              })
            )
          );
        }
      }
    }

    return events;
  }

  return [];
};

const conversationOf = (
  change: CommitChange
): Option.Option<PiConversationId> => {
  if (change.type === "conversation") {
    return Option.some(change.value.id);
  }

  if (change.type === "document") {
    return Option.fromUndefinedOr(change.conversationId);
  }

  if (change.type === "document.copy") {
    return Option.some(change.conversationId);
  }

  return Option.some(change.value.conversationId);
};

const ensuredEvents = (
  state: FeedState,
  publication: CommitPublication
): Array<HarnessEvent> => {
  const ensured: Array<HarnessEvent> = [];

  const parents = new Map<PiConversationId, ThreadId>();

  for (const change of publication.changes) {
    if (
      change.type === "document" &&
      change.record.kind === CHILD_DOCUMENT &&
      change.conversationId !== undefined
    ) {
      for (const parent of Option.toArray(
        decodeThreadId(documentValue(change)?.parentThreadId)
      )) {
        parents.set(change.conversationId, parent);
      }
    }
  }

  for (const change of publication.changes) {
    if (
      change.type === "document" &&
      change.record.kind === ThreadMeta.definition.kind &&
      change.conversationId !== undefined
    ) {
      const threadId = decodeThreadId(documentValue(change)?.threadId);

      if (Option.isSome(threadId)) {
        const parent = Option.fromUndefinedOr(
          parents.get(change.conversationId)
        );

        state.threads.set(change.conversationId, threadId);
        ensured.push(
          ...fitted(
            state,
            "ThreadEnsured",
            Option.flatMap(
              ConversationId.makeOption(change.conversationId),
              (conversationId) =>
                ThreadEnsured.makeOption({
                  threadId: threadId.value,
                  conversationId,
                  parent,
                })
            )
          )
        );
      }
    }
  }

  return ensured;
};

const publicationEvents = (
  state: FeedState,
  publication: CommitPublication,
  now: number
): Array<HarnessEvent> => {
  const runs: Array<HarnessEvent> = [];
  const messages: Array<HarnessEvent> = [];
  const documents: Array<HarnessEvent> = [];

  const terminal = new Map<number, AnyTask>();

  for (const change of publication.changes) {
    if (
      change.type === "task" &&
      change.value.kind === RUN_TASK &&
      change.value.state.status === "terminal"
    ) {
      terminal.set(change.value.id, change.value);
    }
  }

  const ensured = ensuredEvents(state, publication);

  for (const change of publication.changes) {
    const threadId = Option.flatten(
      Option.flatMap(conversationOf(change), (id) =>
        Option.fromUndefinedOr(state.threads.get(id))
      )
    );

    if (Option.isNone(threadId)) {
      continue;
    }

    if (change.type === "task") {
      runs.push(...taskEvents(state, threadId.value, change.value));
    } else if (change.type === "entry") {
      const { value: entry } = change;
      const role = entryRole(entry);
      const message = entry.model?.[0];

      if (Option.isSome(role) && message !== undefined) {
        const event = Option.flatMap(
          Option.all({
            entryId: EntryId.makeOption(entry.id),
            at: timeOf(message.timestamp),
          }),
          ({ entryId, at }) =>
            MessageCommitted.makeOption({
              threadId: threadId.value,
              entryId,
              role: role.value,
              text: messageText(message),
              at,
            })
        );

        messages.push(...fitted(state, "MessageCommitted", event));
      }
    } else if (
      change.type === "document" &&
      change.conversationId !== undefined
    ) {
      documents.push(
        ...documentEvents(
          state,
          threadId.value,
          change.conversationId,
          change,
          terminal,
          now
        )
      );
    }
  }

  const all = [...runs, ...documents];
  const starts = all.filter(isRunStart);
  const ends = all.filter(isRunEnd);
  const rest = all.filter((event) => !isRunStart(event) && !isRunEnd(event));

  return [...ensured, ...starts, ...messages, ...rest, ...ends];
};

export class CommitFeed extends Context.Service<
  CommitFeed,
  {
    readonly events: Stream.Stream<HarnessEvent>;
  }
>()("cairn/server/brain/CommitFeed") {
  static readonly layerNoDeps = Layer.effect(
    CommitFeed,
    Effect.gen(function* () {
      const brain = yield* Brain;
      const hub = yield* PubSub.unbounded<HarnessEvent>();

      const inbox = yield* Queue.unbounded<{
        readonly session: BrainSession;
        readonly publication: CommitPublication;
      }>();

      const state: FeedState = {
        threads: new Map(),
        runs: new Map(),
        startedCompactions: new Set(),
        queueLengths: new Map(),
        approvals: new Map(),
        subagents: new Map(),
        tallies: new Map(),
        goals: new Map(),
        rejected: [],
      };

      const learn = Effect.fn("CommitFeed.learn")(function* (
        session: BrainSession,
        publication: CommitPublication
      ) {
        const unknown = new Set<PiConversationId>();

        for (const change of publication.changes) {
          const id = conversationOf(change);

          if (Option.isSome(id) && !state.threads.has(id.value)) {
            unknown.add(id.value);
          }
        }

        yield* Effect.forEach(
          unknown,
          (id) =>
            durable(
              "thread-meta.read",
              async (context) =>
                await session.harness.snapshot(ThreadMeta, id, context)
            ).pipe(
              Effect.map((meta) =>
                Option.flatMap(Option.fromUndefinedOr(meta), (found) =>
                  decodeThreadId(found.threadId)
                )
              ),
              Effect.tapError((error) =>
                Effect.logWarning(
                  "commit feed could not read thread metadata"
                ).pipe(
                  Effect.annotateLogs({
                    event: "commit_feed_meta_failed",
                    conversationId: String(id),
                    error: String(error),
                  })
                )
              ),
              Effect.orElseSucceed(() => Option.none<ThreadId>()),
              Effect.tap((threadId) =>
                Effect.sync(() => {
                  if (Option.isSome(threadId)) {
                    state.threads.set(id, threadId);
                  }
                })
              )
            ),
          { discard: true }
        );
      });

      const consume = Effect.fnUntraced(function* (
        session: BrainSession,
        publication: CommitPublication
      ) {
        yield* learn(session, publication);

        state.rejected.length = 0;

        const events = publicationEvents(state, publication, brain.now());

        if (state.rejected.length > 0) {
          yield* Effect.logWarning(
            "commit feed dropped values that fit no event"
          ).pipe(
            Effect.annotateLogs({
              event: "commit_feed_value_rejected",
              seq: publication.seq,
              rejected: state.rejected.join(","),
            })
          );
        }

        yield* PubSub.publishAll(hub, events);
      });

      yield* Queue.take(inbox).pipe(
        Effect.flatMap(({ session, publication }) =>
          consume(session, publication).pipe(
            Effect.catchCauseIf(
              (cause) => !Cause.hasInterruptsOnly(cause),
              (cause) =>
                Effect.logError("commit feed skipped a commit").pipe(
                  Effect.annotateLogs({
                    event: "commit_feed_commit_skipped",
                    seq: publication.seq,
                    cause: Cause.pretty(cause),
                  })
                )
            )
          )
        ),
        Effect.forever,
        Effect.forkScoped
      );

      yield* brain.subscribeCommits((session, publication) => {
        Queue.offerUnsafe(inbox, { session, publication });
      });

      return CommitFeed.of({ events: Stream.fromPubSub(hub) });
    })
  );
}
