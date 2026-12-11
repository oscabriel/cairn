import * as Domain from "@alchemy.run/domain";
import { Story } from "@alchemy.run/domain/Story";
import { describe, expect, it } from "@effect/vitest";
import { DateTime, Effect, Layer, Option } from "effect";

import {
  Approval,
  ApprovalAnswered,
  ApprovalEscalated,
} from "../src/aggregates/Approval.ts";
import {
  NodeReserved,
  NodeSettled,
  Workflow,
  WorkflowApproved,
  WorkflowFinished,
  WorkflowStarted,
  WorkflowStopped,
} from "../src/aggregates/Workflow.ts";
import { Forbidden } from "../src/Auth.ts";
import { Cairn, CairnHandlers } from "../src/Cairn.ts";
import { CairnApi } from "../src/CairnApi.ts";
import { ApprovalId, BRAIN_KEY, ThreadId, WorkflowId } from "../src/Ids.ts";
import type { NodeId } from "../src/Ids.ts";
import { Title } from "../src/Types.ts";
import type { Decider } from "../src/Types.ts";
import {
  WORKFLOW_RUNS_KEPT,
  workflowRunsOf,
  WorkflowRunsView,
} from "../src/views/WorkflowRunsView.ts";
import type {
  WorkflowRunFacts,
  WorkflowRunLine,
  WorkflowRuns,
} from "../src/views/WorkflowRunsView.ts";
import {
  A1,
  A2,
  A3,
  approvalRequestedBy,
  CHILD,
  CHILD2,
  DEVICE,
  envelopeOf,
  HAIKU,
  N1,
  N2,
  N3,
  parentRoute,
  peerActor,
  proposeWorkflow,
  question,
  R1,
  requestApproval,
  T1,
  T2,
  toolGate,
  userRoute,
  W1,
  W2,
  workflowLaunch,
  workflowProposedBy,
} from "./Fixtures.ts";
import {
  actorHeaders,
  cairnStory,
  calmPorts,
  makeTestPorts,
  TestAuthMiddleware,
  withFrozenClock,
} from "./TestPorts.ts";

const userDecider: Decider = { _tag: "User", deviceId: Option.some(DEVICE) };

const w1 = Workflow.ref(W1);
const w2 = Workflow.ref(W2);

const proposed = (workflowId = W1, threadId = T1, approvalId = A1) =>
  workflowProposedBy(
    proposeWorkflow(workflowId, threadId, envelopeOf(), R1, approvalId, [
      "Survey",
      "Fix",
    ])
  );

const approved = new WorkflowApproved({
  budget: envelopeOf().budget,
  runOnOne: false,
  decider: userDecider,
});

const started = new WorkflowStarted({ runId: R1 });

const reserved = (nodeId: NodeId, phase: string) =>
  new NodeReserved({
    nodeId,
    phase: Option.some(Title.make(phase)),
    label: `node ${nodeId}`,
    model: HAIKU,
    write: false,
    mode: "auto",
    briefId: Option.none(),
  });

const settled = (
  nodeId: NodeId,
  status: NodeSettled["status"],
  childThreadId: ThreadId
) =>
  new NodeSettled({
    nodeId,
    status,
    childThreadId: Option.some(childThreadId),
  });

const launchAsked = approvalRequestedBy(
  requestApproval(A1, T1, workflowLaunch(W1))
);

const wentAhead = new ApprovalAnswered({
  threadId: T1,
  kind: "workflow_launch",
  answer: {
    _tag: "workflow_launch",
    decision: "go",
    note: Option.none(),
    budget: Option.none(),
  },
  decider: userDecider,
});

const runOf = (
  view: WorkflowRuns,
  workflowId: WorkflowId = W1
): WorkflowRunLine | undefined =>
  view.runs.find((run) => run.workflowId === workflowId);

const progressOf = (run: WorkflowRunLine | undefined) => ({
  status: run?.status,
  nodes: [run?.nodeCount, run?.doneCount, run?.failedCount, run?.liveCount],
  phase: run?.currentPhase,
  waiting: run?.pendingRequests,
  kinds: run?.requestKinds,
  needsYou: run?.needsYou,
});

