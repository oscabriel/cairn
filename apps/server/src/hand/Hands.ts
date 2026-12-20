import { Approval, CancelApproval } from "@cairn/domain/aggregates/Approval";
import type { CancelReason } from "@cairn/domain/aggregates/Approval";
import { handConfigOf } from "@cairn/domain/aggregates/Hand";
import {
  CloseHandRun,
  RecordHandLink,
  RecordHandStop,
  RecordRunState,
  shownTitleOf,
  Thread,
} from "@cairn/domain/aggregates/Thread";
import type {
  HandCorrection,
  RunReport,
} from "@cairn/domain/aggregates/Thread";
import { machineText, sameHandConfig } from "@cairn/domain/HandStatus";
import type { HandConfig } from "@cairn/domain/HandStatus";
import { ApprovalId, BRAIN_KEY, RunId, ThreadId } from "@cairn/domain/Ids";
import type {
  ApprovalSignalOutcome,
  HandOpening,
  PermissionsChoice,
  RunOutcomeSummary,
} from "@cairn/domain/Ports";
import type { LostLink, RecordedOutcome } from "@cairn/domain/RunOnHand";
import { HAND_COMMAND_TOOL, HandName, HandPath } from "@cairn/domain/Types";
import type { HandFolder, SpendReceipt } from "@cairn/domain/Types";
import { MachinesView, threadsHolding } from "@cairn/domain/views/MachinesView";
import {
  HandLedger,
  isLeftover,
  isOpenRun,
} from "@cairn/harness/hands/HandLedger";
import type {
  HandAdmission,
  HandLedgerError,
  HandMessage,
  HandThread,
} from "@cairn/harness/hands/HandLedger";
import {
  cutText,
  lateEndingOf,
  runEndingOf,
  runTokensOf,
  unknownDetail,
  withHolderNamed,
} from "@cairn/harness/hands/HandRun";
import type {
  AskAnswer,
  HandRunState,
  RunEnding,
} from "@cairn/harness/hands/HandRun";
import { AgentPolicy } from "@cairn/harness/hands/HandWire";
import type {
  HandEvent,
  HandLine,
  JournalLine,
} from "@cairn/harness/hands/HandWire";
import { ApprovalRequester } from "@cairn/harness/tools/ApprovalGate";
import {
  Cause,
  Clock,
  Context,
  DateTime,
  Duration,
  Effect,
  FiberMap,
  Layer,
  Option,
  Predicate,
  Queue,
  Schedule,
  Schema,
  Semaphore,
} from "effect";

import { DomainAccess } from "../model/DomainAccess.ts";
import { watchRetrySchedule } from "../ops/Supervise.ts";
import { HandLink, HandLinkFailed } from "./HandLink.ts";
import type { HandConnection } from "./HandLink.ts";
import { HandRegistry } from "./HandRegistry.ts";

export interface HandPatienceLimits {
  readonly unstarted: Duration.Duration;
  readonly lost: Duration.Duration;
  readonly retryBase: Duration.Duration;
  readonly retryCap: Duration.Duration;
  readonly leftoverRetry: Duration.Duration;
  readonly notice: Duration.Duration;
}

export class HandPatience extends Context.Reference<HandPatienceLimits>(
  "cairn/server/hand/HandPatience",
  {
    defaultValue: () => ({
      unstarted: Duration.minutes(2),
      lost: Duration.minutes(15),
      retryBase: Duration.seconds(1),
      retryCap: Duration.seconds(15),
      leftoverRetry: Duration.minutes(5),
      notice: Duration.seconds(30),
    }),
  }
) {}

type Run = Readonly<HandRunState>;

type Step =
  | { readonly _tag: "Record"; readonly run: Run; readonly ending: RunEnding }
  | { readonly _tag: "Close"; readonly run: Run }
  | { readonly _tag: "Drop"; readonly run: Run }
  | { readonly _tag: "Follow"; readonly run: Run; readonly waiting: Run }
  | { readonly _tag: "Idle" };

export const nextStepOf = (runs: ReadonlyArray<Run>): Step => {
  for (const run of runs) {
    const ending = run.settled ? Option.none() : runEndingOf(run);

    if (Option.isSome(ending)) {
      return { _tag: "Record", run, ending: ending.value };
    }
  }

  const done = runs.find(
    (run) => run.settled && !run.closed && (run.confirmed || run.abandoned)
  );

  if (done !== undefined) {
    return { _tag: "Close", run: done };
  }

  const open = runs.find(isOpenRun);

  if (open !== undefined && !open.asked && open.stop !== null) {
    return { _tag: "Drop", run: open };
  }

  const leftover = runs.find(isLeftover);
  const followed = leftover ?? open;

  return followed === undefined
    ? { _tag: "Idle" }
    : { _tag: "Follow", run: followed, waiting: open ?? followed };
};

