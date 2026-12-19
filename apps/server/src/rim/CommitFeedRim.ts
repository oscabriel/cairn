import { RecordRunState, Thread } from "@cairn/domain/aggregates/Thread";
import type { RunReport } from "@cairn/domain/aggregates/Thread";
import type { RunId, ThreadId } from "@cairn/domain/Ids";
import { BRAIN_KEY } from "@cairn/domain/Ids";
import { ModelSpec } from "@cairn/domain/Types";
import type {
  DisplayText,
  RunFailureClass,
  RunOutcome,
  SpendReceipt,
} from "@cairn/domain/Types";
import { ShellSidebarView } from "@cairn/domain/views/ShellSidebarView";
import { isHandRun } from "@cairn/harness/hands/HandRun";
import { ExecutorMcp } from "@cairn/harness/mcp/ExecutorMcp";
import {
  PiHarness,
  runIdOfTask,
  taskIdOfRun,
} from "@cairn/harness/pi/PiHarness";
import {
  Context,
  DateTime,
  Effect,
  Layer,
  Number as Num,
  Option,
  Predicate,
  Ref,
  Schedule,
  Schema,
  Stream,
} from "effect";

import { DomainAccess } from "../model/DomainAccess.ts";
import { superviseForever } from "../ops/Supervise.ts";
import { WorkspaceAdmin } from "../ports/WorkspacePortLive.ts";
import { BridgeSessions, providerSessionOf } from "./BridgeSessions.ts";

export const GENERATION_TASK = "pi.generation";

export const RECORD_RETRY = Schedule.exponential("50 millis").pipe(
  Schedule.upTo({ times: 3 })
);

type PiService = PiHarness["Service"];

type Publication = Stream.Success<Effect.Success<PiService["commits"]>>;

type Change = Publication["changes"][number];

type Inspection = Effect.Success<PiService["inspect"]>;

type EntryRecord = Effect.Success<ReturnType<PiService["readEntries"]>>[number];

export interface GenerationTask {
  readonly id: number;
  readonly conversationId: number;
  readonly status: string;
  readonly outcome: Option.Option<{
    readonly status: string;
    readonly message: Option.Option<string>;
  }>;
}

export const UNPRICED_RECEIPT: SpendReceipt = {
  model: Option.none(),
  basis: "unpriced",
  tokens: 0,
  listMicros: 0,
  unpricedTokens: 0,
};

export interface RunUsage {
  readonly model: Option.Option<ModelSpec>;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
  readonly listMicros: number;
}

export const NO_RUN_USAGE: RunUsage = {
  model: Option.none(),
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  listMicros: 0,
};

const decodeModelSpec = Schema.decodeUnknownOption(ModelSpec);

const countOf = (value: number): number =>
  Number.isFinite(value) && value > 0 ? Math.round(value) : 0;

const MICROS_PER_UNIT = 1_000_000;

const assistantMessagesIn = (
  entries: ReadonlyArray<EntryRecord>,
  keep: (entry: EntryRecord) => boolean
) =>
  entries
    .filter(keep)
    .flatMap((entry) => entry.model ?? [])
    .flatMap((message) => (message.role === "assistant" ? [message] : []));

type AssistantMessage = ReturnType<typeof assistantMessagesIn>[number];

const usageOfMessages = (
  messages: ReadonlyArray<AssistantMessage>
): RunUsage => {
  const total = (count: (usage: AssistantMessage["usage"]) => number): number =>
    Num.sumAll(messages.map((message) => countOf(count(message.usage))));

  return {
    model: Option.firstSomeOf(
      messages
        .toReversed()
        .map((message) =>
          decodeModelSpec(`${message.provider}/${message.model}`)
        )
    ),
    inputTokens: total((usage) => usage.input),
    outputTokens: total((usage) => usage.output),
    cacheReadTokens: total((usage) => usage.cacheRead),
    cacheWriteTokens: total((usage) => usage.cacheWrite),
    listMicros: total((usage) => usage.cost.total * MICROS_PER_UNIT),
  };
};

export const runUsageOf = (
  entries: ReadonlyArray<EntryRecord>,
  taskId: number
): RunUsage =>
  usageOfMessages(
    assistantMessagesIn(entries, (entry) => Number(entry.byTaskId) === taskId)
  );

