import { Approval, CancelApproval } from "@cairn/domain/aggregates/Approval";
import type { CancelReason } from "@cairn/domain/aggregates/Approval";
import { RecordRunState, Thread } from "@cairn/domain/aggregates/Thread";
import type { RunReport } from "@cairn/domain/aggregates/Thread";
import { ApprovalId, RunId } from "@cairn/domain/Ids";
import type { ThreadId } from "@cairn/domain/Ids";
import type {
  ApprovalSignalOutcome,
  HandOpening,
  PermissionsChoice,
  RunOutcomeSummary,
} from "@cairn/domain/Ports";
import { HAND_COMMAND_TOOL, HandName } from "@cairn/domain/Types";
import type { SpendReceipt } from "@cairn/domain/Types";
import { HandLedger, isOpenRun } from "@cairn/harness/hands/HandLedger";
import type {
  HandAdmission,
  HandLedgerError,
  HandMessage,
  HandThread,
} from "@cairn/harness/hands/HandLedger";
import {
  runEndingOf,
  runTokensOf,
  unknownDetail,
} from "@cairn/harness/hands/HandRun";
import type { HandRunState, RunEnding } from "@cairn/harness/hands/HandRun";
import { AgentPolicy } from "@cairn/harness/hands/HandWire";
import type { HandEvent, HandLine } from "@cairn/harness/hands/HandWire";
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
} from "effect";

import { BrainConfig } from "../config/BrainConfig.ts";
import type { HandConfig } from "../config/BrainConfig.ts";
import { DomainAccess } from "../model/DomainAccess.ts";
import { watchRetrySchedule } from "../ops/Supervise.ts";
import { HandLink, HandLinkFailed } from "./HandLink.ts";
import type { HandConnection } from "./HandLink.ts";

export interface HandPatienceLimits {
  readonly unstarted: Duration.Duration;
  readonly lost: Duration.Duration;
  readonly retryBase: Duration.Duration;
  readonly retryCap: Duration.Duration;
  readonly leftoverRetry: Duration.Duration;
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
    }),
  }
) {}

type Run = Readonly<HandRunState>;

type Step =
  | { readonly _tag: "Record"; readonly run: Run; readonly ending: RunEnding }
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

  const open = runs.find(isOpenRun);

  if (open !== undefined && !open.asked && open.stop !== null) {
    return { _tag: "Drop", run: open };
  }

  const leftover = runs.find((run) => run.settled && !run.confirmed);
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

const decodePolicy = Schema.decodeUnknownOption(AgentPolicy);

const lostEnding = (hand: HandName, run: Run): RunEnding => ({
  outcome: "failed",
  failure: Option.some("unknown"),
  detail: unknownDetail(
    [
      `${hand} has not answered for too long, so Cairn cannot say how far the work got. It may have gone on there, and it may still be going on.`,
      run.stop === null
        ? ""
        : `A stop was asked for, and ${hand} never confirmed it.`,
      `Cairn does not start this work again by itself. When ${hand} answers, Cairn stops what is left of this run and adds what it did to the transcript.`,
    ]
      .filter((text) => text !== "")
      .join(" ")
  ),
});

const unstartedEnding = (hand: HandName, detail: string): RunEnding => ({
  outcome: "failed",
  failure: Option.some("transport_error"),
  detail: `Cairn could not reach ${hand}, so nothing was started there. ${detail}`,
});

