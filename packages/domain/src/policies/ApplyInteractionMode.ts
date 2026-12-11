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
      "Carry a thread's changed interaction mode to its conversation, where the approval gate reads it at call time: in plan mode the next edit, command or delegation is refused with a request to finish with a plan, and back in the default mode the thread acts again. A thread a peer brain runs keeps the mode that brain gave it.",
  }
) {}

export const ApplyInteractionModeLive = ApplyInteractionMode.toLayer(
  Effect.gen(function* () {
    const harness = yield* PiHarnessPort;
    const peers = yield* PeerDelegationPort;
    const threads = yield* Thread;

    return Effect.fn("ApplyInteractionMode.handle")(function* ({ source }) {
      const thread = yield* threads.get(source).pipe(Effect.orDie);

      if (thread._tag !== "Thread") {
        return;
      }

      const placement = yield* peers.placementOf(source.id).pipe(Effect.orDie);

      if (Option.isSome(placement)) {
        yield* Effect.logDebug("a peer brain runs this thread").pipe(
          Effect.annotateLogs({ threadId: source.id })
        );
        return;
      }

      yield* harness
        .setInteractionMode({
          threadId: source.id,
          interaction: thread.interaction,
        })
        .pipe(Effect.orDie);
    });
  }),
  { retry: policyRetry }
);