export const conversationUsageOf = (
  entries: ReadonlyArray<EntryRecord>
): RunUsage => usageOfMessages(assistantMessagesIn(entries, () => true));

export const lastAssistantText = (
  entries: ReadonlyArray<EntryRecord>
): Option.Option<string> =>
  Option.fromUndefinedOr(
    assistantMessagesIn(entries, () => true)
      .map((message) =>
        message.content
          .flatMap((part) => (part.type === "text" ? [part.text] : []))
          .join("")
      )
      .findLast((text) => text.trim().length > 0)
  );

export const receiptOfUsage = (usage: RunUsage): SpendReceipt => {
  const tokens =
    usage.inputTokens +
    usage.outputTokens +
    usage.cacheReadTokens +
    usage.cacheWriteTokens;
  const priced = usage.listMicros > 0;

  return {
    model: usage.model,
    basis: priced ? "metered" : "unpriced",
    tokens,
    listMicros: usage.listMicros,
    unpricedTokens: priced ? 0 : tokens,
  };
};

export const commitCommandId = (
  seq: number,
  threadId: ThreadId,
  runId: RunId,
  phase: "started" | "settled"
): string => `pi-commit:${String(seq)}:${threadId}:${runId}:${phase}`;

const generationOf = (value: {
  readonly id: number;
  readonly kind: string;
  readonly conversationId: number;
  readonly state: { readonly status: string; readonly outcome?: unknown };
}): Option.Option<GenerationTask> => {
  if (value.kind !== GENERATION_TASK) {
    return Option.none();
  }

  const raw = value.state.outcome;
  const outcome =
    Predicate.isObject(raw) && "status" in raw && Predicate.isString(raw.status)
      ? Option.some({
          status: raw.status,
          message:
            "error" in raw &&
            Predicate.isObject(raw.error) &&
            "message" in raw.error &&
            Predicate.isString(raw.error.message)
              ? Option.some(raw.error.message)
              : Option.none<string>(),
        })
      : Option.none();

  return Option.some({
    id: value.id,
    conversationId: value.conversationId,
    status: value.state.status,
    outcome,
  });
};

export const generationOfChange = (
  change: Change
): Option.Option<GenerationTask> =>
  change.type === "task" ? generationOf(change.value) : Option.none();

const laterRunIn = (
  generations: ReadonlyArray<GenerationTask>,
  conversationId: number,
  taskId: number
): Option.Option<RunId> =>
  Option.map(
    Option.fromUndefinedOr(
      generations.findLast(
        (other) => other.conversationId === conversationId && other.id > taskId
      )
    ),
    (successor) => runIdOfTask(successor.id)
  );

export const successorIn = (
  generations: ReadonlyArray<GenerationTask>,
  task: GenerationTask
): Option.Option<RunId> =>
  laterRunIn(generations, task.conversationId, task.id);

export const failureClassOf = (message: string): RunFailureClass => {
  const lower = message.toLowerCase();

  if (/usage limit|rate limit|quota|\b429\b/u.test(lower)) {
    return "usage_limit";
  }

  if (/network|socket|econn|timed out|fetch failed/u.test(lower)) {
    return "transport_error";
  }

  return lower.length > 0 ? "provider_error" : "unknown";
};

const FAILURE_DETAIL_MAX_LENGTH = 500;

const SECRET_SHAPES: ReadonlyArray<RegExp> = [
  /\bbearer\s+[\w.~+/=-]+/giu,
  /\b(?:sk|pk|rk|ghp|gho|ghs|ghu|github_pat|xox[abpr])[-_][\w-]{8,}/gu,
  /\bAIza[\w-]{20,}/gu,
  /\b(?:x-api-key|api[-_]?key|access[-_]?token)["']?\s*[:=]\s*["']?[^\s"',;)]+/giu,
  /(?<=:\/\/)[^\s/:@]+:[^\s/@]+(?=@)/gu,
];

const failureDetailOf = (message: string): Option.Option<DisplayText> => {
  let scrubbed = message;

  for (const shape of SECRET_SHAPES) {
    scrubbed = scrubbed.replaceAll(shape, "[redacted]");
  }

  const redacted = scrubbed.trim();

  if (redacted.length === 0) {
    return Option.none();
  }

  return Option.some(
    redacted.length > FAILURE_DETAIL_MAX_LENGTH
      ? `${redacted.slice(0, FAILURE_DETAIL_MAX_LENGTH - 1).trimEnd()}…`
      : redacted
  );
};

