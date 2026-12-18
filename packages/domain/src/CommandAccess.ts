import { Effect, Option } from "effect";

import { CurrentActor, Forbidden } from "./Auth.ts";
import type { Actor } from "./Auth.ts";
import type { Decider, PeerOrigin } from "./Types.ts";

export const mayCommandThreadFrom = (
  actor: Actor,
  origin: PeerOrigin
): boolean =>
  actor._tag !== "PeerBrain" ||
  (Option.isSome(origin) && origin.value === actor.brainId);

export const originOf = (actor: Actor): PeerOrigin =>
  actor._tag === "PeerBrain" ? Option.some(actor.brainId) : Option.none();

export const commandBrainWide = Effect.fn("CommandAccess.commandBrainWide")(
  function* () {
    const actor = yield* CurrentActor;

    return actor._tag === "PeerBrain"
      ? yield* new Forbidden({ reason: "peer_scope" })
      : undefined;
  }
);

export const commandThreadFrom = Effect.fn("CommandAccess.commandThreadFrom")(
  function* (origin: PeerOrigin) {
    const actor = yield* CurrentActor;

    return mayCommandThreadFrom(actor, origin)
      ? undefined
      : yield* new Forbidden({ reason: "peer_scope" });
  }
);

export const commandThreadAsOrigin = Effect.fn(
  "CommandAccess.commandThreadAsOrigin"
)(function* (origin: PeerOrigin) {
  const actor = yield* CurrentActor;

  return actor._tag === "PeerBrain"
    ? yield* commandThreadFrom(origin)
    : yield* new Forbidden({ reason: "peer_scope" });
});

export const deciderFor = Effect.fn("CommandAccess.deciderFor")(function* (
  claimed: Option.Option<Decider>
) {
  const actor = yield* CurrentActor;

  if (actor._tag === "System") {
    return Option.getOrElse(claimed, (): Decider => ({
      _tag: "User",
      deviceId: Option.none(),
    }));
  }

  if (Option.isSome(claimed)) {
    return yield* new Forbidden({ reason: "system_only" });
  }

  return actor._tag === "Device"
    ? ({ _tag: "User", deviceId: Option.some(actor.deviceId) } as const)
    : ({ _tag: "Peer", brainId: actor.brainId } as const);
});

export const originForLaunch = Effect.fn("CommandAccess.originForLaunch")(
  function* (topLevel: boolean) {
    const actor = yield* CurrentActor;

    if (actor._tag === "Device") {
      return yield* new Forbidden({ reason: "system_only" });
    }

    return actor._tag === "PeerBrain" && topLevel
      ? yield* new Forbidden({ reason: "peer_scope" })
      : originOf(actor);
  }
);
