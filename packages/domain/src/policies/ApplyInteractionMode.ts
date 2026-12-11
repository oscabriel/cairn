import * as Domain from "@alchemy.run/domain";
import { Effect, Option } from "effect";

import { InteractionModeChanged, Thread } from "../aggregates/Thread.ts";
import { PeerDelegationPort, PiHarnessPort } from "../Ports.ts";
import { policyRetry } from "./PolicyRetry.ts";

export class ApplyInteractionMode extends Domain.Policy(
  "ApplyInteractionMode",
  { from: Thread, on: [InteractionModeChanged] },
  {
    description:
      "Carry a thread's changed interaction mode to its conversation, where the approval gate reads it at call time: in plan mode the next edit, command or delegation is refused with a request to finish with a plan, and back in the default mode the thread acts again. A thread a peer brain runs gets the mode from that brain, which carries it to the conversation the same way.",
  }
) {}

export const ApplyInteractionModeLive = ApplyInteractionMode.toLayer(
  Effect.gen(function* () {
    const harness = yield* PiHarnessPort;
    const peers = yield* PeerDelegationPort;
    const threads = yield* Thread;

    return Effect.fn("ApplyInteractionMode.handle")(function* ({ source }) {
      const thread = yield* threads.get(source);

      if (thread._tag !== "Thread") {
        return;
      }

      const choice = { threadId: source.id, interaction: thread.interaction };
      const placement = yield* peers.placementOf(source.id);

      if (Option.isSome(placement)) {
        yield* peers.setInteractionMode(placement.value, choice);
        return;
      }

      yield* harness.setInteractionMode(choice);
    }, Effect.orDie);
  }),
  { retry: policyRetry }
);
