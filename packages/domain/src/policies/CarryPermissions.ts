import { Effect, Option } from "effect";

import type { Thread, ThreadRecord } from "../aggregates/Thread.ts";
import type { ThreadId } from "../Ids.ts";
import type { HandPort, PeerDelegationPort, PiHarnessPort } from "../Ports.ts";
import { isReadOnlyMode } from "../Types.ts";
import { restrictOnPeer } from "./RestrictOnPeer.ts";

export interface PermissionCarriers {
  readonly peers: PeerDelegationPort["Service"];
  readonly hands: HandPort["Service"];
  readonly harness: PiHarnessPort["Service"];
}

export const carryPermissions = (
  threads: Thread["Service"],
  { peers, hands, harness }: PermissionCarriers,
  actor: string
) => {
  const restrict = restrictOnPeer(threads, peers, harness, actor);

  return Effect.fn("CarryPermissions.carry")(function* (
    threadId: ThreadId,
    thread: ThreadRecord
  ) {
    const choice = { threadId, permissions: thread.permissions };
    const leftToLaunch = Effect.logDebug(
      "the thread has no conversation yet; its launch carries its permissions"
    ).pipe(
      Effect.annotateLogs({
        event: "permissions_left_to_launch",
        threadId,
        launched: thread.launched,
      })
    );

    if (thread.workspace._tag === "HandFolder") {
      yield* hands.setPermissions(choice).pipe(
        Effect.catchIf(
          (error) => !error.retryable,
          () => leftToLaunch
        ),
        Effect.orDie
      );
      return;
    }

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

    yield* harness.setPermissions(choice).pipe(
      Effect.catchIf(
        (error) => !error.retryable,
        () => leftToLaunch
      ),
      Effect.orDie
    );
  });
};