const noRecordEnding = (
  hand: HandName,
  run: Run,
  clear: boolean
): RunEnding => ({
  outcome: "failed",
  failure: Option.some("unknown"),
  detail: unknownDetail(
    [
      `${hand} has no whole record of this run, though Cairn asked for it. Some, all or none of the work may have happened.`,
      clear
        ? `No known process of it remains there, and ${hand} will not start it any more.`
        : `${hand} could not end all that is left of it, so it may still be going on there. Cairn keeps trying.`,
      run.stop === null
        ? ""
        : `A stop was asked for, and ${hand} cannot confirm it.`,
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
}

const NOTICE_AFTER_TRIES = 4;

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

export class Hands extends Context.Service<
  Hands,
  {
    readonly names: ReadonlyArray<HandName>;
    open(opening: HandOpening): Effect.Effect<void, HandLedgerError>;
    threadOf(threadId: ThreadId): Effect.Effect<HandThread, HandLedgerError>;
    send(message: HandMessage): Effect.Effect<HandAdmission, HandLedgerError>;
    stop(threadId: ThreadId): Effect.Effect<void, HandLedgerError>;
    setPermissions(
      choice: PermissionsChoice
    ): Effect.Effect<void, HandLedgerError>;
    decide(
      threadId: ThreadId,
      approvalId: ApprovalId,
      accept: boolean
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
      const { hands: configured } = yield* BrainConfig;
      const ledger = yield* HandLedger;
      const link = yield* HandLink;
      const domain = yield* DomainAccess;
      const approvals = yield* ApprovalRequester;
      const patience = yield* HandPatience;
      const workers = yield* FiberMap.make<ThreadId>();
      const wakes = new Map<ThreadId, Queue.Queue<true>>();

      const configOf = (hand: HandName): Option.Option<HandConfig> =>
        Option.fromUndefinedOr(configured[hand]);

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
          _tag: "Settled",
          at: yield* DateTime.now,
          outcome: ending.outcome,
          errorClass: ending.failure,
          errorDetail: Option.some(ending.detail.slice(0, 500)).pipe(
            Option.filter(() => ending.outcome !== "completed")
          ),
          receipt: receiptOf(run),
          continuedBy: Option.none(),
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

      const runNow = Effect.fnUntraced(function* (
        threadId: ThreadId,
        runId: RunId
      ) {
        const { runs } = yield* ledger.threadOf(threadId);

        return Option.fromUndefinedOr(runs.find((one) => one.runId === runId));
      });

      const readLine = Effect.fnUntraced(function* (
        { threadId, place }: HandThread,
        runId: RunId,
        line: HandLine,
        wake: Queue.Queue<true>
      ) {
        switch (line.type) {
          case "event": {
            if ((yield* ledger.take(threadId, runId, line)) === "gap") {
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
                noRecordEnding(place.hand, run.value, line.clear),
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
        while (
          (yield* readLine(thread, runId, yield* connection.next, wake)) ===
          "more"
        ) {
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
        const config = configOf(hand);

        if (Option.isNone(config)) {
          return yield* new HandLinkFailed({
            reason: "unreachable",
            detail: `this brain's configuration names no hand ${hand}`,
          });
        }

        return {
          config: config.value,
          connection: yield* link.connect(config.value),
        };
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

        if (run.settled) {
          yield* wakeWithin(wake, patience.leftoverRetry);

          return;
        }

        const limit = run.asked ? patience.lost : patience.unstarted;

        if (quietFor >= Duration.toMillis(limit)) {
          yield* ledger.end(
            threadId,
            runId,
            run.asked
              ? lostEnding(place.hand, run)
              : unstartedEnding(place.hand, failed.detail),
            !run.asked
          );

          return;
        }

        if (run.stop !== null || trouble.tries >= NOTICE_AFTER_TRIES) {
          yield* ledger.outage(threadId, runId, failed.detail);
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
          case "Drop": {
            yield* ledger.end(
              threadId,
              runIdOf(step.run),
              {
                outcome: "stopped",
                failure: Option.none(),
                detail: `Stopped before Cairn asked ${thread.place.hand} for it. Nothing was started there.`,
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
            }

            if (!waiting.settled) {
              yield* record(threadId, runIdOf(waiting), "started", {
                _tag: "Started",
                at: yield* DateTime.now,
              });
            }

            yield* follow(thread, run, trouble, wake).pipe(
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
        const trouble: Trouble = { tries: 0, heardAt: 0, run: "" };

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
        const admission = yield* ledger.admit(message);

        yield* poke(message.threadId);

        return admission;
      });

      const stop = Effect.fn("Hands.stop")(function* (threadId: ThreadId) {
        yield* ledger.stop(threadId);
        yield* poke(threadId);
      });

      const setPermissions = Effect.fn("Hands.setPermissions")(function* (
        choice: PermissionsChoice
      ) {
        yield* ledger.setPermissions(choice);
        yield* poke(choice.threadId);
      });

      const decide = Effect.fn("Hands.decide")(function* (
        threadId: ThreadId,
        approvalId: ApprovalId,
        accept: boolean
      ) {
        const outcome = yield* ledger.decide(threadId, approvalId, accept);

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
        names: Object.keys(configured).map((name) => HandName.make(name)),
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
    Layer.provide(Layer.mergeAll(HandLedger.layer, HandLink.layer))
  );
}