const receiptOf = (run: Run): SpendReceipt => {
  const tokens = Option.match(runTokensOf(run), {
    onNone: () => 0,
    onSome: (spent) => spent.total,
  });

  return {
    model: Option.none(),
    basis: "unpriced",
    tokens,
    listMicros: 0,
    unpricedTokens: tokens,
  };
};

const runIdOf = (run: Run): RunId => RunId.make(run.runId);

const decodeThreadId = Schema.decodeUnknownOption(ThreadId);

const decodePolicy = Schema.decodeUnknownOption(AgentPolicy);

const RECORDED_DETAIL_KEPT = 2000;

const recordedOf = (ending: RunEnding): RecordedOutcome => ({
  outcome: ending.outcome,
  errorClass: ending.failure,
  errorDetail: Option.some(cutText(ending.detail, RECORDED_DETAIL_KEPT)).pipe(
    Option.filter(() => ending.outcome !== "completed")
  ),
});

const correctionOf = (run: Run): Option.Option<HandCorrection> =>
  Option.map(
    Option.all({ was: runEndingOf(run), said: lateEndingOf(run) }),
    ({ was, said }) => ({
      ...recordedOf(said),
      ending: said.known,
      was: {
        ...recordedOf(was),
        ending: was.known,
        recordedAt: Option.none(),
      },
    })
  );

const lostEnding = (machine: string, run: Run): RunEnding => ({
  known: "unknown",
  outcome: "failed",
  failure: Option.some("unknown"),
  detail: unknownDetail(
    [
      `${machine} has not answered for too long, so Cairn cannot say how far the work got. It may have gone on there, and it may still be going on.`,
      run.stop === null
        ? ""
        : `A stop was asked for, and ${machine} never confirmed it.`,
      `Cairn does not start this work again by itself. When ${machine} answers, Cairn stops what is left of this run, adds what it did to the transcript and corrects this outcome.`,
    ]
      .filter((text) => text !== "")
      .join(" ")
  ),
});

const unstartedEnding = (machine: string, detail: string): RunEnding => ({
  known: "never_started",
  outcome: "failed",
  failure: Option.some("transport_error"),
  detail: `Cairn could not reach ${machine}, so nothing was started there. ${detail}`,
});

const noRecordEnding = (
  machine: string,
  run: Run,
  clear: boolean
): RunEnding => ({
  known: "unknown",
  outcome: "failed",
  failure: Option.some("unknown"),
  detail: unknownDetail(
    [
      `${machine} has no whole record of this run, though Cairn asked for it. Some, all or none of the work may have happened.`,
      clear
        ? `No known process of it remains there, and ${machine} will not start it any more.`
        : `${machine} could not end all that is left of it, so it may still be going on there. Cairn keeps trying.`,
      run.stop === null
        ? ""
        : `A stop was asked for, and ${machine} cannot confirm it.`,
      "Cairn does not start it again by itself.",
    ]
      .filter((text) => text !== "")
      .join(" ")
  ),
});

interface Trouble {
  tries: number;
  heardAt: number;
  run: string;
  link: "untold" | "lost" | "heard";
}

const NOTICE_AFTER_TRIES = 2;

const LINK_DETAIL_KEPT = 400;

const ASK_RETRY = Schedule.spaced(Duration.seconds(2));

const brokenBy = (detail: string) =>
  new HandLinkFailed({ reason: "protocol", detail });

const changesDuties = (event: HandEvent): boolean =>
  event.type === "ask" ||
  event.type === "answered" ||
  event.type === "withdrawn";

const wakeWithin = (wake: Queue.Queue<true>, within: Duration.Duration) =>
  Effect.asVoid(Effect.timeoutOption(Queue.take(wake), within));

const isGone = (cause: Cause.Cause<unknown>): boolean => {
  const failure = Cause.findErrorOption(cause);

  return (
    Option.isSome(failure) &&
    (Predicate.isTagged(failure.value, "ThreadNotOpen") ||
      Predicate.isTagged(failure.value, "NotOnHand"))
  );
};

export class HandBusy extends Schema.TaggedError<HandBusy>()("HandBusy", {
  hand: HandName,
  threadIds: Schema.Array(ThreadId),
  unconfirmed: Schema.Array(ThreadId),
}) {}

export class HandMoved extends Schema.TaggedError<HandMoved>()("HandMoved", {
  hand: HandName,
}) {}

export class HandFolderBusy extends Schema.TaggedError<HandFolderBusy>()(
  "HandFolderBusy",
  { folder: HandPath, threadIds: Schema.Array(ThreadId) }
) {}

