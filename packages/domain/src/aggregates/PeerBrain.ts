import * as Domain from "@alchemy.run/domain";
import { Effect, Option, Schema } from "effect";

import { AuthMiddleware, Forbidden } from "../Auth.ts";
import { commandBrainWide } from "../CommandAccess.ts";
import { BrainId } from "../Ids.ts";
import { HttpUrl, PeerCapabilities, PeerHealth, Title } from "../Types.ts";

export const LinkedPeer = Schema.TaggedStruct("Linked", {
  name: Title,
  baseUrl: HttpUrl,
  capabilities: PeerCapabilities,
  health: PeerHealth,
  linkedAt: Schema.DateTimeUtc,
  checkedAt: Schema.OptionFromNullOr(Schema.DateTimeUtc),
});

export type LinkedPeer = typeof LinkedPeer.Type;

export const PeerBrainState = Schema.Union([
  Schema.TaggedStruct("Absent", {}),
  LinkedPeer,
  Schema.TaggedStruct("Unlinked", {
    name: Title,
    baseUrl: HttpUrl,
    unlinkedAt: Schema.DateTimeUtc,
  }),
]);

export type PeerBrainState = typeof PeerBrainState.Type;

export class PeerBrainLinked extends Domain.Event("PeerBrainLinked", {
  name: Title,
  baseUrl: HttpUrl,
  capabilities: PeerCapabilities,
}) {}

export class PeerStatusRecorded extends Domain.Event("PeerStatusRecorded", {
  health: PeerHealth,
  capabilities: PeerCapabilities,
}) {}

export class PeerBrainUnlinked extends Domain.Event("PeerBrainUnlinked", {}) {}

export class PeerExists extends Domain.Rejection(
  "PeerExists",
  { brainId: BrainId },
  { httpApiStatus: 409 }
) {}

export class PeerNotFound extends Domain.Rejection(
  "PeerNotFound",
  { brainId: BrainId },
  { httpApiStatus: 404 }
) {}

export class PeerUnreachable extends Domain.Rejection(
  "PeerUnreachable",
  { brainId: BrainId, health: PeerHealth },
  { httpApiStatus: 503 }
) {}

export class CannotLinkSelf extends Domain.Rejection(
  "CannotLinkSelf",
  { brainId: BrainId },
  { httpApiStatus: 400 }
) {}

export class PeerAlreadyUnlinked extends Domain.Rejection(
  "PeerAlreadyUnlinked",
  { brainId: BrainId },
  { httpApiStatus: 409 }
) {}

export class LinkPeerBrain extends Domain.Command("LinkPeerBrain", {
  input: {
    brainId: BrainId,
    selfBrainId: BrainId,
    name: Title,
    baseUrl: HttpUrl,
    capabilities: PeerCapabilities,
    handshake: PeerHealth,
  },
  events: [PeerBrainLinked],
  rejects: [CannotLinkSelf, PeerExists, PeerUnreachable],
}) {}

export class RecordPeerStatus extends Domain.Command("RecordPeerStatus", {
  input: {
    brainId: BrainId,
    health: PeerHealth,
    capabilities: Schema.OptionFromNullOr(PeerCapabilities),
  },
  events: [PeerStatusRecorded],
  rejects: [PeerNotFound, PeerAlreadyUnlinked],
}) {}

export class UnlinkPeerBrain extends Domain.Command("UnlinkPeerBrain", {
  middleware: [AuthMiddleware],
  input: { brainId: BrainId },
  events: [PeerBrainUnlinked],
  rejects: [PeerNotFound, PeerAlreadyUnlinked, Forbidden],
}) {}

export const linkedPeer = (
  state: PeerBrainState,
  brainId: BrainId
): LinkedPeer | PeerNotFound | PeerAlreadyUnlinked => {
  if (state._tag === "Absent") {
    return new PeerNotFound({ brainId });
  }

  return state._tag === "Unlinked"
    ? new PeerAlreadyUnlinked({ brainId })
    : state;
};

export class PeerBrain extends Domain.Aggregate(
  "PeerBrain",
  {
    id: BrainId,
    state: PeerBrainState,
    initial: { _tag: "Absent" },
    commands: [LinkPeerBrain, RecordPeerStatus, UnlinkPeerBrain],
    keyOf: (command) => command.brainId,
    decide: {
      LinkPeerBrain: (peer, command) => {
        if (command.brainId === command.selfBrainId) {
          return new CannotLinkSelf({ brainId: command.brainId });
        }

        if (peer._tag === "Linked") {
          return new PeerExists({ brainId: command.brainId });
        }

        return command.handshake === "ok"
          ? [
              new PeerBrainLinked({
                name: command.name,
                baseUrl: command.baseUrl,
                capabilities: command.capabilities,
              }),
            ]
          : new PeerUnreachable({
              brainId: command.brainId,
              health: command.handshake,
            });
      },
      RecordPeerStatus: (peer, command) => {
        const linked = linkedPeer(peer, command.brainId);

        return linked._tag === "Linked"
          ? [
              new PeerStatusRecorded({
                health: command.health,
                capabilities: Option.getOrElse(
                  command.capabilities,
                  () => linked.capabilities
                ),
              }),
            ]
          : linked;
      },
      UnlinkPeerBrain: Effect.fn("PeerBrain.UnlinkPeerBrain")(
        function* (peer, command) {
          yield* commandBrainWide();

          const linked = linkedPeer(peer, command.brainId);

          return linked._tag === "Linked"
            ? [new PeerBrainUnlinked({})]
            : yield* linked;
        }
      ),
    },
    evolve: {
      PeerBrainLinked: (_, event, envelope) => ({
        _tag: "Linked" as const,
        name: event.name,
        baseUrl: event.baseUrl,
        capabilities: event.capabilities,
        health: "ok" as const,
        linkedAt: envelope.at,
        checkedAt: Option.some(envelope.at),
      }),
      PeerStatusRecorded: (peer, event, envelope) =>
        peer._tag === "Linked"
          ? {
              ...peer,
              health: event.health,
              capabilities: event.capabilities,
              checkedAt: Option.some(envelope.at),
            }
          : peer,
      PeerBrainUnlinked: (peer, _, envelope) =>
        peer._tag === "Linked"
          ? {
              _tag: "Unlinked" as const,
              name: peer.name,
              baseUrl: peer.baseUrl,
              unlinkedAt: envelope.at,
            }
          : peer,
    },
  },
  {
    description:
      "A linked remote Cairn brain: its name, base URL, capabilities and link health, for delegation and handoff.",
  }
) {}
