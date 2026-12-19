import * as Domain from "@alchemy.run/domain";
import { Effect, Option } from "effect";

import { InteractionModeChanged, Thread } from "../aggregates/Thread.ts";
import { HandPort, PeerDelegationPort, PiHarnessPort } from "../Ports.ts";
import { carryPermissions } from "./CarryPermissions.ts";
import { policyRetry } from "./PolicyRetry.ts";

export class ApplyInteractionMode extends Domain.Policy(
  "ApplyInteractionMode",
  { from: Thread, on: [InteractionModeChanged] },
  {
    description:
      "Finish a plan mode change left undelivered when plan mode was retired, and only ever narrow. A change to plan makes the thread's conversation read only, here or on the peer brain that runs it, unless the user has picked a mode for the thread since. A change to default is not carried anywhere, so a conversation still held in plan mode stays read only until the user picks a mode.",
  }
) {}

export const ApplyInteractionModeLive = ApplyInteractionMode.toLayer(
  Effect.gen(function* () {
    const harness = yield* PiHarnessPort;
    const peers = yield* PeerDelegationPort;
    const hands = yield* HandPort;
    const threads = yield* Thread;
    const carry = carryPermissions(
      threads,
      { peers, hands, harness },
      "ApplyInteractionMode"
    );

    return Effect.fn("ApplyInteractionMode.handle")(function* ({
      event,
      source,
    }) {
      if (event.interaction !== "plan") {
        return;
      }

      const thread = yield* threads.get(source).pipe(Effect.orDie);

      if (thread._tag === "Thread" && Option.isSome(thread.heldByPlanMode)) {
        yield* carry(source.id, thread);
      }
    });
  }),
  { retry: policyRetry }
);
