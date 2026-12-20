import * as Domain from "@alchemy.run/domain";
import { DateTime, Effect, Option, Schema } from "effect";
import { Activity } from "effect/workflow";
import type { WorkflowEngine } from "effect/workflow";

import { Capacity, ReleaseSlot } from "../aggregates/Capacity.ts";
import { Hand } from "../aggregates/Hand.ts";
import {
  CountAutoWake,
  endsTurn,
  ParentStop,
  parentStopOf,
  RunSettled,
  Thread,
} from "../aggregates/Thread.ts";
import type { ThreadState } from "../aggregates/Thread.ts";
import { RunId, ThreadId } from "../Ids.ts";
import {
  DoneWhenCheck,
  DoneWhenPort,
  HandPort,
  HarnessFailed,
  PeerDelegationFailed,
  PeerDelegationPort,
  PiHarnessPort,
  RequestId,
  RunOutcomeSummary,
} from "../Ports.ts";
import type { NoteDelivery } from "../Ports.ts";
import { HandEnding, runOnHand } from "../RunOnHand.ts";
import { skipBecause } from "../Skip.ts";
import {
  DisplayText,
  DoneWhenCommand,
  handFolderOf,
  OptionFromAbsentOrNull,
  PeerOrigin,
  RunFailureClass,
  RunOutcome,
  ThreadLineage,
  Title,
  TrimmedNonEmptyString,
  Workspace,
} from "../Types.ts";
import { ThreadIndexView } from "../views/ThreadIndexView.ts";
import { subagentLineage } from "./StartSubagent.ts";

export const SETTLEMENT_DELIVERY_ATTEMPTS = 5;

export const SettlementKey = TrimmedNonEmptyString.pipe(
  Schema.brand("SettlementKey")
);

export type SettlementKey = typeof SettlementKey.Type;

export const settlementKeyOf = (threadId: ThreadId, runId: RunId) =>
  SettlementKey.make(`${threadId}:${runId}`);

export const SettleSubagentInput = {
  childThreadId: ThreadId,
  runId: RunId,
  lineage: ThreadLineage,
  origin: PeerOrigin,
  workspace: Workspace,
  outcome: RunOutcome,
  errorClass: Schema.OptionFromNullOr(RunFailureClass),
  errorDetail: OptionFromAbsentOrNull(DisplayText),
  title: OptionFromAbsentOrNull(Title),
  doneWhen: OptionFromAbsentOrNull(DoneWhenCommand),
  requestId: RequestId,
  parentStop: OptionFromAbsentOrNull(ParentStop),
  handEnding: OptionFromAbsentOrNull(HandEnding),
};

export type SettleSubagentPayload = Schema.Struct.Type<
  typeof SettleSubagentInput
> & { readonly key: SettlementKey };

export class SettleSubagent extends Domain.Saga(
  "SettleSubagent",
  { key: SettlementKey, input: SettleSubagentInput },
  {
    description:
      "Settle one run of a subagent: run its done_when check after a completed run (never for a thread on a hand, whose folder is not on this brain), free its slot, read what the run reported and the typed result it submitted or owed, and hand the parent its settlement as a note, with the run's recorded detail when the conversation reported none (a launch that failed before its conversation opened), with a wake unless the parent's wakes are held or its run stopped or failed, the parent stopped the child itself, the child hit a usage limit, or the parent has already been woken by settlements sixty times in its current hour.",
  }
) {}

export type SettledRun = Pick<
  SettleSubagentPayload,
  | "childThreadId"
  | "runId"
  | "lineage"
  | "origin"
  | "outcome"
  | "errorClass"
  | "parentStop"
>;

export const childAllowsWake = (
  payload: Pick<SettledRun, "outcome" | "errorClass" | "parentStop">
): boolean =>
  Option.isNone(payload.parentStop) &&
  !(
    payload.outcome === "failed" &&
    Option.exists(
      payload.errorClass,
      (errorClass) => errorClass === "usage_limit"
    )
  );

export const parentAcceptsWake = (
  parent: Option.Option<ThreadState>
): boolean =>
  Option.exists(
    parent,
    (state) =>
      state._tag === "Thread" &&
      !state.wakeHeld &&
      !state.archived &&
      state.run.activity !== "failed" &&
      state.run.activity !== "stopped"
  );

