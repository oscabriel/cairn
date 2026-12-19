import * as Domain from "@alchemy.run/domain";
import { Effect } from "effect";

import { PermissionsChanged, Thread } from "../aggregates/Thread.ts";
import { HandPort, PeerDelegationPort, PiHarnessPort } from "../Ports.ts";
import { carryPermissions } from "./CarryPermissions.ts";
import { policyRetry } from "./PolicyRetry.ts";

export class ApplyPermissionsChange extends Domain.Policy(
  "ApplyPermissionsChange",
  { from: Thread, on: [PermissionsChanged] },
  {
    description:
      "Carry a thread's changed permission mode and allowed tools to its conversation, where each gated tool reads them at call time, so the next gated call follows the new mode. A tool the conversation already allows stays allowed. A thread whose conversation does not exist yet, because its launch is still preparing, gets the change from its launch, which opens the conversation with the permissions the thread has then and checks them again once it is open. A thread on a hand gets the change in its run there: what the brain allows by itself follows the new mode at once, the agent's own policy from its next run, and read only stops the run, as a hand cannot hold an agent to it. A thread a peer brain runs keeps the permissions that brain gave it, except a change to read only, which goes to that brain so the user can restrict a thread it runs; a launch still on its way to that brain is waited for, and the change is sent once it has settled, whether it landed or not, as that brain may hold the thread from it or from an earlier try. When that brain refuses the change, or cannot be reached after the retries, the thread is stopped here and that brain is asked to stop it, and a stop already asked is sent to that brain again, as it may have reached that brain before the thread did; a brain that stays out of reach does not hear the stop, so the thread may go on there in its earlier mode, and its parent is left a note saying so, one for that thread and brain however many steps find the refusal; a thread that was widened, archived or deleted meanwhile is left alone.",
  }
) {}

export const ApplyPermissionsChangeLive = ApplyPermissionsChange.toLayer(
  Effect.gen(function* () {
    const harness = yield* PiHarnessPort;
    const peers = yield* PeerDelegationPort;
    const hands = yield* HandPort;
    const threads = yield* Thread;
    const carry = carryPermissions(
      threads,
      { peers, hands, harness },
      "ApplyPermissionsChange"
    );

    return Effect.fn("ApplyPermissionsChange.handle")(function* ({ source }) {
      const thread = yield* threads.get(source).pipe(Effect.orDie);

      if (thread._tag === "Thread") {
        yield* carry(source.id, thread);
      }
    });
  }),
  { retry: policyRetry }
);
