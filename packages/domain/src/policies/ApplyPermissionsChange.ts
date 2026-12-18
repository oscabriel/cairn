import * as Domain from "@alchemy.run/domain";
import { Effect, Option } from "effect";

import { PermissionsChanged, Thread } from "../aggregates/Thread.ts";
import { PeerDelegationPort, PiHarnessPort } from "../Ports.ts";
import { isReadOnlyMode } from "../Types.ts";
import { policyRetry } from "./PolicyRetry.ts";
import { restrictOnPeer } from "./RestrictOnPeer.ts";

export class ApplyPermissionsChange extends Domain.Policy(
  "ApplyPermissionsChange",
  { from: Thread, on: [PermissionsChanged] },
  {
    description:
      "Carry a thread's changed permission mode and allowed tools to its conversation, where each gated tool reads them at call time, so the next gated call follows the new mode. A tool the conversation already allows stays allowed. A thread whose conversation does not exist yet, because its launch is still preparing, gets the change from its launch, which opens the conversation with the permissions the thread has then and checks them again once it is open. A thread a peer brain runs keeps the permissions that brain gave it, except a change to read only, which goes to that brain so the user can restrict a thread it runs; a launch still on its way to that brain is waited for, and the change is sent once it has settled, whether it landed or not, as that brain may hold the thread from it or from an earlier try. When that brain refuses the change, or cannot be reached after the retries, the thread is stopped here and that brain is asked to stop it, and a stop already asked is sent to that brain again, as it may have reached that brain before the thread did; a brain that stays out of reach does not hear the stop, so the thread may go on there in its earlier mode, and its parent is left a note saying so, one for that thread and brain however many steps find the refusal; a thread that was widened, archived or deleted meanwhile is left alone.",
  }
) {}

export const ApplyPermissionsChangeLive = ApplyPermissionsChange.toLayer(
  Effect.gen(function* () {
    const harness = yield* PiHarnessPort;
    const peers = yield* PeerDelegationPort;
    const threads = yield* Thread;
    const restrict = restrictOnPeer(
      threads,
      peers,
      harness,
      "ApplyPermissionsChange"
    );

    return Effect.fn("ApplyPermissionsChange.handle")(function* ({ source }) {
      const thread = yield* threads.get(source).pipe(Effect.orDie);

      if (thread._tag !== "Thread") {
        return;
      }

      const placement = yield* peers.placementOf(source.id).pipe(Effect.orDie);

      if (Option.isSome(placement)) {
        if (isReadOnlyMode(thread.permissions.mode)) {
          yield* restrict({ threadId: source.id, brainId: placement.value });
          return;
        }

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
        .pipe(
          Effect.catchIf(
            (error) => !error.retryable,
            () =>
              Effect.logDebug(
                "the thread has no conversation yet; its launch carries its permissions"
              ).pipe(
                Effect.annotateLogs({
                  event: "permissions_left_to_launch",
                  threadId: source.id,
                  launched: thread.launched,
                })
              )
          ),
          Effect.orDie
        );
    });
  }),
  { retry: policyRetry }
);
