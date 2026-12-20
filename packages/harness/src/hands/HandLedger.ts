import type { ApprovalId, RunId } from "@cairn/domain/Ids";
import { ThreadId } from "@cairn/domain/Ids";
import { NO_RUN_OUTCOME } from "@cairn/domain/Ports";
import type {
  ApprovalSignalOutcome,
  HandOpening,
  PermissionsChoice,
  RequestId,
  RunOutcomeSummary,
} from "@cairn/domain/Ports";
import { HandFolder, isReadOnlyMode } from "@cairn/domain/Types";
import type { PermissionMode } from "@cairn/domain/Types";
import type { JsonValue } from "@earendil-works/chord/json";
import { defineDoc } from "@earendil-works/pi-durable";
import type {
  ConversationId,
  JsonObject,
  Tx,
} from "@earendil-works/pi-durable";
import {
  Clock,
  Context,
  Effect,
  Layer,
  Option,
  Predicate,
  Schema,
  Semaphore,
} from "effect";

import { durable } from "../pi/Durable.ts";
import type { PiDurableError } from "../pi/Durable.ts";
import { bindThread, PiHarness } from "../pi/PiHarness.ts";
import type { ThreadNotOpen } from "../pi/PiHarness.ts";
import { bindingOf, readThreadBinding, ThreadDoc } from "../pi/ThreadDoc.ts";
import {
  abandonedNotice,
  agentPolicyOf,
  applyLine,
  endHere,
  forgetOldEvidence,
  handRunId,
  messageEntry,
  migrateHandRuns,
  newHandRun,
  noticeEntry,
  outageNotice,
  outcomeOfRun,
  STOP_ASKED,
  STOP_READ_ONLY,
} from "./HandRun.ts";
import type {
  AskAnswer,
  HandRunState,
  HandSender,
  RunEnding,
} from "./HandRun.ts";
import type { JournalLine } from "./HandWire.ts";

export type HandDocState = JsonObject & {
  hand: string | null;
  folder: string | null;
  runs: Array<HandRunState>;
};

const storedText = (value: JsonValue | undefined): string | null =>
  Predicate.isString(value) ? value : null;

export const migrateHandDoc = (value: JsonObject): HandDocState => ({
  hand: storedText(value.hand),
  folder: storedText(value.folder),
  runs: migrateHandRuns(value.runs),
});

export const HandDoc = defineDoc<HandDocState>({
  kind: "cairn.hand",
  version: 2,
  scope: "conversation",
  history: "latest",
  fork: "initial",
  initial: () => ({ hand: null, folder: null, runs: [] }),
  migrate: migrateHandDoc,
  checkpointWhen: (_value, _ops, { deltasSinceBase }) => deltasSinceBase >= 64,
});

export type HandIndexState = JsonObject & {
  items: Record<string, boolean>;
};

export const HandIndexDoc = defineDoc<HandIndexState>({
  kind: "cairn.hand-index",
  version: 1,
  scope: "session",
  initial: () => ({ items: {} }),
  checkpointWhen: (_value, _ops, { deltasSinceBase }) => deltasSinceBase >= 64,
});

export class NotOnHand extends Schema.TaggedError<NotOnHand>()("NotOnHand", {
  threadId: ThreadId,
  message: Schema.String,
}) {}

export type HandLedgerError = PiDurableError | ThreadNotOpen | NotOnHand;

export interface HandMessage {
  readonly threadId: ThreadId;
  readonly requestId: RequestId;
  readonly text: string;
  readonly from: HandSender;
}

export interface HandAdmission {
  readonly outcome: "admitted" | "known" | "busy" | "read_only";
  readonly runId: Option.Option<RunId>;
  readonly resumes: boolean;
}

export interface HandThread {
  readonly threadId: ThreadId;
  readonly place: HandFolder;
  readonly mode: PermissionMode;
  readonly runs: ReadonlyArray<Readonly<HandRunState>>;
}