export interface HandHolds {
  readonly open: ReadonlyArray<ThreadId>;
  readonly unconfirmed: ReadonlyArray<ThreadId>;
}

const busyWith = (hand: HandName, { open, unconfirmed }: HandHolds) =>
  new HandBusy({ hand, threadIds: open, unconfirmed });

export type HandSending = HandAdmission | { readonly outcome: "removed" };

export class Hands extends Context.Service<
  Hands,
  {
    whileIdle<A, E>(
      hand: HandName,
      change: Effect.Effect<A, E>
    ): Effect.Effect<A, E | HandBusy | HandLedgerError>;
    removing<A, E>(
      hand: HandName,
      remove: Effect.Effect<A, E>
    ): Effect.Effect<A, E | HandBusy | HandLedgerError>;
    placing<A, E>(
      threadId: ThreadId,
      place: HandFolder,
      checked: HandConfig,
      start: Effect.Effect<A, E>
    ): Effect.Effect<A, E | HandMoved | HandFolderBusy | HandLedgerError>;
    open(opening: HandOpening): Effect.Effect<void, HandLedgerError>;
    threadOf(threadId: ThreadId): Effect.Effect<HandThread, HandLedgerError>;
    send(message: HandMessage): Effect.Effect<HandSending, HandLedgerError>;
    stop(threadId: ThreadId): Effect.Effect<void, HandLedgerError>;
    setPermissions(
      choice: PermissionsChoice
    ): Effect.Effect<void, HandLedgerError>;
    decide(
      threadId: ThreadId,
      approvalId: ApprovalId,
      answer: AskAnswer
    ): Effect.Effect<ApprovalSignalOutcome, HandLedgerError>;
    outcomeOf(
      threadId: ThreadId,
      runId: RunId
    ): Effect.Effect<RunOutcomeSummary, HandLedgerError>;
    readonly resume: Effect.Effect<void>;
  }