describe(WorkflowRunsView, () => {
  const { story } = cairnStory();

  it.effect(
    "reads a proposed run as waiting on the user's Go, and no longer once Go is given",
    () =>
      story(
        Story.given(w1, proposed()),
        Story.given(Approval.ref(A1), launchAsked),
        Story.view(WorkflowRunsView, BRAIN_KEY, (view) => {
          const run = runOf(view);

          expect({
            name: run?.name,
            thread: run?.threadId,
            status: run?.status,
            awaitingGo: run?.awaitingGo,
            waiting: run?.pendingRequests,
            kinds: run?.requestKinds,
            needsYou: run?.needsYou,
            count: view.needsYouCount,
          }).toStrictEqual({
            name: "Refactor",
            thread: T1,
            status: "proposed",
            awaitingGo: true,
            waiting: 1,
            kinds: ["workflow_launch"],
            needsYou: true,
            count: 1,
          });
        }),
        Story.given(w1, approved),
        Story.given(Approval.ref(A1), wentAhead),
        Story.view(WorkflowRunsView, BRAIN_KEY, (view) => {
          expect([
            runOf(view)?.status,
            runOf(view)?.awaitingGo,
            runOf(view)?.needsYou,
            view.needsYouCount,
          ]).toStrictEqual(["approved", false, false, 0]);
        })
      ).pipe(withFrozenClock)
  );

  it.effect(
    "moves the done, failed and live counts and the current phase as nodes settle",
    () =>
      story(
        Story.given(
          w1,
          proposed(),
          approved,
          started,
          reserved(N1, "Survey"),
          reserved(N2, "Survey")
        ),
        Story.view(WorkflowRunsView, BRAIN_KEY, (view) => {
          expect(progressOf(runOf(view))).toStrictEqual({
            status: "running",
            nodes: [2, 0, 0, 2],
            phase: Option.some("Survey"),
            waiting: 0,
            kinds: [],
            needsYou: false,
          });
        }),
        Story.given(
          w1,
          settled(N1, "done", CHILD),
          settled(N2, "failed", CHILD2),
          reserved(N3, "Fix"),
          settled(N3, "running", ThreadId.make("child-3"))
        ),
        Story.view(WorkflowRunsView, BRAIN_KEY, (view) => {
          expect(progressOf(runOf(view))).toStrictEqual({
            status: "running",
            nodes: [3, 1, 1, 1],
            phase: Option.some("Fix"),
            waiting: 0,
            kinds: [],
            needsYou: false,
          });
        }),
        Story.given(
          w1,
          settled(N3, "done", ThreadId.make("child-3")),
          new WorkflowFinished({
            status: "failed",
            partialReason: Option.some("script_error"),
          })
        ),
        Story.view(WorkflowRunsView, BRAIN_KEY, (view) => {
          const run = runOf(view);

          expect({
            ...progressOf(run),
            ended: Option.isSome(run?.endedAt ?? Option.none()),
          }).toStrictEqual({
            status: "failed",
            nodes: [3, 2, 1, 0],
            phase: Option.none(),
            waiting: 0,
            kinds: [],
            needsYou: false,
            ended: true,
          });
        })
      ).pipe(withFrozenClock)
  );

  it.effect(
    "counts a refused node as failed, and reads the current phase from the newest node when none is live, else the first declared phase",
    () =>
      story(
        Story.given(w1, proposed(), approved, started),
        Story.view(WorkflowRunsView, BRAIN_KEY, (view) => {
          expect(progressOf(runOf(view))).toStrictEqual({
            status: "running",
            nodes: [0, 0, 0, 0],
            phase: Option.some("Survey"),
            waiting: 0,
            kinds: [],
            needsYou: false,
          });
        }),
        Story.given(w1, reserved(N1, "Fix"), settled(N1, "refused", CHILD)),
        Story.view(WorkflowRunsView, BRAIN_KEY, (view) => {
          expect(progressOf(runOf(view))).toStrictEqual({
            status: "running",
            nodes: [1, 0, 1, 0],
            phase: Option.some("Fix"),
            waiting: 0,
            kinds: [],
            needsYou: false,
          });
        })
      ).pipe(withFrozenClock)
  );

  it.effect(
    "counts only a run's own launch card, so a run going ahead does not need the user for another run's card on its thread",
    () =>
      story(
        Story.given(w1, proposed(), approved, started),
        Story.given(w2, proposed(W2, T1, A2)),
        Story.given(
          Approval.ref(A2),
          approvalRequestedBy(requestApproval(A2, T1, workflowLaunch(W2)))
        ),
        Story.view(WorkflowRunsView, BRAIN_KEY, (view) => {
          expect([
            view.runs.map((run) => [
              run.workflowId,
              run.pendingRequests,
              run.requestKinds,
              run.needsYou,
            ]),
            view.needsYouCount,
          ]).toStrictEqual([
            [
              [W1, 0, [], false],
              [W2, 1, ["workflow_launch"], true],
            ],
            1,
          ]);
        })
      ).pipe(withFrozenClock)
  );

  it.effect(
    "counts a request of any kind on a node's child or the launching thread, and a node's ask of its parent only once it reaches the user",
    () =>
      story(
        Story.given(
          w1,
          proposed(),
          approved,
          started,
          reserved(N1, "Survey"),
          settled(N1, "running", CHILD),
          reserved(N2, "Survey"),
          settled(N2, "running", CHILD2)
        ),
        Story.given(
          Approval.ref(A1),
          approvalRequestedBy(
            requestApproval(A1, CHILD, question(), parentRoute(T1))
          )
        ),
        Story.given(
          Approval.ref(A3),
          approvalRequestedBy(requestApproval(A3, T2, toolGate()))
        ),
        Story.view(WorkflowRunsView, BRAIN_KEY, (view) => {
          expect([
            runOf(view)?.pendingRequests,
            runOf(view)?.needsYou,
            view.needsYouCount,
          ]).toStrictEqual([0, false, 0]);
        }),
        Story.given(
          Approval.ref(A1),
          new ApprovalEscalated({ threadId: CHILD, reason: "parent_chose" })
        ),
        Story.given(
          Approval.ref(A2),
          approvalRequestedBy(
            requestApproval(
              A2,
              CHILD2,
              {
                _tag: "secret_request",
                label: "Deploy key",
                reason: "The node deploys",
              },
              userRoute(T1)
            )
          )
        ),
        Story.given(
          Approval.ref(ApprovalId.make("a-4")),
          approvalRequestedBy(
            requestApproval(ApprovalId.make("a-4"), T1, toolGate())
          )
        ),
        Story.view(WorkflowRunsView, BRAIN_KEY, (view) => {
          expect(progressOf(runOf(view))).toStrictEqual({
            status: "running",
            nodes: [2, 0, 0, 2],
            phase: Option.some("Survey"),
            waiting: 3,
            kinds: ["question", "secret_request", "tool_gate"],
            needsYou: true,
          });
          expect(view.needsYouCount).toBe(1);
        })
      ).pipe(withFrozenClock)
  );

  it.effect(
    "reads a stopped run as stopped, and a request left on its thread no longer makes it need the user",
    () =>
      story(
        Story.given(
          w1,
          proposed(),
          approved,
          started,
          reserved(N1, "Survey"),
          settled(N1, "running", CHILD)
        ),
        Story.given(
          Approval.ref(A2),
          approvalRequestedBy(requestApproval(A2, T1, toolGate()))
        ),
        Story.given(w2, proposed(W2, T2, A3)),
        Story.view(WorkflowRunsView, BRAIN_KEY, (view) => {
          expect([
            view.runs.map((run) => [run.workflowId, run.needsYou]),
            view.needsYouCount,
          ]).toStrictEqual([
            [
              [W1, true],
              [W2, true],
            ],
            2,
          ]);
        }),
        Story.given(
          w1,
          new WorkflowStopped({ threadId: T1, approvalId: A1, started: true })
        ),
        Story.view(WorkflowRunsView, BRAIN_KEY, (view) => {
          const run = runOf(view);

          expect({
            status: run?.status,
            ended: Option.isSome(run?.endedAt ?? Option.none()),
            waiting: run?.pendingRequests,
            needsYou: run?.needsYou,
            count: view.needsYouCount,
          }).toStrictEqual({
            status: "stopped",
            ended: true,
            waiting: 0,
            needsYou: false,
            count: 1,
          });
        })
      ).pipe(withFrozenClock)
  );
});