export const isOpenRun = (run: Readonly<HandRunState>): boolean => !run.settled;

const isDone = (run: Readonly<HandRunState>): boolean =>
  run.settled && run.closed;

export const isLeftover = (run: Readonly<HandRunState>): boolean =>
  run.settled && !run.confirmed && !run.abandoned;

const notOnHand = (threadId: ThreadId) =>
  new NotOnHand({
    threadId,
    message: "This thread does not run on a hand.",
  });

const decodePlace = Schema.decodeUnknownOption(HandFolder);

const placeOf = (state: Readonly<HandDocState>): Option.Option<HandFolder> =>
  decodePlace({ _tag: "HandFolder", hand: state.hand, folder: state.folder });

const decodeThreadId = Schema.decodeUnknownOption(ThreadId);

const modeIn = async (
  tx: Tx,
  conversationId: ConversationId
): Promise<PermissionMode> =>
  bindingOf(await tx.doc(ThreadDoc, conversationId)).permissions.mode;

const runIn = (
  state: HandDocState,
  runId: RunId
): Option.Option<HandRunState> =>
  Option.fromUndefinedOr(state.runs.find((run) => run.runId === runId));

const leaveIndexWhenDone = async (
  tx: Tx,
  state: HandDocState,
  threadId: ThreadId
): Promise<void> => {
  if (state.runs.every(isDone)) {
    const index = await tx.doc(HandIndexDoc);

    index.items[threadId] = false;
  }
};

export class HandLedger extends Context.Service<
  HandLedger,
  {
    open(opening: HandOpening): Effect.Effect<void, HandLedgerError>;
    threadOf(threadId: ThreadId): Effect.Effect<HandThread, HandLedgerError>;
    readonly unfinished: Effect.Effect<ReadonlyArray<ThreadId>, PiDurableError>;
    admit(message: HandMessage): Effect.Effect<HandAdmission, HandLedgerError>;
    ask(
      threadId: ThreadId,
      runId: RunId
    ): Effect.Effect<boolean, HandLedgerError>;
    take(
      threadId: ThreadId,
      runId: RunId,
      line: JournalLine,
      machine: string
    ): Effect.Effect<"applied" | "known" | "gap", HandLedgerError>;
    decide(
      threadId: ThreadId,
      approvalId: ApprovalId,
      answer: AskAnswer
    ): Effect.Effect<ApprovalSignalOutcome, HandLedgerError>;
    stop(threadId: ThreadId): Effect.Effect<boolean, HandLedgerError>;
    setPermissions(
      choice: PermissionsChoice,
      machine: string
    ): Effect.Effect<void, HandLedgerError>;
    end(
      threadId: ThreadId,
      runId: RunId,
      ending: RunEnding,
      confirmed: boolean
    ): Effect.Effect<void, HandLedgerError>;
    outage(
      threadId: ThreadId,
      runId: RunId,
      detail: string,
      machine: string
    ): Effect.Effect<void, HandLedgerError>;
    settle(
      threadId: ThreadId,
      runId: RunId
    ): Effect.Effect<void, HandLedgerError>;
    close(
      threadId: ThreadId,
      runId: RunId
    ): Effect.Effect<void, HandLedgerError>;
    abandon(
      threadId: ThreadId,
      machine: string
    ): Effect.Effect<boolean, HandLedgerError>;
    outcomeOf(
      threadId: ThreadId,
      runId: RunId
    ): Effect.Effect<RunOutcomeSummary, HandLedgerError>;
  }