export interface Settlement {
  readonly outcome: RunOutcome;
  readonly errorClass: Option.Option<RunFailureClass>;
  readonly errorDetail: Option.Option<DisplayText>;
}

export const settlementOf = (
  task: GenerationTask
): Option.Option<Settlement> => {
  if (task.status !== "terminal") {
    return Option.none();
  }

  const outcome = Option.getOrElse(
    Option.map(task.outcome, (found) => found.status),
    () => "failed"
  );

  if (outcome === "completed") {
    return Option.some({
      outcome: "completed",
      errorClass: Option.none(),
      errorDetail: Option.none(),
    });
  }

  if (outcome === "aborted") {
    return Option.some({
      outcome: "stopped",
      errorClass: Option.none(),
      errorDetail: Option.none(),
    });
  }

  const message = Option.getOrElse(
    Option.flatMap(task.outcome, (found) => found.message),
    () => ""
  );

  return Option.some({
    outcome: "failed",
    errorClass: Option.some(failureClassOf(message)),
    errorDetail: failureDetailOf(message),
  });
};

export interface ReconcileReport {
  readonly settled: ReadonlyArray<ThreadId>;
  readonly resumed: ReadonlyArray<ThreadId>;
  readonly guardPreserved: number;
  readonly guardEnded: number;
  readonly scratchRemoved: number;
}

const generationsOf = (inspection: Inspection) =>
  inspection.tasks.flatMap((task) => Option.toArray(generationOf(task.record)));

export const liveSuccessorOf = (
  inspection: Inspection,
  conversationId: number,
  runId: RunId
): Option.Option<RunId> =>
  Option.flatMap(taskIdOfRun(runId), (taskId) =>
    laterRunIn(
      generationsOf(inspection).filter((task) => task.status !== "terminal"),
      conversationId,
      Number(taskId)
    )
  );

export const generationForRun = (
  inspection: Inspection,
  conversationId: number,
  runId: RunId
): Option.Option<GenerationTask> =>
  Option.fromUndefinedOr(
    generationsOf(inspection).find(
      (task) =>
        task.conversationId === conversationId && runIdOfTask(task.id) === runId
    )
  );

const seenBefore = (ref: Ref.Ref<ReadonlySet<number>>, taskId: number) =>
  Effect.map(Ref.get(ref), (seen) => seen.has(taskId));

const markSeen = (ref: Ref.Ref<ReadonlySet<number>>, taskId: number) =>
  Ref.update(ref, (seen) => new Set([...seen, taskId]));

export class CommitFeed extends Context.Service<
  CommitFeed,
  {
    readonly bootReconcile: Effect.Effect<ReconcileReport>;
    readonly threadOf: (
      conversationId: number
    ) => Effect.Effect<Option.Option<ThreadId>>;
  }
