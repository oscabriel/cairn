import type { DeviceId } from "@cairn/domain/Ids";
import {
  Clock,
  Context,
  DateTime,
  Duration,
  Effect,
  Layer,
  Option,
  Redacted,
  Ref,
  Schema,
  Semaphore,
} from "effect";
import {
  HttpClient,
  HttpClientError,
  HttpClientRequest,
  HttpClientResponse,
} from "effect/http";

import type { BrainTarget } from "./BrainHttp.ts";
import {
  createDeviceKey,
  deviceIdOfToken,
  DeviceKeyStore,
  signProof,
  storageIdFor,
  storageIdOfKey,
  DeviceKeyFailed,
} from "./DeviceKeys.ts";
import type { DeviceKey } from "./DeviceKeys.ts";

export const SESSION_PATH = "/api/auth/session";

export const PROOF_HEADER = "dpop";

export const RENEW_BEFORE = Duration.seconds(60);

export const CLOCK_SKEW_TOLERANCE = Duration.seconds(30);

export const IssuedSession = Schema.Struct({
  accessToken: Schema.String,
  tokenType: Schema.Literal("DPoP"),
  expiresIn: Schema.Int,
});

export type IssuedSession = typeof IssuedSession.Type;

export interface OfferedKey {
  readonly storageId: DeviceId;
  readonly key: DeviceKey;
  readonly proof: string;
}

interface HeldDevice {
  readonly deviceId: DeviceId;
  readonly token: string;
}

interface Access {
  readonly token: string;
  readonly renewAt: number;
}

type Session =
  | {
      readonly _tag: "Access";
      readonly access: Access;
      readonly key: DeviceKey;
    }
  | { readonly _tag: "Bearer" }
  | {
      readonly _tag: "Refused";
      readonly response: HttpClientResponse.HttpClientResponse;
    };

const decodeSession = HttpClientResponse.schemaBodyJson(IssuedSession);

const transportFailure =
  (request: HttpClientRequest.HttpClientRequest) =>
  (cause: DeviceKeyFailed): HttpClientError.HttpClientError =>
    new HttpClientError.HttpClientError({
      reason: new HttpClientError.TransportError({
        request,
        cause,
        description: `the device could not prove its key (${cause.operation})`,
      }),
    });

const heldDeviceOf = (target: BrainTarget): Option.Option<HeldDevice> =>
  Option.flatMap(target.token, (token) => {
    const raw = Redacted.value(token);

    return Option.map(deviceIdOfToken(raw), (deviceId) => ({
      deviceId,
      token: raw,
    }));
  });

const withBearer = (target: BrainTarget) =>
  Option.match(target.token, {
    onNone: () => (request: HttpClientRequest.HttpClientRequest) => request,
    onSome: (token) => (request: HttpClientRequest.HttpClientRequest) =>
      HttpClientRequest.bearerToken(request, token),
  });

const sessionKey = (target: BrainTarget, device: HeldDevice): string =>
  `${target.baseUrl}#${device.deviceId}`;

const serverOffsetOf = (
  response: HttpClientResponse.HttpClientResponse,
  localMillis: number
): Option.Option<number> =>
  Option.map(
    Option.flatMap(
      Option.fromUndefinedOr(response.headers.date),
      DateTime.make
    ),
    (date) => DateTime.toEpochMillis(date) - localMillis
  );

export class DeviceSessions extends Context.Service<
  DeviceSessions,
  {
    client(
      target: BrainTarget,
      base: HttpClient.HttpClient
    ): HttpClient.HttpClient;
    offerKey(
      method: string,
      url: string
    ): Effect.Effect<Option.Option<OfferedKey>, DeviceKeyFailed>;
    keepKey(
      deviceId: DeviceId,
      offered: OfferedKey
    ): Effect.Effect<void, DeviceKeyFailed>;
    forget(deviceId: DeviceId): Effect.Effect<void>;
  }
