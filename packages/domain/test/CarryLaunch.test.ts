import { Story } from "@alchemy.run/domain/Story";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Option } from "effect";

import { Approval, ApprovalCancelled } from "../src/aggregates/Approval.ts";
import { RecordRunState, Thread } from "../src/aggregates/Thread.ts";
import type { RunReport } from "../src/aggregates/Thread.ts";
import {
  CarryLaunch,
  LaunchCarried,
  Workflow,
  WorkflowApproved,
  WorkflowDeclined,
  WorkflowFinished,
  WorkflowNotFound,
  WorkflowStarted,
} from "../src/aggregates/Workflow.ts";
import { RunId, WorkflowId } from "../src/Ids.ts";
import type { ApprovalId } from "../src/Ids.ts";
import type { Decider } from "../src/Types.ts";
import {
  launchRunKey,
  LaunchRunWorkflowsView,
} from "../src/views/LaunchRunWorkflowsView.ts";
import {
  A1,
  A2,
  A3,
  approvalRequestedBy,
  DEVICE,
  envelopeOf,
  launchedHistory,
  NO_SPEND,
  proposeWorkflow,
  R1,
  R2,
  requestApproval,
  requestLaunch,
  runSettled,
  runStarted,
  T1,
  W1,
  W2,
  workflowLaunch,
  workflowProposedBy,
} from "./Fixtures.ts";
import { cairnStory, committed, withFrozenClock } from "./TestPorts.ts";

const R3 = RunId.make("r-3");

const W3 = WorkflowId.make("w-3");

const userDecider: Decider = { _tag: "User", deviceId: Option.some(DEVICE) };

const t1 = Thread.ref(T1);
const a1 = Approval.ref(A1);
const w1 = Workflow.ref(W1);
const w2 = Workflow.ref(W2);
const w3 = Workflow.ref(W3);

const proposedOn = (workflowId: WorkflowId, approvalId: ApprovalId) =>
  workflowProposedBy(
    proposeWorkflow(workflowId, T1, envelopeOf(), R1, approvalId)
  );

const approved = new WorkflowApproved({
  budget: envelopeOf().budget,
  runOnOne: false,
  decider: userDecider,
});

const carry = (from: RunId, to: RunId, workflowId: WorkflowId = W1) =>
  new CarryLaunch({ workflowId, from, to });

const settledReport = (continuedBy: Option.Option<RunId>): RunReport => ({
  _tag: "Settled",
  at: runStarted(R1).at,
  outcome: "completed",
  errorClass: Option.none(),
  errorDetail: Option.none(),
  receipt: NO_SPEND,
  continuedBy,
});

const settledRun = (runId: RunId, continuedBy: Option.Option<RunId>) =>
  new RecordRunState({
    threadId: T1,
    runId,
    report: settledReport(continuedBy),
  });

const settledEvent = (runId: RunId, continuedBy: Option.Option<RunId>) =>
  runSettled(
    runId,
    "completed",
    NO_SPEND,
    undefined,
    Option.none(),
    continuedBy
  );

describe(CarryLaunch, () => {
  const { story } = cairnStory();

  it.effect(
    "carries a proposed or an approved workflow from its run to the next",
    () =>
      Effect.all([
        story(
          Story.given(w1, proposedOn(W1, A1)),
          Story.when(carry(R1, R2)),
          committed(w1, new LaunchCarried({ runId: R2 })),
          Story.state(w1, { status: "proposed", launchRunId: R2 }),
          Story.when(carry(R2, R3)),
          committed(w1, new LaunchCarried({ runId: R3 })),
          Story.state(w1, { status: "proposed", launchRunId: R3 })
        ),
        story(
          Story.given(w1, proposedOn(W1, A1), approved),
          Story.when(carry(R1, R2)),
          committed(w1, new LaunchCarried({ runId: R2 })),
          Story.state(w1, { status: "approved", launchRunId: R2 })
        ),
      ]).pipe(withFrozenClock)
  );

  it.effect(
    "leaves a running, declined or ended workflow, a stale run and a carry onto the same run alone",
    () =>
      Effect.all([
        story(
          Story.given(
            w1,
            proposedOn(W1, A1),
            approved,
            new WorkflowStarted({ runId: R1 })
          ),
          Story.when(carry(R1, R2)),
          committed(w1),
          Story.state(w1, { status: "running", launchRunId: R1 })
        ),
        story(
          Story.given(
            w1,
            proposedOn(W1, A1),
            new WorkflowDeclined({ reason: "user_declined" })
          ),
          Story.when(carry(R1, R2)),
          committed(w1),
          Story.state(w1, { status: "declined", launchRunId: R1 })
        ),
        story(
          Story.given(
            w1,
            proposedOn(W1, A1),
            approved,
            new WorkflowStarted({ runId: R1 }),
            new WorkflowFinished({
              status: "finished",
              partialReason: Option.none(),
            })
          ),
          Story.when(carry(R1, R2)),
          committed(w1),
          Story.state(w1, { status: "finished", launchRunId: R1 })
        ),
        story(
          Story.given(w1, proposedOn(W1, A1)),
          Story.when(carry(R2, R3)),
          committed(w1),
          Story.when(carry(R1, R1)),
          committed(w1),
          Story.state(w1, { status: "proposed", launchRunId: R1 })
        ),
        story(
          Story.when(carry(R1, R2, W2)),
          Story.rejected(new WorkflowNotFound({ workflowId: W2 }))
        ),
      ]).pipe(withFrozenClock)
  );
});

describe("LaunchRunWatcher on a continued run", () => {
  it.effect(
    "carries each unstarted workflow to the run that continues it, then declines them when that run ends the turn",
    () =>
      Effect.gen(function* () {
        const { story, ports } = cairnStory();

        yield* story(
          Story.given(
            t1,
            ...launchedHistory(requestLaunch(T1)),
            runStarted(R1)
          ),
          Story.given(
            a1,
            approvalRequestedBy(requestApproval(A1, T1, workflowLaunch(W1)))
          ),
          Story.given(w1, proposedOn(W1, A1)),
          Story.given(w2, proposedOn(W2, A2), approved),
          Story.given(
            w3,
            proposedOn(W3, A3),
            approved,
            new WorkflowStarted({ runId: R1 })
          ),
          Story.when(settledRun(R1, Option.some(R2))),
          committed(t1, settledEvent(R1, Option.some(R2))),
          committed(w1, new LaunchCarried({ runId: R2 })),
          committed(w2, new LaunchCarried({ runId: R2 })),
          committed(w3),
          committed(a1),
          Story.state(w1, { status: "proposed", launchRunId: R2 }),
          Story.state(w2, { status: "approved", launchRunId: R2 }),
          Story.state(w3, { status: "running", launchRunId: R1 }),
          Story.view(LaunchRunWorkflowsView, launchRunKey(T1, R2), (view) => {
            expect(
              view.workflows.map((line) => [line.workflowId, line.status])
            ).toStrictEqual([
              [W1, "proposed"],
              [W2, "approved"],
            ]);
          }),
          Story.when(settledRun(R2, Option.none())),
          committed(t1, settledEvent(R2, Option.none())),
          committed(w1, new WorkflowDeclined({ reason: "run_stopped" })),
          committed(w2, new WorkflowDeclined({ reason: "run_stopped" })),
          committed(
            a1,
            new ApprovalCancelled({ threadId: T1, reason: "run_stopped" })
          )
        ).pipe(withFrozenClock);

        expect(
          ports.callsOf("Signal").map((call) => call.request.signal)
        ).toStrictEqual([{ _tag: "Cancelled", reason: "run_stopped" }]);
      })
  );
});
