import { Device, UpdatePush } from "@cairn/domain/aggregates/Device";
import { CurrentActor } from "@cairn/domain/Auth";
import type { DeviceId } from "@cairn/domain/Ids";
import { EndpointHost } from "@cairn/domain/Types";
import { CredentialVault } from "@cairn/harness/vault/CredentialVault";
import type { PushSubscriptionSecret } from "@cairn/harness/vault/CredentialVault";
import { Effect, Option, Redacted, Result, Schema } from "effect";

import { AuthGate, LOCAL_DEVICE, OWNER_DEVICE } from "../auth/AuthGate.ts";
import { DomainAccess } from "../model/DomainAccess.ts";
import { PushKeys } from "../ports/PushPortLive.ts";
import { actorOf } from "./Guard.ts";
import {
  firstRoute,
  forbidden,
  json,
  readBody,
  refuse,
  route,
} from "./Http.ts";
import type { Request, RouteEffect } from "./Http.ts";

export const PushSubscribeRequest = Schema.Struct({
  endpoint: Schema.String.check(Schema.isMaxLength(2048)),
  keys: Schema.Struct({
    auth: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
    p256dh: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
  }),
});

const decodeEndpointHost = Schema.decodeUnknownOption(EndpointHost);

export const endpointHostOf = (endpoint: string): Option.Option<string> => {
  if (!URL.canParse(endpoint)) {
    return Option.none();
  }

  const url = new URL(endpoint);

  return url.protocol === "https:"
    ? decodeEndpointHost(url.host)
    : Option.none();
};

export const makePushRoutes = Effect.gen(function* () {
  const gate = yield* AuthGate;
  const vault = yield* CredentialVault;
  const access = yield* DomainAccess;
  const keys = yield* PushKeys;

  const pairedDeviceOf = (
    request: Request
  ): Effect.Effect<Result.Result<DeviceId, RouteEffect>> =>
    Effect.map(actorOf(gate, request, "device"), (actor) => {
      if (Result.isFailure(actor)) {
        return Result.fail(Effect.succeed(actor.failure));
      }

      const device = actor.success;

      if (
        device._tag !== "Device" ||
        device.deviceId === LOCAL_DEVICE ||
        device.deviceId === OWNER_DEVICE
      ) {
        return Result.fail(
          Effect.succeed(
            forbidden("Only a paired device can take push messages.")
          )
        );
      }

      return Result.succeed(device.deviceId);
    });

  const store = (
    deviceId: DeviceId,
    subscription: Option.Option<PushSubscriptionSecret>,
    endpointHost: Option.Option<string>
  ) =>
    Effect.gen(function* () {
      const secret = yield* vault.device(deviceId);

      if (Option.isNone(secret)) {
        return refuse(
          409,
          "device_unknown",
          "This device has no stored secret."
        );
      }

      yield* vault.setDevice(deviceId, { ...secret.value, push: subscription });
      yield* access.run(
        Effect.gen(function* () {
          const devices = yield* Device;

          yield* devices
            .send(
              new UpdatePush({
                deviceId,
                push: Option.map(endpointHost, (host) => ({
                  endpointHost: host,
                })),
              })
            )
            .pipe(
              Effect.provideService(CurrentActor, { _tag: "Device", deviceId })
            );
        })
      );

      return json({ subscribed: Option.isSome(subscription) });
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("could not store a push subscription", cause).pipe(
          Effect.as(refuse(500, "push_store_failed"))
        )
      )
    );

  const vapid = (request: Request): RouteEffect =>
    Effect.gen(function* () {
      const actor = yield* actorOf(gate, request, "device");

      if (Result.isFailure(actor)) {
        return actor.failure;
      }

      return yield* keys.vapid.pipe(
        Effect.map((pair) => json({ publicKey: pair.publicKey })),
        Effect.catch((error) =>
          Effect.logWarning("could not read the VAPID keys", error).pipe(
            Effect.as(refuse(500, "vapid_unavailable"))
          )
        )
      );
    });

  const subscribe = (request: Request): RouteEffect =>
    Effect.gen(function* () {
      const device = yield* pairedDeviceOf(request);

      if (Result.isFailure(device)) {
        return yield* device.failure;
      }

      const body = yield* readBody(request, PushSubscribeRequest);

      if (Option.isNone(body)) {
        return refuse(
          400,
          "bad_request",
          "Send { endpoint, keys: { auth, p256dh } }."
        );
      }

      const host = endpointHostOf(body.value.endpoint);

      if (Option.isNone(host)) {
        return refuse(
          400,
          "bad_endpoint",
          "A push endpoint must be an https URL."
        );
      }

      return yield* store(
        device.success,
        Option.some({
          endpoint: Redacted.make(body.value.endpoint),
          auth: Redacted.make(body.value.keys.auth),
          p256dh: body.value.keys.p256dh,
        }),
        host
      );
    });

  const unsubscribe = (request: Request): RouteEffect =>
    Effect.gen(function* () {
      const device = yield* pairedDeviceOf(request);

      if (Result.isFailure(device)) {
        return yield* device.failure;
      }

      return yield* store(device.success, Option.none(), Option.none());
    });

  return firstRoute([
    route("GET", "/api/push/vapid", vapid),
    route("POST", "/api/push/subscribe", subscribe),
    route("POST", "/api/push/unsubscribe", unsubscribe),
  ]);
});
