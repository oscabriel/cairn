import { Story } from "@alchemy.run/domain/Story";
import { describe, expect, it } from "@effect/vitest";
import { Option } from "effect";

import {
  Approval,
  ApprovalAnswered,
  ApprovalEscalated,
  AnswerApproval,
} from "../src/aggregates/Approval.ts";
import { RecordRunState, Thread } from "../src/aggregates/Thread.ts";
import { CurrentActor } from "../src/Auth.ts";
import { QuestionTimeout } from "../src/policies/QuestionTimeout.ts";
import type { Decider, RunOutcome } from "../src/Types.ts";
import {
  A1,
  A2,
  A3,
  approvalRequestedBy,
  CHILD,
  DEVICE,
  deviceActor,
  launchedHistory,
  launchSpec,
  NO_SPEND,
  P1,
  parentRoute,
  question,
  R1,
  requestApproval,
  requestLaunch,
  runSettled,
  runStarted,
  subagentOf,
  T1,
  toolGate,
  userRoute,
  worktree,
} from "./Fixtures.ts";
import { cairnStory, committed, withFrozenClock } from "./TestPorts.ts";

const asDevice = Story.provide(CurrentActor, deviceActor);

const userDecider: Decider = { _tag: "User", deviceId: Option.some(DEVICE) };

const parent = Thread.ref(T1);
const child = Thread.ref(CHILD);
const held = Approval.ref(A2);

const parentLaunch = requestLaunch(T1);
const childLaunch = requestLaunch(
  CHILD,
  P1,
  launchSpec({ workspace: worktree }),
  Option.some(subagentOf(T1))
);

const lineage = [
  Story.given(parent, ...launchedHistory(parentLaunch), runStarted(R1)),
  Story.given(child, ...launchedHistory(childLaunch)),
] as const;

const askParent = requestApproval(A2, CHILD, question(), parentRoute(T1));

const parentRunSettles = (outcome: RunOutcome) =>
  new RecordRunState({
    threadId: T1,
    runId: R1,
    report: {
      _tag: "Settled",
      at: runStarted(R1).at,
      outcome,
      errorClass: Option.none(),
      receipt: NO_SPEND,
      continuedBy: Option.none(),
    },
  });

const answerLeft = {
  _tag: "question" as const,
  decision: "answer" as const,
  text: "left",
  reason: Option.none(),
  answers: Option.none(),
};

describe(QuestionTimeout, () => {
  it.effect(
    "passes a question its parent still holds to the user as timed out fifteen minutes after it was asked",
    () =>
      cairnStory()
        .story(
          ...lineage,
          Story.when(askParent),
          committed(held, approvalRequestedBy(askParent)),
          Story.advance("14 minutes"),
          committed(held),
          Story.advance("1 minute"),
          committed(
            held,
            new ApprovalEscalated({ threadId: CHILD, reason: "timed_out" })
          ),
          Story.state(held, (approval) => {
            expect(
              approval._tag === "Requested" && {
                status: approval.status,
                route: approval.route,
                escalation: approval.escalation,
              }
            ).toStrictEqual({
              status: "pending",
              route: "user",
              escalation: Option.some("timed_out"),
            });
          })
        )
        .pipe(withFrozenClock)
  );

  it.effect(
    "records nothing when the user answers the question in the child's thread first",
    () =>
      cairnStory()
        .story(
          asDevice,
          ...lineage,
          Story.when(askParent),
          committed(held, approvalRequestedBy(askParent)),
          Story.advance("3 minutes"),
          Story.when(
            new AnswerApproval({
              approvalId: A2,
              answer: answerLeft,
              decider: Option.none(),
            })
          ),
          committed(
            held,
            new ApprovalAnswered({
              threadId: CHILD,
              kind: "question",
              answer: answerLeft,
              decider: userDecider,
            })
          ),
          Story.advance("15 minutes"),
          committed(held),
          Story.state(held, { status: "answered" })
        )
        .pipe(withFrozenClock)
  );

  it.effect(
    "records nothing when the parent's stop escalated the question first",
    () =>
      cairnStory()
        .story(
          ...lineage,
          Story.when(askParent),
          committed(held, approvalRequestedBy(askParent)),
          Story.when(parentRunSettles("stopped")),
          committed(parent, runSettled(R1, "stopped", NO_SPEND)),
          committed(
            held,
            new ApprovalEscalated({ threadId: CHILD, reason: "parent_stopped" })
          ),
          Story.advance("15 minutes"),
          committed(held),
          Story.state(held, (approval) => {
            expect(
              approval._tag === "Requested" && approval.escalation
            ).toStrictEqual(Option.some("parent_stopped"));
          })
        )
        .pipe(withFrozenClock)
  );

  it.effect(
    "leaves a question asked of the user, and a tool gate its parent holds, as they were",
    () => {
      const askUser = requestApproval(A1, T1, question(), userRoute(T1));
      const gateForParent = requestApproval(
        A3,
        CHILD,
        toolGate(),
        parentRoute(T1)
      );

      return cairnStory()
        .story(
          ...lineage,
          Story.when(askUser),
          committed(Approval.ref(A1), approvalRequestedBy(askUser)),
          Story.when(gateForParent),
          committed(Approval.ref(A3), approvalRequestedBy(gateForParent)),
          Story.advance("20 minutes"),
          committed(Approval.ref(A1)),
          committed(Approval.ref(A3)),
          Story.state(Approval.ref(A1), { route: "user" }),
          Story.state(Approval.ref(A3), { route: "parent" })
        )
        .pipe(withFrozenClock);
    }
  );
});