const FIRST_PROPOSED = DateTime.makeUnsafe("2026-12-01T00:00:00Z");

const factsAt = (index: number): WorkflowRunFacts => ({
  workflowId: WorkflowId.make(`w-${String(index)}`),
  threadId: T1,
  name: Title.make(`Run ${String(index)}`),
  approvalId: ApprovalId.make(`a-${String(index)}`),
  status: "finished",
  declineReason: Option.none(),
  currentPhase: Option.none(),
  nodeCount: 0,
  doneCount: 0,
  failedCount: 0,
  liveCount: 0,
  nodeThreadIds: [],
  proposedAt: DateTime.add(FIRST_PROPOSED, { minutes: index }),
  startedAt: Option.none(),
  endedAt: Option.none(),
});

describe(workflowRunsOf, () => {
  it("keeps the newest runs first and drops the oldest past the limit", () => {
    const runs = Array.from({ length: WORKFLOW_RUNS_KEPT + 1 }, (_, index) =>
      factsAt(index)
    );
    const view = workflowRunsOf(runs, []);

    expect({
      kept: view.runs.length,
      newest: view.runs[0]?.name,
      oldest: view.runs.at(-1)?.name,
      dropped: view.runs.some((run) => run.name === "Run 0"),
    }).toStrictEqual({
      kept: 200,
      newest: "Run 200",
      oldest: "Run 1",
      dropped: false,
    });
  });
});

const world = Cairn.layer(CairnHandlers).pipe(
  Layer.provide(makeTestPorts(calmPorts).layer),
  Layer.provide(Domain.InMemory)
);

describe("WorkflowRunsView through the API", () => {
  it.live("keeps a peer brain out with peer_scope", () =>
    Effect.gen(function* () {
      const cairn = yield* CairnApi.clientInProcess;
      const refusal = yield* Effect.flip(
        cairn.WorkflowRunsView.get(BRAIN_KEY, {
          headers: actorHeaders(peerActor),
        })
      );

      expect(refusal instanceof Forbidden ? refusal.reason : refusal._tag).toBe(
        "peer_scope"
      );
    }).pipe(
      Effect.provide(TestAuthMiddleware),
      Effect.scoped,
      Effect.provide(world)
    )
  );
});
