import { Story } from "@alchemy.run/domain/Story";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Option } from "effect";

import { ApprovalAnswered, Approval } from "../src/aggregates/Approval.ts";
import {
  PermissionsChanged,
  SetPermissions,
  Thread,
} from "../src/aggregates/Thread.ts";
import { CurrentActor } from "../src/Auth.ts";
import { AnswerToolApproval } from "../src/decisions/AnswerToolApproval.ts";
import { ApplyPermissionsChange } from "../src/policies/ApplyPermissionsChange.ts";
import type { Permissions } from "../src/Types.ts";
import {
  A1,
  approvalRequestedBy,
  DEVICE,
  deviceActor,
  launchedHistory,
  launchSpec,
  P1,
  PEER,
  requestApproval,
  requestLaunch,
  T1,
  toolGate,
} from "./Fixtures.ts";
import { cairnStory, committed, withFrozenClock } from "./TestPorts.ts";

const asDevice = Story.provide(CurrentActor, deviceActor);

const t1 = Thread.ref(T1);

const supervised: Permissions = {
  mode: "approval-required",
  allow: ["write_file"],
};

const launchedFullAccess = launchedHistory(requestLaunch(T1));

describe(ApplyPermissionsChange, () => {
  it.effect(
    "carries a launched thread's new mode and allowed tools to its conversation",
    () =>
      Effect.gen(function* () {
        const { story, ports } = cairnStory();

        yield* story(
          asDevice,
          Story.given(t1, ...launchedFullAccess),
          Story.when(
            new SetPermissions({ threadId: T1, permissions: supervised })
          ),
          committed(t1, new PermissionsChanged({ permissions: supervised }))
        ).pipe(withFrozenClock);

        expect(
          ports.callsOf("SetPermissions").map((call) => call.choice)
        ).toStrictEqual([{ threadId: T1, permissions: supervised }]);
      })
  );

  it.effect(
    "carries a tool allowed for the thread from its approval answer",
    () =>
      Effect.gen(function* () {
        const { story, ports } = cairnStory();
        const allowed: Permissions = {
          mode: "approval-required",
          allow: ["bash"],
        };

        yield* story(
          asDevice,
          Story.given(
            t1,
            ...launchedHistory(
              requestLaunch(
                T1,
                P1,
                launchSpec({
                  permissions: { mode: "approval-required", allow: [] },
                })
              )
            )
          ),
          Story.given(
            Approval.ref(A1),
            approvalRequestedBy(requestApproval(A1, T1, toolGate("bash")))
          ),
          Story.when(
            new AnswerToolApproval({
              approvalId: A1,
              threadId: T1,
              decision: "accept_for_thread",
              note: Option.none(),
              decider: Option.none(),
            })
          ),
          committed(
            Approval.ref(A1),
            new ApprovalAnswered({
              threadId: T1,
              kind: "tool_gate",
              answer: {
                _tag: "tool_gate",
                decision: "accept_for_thread",
                note: Option.none(),
                refusedReadOnly: false,
              },
              decider: {
                _tag: "User",
                deviceId: Option.some(DEVICE),
              },
            })
          ),
          committed(t1, new PermissionsChanged({ permissions: allowed }))
        ).pipe(withFrozenClock);

        expect(
          ports.callsOf("SetPermissions").map((call) => call.choice)
        ).toStrictEqual([{ threadId: T1, permissions: allowed }]);
      })
  );

  it.effect(
    "leaves a thread a peer brain runs on its old mode until the peer path carries the change",
    () =>
      Effect.gen(function* () {
        const { story, ports } = cairnStory({ placements: [[T1, PEER]] });

        yield* story(
          asDevice,
          Story.given(t1, ...launchedFullAccess),
          Story.when(
            new SetPermissions({ threadId: T1, permissions: supervised })
          ),
          committed(t1, new PermissionsChanged({ permissions: supervised }))
        ).pipe(withFrozenClock);

        expect({
          placements: ports.callsOf("Placement").map((call) => call.threadId),
          applied: ports.callsOf("SetPermissions"),
        }).toStrictEqual({ placements: [T1], applied: [] });
      })
  );
});
