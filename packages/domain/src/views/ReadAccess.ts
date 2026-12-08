import { Effect, Option } from "effect";

import { CurrentActor, Forbidden } from "../Auth.ts";
import type { PeerOrigin } from "../Types.ts";

export const readBrainWide = Effect.fn("ReadAccess.readBrainWide")(
  function* () {
    const actor = yield* CurrentActor;

    return actor._tag === "PeerBrain"
      ? yield* new Forbidden({ reason: "peer_scope" })
      : undefined;
  }
);

export const readThreadFrom = Effect.fn("ReadAccess.readThreadFrom")(function* (
  origin: PeerOrigin
) {
  const actor = yield* CurrentActor;
  const mayRead =
    actor._tag !== "PeerBrain" ||
    (Option.isSome(origin) && origin.value === actor.brainId);

  return mayRead ? undefined : yield* new Forbidden({ reason: "peer_scope" });
});
