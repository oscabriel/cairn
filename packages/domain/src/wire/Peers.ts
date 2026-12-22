import { Schema } from "effect";

import { BrainId } from "../Ids.ts";
import { HttpUrl } from "../Types.ts";

export const PeerLinkRequest = Schema.Struct({
  baseUrl: HttpUrl,
  pairingCode: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(32))),
  token: Schema.optionalKey(
    Schema.String.check(Schema.isMinLength(32), Schema.isMaxLength(256))
  ),
});

export type PeerLinkRequest = typeof PeerLinkRequest.Type;

export const LinkedPeerAnswer = Schema.Struct({
  brainId: BrainId,
  name: Schema.String,
});

export type LinkedPeerAnswer = typeof LinkedPeerAnswer.Type;