export interface SettlementDelivery extends NoteDelivery {
  readonly note: Extract<NoteDelivery["note"], { readonly _tag: "Settlement" }>;
}

export const makeHandTitle = Effect.map(
  Hand,
  (machines) => (workspace: Workspace) =>
    Option.match(handFolderOf(workspace), {
      onNone: () => Effect.succeed({}),
      onSome: ({ hand }) =>
        Effect.map(machines.get(hand), (state) =>
          state._tag === "Absent" ? {} : { handTitle: state.title }
        ),
    })
);

export const makeSettlementWake = Effect.gen(function* () {
  const threads = yield* ThreadIndexView;
  const parents = yield* Thread;

  const decideWake = (payload: SettledRun) =>
    Activity.make({
      name: "decide-wake",
      success: Schema.Boolean,
      execute: Effect.gen(function* () {
        if (Option.isSome(payload.parentStop)) {
          return yield* Effect.logInfo("settlement wake withheld").pipe(
            Effect.annotateLogs({
              event: "subagent.wake_withheld",
              threadId: payload.lineage.parentThreadId,
              childThreadId: payload.childThreadId,
              runId: payload.runId,
              reason: "parent_stop",
            }),
            Effect.as(false)
          );
        }

        if (!childAllowsWake(payload) || Option.isSome(payload.origin)) {
          return childAllowsWake(payload);
        }

        const parent = yield* threads
          .get(Thread.ref(payload.lineage.parentThreadId))
          .pipe(Effect.orDie);

        return parentAcceptsWake(parent);
      }),
    });

  const countWake = (payload: SettledRun) =>
    Activity.make({
      name: "count-auto-wake",
      success: Schema.Boolean,
      execute: Effect.gen(function* () {
        const at = yield* DateTime.now;

        return yield* parents
          .send(
            new CountAutoWake({
              threadId: payload.lineage.parentThreadId,
              at,
            })
          )
          .pipe(
            Effect.as(true),
            Effect.catchTags({
              AutoWakeLimitReached: (limit) =>
                Effect.logInfo("settlement wake paused").pipe(
                  Effect.annotateLogs({
                    event: "subagent.wake_paused",
                    threadId: limit.threadId,
                    childThreadId: payload.childThreadId,
                    runId: payload.runId,
                    wakes: limit.window.count,
                  }),
                  Effect.as(false)
                ),
              ThreadNotFound: () => Effect.succeed(false),
            })
          );
      }),
    });

  return Effect.fn("SettlementWake.claim")(function* (payload: SettledRun) {
    const wanted = yield* decideWake(payload);
    const counted =
      wanted && Option.isNone(payload.origin)
        ? yield* countWake(payload)
        : wanted;

    return { wanted, counted };
  });
});

