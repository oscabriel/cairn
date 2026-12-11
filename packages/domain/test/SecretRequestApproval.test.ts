import { Story } from "@alchemy.run/domain/Story";
import { describe, it } from "@effect/vitest";
import { Effect, Option } from "effect";

import {
  AlreadySettled,
  AnswerApproval,
  Approval,
  ApprovalAnswered,
  InvalidDecision,
  InvalidRoute,
} from "../src/aggregates/Approval.ts";
import type { InvalidDecisionReason } from "../src/aggregates/Approval.ts";
import { CurrentActor } from "../src/Auth.ts";
import type { ApprovalAnswer, ApprovalPayload, Decider } from "../src/Types.ts";
import {
  A1,
  approvalRequestedBy,
  CHILD,
  DEVICE,
  deviceActor,
  parentRoute,
  PEER,
  peerActor,
  requestApproval,
  systemActor,
  T1,
  userRoute,
} from "./Fixtures.ts";
import { cairnStory, committed, withFrozenClock } from "./TestPorts.ts";

const approval = Approval.ref(A1);

const asDevice = Story.provide(CurrentActor, deviceActor);

const asBrain = Story.provide(CurrentActor, systemActor);

const asPeer = Story.provide(CurrentActor, peerActor);

const secret: ApprovalPayload = {
  _tag: "secret_request",
  label: "GitHub token",
  reason: "To open the pull request.",
};

const provided: ApprovalAnswer = {
  _tag: "secret_request",
  decision: "provided",
};

const declined: ApprovalAnswer = {
  _tag: "secret_request",
  decision: "declined",
};

const userOn = (deviceId = DEVICE): Decider => ({
  _tag: "User",
  deviceId: Option.some(deviceId),
});

const answer = (
  reply: ApprovalAnswer,
  decider: Option.Option<Decider> = Option.none()
) => new AnswerApproval({ approvalId: A1, answer: reply, decider });

const answeredBy = (reply: ApprovalAnswer, decider: Decider, threadId = T1) =>
  new ApprovalAnswered({
    threadId,
    kind: "secret_request",
    answer: reply,
    decider,
  });

const invalid = (reason: InvalidDecisionReason) =>
  new InvalidDecision({ approvalId: A1, reason });

const { story } = cairnStory();

describe("a secret request", () => {
  it.effect(
    "goes to the user even from a subagent, and is never held by its parent",
    () => {
      const toParent = requestApproval(A1, CHILD, secret, parentRoute(T1));
      const toUser = requestApproval(A1, CHILD, secret, {
        ...userRoute(T1),
        parentThreadId: Option.some(T1),
      });

      return story(
        Story.when(toParent),
        Story.rejected(new InvalidRoute({ approvalId: A1 })),
        committed(approval),
        Story.when(toUser),
        committed(approval, approvalRequestedBy(toUser)),
        Story.state(approval, {
          kind: "secret_request",
          route: "user",
          status: "pending",
        })
      ).pipe(withFrozenClock);
    }
  );

  it.effect(
    "is provided only by the brain once it holds the value, as the user who typed it, and only once",
    () => {
      const request = requestApproval(A1, T1, secret);

      return story(
        Story.given(approval, approvalRequestedBy(request)),
        asDevice,
        Story.when(answer(provided)),
        Story.rejected(invalid("secret_through_brain")),
        committed(approval),
        asBrain,
        Story.when(answer(provided, Option.some(userOn()))),
        committed(approval, answeredBy(provided, userOn())),
        Story.state(approval, { status: "answered" }),
        Story.when(answer(provided, Option.some(userOn()))),
        Story.rejected(
          new AlreadySettled({ approvalId: A1, status: "answered" })
        )
      ).pipe(withFrozenClock);
    }
  );

  it.effect("may be declined from any of the user's devices", () => {
    const request = requestApproval(A1, T1, secret);

    return story(
      Story.given(approval, approvalRequestedBy(request)),
      asDevice,
      Story.when(answer(declined)),
      committed(approval, answeredBy(declined, userOn()))
    ).pipe(withFrozenClock);
  });

  it.effect(
    "refuses an answer from a parent thread or a peer brain, which never answer for the user",
    () =>
      Effect.all([
        story(
          Story.given(
            approval,
            approvalRequestedBy(
              requestApproval(A1, CHILD, secret, {
                ...userRoute(T1),
                parentThreadId: Option.some(T1),
              })
            )
          ),
          asBrain,
          Story.when(
            answer(
              declined,
              Option.some({ _tag: "ParentThread", threadId: T1 })
            )
          ),
          Story.rejected(invalid("user_only")),
          Story.when(
            answer(declined, Option.some({ _tag: "Peer", brainId: PEER }))
          ),
          Story.rejected(invalid("user_only")),
          committed(approval)
        ),
        story(
          Story.given(
            approval,
            approvalRequestedBy(
              requestApproval(A1, T1, secret, userRoute(T1), Option.some(PEER))
            )
          ),
          asPeer,
          Story.when(answer(declined)),
          Story.rejected(invalid("user_only")),
          committed(approval)
        ),
      ]).pipe(withFrozenClock)
  );
});