>()("cairn/web/queries/DeviceSessions") {
  static readonly layerNoDeps = Layer.effect(
    DeviceSessions,
    Effect.gen(function* () {
      const keys = yield* DeviceKeyStore;
      const sessions = yield* Ref.make<ReadonlyMap<string, Access>>(new Map());
      const offsets = new Map<string, number>();
      const cachedKeys = new Map<DeviceId, DeviceKey>();
      const locks = new Map<string, Semaphore.Semaphore>();

      const renewalLock = (id: string) => {
        const existing = locks.get(id);

        if (existing !== undefined) {
          return existing;
        }

        const lock = Semaphore.makeUnsafe(1);

        locks.set(id, lock);

        return lock;
      };

      const serverSeconds = (origin: string) =>
        Effect.map(Clock.currentTimeMillis, (now) =>
          Math.floor((now + (offsets.get(origin) ?? 0)) / 1000)
        );

      const keyFor = Effect.fnUntraced(function* (device: HeldDevice) {
        const cached = cachedKeys.get(device.deviceId);

        if (cached !== undefined || !keys.persistent) {
          return Option.fromUndefinedOr(cached);
        }

        const storageId = storageIdFor(device.deviceId);
        const held = yield* keys.find(storageId);

        if (Option.isNone(held) && storageId !== device.deviceId) {
          return yield* new DeviceKeyFailed({
            operation: "missing",
            cause: "The paired key is missing. Pair this browser again.",
          });
        }

        const key = Option.isSome(held)
          ? held.value
          : yield* keys.keep(storageId, yield* createDeviceKey);

        cachedKeys.set(device.deviceId, key);

        return Option.some(key);
      });

      const learnClock = Effect.fnUntraced(function* (
        origin: string,
        response: HttpClientResponse.HttpClientResponse
      ) {
        const local = yield* Clock.currentTimeMillis;
        const learned = serverOffsetOf(response, local);
        const before = offsets.get(origin) ?? 0;

        if (Option.isNone(learned)) {
          return false;
        }

        offsets.set(origin, learned.value);

        return (
          Math.abs(learned.value - before) >
          Duration.toMillis(CLOCK_SKEW_TOLERANCE)
        );
      });

      const requestSession = Effect.fnUntraced(function* (
        target: BrainTarget,
        device: HeldDevice,
        key: DeviceKey,
        base: HttpClient.HttpClient
      ) {
        const url = `${target.baseUrl}${SESSION_PATH}`;
        const proof = yield* signProof(key, {
          method: "POST",
          url,
          token: Option.some(device.token),
          nowSeconds: yield* serverSeconds(new URL(url).origin),
        });

        return yield* base.execute(
          HttpClientRequest.post(url).pipe(
            HttpClientRequest.setHeaders({
              authorization: `DPoP ${device.token}`,
              [PROOF_HEADER]: proof,
            }),
            HttpClientRequest.acceptJson,
            HttpClientRequest.bodyText("{}", "application/json")
          )
        );
      });

      const openSession = Effect.fnUntraced(function* (
        target: BrainTarget,
        device: HeldDevice,
        key: DeviceKey,
        base: HttpClient.HttpClient
      ) {
        const first = yield* requestSession(target, device, key, base);
        const skewed = yield* learnClock(new URL(target.baseUrl).origin, first);
        const response =
          first.status === 401 && skewed
            ? yield* requestSession(target, device, key, base)
            : first;

        if (response.status === 404) {
          return { _tag: "Bearer" } satisfies Session;
        }

        if (response.status < 200 || response.status >= 300) {
          return { _tag: "Refused", response } satisfies Session;
        }

        const issued = yield* decodeSession(response).pipe(Effect.option);

        if (Option.isNone(issued)) {
          return { _tag: "Refused", response } satisfies Session;
        }

        const now = yield* Clock.currentTimeMillis;
        const access: Access = {
          token: issued.value.accessToken,
          renewAt:
            now +
            Math.max(
              0,
              issued.value.expiresIn * 1000 - Duration.toMillis(RENEW_BEFORE)
            ),
        };

        yield* Ref.update(
          sessions,
          (current) =>
            new Map([...current, [sessionKey(target, device), access]])
        );

        return { _tag: "Access", access, key } satisfies Session;
      });

      const sessionFor = (
        target: BrainTarget,
        device: HeldDevice,
        base: HttpClient.HttpClient,
        stale: Option.Option<string>
      ) =>
        Effect.suspend(() =>
          renewalLock(sessionKey(target, device)).withPermit(
            Effect.gen(function* () {
              const key = yield* keyFor(device);

              if (Option.isNone(key)) {
                return { _tag: "Bearer" } satisfies Session;
              }

              const now = yield* Clock.currentTimeMillis;
              const cached = Option.filter(
                Option.fromUndefinedOr(
                  (yield* Ref.get(sessions)).get(sessionKey(target, device))
                ),
                (access) =>
                  access.renewAt > now && !Option.contains(stale, access.token)
              );

              return Option.isSome(cached)
                ? ({
                    _tag: "Access",
                    access: cached.value,
                    key: key.value,
                  } satisfies Session)
                : yield* openSession(target, device, key.value, base);
            })
          )
        );

      const signed = Effect.fnUntraced(function* (
        request: HttpClientRequest.HttpClientRequest,
        access: Access,
        key: DeviceKey
      ) {
        const proof = yield* signProof(key, {
          method: request.method,
          url: request.url,
          token: Option.some(access.token),
          nowSeconds: yield* serverSeconds(new URL(request.url).origin),
        });

        return HttpClientRequest.setHeaders(request, {
          authorization: `DPoP ${access.token}`,
          [PROOF_HEADER]: proof,
        });
      });

      const sendAsDevice = (
        target: BrainTarget,
        device: HeldDevice,
        base: HttpClient.HttpClient,
        request: HttpClientRequest.HttpClientRequest
      ) =>
        Effect.gen(function* () {
          const session = yield* sessionFor(
            target,
            device,
            base,
            Option.none()
          );

          if (session._tag === "Bearer") {
            return yield* base.execute(withBearer(target)(request));
          }

          if (session._tag === "Refused") {
            return session.response;
          }

          const first = yield* base.execute(
            yield* signed(request, session.access, session.key)
          );

          if (first.status !== 401) {
            return first;
          }

          const renewed = yield* sessionFor(
            target,
            device,
            base,
            Option.some(session.access.token)
          );

          if (renewed._tag !== "Access") {
            return first;
          }

          return yield* base.execute(
            yield* signed(request, renewed.access, renewed.key)
          );
        }).pipe(
          Effect.mapError((failure) =>
            HttpClientError.isHttpClientError(failure)
              ? failure
              : transportFailure(request)(failure)
          )
        );

      const client = (
        target: BrainTarget,
        base: HttpClient.HttpClient
      ): HttpClient.HttpClient =>
        Option.match(heldDeviceOf(target), {
          onNone: () => HttpClient.mapRequest(base, withBearer(target)),
          onSome: (device) =>
            HttpClient.makeWith<
              never,
              never,
              HttpClientError.HttpClientError,
              never
            >(
              (request) =>
                Effect.flatMap(request, (sent) =>
                  sendAsDevice(target, device, base, sent)
                ),
              (request) => Effect.succeed(request)
            ),
        });

      const offerKey = Effect.fn("DeviceSessions.offerKey")(function* (
        method: string,
        url: string
      ) {
        if (!keys.persistent) {
          return Option.none<OfferedKey>();
        }

        const generated = yield* createDeviceKey;
        const storageId = yield* storageIdOfKey(generated);

        yield* keys.keep(storageId, generated);

        return yield* Effect.gen(function* () {
          const stored = yield* keys.find(storageId);
          const key = yield* Effect.fromOption(
            stored,
            () =>
              new DeviceKeyFailed({
                operation: "read",
                cause: "The browser did not retain its device key",
              })
          );
          const proof = yield* signProof(key, {
            method,
            url,
            token: Option.none(),
            nowSeconds: yield* serverSeconds(new URL(url).origin),
          });

          return Option.some({ key, proof, storageId } satisfies OfferedKey);
        }).pipe(Effect.onError(() => keys.forget(storageId)));
      });

      return DeviceSessions.of({
        client,
        offerKey,
        keepKey: (deviceId, offered) =>
          Effect.gen(function* () {
            const id = storageIdFor(deviceId);

            if (id !== offered.storageId) {
              yield* keys.keep(id, offered.key);
              yield* keys.forget(offered.storageId);
            }

            cachedKeys.set(deviceId, offered.key);
          }),
        forget: (deviceId) =>
          Effect.andThen(
            Ref.update(
              sessions,
              (current) =>
                new Map(
                  [...current].filter(
                    ([held]) => !held.endsWith(`#${deviceId}`)
                  )
                )
            ),
            Effect.suspend(() => {
              cachedKeys.delete(deviceId);
              for (const id of locks.keys()) {
                if (id.endsWith(`#${deviceId}`)) {
                  locks.delete(id);
                }
              }

              return keys.forget(storageIdFor(deviceId));
            })
          ),
      });
    })
  );
}
