import * as Domain from "@alchemy.run/domain";
import { Effect, Option } from "effect";

import { Thread, ToolSwitchesChanged } from "../aggregates/Thread.ts";
import { PeerDelegationPort, PiHarnessPort } from "../Ports.ts";
import { policyRetry } from "./PolicyRetry.ts";

export class ApplyToolSwitches extends Domain.Policy(
  "ApplyToolSwitches",
  { from: Thread, on: [ToolSwitchesChanged] },
  {
    description:
      "Carry a thread's tool switches to its conversation, where the skills section and skill commands read them: a skill switched off is left out of the thread's next run and is not expanded when typed. A thread a peer brain runs keeps the skills that brain offers it, and one on a hand the skills its agent finds there.",
  }
) {}

export const ApplyToolSwitchesLive = ApplyToolSwitches.toLayer(
  Effect.gen(function* () {
    const harness = yield* PiHarnessPort;
    const peers = yield* PeerDelegationPort;
    const threads = yield* Thread;

    return Effect.fn("ApplyToolSwitches.handle")(function* ({ source }) {
      const thread = yield* threads.get(source);

      if (thread._tag !== "Thread" || thread.deleted) {
        return;
      }

      if (thread.workspace._tag === "HandFolder") {
        yield* Effect.logInfo("tool switches not applied").pipe(
          Effect.annotateLogs({
            event: "tool switches not applied",
            threadId: source.id,
            reason: "hand",
          })
        );
        return;
      }

      const placement = yield* peers.placementOf(source.id);

      if (Option.isSome(placement)) {
        yield* Effect.logInfo("tool switches not applied").pipe(
          Effect.annotateLogs({
            event: "tool switches not applied",
            threadId: source.id,
            brainId: placement.value,
            reason: "peer",
          })
        );
        return;
      }

      yield* harness.setToolSwitches({
        threadId: source.id,
        toolSwitches: thread.toolSwitches,
      });
    }, Effect.orDie);
  }),
  { retry: policyRetry }
);
