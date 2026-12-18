import { Effect, Option } from "effect";

import type { Thread, ThreadRecord } from "../aggregates/Thread.ts";
import type { ThreadId } from "../Ids.ts";
import type { PeerDelegationPort, PiHarnessPort } from "../Ports.ts";
import { isReadOnlyMode } from "../Types.ts";
import { restrictOnPeer } from "./RestrictOnPeer.ts";

export const carryPermissions = (
  threads: Thread["Service"],
  peers: PeerDelegationPort["Service"],
  harness: PiHarnessPort["Service"],
  actor: string
) => {
  const restrict = restrictOnPeer(threads, peers, harness, actor);

  return Effect.fn("CarryPermissions.carry")(function* (
    threadId: ThreadId,
    thread: ThreadRecord
  ) {
    const placement = yield* peers.placementOf(threadId).pipe(Effect.orDie);

    if (Option.isSome(placement)) {
      if (isReadOnlyMode(thread.permissions.mode)) {
        yield* restrict({ threadId, brainId: placement.value });
        return;
      }

      yield* Effect.logDebug("a peer brain runs this thread").pipe(
        Effect.annotateLogs({ threadId })
      );
      return;
    }

    yield* harness
      .setPermissions({ threadId, permissions: thread.permissions })
      .pipe(
        Effect.catchIf(
          (error) => !error.retryable,
          () =>
            Effect.logDebug(
              "the thread has no conversation yet; its launch carries its permissions"
            ).pipe(
              Effect.annotateLogs({
                event: "permissions_left_to_launch",
                threadId,
                launched: thread.launched,
              })
            )
        ),
        Effect.orDie
      );
  });
};
