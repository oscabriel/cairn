import { Device, UpdatePush } from "@cairn/domain/aggregates/Device";
import { asSystem } from "@cairn/domain/AsSystem";
import type { BrainId, DeviceId } from "@cairn/domain/Ids";
import { PushPort } from "@cairn/domain/Ports";
import type { PushDelivery, PushIntent } from "@cairn/domain/Ports";
import { requestPath, threadPath } from "@cairn/domain/ThreadAddress";
import { CredentialVault } from "@cairn/harness/vault/CredentialVault";
import type {
  PushSubscriptionSecret,
  VapidKeys,
} from "@cairn/harness/vault/CredentialVault";
import {
  Cause,
  Clock,
  Context,
  Duration,
  Effect,
  Layer,
  Option,
  Redacted,
  Ref,
  Semaphore,
} from "effect";
import type { SecureRandom } from "effect/crypto";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";

import { BrainConfig } from "../config/BrainConfig.ts";
import { DomainAccess } from "../model/DomainAccess.ts";
import {
  encryptPayload,
  generateVapidKeys,
  vapidAuthorization,
} from "./WebPush.ts";

export const PUSH_TTL_SECONDS = 24 * 60 * 60;

export const PUSH_SEND_TIMEOUT = Duration.seconds(15);

export const MAX_REMEMBERED_DEDUPE_KEYS = 2048;

export const DEFAULT_VAPID_SUBJECT = "mailto:cairn@localhost";

export const endpointHostOf = (endpoint: string): string =>
  Option.getOrElse(
    Option.liftThrowable(() => new URL(endpoint).host)(),
    () => "unparsable endpoint"
  );

export interface PushRequest {
  readonly endpoint: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Uint8Array;
}

export class PushTransport extends Context.Service<
  PushTransport,
  {
    send(request: PushRequest): Effect.Effect<number, string>;
  }
>()("cairn/server/ports/PushTransport") {
  static readonly layerFetch = Layer.effect(
    PushTransport,
    Effect.gen(function* () {
      const client = yield* HttpClient.HttpClient;

      return PushTransport.of({
        send: (request) =>
          client
            .execute(
              HttpClientRequest.post(request.endpoint).pipe(
                HttpClientRequest.setHeaders(request.headers),
                HttpClientRequest.bodyUint8Array(
                  request.body,
                  "application/octet-stream"
                )
              )
            )
            .pipe(
              Effect.timeoutOption(PUSH_SEND_TIMEOUT),
              Effect.mapError((cause) => `transport failed (${cause._tag})`),
              Effect.flatMap(
                Option.match({
                  onNone: () => Effect.fail("timed out"),
                  onSome: (response) => Effect.succeed(response.status),
                })
              )
            ),
      });
    })
  ).pipe(Layer.provide(FetchHttpClient.layer));
}

export class PushKeys extends Context.Service<
  PushKeys,
  {
    readonly vapid: Effect.Effect<VapidKeys, string>;
  }
>()("cairn/server/ports/PushKeys") {
  static readonly layer = Layer.effect(
    PushKeys,
    Effect.gen(function* () {
      const config = yield* BrainConfig;
      const vault = yield* CredentialVault;
      const lock = yield* Semaphore.make(1);
      const subject = Option.getOrElse(
        config.publicUrl,
        () => DEFAULT_VAPID_SUBJECT
      );

      const vapid = lock.withPermits(1)(
        Effect.gen(function* () {
          const stored = yield* vault.vapidKeys;

          if (Option.isSome(stored)) {
            return stored.value;
          }

          const fresh = yield* generateVapidKeys(subject);

          yield* vault.setVapidKeys(fresh);
          yield* Effect.logInfo("generated the brain's VAPID keys");

          return fresh;
        }).pipe(Effect.mapError((failure) => failure.message))
      );

      return PushKeys.of({ vapid });
    })
  );
}

export const pushTextOf = (
  intent: PushIntent
): { readonly title: string; readonly body: string } => {
  if (intent._tag === "ApprovalWaiting") {
    return {
      title: intent.fromChild ? "A subagent needs you" : "Cairn needs you",
      body: `An approval is waiting (${intent.kind.replaceAll("_", " ")}).`,
    };
  }

  if (intent._tag === "RunSettled") {
    return {
      title: `Run ${intent.outcome}`,
      body: `A run on thread ${intent.threadId} ${intent.outcome}.`,
    };
  }

  return {
    title: "Budget line crossed",
    body: `A workflow crossed its ${intent.line} budget line.`,
  };
};