>()("cairn/server/hand/Hands") {
  static readonly layerNoDeps = Layer.effect(
    Hands,
    Effect.gen(function* () {
      const registry = yield* HandRegistry;
      const ledger = yield* HandLedger;
      const link = yield* HandLink;
      const domain = yield* DomainAccess;
      const approvals = yield* ApprovalRequester;
      const patience = yield* HandPatience;
      const workers = yield* FiberMap.make<ThreadId>();
      const wakes = new Map<ThreadId, Queue.Queue<true>>();
      const admissions = yield* Semaphore.make(1);
      const placed = new Map<ThreadId, HandFolder>();

      const machineOf = (hand: HandName) =>
        Effect.map(registry.find(hand), (state) =>
          machineText(
            hand,
            state._tag === "Absent" ? Option.none() : Option.some(state.title)
          )
        );

      const threadNow = (threadId: ThreadId) =>
        domain.run(
          Effect.gen(function* () {
            const threads = yield* Thread;

            return yield* threads.get(threadId);
          })
        );

      const wakeOf = (threadId: ThreadId) =>
        Effect.gen(function* () {
          const known = wakes.get(threadId);

          if (known !== undefined) {
            return known;
          }

          const made = yield* Queue.sliding<true>(1);

          return yield* Effect.sync(() => {
            const raced = wakes.get(threadId) ?? made;

            wakes.set(threadId, raced);

            return raced;
          });
        });

      const record = Effect.fnUntraced(function* (
        threadId: ThreadId,
        runId: RunId,
        phase: "started" | "settled",
        report: RunReport
      ) {
        yield* domain
          .run(
            Effect.gen(function* () {
              const threads = yield* Thread;

              yield* threads.send(
                new RecordRunState({ threadId, runId, report }),
                { commandId: `hand:${threadId}:${runId}:${phase}` }
              );
            })
          )
          .pipe(
            Effect.catchTags({
              CommandIdReused: () =>
                Effect.logDebug("the run state is recorded already"),
              ThreadNotFound: () =>
                Effect.logWarning("a hand ran for a thread that is gone"),
            })
          );
      });

      const cancelAsks = Effect.fnUntraced(function* (
        asks: Run["asks"],
        reason: CancelReason
      ) {
        yield* Effect.forEach(
          asks.filter(({ decision }) => decision === null),
          ({ approvalId }) =>
            domain.run(
              Effect.gen(function* () {
                const held = yield* Approval;

                yield* held.send(
                  new CancelApproval({
                    approvalId: ApprovalId.make(approvalId),
                    reason,
                  }),
                  { commandId: `hand-withdrawn:${approvalId}` }
                );
              })
            ),
          { discard: true }
        );
      });

      const recordEnding = Effect.fn("Hands.recordEnding")(function* (
        threadId: ThreadId,
        run: Run,
        ending: RunEnding
      ) {
        const runId = runIdOf(run);

        yield* record(threadId, runId, "started", {
          _tag: "Started",
          at: yield* DateTime.now,
        });
        yield* record(threadId, runId, "settled", {
          _tag: "SettledOnHand",
          at: yield* DateTime.now,
          ...recordedOf(ending),
          receipt: receiptOf(run),
          settling: { ending: ending.known, leftover: !run.confirmed },
        });
        yield* cancelAsks(run.asks, "run_stopped");
        yield* ledger.settle(threadId, runId);
        yield* Effect.logInfo("hand run settled").pipe(
          Effect.annotateLogs({
            event: "hand.run_settled",
            threadId,
            runId,
            outcome: ending.outcome,
            failureClass: Option.getOrElse(ending.failure, () => "none"),
            confirmed: run.confirmed,
          })
        );
      });

      const tell = (
        threadId: ThreadId,
        command: RecordHandStop | RecordHandLink | CloseHandRun,
        commandId: Option.Option<string>
      ) =>
        domain
          .run(
            Effect.gen(function* () {
              const threads = yield* Thread;

              yield* threads.send(
                command,
                Option.match(commandId, {
                  onNone: () => ({}),
                  onSome: (id) => ({ commandId: id }),
                })
              );
            })
          )
          .pipe(
            Effect.catchTags({
              CommandIdReused: () =>
                Effect.logDebug("the brain recorded this already"),
              ThreadNotFound: () =>
                Effect.logWarning("a hand ran for a thread that is gone").pipe(
                  Effect.annotateLogs({ threadId })
                ),
            })
          );

      const tellStop = (threadId: ThreadId, run: Run) =>
        run.stop === null || run.settled
          ? Effect.void
          : tell(
              threadId,
              new RecordHandStop({ threadId, runId: runIdOf(run) }),
              Option.none()
            );

      const tellLink = (
        threadId: ThreadId,
        runId: RunId,
        lost: Option.Option<LostLink>
      ) =>
        tell(
          threadId,
          new RecordHandLink({ threadId, runId, lost }),
          Option.none()
        );

      const closeRun = Effect.fn("Hands.closeRun")(function* (
        threadId: ThreadId,
        run: Run
      ) {
        const runId = runIdOf(run);
        const correction = correctionOf(run);

        yield* tell(
          threadId,
          new CloseHandRun({
            threadId,
            runId,
            at: yield* DateTime.now,
            by: run.confirmed ? "hand" : "removal",
            correction,
          }),
          Option.some(`hand:${threadId}:${runId}:closed`)
        );
        yield* ledger.close(threadId, runId);
        yield* Effect.logInfo("hand run closed").pipe(
          Effect.annotateLogs({
            event: "hand.run_closed",
            threadId,
            runId,
            by: run.confirmed ? "hand" : "removal",
            corrected: Option.isSome(correction),
          })
        );
      });

      const runNow = Effect.fnUntraced(function* (
        threadId: ThreadId,
        runId: RunId
      ) {
        const { runs } = yield* ledger.threadOf(threadId);

        return Option.fromUndefinedOr(runs.find((one) => one.runId === runId));
      });

      const toldByThisBrain = Effect.fnUntraced(function* (line: JournalLine) {
        const { event } = line;

        if (event.type !== "ended" || Option.isNone(event.holder)) {
          return line;
        }

        const holder = decodeThreadId(event.holder.value);
        const title = Option.isSome(holder)
          ? shownTitleOf(yield* threadNow(holder.value))
          : Option.none();

        return { ...line, event: withHolderNamed(event, title) };
      });

      const readLine = Effect.fnUntraced(function* (
        { threadId, place }: HandThread,
        runId: RunId,
        line: HandLine,
        wake: Queue.Queue<true>
      ) {
        switch (line.type) {
          case "event": {
            const taken = yield* ledger.take(
              threadId,
              runId,
              yield* toldByThisBrain(line),
              yield* machineOf(place.hand)
            );

            if (taken === "gap") {
              return yield* brokenBy("it skipped part of what the agent did");
            }

            if (changesDuties(line.event)) {
              yield* Queue.offer(wake, true);
            }

            return "more";
          }
          case "absent": {
            const run = yield* runNow(threadId, runId);

            if (Option.isSome(run)) {
              yield* ledger.end(
                threadId,
                runId,
                noRecordEnding(
                  yield* machineOf(place.hand),
                  run.value,
                  line.clear
                ),
                line.clear
              );

              if (run.value.settled && !line.clear) {
                return yield* brokenBy(
                  "it could not end all that is left of a run"
                );
              }
            }

            return "done";
          }
          case "over": {
            const run = yield* runNow(threadId, runId);

            return Option.exists(run, ({ confirmed }) => !confirmed)
              ? yield* brokenBy("it says the run is over but not how it ended")
              : "done";
          }
          case "broken": {
            return yield* brokenBy(`its program failed: ${line.message}`);
          }
          case "alive":
          case "hello": {
            return "more";
          }
          default: {
            return line satisfies never;
          }
        }
      });

      const readRun = Effect.fnUntraced(function* (
        thread: HandThread,
        runId: RunId,
        connection: HandConnection,
        trouble: Trouble,
        wake: Queue.Queue<true>
      ) {
        for (;;) {
          const line = yield* connection.next;

          if (trouble.link !== "heard") {
            yield* tellLink(
              thread.threadId,
              RunId.make(trouble.run),
              Option.none()
            );
            trouble.link = "heard";
          }

          if ((yield* readLine(thread, runId, line, wake)) !== "more") {
            return;
          }

          trouble.tries = 0;
          trouble.heardAt = yield* Clock.currentTimeMillis;
        }
      });

      const requestApproval = Effect.fnUntraced(function* (
        threadId: ThreadId,
        ask: Run["asks"][number]
      ) {
        yield* approvals
          .request({
            approvalId: ApprovalId.make(ask.approvalId),
            threadId,
            toolName: ask.tool,
            action: ask.tool === HAND_COMMAND_TOOL ? "execute" : "edit",
            summary: ask.summary,
            taskId: 0,
          })
          .pipe(
            Effect.catchIf(
              (failed) => !failed.retryable,
              () =>
                Effect.andThen(
                  Effect.logWarning(
                    "a hand asks for a thread this brain cannot ask about; stopping its run"
                  ).pipe(Effect.annotateLogs({ threadId })),
                  ledger.stop(threadId)
                )
            ),
            Effect.retry({ schedule: ASK_RETRY })
          );
      });

      const doDuties = Effect.fnUntraced(function* (
        threadId: ThreadId,
        runId: RunId,
        connection: HandConnection,
        done: Set<string>
      ) {
        const once = <E>(key: string, act: Effect.Effect<unknown, E>) =>
          done.has(key)
            ? Effect.void
            : Effect.andThen(
                act,
                Effect.sync(() => {
                  done.add(key);
                })
              );
        const found = yield* runNow(threadId, runId);

        if (Option.isNone(found)) {
          return;
        }

        const run = found.value;

        if (run.stop !== null || run.settled) {
          yield* once("tell-stop", tellStop(threadId, run));
          yield* once("stop", connection.send({ type: "stop" }));

          return;
        }

        for (const ask of run.asks) {
          if (!ask.open) {
            yield* once(`withdraw:${ask.ask}`, cancelAsks([ask], "superseded"));
          } else if (ask.decision === null) {
            yield* once(`request:${ask.ask}`, requestApproval(threadId, ask));
          } else {
            yield* once(
              `answer:${ask.ask}`,
              connection.send({
                type: "answer",
                ask: ask.ask,
                accept: ask.decision,
              })
            );
          }
        }
      });

      const takeUp = Effect.fnUntraced(function* (
        { threadId, place }: HandThread,
        followed: Run,
        config: HandConfig,
        connection: HandConnection
      ) {
        const runId = runIdOf(followed);

        if (followed.asked) {
          yield* connection.send({
            type: "attach",
            thread: threadId,
            run: runId,
            cursor: followed.cursor,
          });

          return true;
        }

        if (!(yield* ledger.ask(threadId, runId))) {
          return false;
        }

        const asked = yield* runNow(threadId, runId);

        yield* connection.send({
          type: "start",
          thread: threadId,
          run: runId,
          agent: config.agent,
          folder: place.folder,
          text: followed.text,
          session: Option.fromNullOr(followed.session),
          policy: asked.pipe(
            Option.flatMap((run) => decodePolicy(run.policy)),
            Option.getOrElse(() => "untrusted" as const)
          ),
        });

        return true;
      });

      const connectTo = Effect.fnUntraced(function* (hand: HandName) {
        const state = yield* registry.find(hand);

        if (state._tag === "Removed") {
          return yield* new HandLinkFailed({
            reason: "removed",
            detail: `${machineText(hand, Option.some(state.title))} was removed from this brain.`,
          });
        }

        if (state._tag !== "Registered") {
          return yield* new HandLinkFailed({
            reason: "unregistered",
            detail: `${hand} is not registered under Machines in Settings.`,
          });
        }

        const config = handConfigOf(state);

        return { config, connection: yield* link.connect(config) };
      });

      const follow = Effect.fn("Hands.follow")(function* (
        thread: HandThread,
        followed: Run,
        trouble: Trouble,
        wake: Queue.Queue<true>
      ) {
        const { threadId, place } = thread;
        const runId = runIdOf(followed);
        const { config, connection } = yield* connectTo(place.hand);

        yield* Effect.logInfo("hand connected").pipe(
          Effect.annotateLogs({
            event: "hand.connected",
            threadId,
            runId,
            hand: place.hand,
            attached: followed.asked,
            cursor: followed.cursor,
          })
        );

        if (!(yield* takeUp(thread, followed, config, connection))) {
          return;
        }

        const done = new Set<string>();

        yield* Queue.offer(wake, true);
        yield* Effect.raceFirst(
          readRun(thread, runId, connection, trouble, wake),
          Effect.forever(
            Effect.andThen(
              Queue.take(wake),
              doDuties(threadId, runId, connection, done)
            )
          )
        );
      }, Effect.scoped);

      const tellLost = Effect.fnUntraced(function* (
        { threadId, place }: HandThread,
        run: Run,
        detail: string,
        trouble: Trouble
      ) {
        const runId = runIdOf(run);

        yield* ledger.outage(
          threadId,
          runId,
          detail,
          yield* machineOf(place.hand)
        );
        yield* tellStop(threadId, run);
        yield* tellLink(
          threadId,
          runId,
          Option.some({
            since: DateTime.makeUnsafe(trouble.heardAt),
            detail: cutText(detail.trim(), LINK_DETAIL_KEPT),
            asked: run.asked,
          })
        ).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              trouble.link = "lost";
            })
          )
        );
      });

      const tellSilence = Effect.fnUntraced(function* (
        thread: HandThread,
        waiting: Run,
        trouble: Trouble
      ) {
        const limit = Duration.toMillis(patience.notice);

        while (trouble.link !== "lost") {
          const left =
            trouble.heardAt + limit - (yield* Clock.currentTimeMillis);

          if (left > 0) {
            yield* Effect.sleep(Duration.millis(left));
          } else {
            const run = yield* runNow(thread.threadId, runIdOf(waiting));

            if (
              Option.isNone(run) ||
              !isOpenRun(run.value) ||
              run.value.ending !== null
            ) {
              return;
            }

            yield* tellLost(
              thread,
              run.value,
              `nothing was heard from it for ${Duration.format(patience.notice)}`,
              trouble
            );
          }
        }
      });

      const linkFailed = Effect.fn("Hands.linkFailed")(function* (
        thread: HandThread,
        followed: Run,
        failed: HandLinkFailed,
        trouble: Trouble,
        wake: Queue.Queue<true>
      ) {
        const { threadId, place } = thread;
        const runId = runIdOf(followed);
        const now = yield* Clock.currentTimeMillis;
        const run = Option.getOrElse(
          yield* runNow(threadId, runId),
          () => followed
        );
        const quietFor = now - trouble.heardAt;

        trouble.tries += 1;
        yield* Effect.logWarning("the connection to a hand failed").pipe(
          Effect.annotateLogs({
            event: "hand.link_failed",
            threadId,
            runId,
            hand: place.hand,
            reason: failed.reason,
            detail: failed.detail,
            tries: trouble.tries,
          })
        );

        if (run.ending !== null && !run.settled) {
          return;
        }

        if (run.settled && failed.reason === "removed") {
          yield* ledger.abandon(threadId, yield* machineOf(place.hand));

          return;
        }

        if (run.settled) {
          yield* wakeWithin(wake, patience.leftoverRetry);

          return;
        }

        const limit = run.asked ? patience.lost : patience.unstarted;
        const hopeless =
          (failed.reason === "unregistered" || failed.reason === "removed") &&
          !run.asked;

        const machine = yield* machineOf(place.hand);

        if (hopeless || quietFor >= Duration.toMillis(limit)) {
          yield* ledger.end(
            threadId,
            runId,
            run.asked
              ? lostEnding(machine, run)
              : unstartedEnding(machine, failed.detail),
            !run.asked
          );

          return;
        }

        if (
          run.stop !== null ||
          trouble.tries >= NOTICE_AFTER_TRIES ||
          quietFor >= Duration.toMillis(patience.notice)
        ) {
          yield* tellLost(thread, run, failed.detail, trouble);
        }

        yield* wakeWithin(
          wake,
          Duration.min(
            Duration.times(patience.retryBase, 2 ** (trouble.tries - 1)),
            patience.retryCap
          )
        );
      });

      const advance = Effect.fnUntraced(function* (
        threadId: ThreadId,
        trouble: Trouble,
        wake: Queue.Queue<true>
      ) {
        const thread = yield* ledger.threadOf(threadId);
        const step = nextStepOf(thread.runs);

        switch (step._tag) {
          case "Record": {
            yield* recordEnding(threadId, step.run, step.ending);
            break;
          }
          case "Close": {
            yield* closeRun(threadId, step.run);
            break;
          }
          case "Drop": {
            yield* ledger.end(
              threadId,
              runIdOf(step.run),
              {
                known: "never_started",
                outcome: "stopped",
                failure: Option.none(),
                detail: `Stopped before Cairn asked ${yield* machineOf(thread.place.hand)} for it. Nothing was started there.`,
              },
              true
            );
            break;
          }
          case "Follow": {
            const { run, waiting } = step;

            if (trouble.run !== waiting.runId) {
              trouble.run = waiting.runId;
              trouble.tries = 0;
              trouble.heardAt = yield* Clock.currentTimeMillis;
              trouble.link = "untold";
            }

            if (!waiting.settled) {
              yield* record(threadId, runIdOf(waiting), "started", {
                _tag: "Started",
                at: yield* DateTime.now,
              });
            }

            yield* Effect.raceFirst(
              follow(thread, run, trouble, wake),
              Effect.andThen(
                tellSilence(thread, waiting, trouble),
                Effect.never
              )
            ).pipe(
              Effect.catchTag("HandLinkFailed", (failed) =>
                linkFailed(thread, waiting, failed, trouble, wake)
              )
            );
            break;
          }
          case "Idle": {
            yield* Queue.take(wake);
            break;
          }
          default: {
            step satisfies never;
          }
        }
      });

      const work = (threadId: ThreadId, wake: Queue.Queue<true>) => {
        const trouble: Trouble = {
          tries: 0,
          heardAt: 0,
          run: "",
          link: "untold",
        };

        return advance(threadId, trouble, wake).pipe(
          Effect.catchCause((cause) =>
            isGone(cause)
              ? Effect.interrupt
              : Effect.andThen(
                  Effect.logWarning(
                    "a hand thread's worker failed; trying again",
                    cause
                  ).pipe(Effect.annotateLogs({ threadId })),
                  wakeWithin(wake, patience.retryCap)
                )
          ),
          Effect.forever
        );
      };

      const poke = Effect.fnUntraced(function* (threadId: ThreadId) {
        const wake = yield* wakeOf(threadId);

        yield* Queue.offer(wake, true);
        yield* FiberMap.run(workers, threadId, work(threadId, wake), {
          onlyIfMissing: true,
        });
      });

      const send = Effect.fn("Hands.send")(function* (message: HandMessage) {
        const admission = yield* admissions.withPermits(1)(
          Effect.gen(function* () {
            const { place, runs } = yield* ledger.threadOf(message.threadId);
            const known = runs.some(
              ({ requestId }) => requestId === message.requestId
            );
            const machine = yield* registry.find(place.hand);

            return known || machine._tag === "Registered"
              ? yield* ledger.admit(message)
              : ({ outcome: "removed" } satisfies HandSending);
          })
        );

        yield* poke(message.threadId);

        return admission;
      });

      const machines = domain
        .run(
          Effect.gen(function* () {
            const view = yield* MachinesView;

            return yield* view.get(BRAIN_KEY);
          })
        )
        .pipe(Effect.orDie);

      const isStartingThere = Effect.fnUntraced(function* (threadId: ThreadId) {
        const state = yield* threadNow(threadId);

        return (
          state._tag === "Thread" &&
          (state.run.activity === "preparing" ||
            state.run.activity === "working" ||
            (state.run.activity === "idle" && Option.isNone(state.run.runId)))
        );
      });

      const heldInLedger = Effect.fnUntraced(function* (hand: HandName) {
        const threads = yield* Effect.forEach(
          yield* ledger.unfinished,
          (threadId) =>
            ledger.threadOf(threadId).pipe(
              Effect.map((thread) => [thread]),
              Effect.catchTag(["ThreadNotOpen", "NotOnHand"], () =>
                Effect.succeed([])
              )
            )
        );

        return threads.flat().filter(({ place }) => place.hand === hand);
      });

      const holdsOn = Effect.fn("Hands.holdsOn")(function* (hand: HandName) {
        const held = yield* heldInLedger(hand);
        const shown = Option.match(yield* machines, {
          onNone: () => [],
          onSome: (view) => threadsHolding(view, hand).working,
        });
        const starting = yield* Effect.filter(
          new Set([
            ...shown,
            ...[...placed].flatMap(([threadId, there]) =>
              there.hand === hand ? [threadId] : []
            ),
          ]),
          isStartingThere
        );
        const open = new Set([
          ...held
            .filter(({ runs }) => runs.some(isOpenRun))
            .map(({ threadId }) => threadId),
          ...starting,
        ]);

        for (const [threadId, there] of placed) {
          if (there.hand === hand && !open.has(threadId)) {
            placed.delete(threadId);
          }
        }

        return {
          open: [...open],
          unconfirmed: held
            .map(({ threadId }) => threadId)
            .filter((threadId) => !open.has(threadId)),
        } satisfies HandHolds;
      });

      const whileIdle = <A, E>(hand: HandName, change: Effect.Effect<A, E>) =>
        admissions.withPermits(1)(
          Effect.gen(function* () {
            const holds = yield* holdsOn(hand);

            return holds.open.length + holds.unconfirmed.length === 0
              ? yield* change
              : yield* busyWith(hand, holds);
          })
        );

      const removing = <A, E>(hand: HandName, remove: Effect.Effect<A, E>) =>
        admissions.withPermits(1)(
          Effect.gen(function* () {
            const holds = yield* holdsOn(hand);

            if (holds.open.length > 0) {
              return yield* busyWith(hand, holds);
            }

            const removed = yield* remove;
            const machine = yield* machineOf(hand);

            yield* Effect.forEach(
              holds.unconfirmed,
              (threadId) =>
                FiberMap.remove(workers, threadId).pipe(
                  Effect.andThen(ledger.abandon(threadId, machine)),
                  Effect.andThen(poke(threadId))
                ),
              { discard: true }
            );

            return removed;
          })
        );

      const workingIn = Effect.fn("Hands.workingIn")(function* ({
        hand,
        folder,
      }: HandFolder) {
        const held = yield* heldInLedger(hand);
        const shown = Option.match(yield* machines, {
          onNone: () => [],
          onSome: ({ threads }) =>
            threads.filter(
              (line) =>
                line.hand === hand && line.folder === folder && line.working
            ),
        });
        const starting = yield* Effect.filter(
          new Set([
            ...shown.map(({ threadId }) => threadId),
            ...[...placed].flatMap(([threadId, there]) =>
              there.hand === hand && there.folder === folder ? [threadId] : []
            ),
          ]),
          isStartingThere
        );

        return [
          ...new Set([
            ...held.flatMap(({ threadId, place, runs }) =>
              place.folder === folder && runs.some(isOpenRun) ? [threadId] : []
            ),
            ...starting,
          ]),
        ];
      });

      const placing = <A, E>(
        threadId: ThreadId,
        place: HandFolder,
        checked: HandConfig,
        start: Effect.Effect<A, E>
      ) =>
        admissions.withPermits(1)(
          Effect.gen(function* () {
            const { hand, folder } = place;
            const state = yield* registry.find(hand);

            if (
              state._tag !== "Registered" ||
              !sameHandConfig(handConfigOf(state), checked)
            ) {
              return yield* new HandMoved({ hand });
            }

            const threadIds = (yield* workingIn(place)).filter(
              (working) => working !== threadId
            );

            if (threadIds.length > 0) {
              return yield* new HandFolderBusy({ folder, threadIds });
            }

            const done = yield* start;

            placed.set(threadId, place);

            return done;
          })
        );

      const stop = Effect.fn("Hands.stop")(function* (threadId: ThreadId) {
        yield* ledger.stop(threadId);
        yield* poke(threadId);
      });

      const setPermissions = Effect.fn("Hands.setPermissions")(function* (
        choice: PermissionsChoice
      ) {
        const { place } = yield* ledger.threadOf(choice.threadId);

        yield* ledger.setPermissions(choice, yield* machineOf(place.hand));
        yield* poke(choice.threadId);
      });

      const decide = Effect.fn("Hands.decide")(function* (
        threadId: ThreadId,
        approvalId: ApprovalId,
        answer: AskAnswer
      ) {
        const outcome = yield* ledger.decide(threadId, approvalId, answer);

        yield* poke(threadId);

        return outcome;
      });

      const resume = ledger.unfinished.pipe(
        Effect.tap((threadIds) =>
          Effect.logInfo("resuming hand threads").pipe(
            Effect.annotateLogs({
              event: "hand.resume",
              threads: threadIds.length,
            })
          )
        ),
        Effect.flatMap((threadIds) =>
          Effect.forEach(threadIds, poke, { discard: true })
        ),
        Effect.retry(watchRetrySchedule),
        Effect.orDie
      );

      return Hands.of({
        whileIdle,
        removing,
        placing,
        open: (opening) => ledger.open(opening),
        threadOf: (threadId) => ledger.threadOf(threadId),
        send,
        stop,
        setPermissions,
        decide,
        outcomeOf: (threadId, runId) => ledger.outcomeOf(threadId, runId),
        resume,
      });
    })
  );

  static readonly layer = Hands.layerNoDeps.pipe(
    Layer.provide(
      Layer.mergeAll(HandLedger.layer, HandLink.layer, HandRegistry.layer)
    )
  );
}