>()("cairn/server/rim/CommitFeed") {
  static readonly layer = Layer.effect(
    CommitFeed,
    Effect.gen(function* () {
      const pi = yield* PiHarness;
      const access = yield* DomainAccess;
      const bridgeSessions = yield* BridgeSessions;
      const executor = yield* ExecutorMcp;
      const workspaces = yield* WorkspaceAdmin;
      const threads = yield* Ref.make<ReadonlyMap<number, ThreadId>>(new Map());
      const started = yield* Ref.make<ReadonlySet<number>>(new Set());
      const settled = yield* Ref.make<ReadonlySet<number>>(new Set());

      const readSidebarThreads = access
        .run(
          Effect.gen(function* () {
            const view = yield* ShellSidebarView;

            return yield* view.get(BRAIN_KEY);
          })
        )
        .pipe(
          Effect.map(
            Option.match({
              onNone: () => [],
              onSome: (sidebar) => sidebar.threads,
            })
          ),
          Effect.option
        );

      const sidebarThreads = Effect.map(readSidebarThreads, (read) =>
        Option.getOrElse(read, () => [])
      );

      const refreshThreads = Effect.gen(function* () {
        const known = yield* sidebarThreads;
        const pairs = yield* Effect.forEach(known, (thread) =>
          pi.conversationOf(thread.threadId).pipe(
            Effect.map((conversationId) =>
              Option.some([Number(conversationId), thread.threadId] as const)
            ),
            Effect.orElseSucceed(() => Option.none())
          )
        );

        yield* Ref.set(
          threads,
          new Map(pairs.flatMap((pair) => Option.toArray(pair)))
        );
      });

      const threadOf = (conversationId: number) =>
        Effect.gen(function* () {
          const cached = (yield* Ref.get(threads)).get(conversationId);

          if (cached !== undefined) {
            return Option.some(cached);
          }

          yield* refreshThreads;

          return Option.fromUndefinedOr(
            (yield* Ref.get(threads)).get(conversationId)
          );
        });

      const record = (
        threadId: ThreadId,
        runId: RunId,
        report: RunReport,
        commandId: string
      ) =>
        access
          .run(
            Effect.gen(function* () {
              const domainThreads = yield* Thread;

              yield* domainThreads.send(
                new RecordRunState({ threadId, runId, report }),
                { commandId }
              );
            })
          )
          .pipe(
            Effect.retry(RECORD_RETRY),
            Effect.as(true),
            Effect.catchCause((cause) =>
              Effect.logWarning("could not record a run state", cause).pipe(
                Effect.annotateLogs({ threadId, runId, report: report._tag }),
                Effect.as(false)
              )
            )
          );

      const receiptFor = (threadId: ThreadId, taskId: number) =>
        pi.readEntries(threadId).pipe(
          Effect.map((entries) => receiptOfUsage(runUsageOf(entries, taskId))),
          Effect.catchCause((cause) =>
            Effect.logWarning("could not price a run", cause).pipe(
              Effect.annotateLogs({ threadId, taskId }),
              Effect.as(UNPRICED_RECEIPT)
            )
          )
        );

      const handleTask = (
        seq: number,
        task: GenerationTask,
        successor: Option.Option<RunId>
      ) =>
        Effect.gen(function* () {
          const threadId = yield* threadOf(task.conversationId);

          if (Option.isNone(threadId)) {
            return;
          }

          const runId = runIdOfTask(task.id);
          const now = yield* DateTime.now;

          if (!(yield* seenBefore(started, task.id))) {
            const recorded = yield* record(
              threadId.value,
              runId,
              { _tag: "Started", at: now },
              commitCommandId(seq, threadId.value, runId, "started")
            );

            if (recorded) {
              yield* markSeen(started, task.id);
            }
          }

          const settlement = settlementOf(task);

          if (
            Option.isSome(settlement) &&
            !(yield* seenBefore(settled, task.id))
          ) {
            const recorded = yield* record(
              threadId.value,
              runId,
              {
                _tag: "Settled",
                at: now,
                outcome: settlement.value.outcome,
                errorClass: settlement.value.errorClass,
                errorDetail: settlement.value.errorDetail,
                receipt: yield* receiptFor(threadId.value, task.id),
                continuedBy: successor,
              },
              commitCommandId(seq, threadId.value, runId, "settled")
            );

            if (recorded) {
              yield* markSeen(settled, task.id);
            }
          }
        });

      const noteSession = (session: {
        readonly conversationId: number;
        readonly sessionId: string;
      }) =>
        Effect.flatMap(threadOf(session.conversationId), (threadId) =>
          Option.match(threadId, {
            onNone: () => Effect.void,
            onSome: (id) => bridgeSessions.note(id, session.sessionId),
          })
        );

      const handle = (publication: Publication) =>
        Effect.gen(function* () {
          yield* Effect.forEach(
            publication.changes.flatMap((change) =>
              Option.toArray(providerSessionOf(change))
            ),
            noteSession,
            { discard: true }
          );
          const generations = publication.changes.flatMap((change) =>
            Option.toArray(generationOfChange(change))
          );

          yield* Effect.forEach(
            generations,
            (task) =>
              handleTask(
                Number(publication.seq),
                task,
                successorIn(generations, task)
              ),
            { discard: true }
          );
        });

      yield* superviseForever(
        "the commit feed",
        Effect.scoped(
          Effect.flatMap(pi.commits, (commits) =>
            Stream.runForEach(commits, handle)
          )
        )
      ).pipe(Effect.forkScoped);

      const reconcileThread = (
        inspection: Inspection,
        threadId: ThreadId,
        runId: RunId
      ) =>
        Effect.gen(function* () {
          const conversation = yield* pi
            .conversationOf(threadId)
            .pipe(Effect.option);
          const now = yield* DateTime.now;
          const commandId = `pi-reconcile:${threadId}:${runId}`;
          const lostRun: RunReport = {
            _tag: "Settled",
            at: now,
            outcome: "failed",
            errorClass: Option.some("brain_restart"),
            errorDetail: Option.none(),
            receipt: UNPRICED_RECEIPT,
            continuedBy: Option.none(),
          };

          if (Option.isNone(conversation)) {
            return yield* record(threadId, runId, lostRun, commandId);
          }

          const conversationId = Number(conversation.value);
          const generation = generationForRun(
            inspection,
            conversationId,
            runId
          );
          const settlement = Option.flatMap(generation, settlementOf);

          if (Option.isSome(generation) && Option.isNone(settlement)) {
            return false;
          }

          const successor = liveSuccessorOf(inspection, conversationId, runId);

          if (Option.isSome(successor)) {
            yield* record(
              threadId,
              runId,
              {
                _tag: "Settled",
                at: now,
                outcome: Option.match(settlement, {
                  onNone: () => "completed" as const,
                  onSome: (found) => found.outcome,
                }),
                errorClass: Option.flatMap(
                  settlement,
                  (found) => found.errorClass
                ),
                errorDetail: Option.flatMap(
                  settlement,
                  (found) => found.errorDetail
                ),
                receipt: yield* Option.match(taskIdOfRun(runId), {
                  onNone: () => Effect.succeed(UNPRICED_RECEIPT),
                  onSome: (taskId) => receiptFor(threadId, Number(taskId)),
                }),
                continuedBy: successor,
              },
              commandId
            );

            return false;
          }

          if (Option.isNone(generation) || Option.isNone(settlement)) {
            return yield* record(threadId, runId, lostRun, commandId);
          }

          return yield* record(
            threadId,
            runId,
            {
              _tag: "Settled",
              at: now,
              outcome: settlement.value.outcome,
              errorClass: settlement.value.errorClass,
              errorDetail: settlement.value.errorDetail,
              receipt: yield* receiptFor(threadId, generation.value.id),
              continuedBy: Option.none(),
            },
            commandId
          );
        });

      const bootReconcile = Effect.gen(function* () {
        const { guard } = pi;
        const read = yield* readSidebarThreads;
        const known = Option.getOrElse(read, () => []);
        const inspection = yield* pi.inspect.pipe(Effect.option);
        const working = known.flatMap((thread) =>
          thread.run.activity === "working"
            ? Option.toArray(thread.run.runId)
                .filter((runId) => !isHandRun(runId))
                .map((runId) => ({ threadId: thread.threadId, runId }))
            : []
        );
        const outcomes = Option.isNone(inspection)
          ? []
          : yield* Effect.forEach(working, (thread) =>
              reconcileThread(
                inspection.value,
                thread.threadId,
                thread.runId
              ).pipe(
                Effect.map((done) => ({ threadId: thread.threadId, done }))
              )
            );
        const sweep = yield* executor.bootSweep([]);
        const scratchRemoved = yield* Option.match(read, {
          onNone: () =>
            Effect.logWarning(
              "the sidebar could not be read at boot; orphaned scratch folders stay until the next boot"
            ).pipe(Effect.as(0)),
          onSome: (threadsKnown) =>
            Effect.map(
              workspaces.repairOrphanedScratch(
                threadsKnown.map((thread) => thread.threadId)
              ),
              (scratch) => scratch.removed.length
            ),
        });
        const report: ReconcileReport = {
          settled: outcomes
            .filter((item) => item.done)
            .map((item) => item.threadId),
          resumed: outcomes
            .filter((item) => !item.done)
            .map((item) => item.threadId),
          guardPreserved: guard.preserved.length,
          guardEnded: guard.ended.length,
          scratchRemoved,
        };

        yield* Effect.logInfo("boot reconcile finished").pipe(
          Effect.annotateLogs({
            event: "boot_reconcile",
            settled: report.settled.length,
            resumed: report.resumed.length,
            guardPreserved: report.guardPreserved,
            guardEnded: report.guardEnded,
            executorSwept: sweep.found,
            scratchRemoved: report.scratchRemoved,
          })
        );

        return report;
      });

      return CommitFeed.of({ bootReconcile, threadOf });
    })
  );
}
