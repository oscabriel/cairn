import * as Domain from "@alchemy.run/domain";
import { Effect, Option, Schedule, Schema } from "effect";
import { Activity } from "effect/workflow";

import {
  ParentStop,
  parentStopOf,
  RunCorrected,
  Thread,
} from "../aggregates/Thread.ts";
import type { ThreadState } from "../aggregates/Thread.ts";
import { RunId, ThreadId } from "../Ids.ts";
import {
  HandPort,
  HarnessFailed,
  PiHarnessPort,
  RequestId,
  RunOutcomeSummary,
} from "../Ports.ts";
import {
  CorrectedEnding,
  EarlierOutcome,
  RecordedOutcome,
} from "../RunOnHand.ts";
import {
  OptionFromAbsentOrNull,
  ThreadLineage,
  Title,
  Workspace,
} from "../Types.ts";
import { ThreadIndexView } from "../views/ThreadIndexView.ts";
import {
  makeHandTitle,
  makeSettlementWake,
  SETTLEMENT_DELIVERY_ATTEMPTS,
  SettlementKey,
  settlementKeyOf,
  SettleSubagent,
} from "./SettleSubagent.ts";
import { subagentLineage } from "./StartSubagent.ts";

const SETTLEMENT_LOOKS = 120;

const SETTLEMENT_LOOK_SPACING = Schedule.spaced("1 second");

export const CorrectSettlementInput = {
  childThreadId: ThreadId,
  runId: RunId,
  lineage: ThreadLineage,
  workspace: Workspace,
  ...RecordedOutcome.fields,
  ending: CorrectedEnding,
  was: EarlierOutcome,
  title: Schema.OptionFromNullOr(Title),
  requestId: RequestId,
  parentStop: OptionFromAbsentOrNull(ParentStop),
};

export type CorrectSettlementPayload = Schema.Struct.Type<
  typeof CorrectSettlementInput
> & { readonly key: SettlementKey };

export class CorrectSettlement extends Domain.Saga(
  "CorrectSettlement",
  { key: SettlementKey, input: CorrectSettlementInput },
  {
    description:
      "Tell a parent once that the outcome it was given for a subagent's run on a hand was not how that run really ended: after the settlement note has gone out, read what the run reported and hand the parent a settlement note that names the earlier outcome it corrects, with a wake under the same rules as a settlement. It frees no slot, starts no run and adds no spend, and it says nothing to a parent that is archived, deleted or gone.",
  }
) {}

export const takesCorrections = (parent: Option.Option<ThreadState>): boolean =>
  Option.exists(
    parent,
    (state) => state._tag === "Thread" && !state.archived && !state.deleted
  );

export const CorrectSettlementLive = CorrectSettlement.toLayer(
  Effect.gen(function* () {
    const harness = yield* PiHarnessPort;
    const hands = yield* HandPort;
    const settlements = yield* SettleSubagent;
    const threads = yield* ThreadIndexView;
    const titleHand = yield* makeHandTitle;
    const claimWake = yield* makeSettlementWake;

    const awaitSettlement = ({ key }: CorrectSettlementPayload) =>
      Activity.make({
        name: "await-settlement",
        execute: settlements.get(key).status.pipe(
          Effect.repeat({
            schedule: SETTLEMENT_LOOK_SPACING,
            times: SETTLEMENT_LOOKS,
            until: ({ _tag }) => _tag !== "NotStarted" && _tag !== "Running",
          }),
          Effect.asVoid
        ),
      });

    const parentTakesIt = ({ lineage }: CorrectSettlementPayload) =>
      Activity.make({
        name: "parent-takes-it",
        success: Schema.Boolean,
        execute: threads
          .get(Thread.ref(lineage.parentThreadId))
          .pipe(Effect.orDie, Effect.map(takesCorrections)),
      });

    return Effect.fn("CorrectSettlement.run")(function* (
      payload: CorrectSettlementPayload
    ) {
      yield* awaitSettlement(payload);

      const about = {
        threadId: payload.lineage.parentThreadId,
        childThreadId: payload.childThreadId,
        runId: payload.runId,
      };

      if (!(yield* parentTakesIt(payload))) {
        yield* Effect.logDebug(
          "a corrected outcome has no parent left to tell"
        ).pipe(Effect.annotateLogs(about));

        return;
      }

      const { wanted, counted } = yield* claimWake({
        ...payload,
        origin: Option.none(),
      });
      const found = yield* Activity.make({
        name: "read-outcome",
        success: RunOutcomeSummary,
        execute: hands.readOutcome(payload.childThreadId, payload.runId),
      });

      yield* Activity.make({
        name: "deliver-note",
        error: HarnessFailed,
        execute: Effect.flatMap(titleHand(payload.workspace), (titled) =>
          harness.deliverNote({
            threadId: payload.lineage.parentThreadId,
            requestId: payload.requestId,
            note: {
              _tag: "Settlement",
              childThreadId: payload.childThreadId,
              runId: payload.runId,
              outcome: payload.outcome,
              errorClass: payload.errorClass,
              check: Option.none(),
              title: payload.title,
              workspace: Option.some(payload.workspace),
              ...titled,
              summary: found.summary,
              result: Option.none(),
              resultMissing: false,
              changes: found.changes,
              errorDetail: payload.errorDetail,
              wakesPaused: wanted && !counted,
              parentStop: payload.parentStop,
              handEnding: Option.some(payload.ending),
              corrects: Option.some(payload.was),
            },
            wake: counted,
          })
        ),
      }).pipe(
        Activity.retry({ times: SETTLEMENT_DELIVERY_ATTEMPTS }),
        Effect.catchTag("HarnessFailed", (failed) =>
          Effect.logWarning("a corrected outcome reached no parent").pipe(
            Effect.annotateLogs({ ...about, operation: failed.operation })
          )
        )
      );
    });
  })
);

export class CorrectSettlementOnRunCorrected extends Domain.Policy(
  "CorrectSettlementOnRunCorrected",
  { from: ThreadIndexView, on: [RunCorrected] },
  {
    description:
      "Start the CorrectSettlement saga when the recorded outcome of a subagent's run on a hand is corrected, keyed by the child and that run, so one run is corrected to its parent at most once.",
  }
) {}

export const CorrectSettlementOnRunCorrectedLive =
  CorrectSettlementOnRunCorrected.toLayer(
    Effect.gen(function* () {
      const corrections = yield* CorrectSettlement;

      return Effect.fn("CorrectSettlementOnRunCorrected.handle")(function* ({
        source,
        event,
        state,
      }) {
        if (state === null || state._tag !== "Thread" || state.deleted) {
          return;
        }

        const lineage = subagentLineage(state.lineage);

        if (Option.isSome(lineage)) {
          yield* corrections.start(settlementKeyOf(source.id, event.runId), {
            childThreadId: source.id,
            runId: event.runId,
            lineage: lineage.value,
            workspace: state.workspace,
            outcome: event.outcome,
            errorClass: event.errorClass,
            errorDetail: event.errorDetail,
            ending: event.ending,
            was: event.was,
            title: state.title,
            requestId: RequestId.make(`correct:${source.id}:${event.runId}`),
            parentStop:
              event.outcome === "stopped" ? parentStopOf(state) : Option.none(),
          });
        }
      });
    })
  );
