import * as Domain from "@alchemy.run/domain";
import { Schema } from "effect";
import { RpcMiddleware } from "effect/rpc";

import { BrainId, DeviceId } from "./Ids.ts";
import { TrimmedNonEmptyString } from "./Types.ts";

export const Actor = Schema.Union([
  Schema.TaggedStruct("Device", { deviceId: DeviceId }),
  Schema.TaggedStruct("PeerBrain", { brainId: BrainId }),
  Schema.TaggedStruct("System", { name: TrimmedNonEmptyString }),
]);

export type Actor = typeof Actor.Type;

export class CurrentActor extends Domain.RequestContext<CurrentActor>()(
  "cairn/domain/Auth/CurrentActor",
  Actor
) {}

export class Unauthenticated extends Domain.Rejection(
  "Unauthenticated",
  {},
  { httpApiStatus: 401 }
) {}

export const ForbiddenReason = Schema.Literals([
  "device_revoked",
  "peer_not_linked",
  "peer_scope",
  "system_only",
]);

export class Forbidden extends Domain.Rejection(
  "Forbidden",
  { reason: ForbiddenReason },
  { httpApiStatus: 403 }
) {}

export class AuthMiddleware extends RpcMiddleware.Service<
  AuthMiddleware,
  { provides: CurrentActor }
>()("cairn/domain/Auth/AuthMiddleware", { error: Unauthenticated }) {}
