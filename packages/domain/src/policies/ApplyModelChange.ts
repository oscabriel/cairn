import * as Domain from "@alchemy.run/domain";
import { Effect, Option } from "effect";

import { ModelChanged, Thread } from "../aggregates/Thread.ts";
import { PeerDelegationPort, PiHarnessPort } from "../Ports.ts";
import { policyRetry } from "./PolicyRetry.ts";

export class ApplyModelChange extends Domain.Policy(
  "ApplyModelChange",
  { from: Thread, on: [ModelChanged] },
  {
    description:
      "Carry a thread's changed model to its conversation: the model and thinking level it names, or with none named its parent's or the default model. The next model request uses it, so a running turn changes model at its next step. A thread a peer brain runs keeps the model that brain gave it.",
  }
) {}

export const ApplyModelChangeLive = ApplyModelChange.toLayer(
  Effect.gen(function* () {
    const harness = yield* PiHarnessPort;
    const peers = yield* PeerDelegationPort;
    const threads = yield* Thread;

    return Effect.fn("ApplyModelChange.handle")(function* ({ source }) {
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
        .setModel({
          threadId: source.id,
          lineage: thread.lineage,
          model: thread.model,
        })
        .pipe(Effect.orDie);
    });
  }),
  { retry: policyRetry }
);