export const SettleSubagentLive = SettleSubagent.toLayer(
  Effect.gen(function* () {
    const doneWhen = yield* DoneWhenPort;
    const harness = yield* PiHarnessPort;
    const hands = yield* HandPort;
    const peers = yield* PeerDelegationPort;
    const capacity = yield* Capacity;
    const claimWake = yield* makeSettlementWake;

    const checkDoneWhen = (payload: SettleSubagentPayload) => {
      const { workspace } = payload;

      return payload.outcome === "completed" && workspace._tag !== "HandFolder"
        ? Activity.make({
            name: "check-done-when",
            success: Schema.OptionFromNullOr(DoneWhenCheck),
            execute: doneWhen.check({
              threadId: payload.childThreadId,
              runId: payload.runId,
              workspace,
              command: payload.doneWhen,
            }),
          })
        : Effect.succeed(Option.none<DoneWhenCheck>());
    };

    const releaseSlot = (threadId: ThreadId) =>
      Activity.make({
        name: "release-slot",
        execute: capacity
          .send(new ReleaseSlot({ threadId }))
          .pipe(
            Effect.asVoid,
            Effect.catchTag(
              "SlotNotReserved",
              skipBecause("settled subagent held no slot")
            )
          ),
      });

    const titleHand = yield* makeHandTitle;

    const readOutcome = (payload: SettleSubagentPayload) =>
      Activity.make({
        name: "read-outcome",
        success: RunOutcomeSummary,
        execute:
          payload.workspace._tag === "HandFolder"
            ? hands.readOutcome(payload.childThreadId, payload.runId)
            : harness.readOutcome(payload.childThreadId, payload.runId),
      });

    const deliver = (
      { origin, workspace }: SettleSubagentPayload,
      delivery: SettlementDelivery
    ): Effect.Effect<
      void,
      HarnessFailed | PeerDelegationFailed,
      WorkflowEngine.WorkflowEngine | WorkflowEngine.WorkflowInstance
    > =>
      Option.isSome(origin)
        ? Activity.make({
            name: "settle-on-peer",
            error: PeerDelegationFailed,
            execute: peers.settle({
              brainId: origin.value,
              parentThreadId: delivery.threadId,
              delivery,
            }),
          })
        : Activity.make({
            name: "deliver-note",
            error: HarnessFailed,
            execute: Effect.flatMap(titleHand(workspace), (titled) =>
              harness.deliverNote({
                ...delivery,
                note: { ...delivery.note, ...titled },
              })
            ),
          });

    return Effect.fn("SettleSubagent.run")(function* (
      payload: SettleSubagentPayload
    ) {
      const check = yield* checkDoneWhen(payload);
      yield* releaseSlot(payload.childThreadId);
      const { wanted, counted } = yield* claimWake(payload);
      const outcome = yield* readOutcome(payload);

      yield* deliver(payload, {
        threadId: payload.lineage.parentThreadId,
        requestId: payload.requestId,
        note: {
          _tag: "Settlement",
          childThreadId: payload.childThreadId,
          runId: payload.runId,
          outcome: payload.outcome,
          errorClass: payload.errorClass,
          check,
          title: payload.title,
          workspace: Option.some(payload.workspace),
          summary: outcome.summary,
          result: outcome.result,
          resultMissing: outcome.resultMissing,
          changes: outcome.changes,
          errorDetail: Option.orElse(
            outcome.errorDetail,
            () => payload.errorDetail
          ),
          wakesPaused: wanted && !counted,
          parentStop: payload.parentStop,
          handEnding: payload.handEnding,
          corrects: Option.none(),
        },
        wake: counted,
      }).pipe(
        Activity.retry({ times: SETTLEMENT_DELIVERY_ATTEMPTS }),
        Effect.orDie
      );
    });
  })
);

export class SettleSubagentOnRunSettled extends Domain.Policy(
  "SettleSubagentOnRunSettled",
  { from: ThreadIndexView, on: [RunSettled] },
  {
    description:
      "Start the SettleSubagent saga when a subagent's work ends, keyed by the child and the run that ended it: a run that hands the thread to a later run in the same commit, a tool round's next step or a queued follow-up, settles nothing, and the later run settles for both.",
  }
) {}

export const SettleSubagentOnRunSettledLive =
  SettleSubagentOnRunSettled.toLayer(
    Effect.gen(function* () {
      const settlements = yield* SettleSubagent;

      return Effect.fn("SettleSubagentOnRunSettled.handle")(function* ({
        source,
        event,
        state,
      }) {
        if (!endsTurn(event) || state === null || state._tag !== "Thread") {
          return;
        }

        const lineage = subagentLineage(state.lineage);

        if (Option.isSome(lineage)) {
          yield* settlements.start(settlementKeyOf(source.id, event.runId), {
            childThreadId: source.id,
            runId: event.runId,
            lineage: lineage.value,
            origin: state.origin,
            workspace: state.workspace,
            outcome: event.outcome,
            errorClass: event.errorClass,
            errorDetail: event.errorDetail,
            title: state.title,
            doneWhen: state.doneWhen,
            requestId: RequestId.make(`settle:${source.id}:${event.runId}`),
            parentStop:
              event.outcome === "stopped" ? parentStopOf(state) : Option.none(),
            handEnding: Option.flatMap(
              runOnHand(state.run),
              ({ ending }) => ending
            ),
          });
        }
      });
    })
  );
