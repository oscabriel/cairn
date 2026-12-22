import { Effect, Schema } from "effect";

import { Actor } from "../Auth.ts";
import { BrainId, DeviceId } from "../Ids.ts";
import { DevicePlatform, HttpUrl, Title } from "../Types.ts";

export const BRAIN_PROTOCOL_VERSION = 1;

export const SESSION_PATH = "/api/auth/session";

export const PROOF_HEADER = "dpop";

export const AuthDescriptor = Schema.Struct({
  brainId: BrainId,
  name: Schema.String,
  protocolVersion: Schema.Int,
  authMode: Schema.String,
  authModes: Schema.Array(Schema.String),
  pairingEnabled: Schema.Boolean,
  version: Schema.String,
  publicUrl: Schema.optionalKey(Schema.String),
});

export type AuthDescriptor = typeof AuthDescriptor.Type;

export const BrainHealth = Schema.Struct({
  ok: Schema.Boolean,
  brainId: BrainId,
  name: Schema.String,
  version: Schema.String,
  protocolVersion: Schema.Int,
  build: Schema.OptionFromOptionalKey(Schema.String),
  time: Schema.OptionFromOptionalKey(Schema.Finite),
});

export type BrainHealth = typeof BrainHealth.Type;

export const PeerHandshake = Schema.Struct({
  brainId: BrainId,
  name: Title,
  baseUrl: HttpUrl,
  secret: Schema.String.check(
    Schema.isMinLength(32),
    Schema.isMaxLength(256),
    Schema.isPattern(/^[A-Za-z0-9_-]+$/u)
  ),
});

export type PeerHandshake = typeof PeerHandshake.Type;

export const PairRequest = Schema.Struct({
  code: Schema.String.check(Schema.isMaxLength(32)),
  label: Title,
  platform: Schema.optionalKey(DevicePlatform),
  peer: Schema.optionalKey(PeerHandshake),
});

export type PairRequest = typeof PairRequest.Type;

export const DeviceBinding = Schema.Literals(["key", "token"]);

export type DeviceBinding = typeof DeviceBinding.Type;

export const PAIRED_ACCESS = "full" as const;

export const PairedAccess = Schema.Literal(PAIRED_ACCESS);

export type PairedAccess = typeof PairedAccess.Type;

export const PairedDevice = Schema.Struct({
  deviceId: DeviceId,
  token: Schema.String,
  brainId: BrainId,
  name: Schema.String,
  binding: DeviceBinding.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed("token" as const))
  ),
  access: PairedAccess.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(PAIRED_ACCESS))
  ),
});

export type PairedDevice = typeof PairedDevice.Type;

export const PairedPeer = Schema.Struct({
  brainId: BrainId,
  name: Schema.String,
  peer: Schema.Literal(true),
});

export type PairedPeer = typeof PairedPeer.Type;

export const PairingCodeRequest = Schema.Struct({
  label: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(200))),
  ttlSeconds: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 30, maximum: 3600 }))
  ),
});

export type PairingCodeRequest = typeof PairingCodeRequest.Type;

export const IssuedCode = Schema.Struct({
  code: Schema.String,
  expiresAt: Schema.DateTimeUtcFromMillis,
  access: PairedAccess.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(PAIRED_ACCESS))
  ),
});

export type IssuedCode = typeof IssuedCode.Type;

export const IssuedSession = Schema.Struct({
  accessToken: Schema.String,
  tokenType: Schema.Literal("DPoP"),
  expiresIn: Schema.Int,
  expiresAt: Schema.Int,
  deviceId: DeviceId,
  access: PairedAccess,
});

export type IssuedSession = typeof IssuedSession.Type;

export const IssuedTicket = Schema.Struct({
  ticket: Schema.String,
  expiresAt: Schema.DateTimeUtcFromMillis,
});

export type IssuedTicket = typeof IssuedTicket.Type;

export const WhoAmI = Schema.Struct({
  brainId: BrainId,
  name: Schema.String,
  actor: Actor,
});

export type WhoAmI = typeof WhoAmI.Type;