>()("cairn/harness/hands/HandLedger") {
  static readonly layer = Layer.effect(
    HandLedger,
    Effect.gen(function* () {
      const pi = yield* PiHarness;
      const { harness } = pi;
      const opening = yield* Semaphore.make(1);

      const change = <A>(
        operation: string,
        threadId: ThreadId,
        edit: (
          tx: Tx,
          state: HandDocState,
          conversationId: ConversationId,
          now: number
        ) => A | Promise<A>
      ) =>
        Effect.gen(function* () {
          const conversationId = yield* pi.conversationOf(threadId);
          const now = yield* Clock.currentTimeMillis;

          return yield* durable(
            operation,
            async (context) =>
              await harness.commit(
                async (tx) =>
                  await edit(
                    tx,
                    await tx.doc(HandDoc, conversationId),
                    conversationId,
                    now
                  ),
                context
              )
          );
        });

      const open = Effect.fn("HandLedger.open")(
        function* (spec: HandOpening) {
          const { threadId, place } = spec;
          const bound = {
            threadId,
            role: spec.role,
            origin: Option.none(),
            projectTitle: spec.projectTitle,
            permissions: spec.permissions,
          };
          const bind = async (tx: Tx, conversationId: ConversationId) => {
            const state = await tx.doc(HandDoc, conversationId);

            await bindThread(bound)(tx, conversationId);
            state.hand = place.hand;
            state.folder = place.folder;
          };
          const existing = yield* Effect.option(pi.conversationOf(threadId));

          yield* durable("open-hand-thread", async (context) => {
            if (Option.isSome(existing)) {
              await harness.commit(async (tx) => {
                await bind(tx, existing.value);
              }, context);

              return;
            }

            await harness.createConversation(
              { ownership: { kind: "ownerless" }, init: bind },
              context
            );
          });
        },
        (effect) => opening.withPermits(1)(effect)
      );

      const threadOf = Effect.fn("HandLedger.threadOf")(function* (
        threadId: ThreadId
      ) {
        const conversationId = yield* pi.conversationOf(threadId);
        const found = yield* durable("hand-thread", async (context) => {
          const state = await harness.snapshot(
            HandDoc,
            conversationId,
            context
          );
          const { permissions } = await readThreadBinding(
            harness,
            conversationId,
            context
          );

          return { state, mode: permissions.mode };
        });
        const place = Option.flatMap(
          Option.fromUndefinedOr(found.state),
          placeOf
        );

        if (Option.isNone(place)) {
          return yield* notOnHand(threadId);
        }

        const thread: HandThread = {
          threadId,
          place: place.value,
          mode: found.mode,
          runs: found.state?.runs ?? [],
        };

        return thread;
      });

      const unfinished = durable("hand-index", async (context) => {
        const index = await harness.snapshot(HandIndexDoc, context);

        return Object.entries(index?.items ?? {}).flatMap(([id, held]) =>
          held ? Option.toArray(decodeThreadId(id)) : []
        );
      });

      const admit = Effect.fn("HandLedger.admit")(function* (
        message: HandMessage
      ) {
        const { threadId } = message;
        const admission = yield* change(
          "hand-admit",
          threadId,
          async (tx, state, conversationId, now): Promise<HandAdmission> => {
            const known = state.runs.find(
              (run) => run.requestId === message.requestId
            );
            const last = state.runs.at(-1);

            if (known !== undefined) {
              return {
                outcome: "known",
                runId: Option.some(handRunId(state.runs.indexOf(known) + 1)),
                resumes: known.session !== null,
              };
            }

            if (isReadOnlyMode(await modeIn(tx, conversationId))) {
              return {
                outcome: "read_only",
                runId: Option.none(),
                resumes: false,
              };
            }

            if (last !== undefined && isOpenRun(last)) {
              return {
                outcome: "busy",
                runId: Option.some(handRunId(state.runs.length)),
                resumes: false,
              };
            }

            const index = await tx.doc(HandIndexDoc);
            const number = state.runs.length + 1;
            const session = last?.session ?? null;

            index.items[threadId] = true;
            state.runs.push(
              newHandRun(number, message.requestId, message.text, {
                session,
                tokens: last?.tokens ?? last?.tokensBefore ?? null,
              })
            );
            forgetOldEvidence(state.runs);
            await tx.appendEntry(
              conversationId,
              messageEntry(message.from, message.text, message.requestId, now)
            );

            if (number > 1 && session === null) {
              await tx.appendEntry(
                conversationId,
                noticeEntry(
                  "No earlier run of this thread opened a session on the hand, so its agent starts now with only this message."
                )
              );
            }

            return {
              outcome: "admitted",
              runId: Option.some(handRunId(number)),
              resumes: session !== null,
            };
          }
        );

        yield* Effect.logInfo("hand message admission").pipe(
          Effect.annotateLogs({
            event: "hand.admission",
            threadId,
            runId: Option.getOrElse(admission.runId, () => ""),
            outcome: admission.outcome,
          })
        );

        return admission;
      });

      const ask = Effect.fn("HandLedger.ask")(function* (
        threadId: ThreadId,
        runId: RunId
      ) {
        return yield* change(
          "hand-ask",
          threadId,
          async (tx, state, conversationId) => {
            const run = runIn(state, runId);

            if (
              Option.isNone(run) ||
              run.value.asked ||
              run.value.ending !== null ||
              run.value.stop !== null
            ) {
              return false;
            }

            run.value.asked = true;
            run.value.policy = agentPolicyOf(await modeIn(tx, conversationId));

            return true;
          }
        );
      });

      const take = Effect.fn("HandLedger.take")(function* (
        threadId: ThreadId,
        runId: RunId,
        line: JournalLine,
        machine: string
      ) {
        return yield* change(
          "hand-take",
          threadId,
          async (tx, state, conversationId, now) => {
            const run = runIn(state, runId);
            const place = placeOf(state);

            if (Option.isNone(run) || Option.isNone(place)) {
              return "known";
            }

            const result = applyLine(run.value, line, {
              threadId,
              place: place.value,
              machine,
              mode: await modeIn(tx, conversationId),
              now,
            });

            if (result.taken === "applied") {
              for (const entry of result.entries) {
                // oxlint-disable-next-line eslint/no-await-in-loop
                await tx.appendEntry(conversationId, entry);
              }

              await leaveIndexWhenDone(tx, state, threadId);
            }

            return result.taken;
          }
        );
      });

      const decide = Effect.fn("HandLedger.decide")(function* (
        threadId: ThreadId,
        approvalId: ApprovalId,
        answer: AskAnswer
      ) {
        return yield* change(
          "hand-decide",
          threadId,
          (_tx, state): ApprovalSignalOutcome => {
            const asked = state.runs
              .flatMap((run) => run.asks.map((one) => ({ run, one })))
              .find(({ one }) => one.approvalId === approvalId);

            if (asked === undefined) {
              return "closed";
            }

            const { one, run } = asked;

            if (one.decision !== null) {
              return "duplicate";
            }

            if (!one.open || run.ending !== null) {
              return "closed";
            }

            one.decision = answer === "accepted";
            one.lapsed = answer === "lapsed";

            return "delivered";
          }
        );
      });

      const stop = Effect.fn("HandLedger.stop")(function* (threadId: ThreadId) {
        return yield* change("hand-stop", threadId, (_tx, state) => {
          const run = state.runs.at(-1);

          if (run === undefined || run.settled || run.stop !== null) {
            return false;
          }

          run.stop = STOP_ASKED;

          return true;
        });
      });

      const setPermissions = Effect.fn("HandLedger.setPermissions")(function* (
        choice: PermissionsChoice,
        machine: string
      ) {
        yield* pi.setPermissions(choice);
        yield* change(
          "hand-permissions",
          choice.threadId,
          async (tx, state, conversationId) => {
            const run = state.runs.at(-1);
            const { mode } = choice.permissions;

            if (
              run === undefined ||
              run.settled ||
              run.ending !== null ||
              run.stop !== null
            ) {
              return;
            }

            if (isReadOnlyMode(mode)) {
              run.stop = STOP_READ_ONLY;
              await tx.appendEntry(
                conversationId,
                noticeEntry(
                  `This thread is now read only, which is not supported on ${machine} yet, so the run there is being stopped, and no message starts another while the thread is read only.`
                )
              );
            } else if (run.asked && run.policy !== agentPolicyOf(mode)) {
              run.policy = agentPolicyOf(mode);
              await tx.appendEntry(
                conversationId,
                noticeEntry(
                  `What Cairn accepts by itself follows the new mode now. What the agent on ${machine} asks about does not change until its next run: this run keeps the rule it started with.`
                )
              );
            }
          }
        );
      });

      const end = Effect.fn("HandLedger.end")(function* (
        threadId: ThreadId,
        runId: RunId,
        ending: RunEnding,
        confirmed: boolean
      ) {
        yield* change(
          "hand-end",
          threadId,
          async (tx, state, conversationId, now) => {
            const run = runIn(state, runId);

            if (Option.isNone(run)) {
              return;
            }

            for (const entry of endHere(run.value, ending, confirmed, now)) {
              // oxlint-disable-next-line eslint/no-await-in-loop
              await tx.appendEntry(conversationId, entry);
            }

            await leaveIndexWhenDone(tx, state, threadId);
          }
        );
      });

      const outage = Effect.fn("HandLedger.outage")(function* (
        threadId: ThreadId,
        runId: RunId,
        detail: string,
        machine: string
      ) {
        yield* change(
          "hand-outage",
          threadId,
          async (tx, state, conversationId) => {
            const run = runIn(state, runId);

            if (Option.isNone(run) || run.value.ending !== null) {
              return;
            }

            const told = run.value.stop === null ? "run" : "stop";

            if (run.value.outage !== told) {
              run.value.outage = told;
              await tx.appendEntry(
                conversationId,
                noticeEntry(outageNotice(run.value, machine, detail))
              );
            }
          }
        );
      });

      const settle = Effect.fn("HandLedger.settle")(function* (
        threadId: ThreadId,
        runId: RunId
      ) {
        yield* change("hand-settle", threadId, async (tx, state) => {
          const run = runIn(state, runId);

          if (Option.isSome(run)) {
            run.value.settled = true;
            run.value.closed ||= run.value.confirmed && run.value.late === null;
          }

          await leaveIndexWhenDone(tx, state, threadId);
        });
      });

      const close = Effect.fn("HandLedger.close")(function* (
        threadId: ThreadId,
        runId: RunId
      ) {
        yield* change("hand-close", threadId, async (tx, state) => {
          const run = runIn(state, runId);

          if (Option.isSome(run)) {
            run.value.closed = true;
          }

          await leaveIndexWhenDone(tx, state, threadId);
        });
      });

      const abandon = Effect.fn("HandLedger.abandon")(function* (
        threadId: ThreadId,
        machine: string
      ) {
        return yield* change(
          "hand-abandon",
          threadId,
          async (tx, state, conversationId) => {
            const left = state.runs.filter(isLeftover);

            if (left.length === 0) {
              return false;
            }

            for (const run of left) {
              run.abandoned = true;
            }

            await tx.appendEntry(
              conversationId,
              noticeEntry(abandonedNotice(machine))
            );

            return true;
          }
        );
      });

      const outcomeOf = Effect.fn("HandLedger.outcomeOf")(function* (
        threadId: ThreadId,
        runId: RunId
      ) {
        const { runs } = yield* threadOf(threadId);

        return Option.match(
          Option.fromUndefinedOr(runs.find((run) => run.runId === runId)),
          { onNone: () => NO_RUN_OUTCOME, onSome: outcomeOfRun }
        );
      });

      return HandLedger.of({
        open,
        threadOf,
        unfinished,
        admit,
        ask,
        take,
        decide,
        stop,
        setPermissions,
        end,
        outage,
        settle,
        close,
        abandon,
        outcomeOf,
      });
    })
  );
}
