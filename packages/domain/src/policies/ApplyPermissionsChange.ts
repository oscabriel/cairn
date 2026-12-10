import * as Domain from "@alchemy.run/domain";
import { Effect, Option } from "effect";

import { PermissionsChanged, Thread } from "../aggregates/Thread.ts";
import { PeerDelegationPort, PiHarnessPort } from "../Ports.ts";
import { policyRetry } from "./PolicyRetry.ts";

export class ApplyPermissionsChange extends Domain.Policy(
  "ApplyPermissionsChange",
  { from: Thread, on: [PermissionsChanged] },
  {
    description:
      "Carry a thread's changed permission mode and allowed tools to its conversation, where each gated tool reads them at call time, so the next gated call follows the new mode. A tool the conversation already allows stays allowed. A thread a peer brain runs keeps the permissions that brain gave it.",
  }
) {}

export const ApplyPermissionsChangeLive = ApplyPermissionsChange.toLayer(
  Effect.gen(function* () {
    const harness = yield* PiHarnessPort;
    const peers = yield* PeerDelegationPort;
    const threads = yield* Thread;

    return Effect.fn("ApplyPermissionsChange.handle")(function* ({ source }) {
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
        .setPermissions({
          threadId: source.id,
          permissions: thread.permissions,
        })
        .pipe(Effect.orDie);
    });
  }),
  { retry: policyRetry }
);