const pushAddressOf = (brainId: BrainId, intent: PushIntent): string =>
  intent._tag === "ApprovalWaiting"
    ? requestPath(brainId, intent.threadId, intent.approvalId)
    : threadPath(brainId, intent.threadId);

export const pushMessageOf = (
  brainId: BrainId,
  delivery: PushDelivery
): string =>
  JSON.stringify({
    ...pushTextOf(delivery.intent),
    kind: delivery.intent._tag,
    threadId: delivery.groupThreadId,
    sourceThreadId: delivery.intent.threadId,
    tag: delivery.groupThreadId,
    badge: delivery.badge,
    url: pushAddressOf(brainId, delivery.intent),
  });

const encoder = new TextEncoder();

export const PushPortLive = Layer.effect(
  PushPort,
  Effect.gen(function* () {
    const config = yield* BrainConfig;
    const vault = yield* CredentialVault;
    const transport = yield* PushTransport;
    const keys = yield* PushKeys;
    const access = yield* DomainAccess;
    const services = yield* Effect.context<SecureRandom.SecureRandom>();
    const seen = yield* Ref.make<ReadonlyArray<string>>([]);

    const firstDelivery = (key: string) =>
      Ref.modify(seen, (keysSeen) =>
        keysSeen.includes(key)
          ? [false, keysSeen]
          : [true, [...keysSeen, key].slice(-MAX_REMEMBERED_DEDUPE_KEYS)]
      );

    const dropSubscription = (deviceId: DeviceId) =>
      Effect.gen(function* () {
        yield* vault.modifyDevice(deviceId, (device) => ({
          ...device,
          push: Option.none(),
        }));

        yield* access.run(
          Effect.gen(function* () {
            const devices = yield* Device;

            yield* devices
              .send(new UpdatePush({ deviceId, push: Option.none() }))
              .pipe(asSystem("push"));
          })
        );
      }).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("could not drop a dead push subscription", cause)
        )
      );

    const sendTo = (
      deviceId: DeviceId,
      subscription: PushSubscriptionSecret,
      message: string
    ) => {
      const endpointHost = endpointHostOf(
        Redacted.value(subscription.endpoint)
      );

      return Effect.gen(function* () {
        const vapid = yield* keys.vapid;
        const endpoint = Redacted.value(subscription.endpoint);
        const body = yield* encryptPayload(
          {
            endpoint,
            auth: Redacted.value(subscription.auth),
            p256dh: subscription.p256dh,
          },
          encoder.encode(message)
        ).pipe(Effect.mapError((failure) => failure.message));
        const authorization = yield* vapidAuthorization(
          endpoint,
          vapid,
          yield* Clock.currentTimeMillis
        ).pipe(Effect.mapError((failure) => failure.message));
        const status = yield* transport.send({
          endpoint,
          headers: {
            authorization,
            "content-encoding": "aes128gcm",
            ttl: String(PUSH_TTL_SECONDS),
            urgency: "high",
          },
          body,
        });

        if (status === 404 || status === 410) {
          yield* dropSubscription(deviceId);
        } else if (status < 200 || status >= 300) {
          yield* Effect.logWarning("a push service refused a push").pipe(
            Effect.annotateLogs({ deviceId, endpointHost, status })
          );
        }
      }).pipe(
        Effect.provideContext(services),
        Effect.catchCause((cause) =>
          Effect.logWarning("could not send a push").pipe(
            Effect.annotateLogs({
              deviceId,
              endpointHost,
              reason: Option.getOrElse(Cause.findErrorOption(cause), () =>
                Cause.hasInterruptsOnly(cause) ? "interrupted" : "defect"
              ),
            })
          )
        )
      );
    };

    const deliver = (delivery: PushDelivery): Effect.Effect<void> =>
      Effect.gen(function* () {
        if (!(yield* firstDelivery(delivery.dedupeKey))) {
          return;
        }

        const message = pushMessageOf(config.brainId, delivery);

        yield* Effect.forEach(
          delivery.deviceIds,
          (deviceId) =>
            Effect.flatMap(vault.device(deviceId), (device) =>
              Option.match(
                Option.flatMap(device, (found) => found.push),
                {
                  onNone: () => Effect.void,
                  onSome: (subscription) =>
                    sendTo(deviceId, subscription, message),
                }
              )
            ),
          { concurrency: 4, discard: true }
        );
      });

    return PushPort.of({ deliver });
  })
);
