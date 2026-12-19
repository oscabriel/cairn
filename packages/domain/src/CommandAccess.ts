import { Effect, Option } from "effect";

import { CurrentActor, Forbidden } from "./Auth.ts";
import type { Actor } from "./Auth.ts";
import type { Decider, PeerOrigin } from "./Types.ts";

interface PlacedThread {
  readonly origin: PeerOrigin;
}

export const mayCommandThreadFrom = (
  actor: Actor,
  thread: PlacedThread
): boolean =>
  actor._tag !== "PeerBrain" ||
  (Option.isSome(thread.origin) && thread.origin.value === actor.brainId);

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
  function* (thread: PlacedThread) {
    const actor = yield* CurrentActor;

    return mayCommandThreadFrom(actor, thread)
      ? undefined
      : yield* new Forbidden({ reason: "peer_scope" });
  }
);

export const commandThreadAsOrigin = Effect.fn(
  "CommandAccess.commandThreadAsOrigin"
)(function* (thread: PlacedThread) {
  const actor = yield* CurrentActor;

  return actor._tag === "PeerBrain"
    ? yield* commandThreadFrom(thread)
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
