import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { existsSync } from "node:fs";
import { readFile, rename, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import path from "node:path";

import { NodeHttpServer } from "@effect/platform-node";
import {
  Clock,
  Context,
  Deferred,
  Effect,
  Layer,
  Option,
  Redacted,
  Ref,
  Schema,
  SynchronizedRef,
} from "effect";
import { SecureRandom } from "effect/crypto";
import { Base64Url } from "effect/encoding";
import {
  Headers,
  HttpMiddleware,
  HttpServer,
  HttpServerRequest,
  HttpServerResponse,
} from "effect/http";
import { Socket } from "effect/socket";

import {
  AuthMiddleware,
  CairnSpikeApi,
  CurrentActor,
  Unauthenticated,
} from "./SpikeModel.ts";

export const PROTOCOL_VERSION = 1;

export const PAIRING_CODE_LENGTH = 6;

export const PAIRING_CODE_TTL_MILLIS = 5 * 60 * 1000;

export const WS_TICKET_TTL_MILLIS = 30 * 1000;

export const DOMAIN_PATH = "/api/domain";

const PAIRING_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

export const AuthMode = Schema.Literals([
  "pairing-code",
  "bearer-access-token",
  "ws-ticket",
]);

export const AuthDescriptor = Schema.Struct({
  brainId: Schema.String,
  protocolVersion: Schema.Int,
  policy: Schema.Literal("remote-reachable"),
  authModes: Schema.Array(AuthMode),
});
export type AuthDescriptor = typeof AuthDescriptor.Type;

export const PairRequest = Schema.Struct({
  code: Schema.String,
  label: Schema.String,
});

export const PairResponse = Schema.Struct({
  deviceId: Schema.String,
  token: Schema.String,
});

export const WsTicketResponse = Schema.Struct({
  ticket: Schema.String,
  expiresAt: Schema.Int,
});

export const WsHello = Schema.Struct({
  type: Schema.Literal("hello"),
  deviceId: Schema.String,
});

export class SpikeAuthConfig extends Context.Service<
  SpikeAuthConfig,
  {
    readonly brainId: string;
    readonly allowedOrigins: ReadonlyArray<string>;
    readonly dataDir: string;
    readonly port?: number;
    readonly wsTicketTtlMillis?: number;
  }
>()("cairn/domain-sqlite/kill-gate/SpikeAuthConfig") {}

export class PairingRefused extends Schema.TaggedError<PairingRefused>()(
  "PairingRefused",
  { reason: Schema.Literals(["unknown_code", "expired_code"]) }
) {}

export interface Device {
  readonly deviceId: string;
}

const StoredGrant = Schema.Struct({
  deviceId: Schema.String,
  label: Schema.String,
  revoked: Schema.Boolean,
  tokenDigest: Schema.String,
});
type StoredGrant = typeof StoredGrant.Type;

const StoredGrants = Schema.Struct({ grants: Schema.Array(StoredGrant) });
type StoredGrants = typeof StoredGrants.Type;

const decodeStoredGrants = Schema.decodeUnknownEffect(
  Schema.fromJsonString(StoredGrants)
);

interface Expiring {
  readonly deviceId: string;
  readonly expiresAt: number;
}

interface Passes {
  readonly codes: ReadonlyMap<string, number>;
  readonly tickets: ReadonlyMap<string, Expiring>;
}

const noPasses: Passes = { codes: new Map(), tickets: new Map() };

export const DEVICES_FILE = "devices.json";

export const ADMITTED_DEVICE = "x-cairn-admitted-device";

const digest = (secret: string) =>
  createHash("sha256").update(secret).digest("base64url");

const withEntry = <K, V>(map: ReadonlyMap<K, V>, key: K, value: V) =>
  new Map([...map, [key, value]]);

const withoutEntry = <K, V>(map: ReadonlyMap<K, V>, key: K) =>
  new Map([...map].filter(([existing]) => existing !== key));

const BEARER = "Bearer ";

export const bearerOf = (headers: Headers.Headers) =>
  Option.flatMap(Headers.get(headers, "authorization"), (value) => {
    const tokens = new Set(
      value
        .split(",")
        .map((part) => part.trim())
        .filter((part) => part.startsWith(BEARER))
        .map((part) => part.slice(BEARER.length))
    );
    const [only] = tokens;

    return tokens.size === 1 && only !== undefined && only.length > 0
      ? Option.some(only)
      : Option.none();
  });

const sameText = (left: string, right: string) => {
  const a = Buffer.from(left);
  const b = Buffer.from(right);

  return a.length === b.length && timingSafeEqual(a, b);
};

const loadGrants = (file: string) =>
  Effect.promise(async () =>
    existsSync(file) ? await readFile(file, "utf-8") : `{"grants":[]}`
  ).pipe(Effect.flatMap(decodeStoredGrants), Effect.orDie);

const encodeStoredGrants = Schema.encodeEffect(
  Schema.fromJsonString(StoredGrants)
);

const saveGrants = (file: string, stored: StoredGrants) =>
  encodeStoredGrants(stored).pipe(
    Effect.orDie,
    Effect.flatMap((text) =>
      Effect.promise(async () => {
        const staged = `${file}.next`;

        await writeFile(staged, text, "utf-8");
        await rename(staged, file);
      })
    )
  );

const liveGrant = (stored: StoredGrants, deviceId: string) =>
  Option.fromUndefinedOr(
    stored.grants.find((grant) => grant.deviceId === deviceId)
  ).pipe(Option.filter((grant) => !grant.revoked));

const byToken = (current: StoredGrants, headers: Headers.Headers) =>
  bearerOf(headers).pipe(
    Option.flatMap((token) => {
      const tokenDigest = digest(token);

      return Option.fromUndefinedOr(
        current.grants.find((grant) => sameText(grant.tokenDigest, tokenDigest))
      );
    }),
    Option.filter((grant) => !grant.revoked)
  );

export class DeviceGrants extends Context.Service<
  DeviceGrants,
  {
    readonly issuePairingCode: Effect.Effect<string>;
    readonly pair: (
      code: string,
      label: string
    ) => Effect.Effect<
      { readonly deviceId: string; readonly token: Redacted.Redacted },
      PairingRefused
    >;
    readonly authenticate: (
      headers: Headers.Headers
    ) => Effect.Effect<Option.Option<Device>>;
    readonly revoke: (deviceId: string) => Effect.Effect<boolean>;
    readonly awaitRevoked: (deviceId: string) => Effect.Effect<void>;
    readonly issueWsTicket: (
      device: Device
    ) => Effect.Effect<{ readonly ticket: string; readonly expiresAt: number }>;
    readonly redeemWsTicket: (
      ticket: string
    ) => Effect.Effect<Option.Option<Device>>;
    readonly admit: (device: Device) => string;
  }
>()("cairn/domain-sqlite/kill-gate/DeviceGrants") {
  static readonly layer = Layer.effect(
    DeviceGrants,
    Effect.gen(function* () {
      const random = yield* SecureRandom.SecureRandom;
      const config = yield* SpikeAuthConfig;
      const file = path.join(config.dataDir, DEVICES_FILE);
      const ticketTtl = config.wsTicketTtlMillis ?? WS_TICKET_TTL_MILLIS;
      const stored = yield* SynchronizedRef.make(yield* loadGrants(file));
      const passes = yield* Ref.make(noPasses);
      const revocations = new Map<string, Deferred.Deferred<true>>();

      const revocationOf = (deviceId: string) => {
        const existing = revocations.get(deviceId);

        if (existing !== undefined) {
          return existing;
        }

        const created = Deferred.makeUnsafe<true>();

        revocations.set(deviceId, created);

        return created;
      };

      const secret = random
        .randomBytes(32)
        .pipe(Effect.map((bytes) => Base64Url.encode(bytes)));
      const admissionKey = yield* secret;

      const sealOf = (deviceId: string) =>
        createHmac("sha256", admissionKey).update(deviceId).digest("base64url");

      const persist = (change: (current: StoredGrants) => StoredGrants) =>
        SynchronizedRef.updateEffect(stored, (current) => {
          const next = change(current);

          return saveGrants(file, next).pipe(Effect.as(next));
        });

      const issuePairingCode = Effect.gen(function* () {
        const bytes = yield* random.randomBytes(PAIRING_CODE_LENGTH);
        const code = Array.from(
          bytes,
          (byte) => PAIRING_ALPHABET[byte % PAIRING_ALPHABET.length] ?? "0"
        ).join("");
        const expiresAt =
          (yield* Clock.currentTimeMillis) + PAIRING_CODE_TTL_MILLIS;

        yield* Ref.update(passes, (current) => ({
          ...current,
          codes: withEntry(current.codes, code, expiresAt),
        }));

        return code;
      });

      const pair = Effect.fn("DeviceGrants.pair")(function* (
        code: string,
        label: string
      ) {
        const now = yield* Clock.currentTimeMillis;
        const normalized = code.trim().toUpperCase();
        const expiresAt = yield* Ref.modify(passes, (current) => [
          Option.fromUndefinedOr(current.codes.get(normalized)),
          { ...current, codes: withoutEntry(current.codes, normalized) },
        ]);

        if (Option.isNone(expiresAt)) {
          return yield* new PairingRefused({ reason: "unknown_code" });
        }

        if (expiresAt.value <= now) {
          return yield* new PairingRefused({ reason: "expired_code" });
        }

        const token = yield* secret;
        const deviceId = `device-${(yield* secret).slice(0, 12)}`;

        yield* persist((current) => ({
          grants: [
            ...current.grants,
            { deviceId, label, revoked: false, tokenDigest: digest(token) },
          ],
        }));

        return { deviceId, token: Redacted.make(token) };
      });

      const byAdmission = (current: StoredGrants, headers: Headers.Headers) =>
        Headers.get(headers, ADMITTED_DEVICE).pipe(
          Option.flatMap((value) => {
            const split = value.lastIndexOf(".");
            const deviceId = value.slice(0, split);

            return split > 0 &&
              sameText(value.slice(split + 1), sealOf(deviceId))
              ? liveGrant(current, deviceId)
              : Option.none();
          })
        );

      const authenticate = (headers: Headers.Headers) =>
        SynchronizedRef.get(stored).pipe(
          Effect.map((current) =>
            byToken(current, headers).pipe(
              Option.orElse(() => byAdmission(current, headers)),
              Option.map((grant): Device => ({ deviceId: grant.deviceId }))
            )
          )
        );

      const revoke = Effect.fn("DeviceGrants.revoke")(function* (
        deviceId: string
      ) {
        const known = Option.isSome(
          liveGrant(yield* SynchronizedRef.get(stored), deviceId)
        );

        yield* persist((current) => ({
          grants: current.grants.map((grant) =>
            grant.deviceId === deviceId ? { ...grant, revoked: true } : grant
          ),
        }));

        yield* Deferred.succeed(revocationOf(deviceId), true);

        return known;
      });

      const awaitRevoked = (deviceId: string) =>
        SynchronizedRef.get(stored).pipe(
          Effect.flatMap((current) =>
            Option.isNone(liveGrant(current, deviceId))
              ? Effect.void
              : Effect.asVoid(Deferred.await(revocationOf(deviceId)))
          )
        );

      const issueWsTicket = Effect.fn("DeviceGrants.issueWsTicket")(function* (
        device: Device
      ) {
        const ticket = yield* secret;
        const expiresAt = (yield* Clock.currentTimeMillis) + ticketTtl;

        yield* Ref.update(passes, (current) => ({
          ...current,
          tickets: withEntry(current.tickets, digest(ticket), {
            deviceId: device.deviceId,
            expiresAt,
          }),
        }));

        return { ticket, expiresAt };
      });

      const redeemWsTicket = Effect.fn("DeviceGrants.redeemWsTicket")(
        function* (ticket: string) {
          const now = yield* Clock.currentTimeMillis;
          const key = digest(ticket);
          const held = yield* Ref.modify(passes, (current) => [
            Option.fromUndefinedOr(current.tickets.get(key)),
            { ...current, tickets: withoutEntry(current.tickets, key) },
          ]);
          const current = yield* SynchronizedRef.get(stored);

          return held.pipe(
            Option.filter((pass) => pass.expiresAt > now),
            Option.flatMap((pass) => liveGrant(current, pass.deviceId)),
            Option.map((grant): Device => ({ deviceId: grant.deviceId }))
          );
        }
      );

      return DeviceGrants.of({
        issuePairingCode,
        pair,
        authenticate,
        revoke,
        awaitRevoked,
        issueWsTicket,
        redeemWsTicket,
        admit: (device) => `${device.deviceId}.${sealOf(device.deviceId)}`,
      });
    })
  ).pipe(Layer.provide(SecureRandom.layerWebCrypto));
}

export const AuthMiddlewareLive = Layer.effect(
  AuthMiddleware,
  Effect.gen(function* () {
    const grants = yield* DeviceGrants;

    return AuthMiddleware.of((effect, { headers }) =>
      grants.authenticate(headers).pipe(
        Effect.flatMap(
          Option.match({
            onNone: () => Effect.fail(new Unauthenticated()),
            onSome: (device) =>
              Effect.provideService(effect, CurrentActor, {
                _tag: "Device",
                deviceId: device.deviceId,
              }),
          })
        )
      )
    );
  })
);

const noStore = { "cache-control": "no-store" };

const refuse = (status: number, code: string) =>
  HttpServerResponse.jsonUnsafe({ code }, { status, headers: noStore });

const pathOf = (request: HttpServerRequest.HttpServerRequest) =>
  new URL(request.url, "http://loopback").pathname;

const ticketOf = (request: HttpServerRequest.HttpServerRequest) =>
  Option.fromNullishOr(
    new URL(request.url, "http://loopback").searchParams.get("ticket")
  );

const isUpgrade = (request: HttpServerRequest.HttpServerRequest) =>
  Option.exists(
    Headers.get(request.headers, "upgrade"),
    (value) => value.toLowerCase() === "websocket"
  );

const withoutTicket = (request: HttpServerRequest.HttpServerRequest) => {
  const url = new URL(request.url, "http://loopback");

  url.searchParams.delete("ticket");

  return `${url.pathname}${url.search}`;
};

const decodePair = Schema.decodeUnknownEffect(PairRequest);

interface SpikeHttpDependencies {
  readonly api: Effect.Success<typeof CairnSpikeApi>;
  readonly grants: DeviceGrants["Service"];
  readonly config: SpikeAuthConfig["Service"];
}

export const spikeHttpApp = ({
  api,
  grants,
  config,
}: SpikeHttpDependencies) => {
  const descriptor: AuthDescriptor = {
    brainId: config.brainId,
    protocolVersion: PROTOCOL_VERSION,
    policy: "remote-reachable",
    authModes: ["pairing-code", "bearer-access-token", "ws-ticket"],
  };

  const pairRoute = Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const body = yield* request.json.pipe(
      Effect.flatMap(decodePair),
      Effect.option
    );

    if (Option.isNone(body)) {
      return refuse(400, "expected_code_and_label");
    }

    return yield* grants.pair(body.value.code, body.value.label).pipe(
      Effect.map((paired) =>
        HttpServerResponse.jsonUnsafe(
          { deviceId: paired.deviceId, token: Redacted.value(paired.token) },
          { headers: noStore }
        )
      ),
      Effect.catchTag("PairingRefused", (refused) =>
        Effect.succeed(refuse(401, refused.reason))
      )
    );
  });

  const wsTicketRoute = Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const headers = Headers.remove(request.headers, ADMITTED_DEVICE);
    const device = yield* grants.authenticate(headers);

    if (Option.isNone(device)) {
      return refuse(401, "unauthenticated");
    }

    const issued = yield* grants.issueWsTicket(device.value);

    return HttpServerResponse.jsonUnsafe(issued, { headers: noStore });
  });

  const wsRoute = Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const ticket = ticketOf(request);
    const device = Option.isNone(ticket)
      ? Option.none<Device>()
      : yield* grants.redeemWsTicket(ticket.value);

    if (Option.isNone(device)) {
      return refuse(401, "ticket_refused");
    }

    const socket = yield* request.upgrade;

    yield* Effect.scoped(
      Effect.gen(function* () {
        yield* socket.reader;
        const writer = yield* socket.writer;

        yield* writer.write(
          JSON.stringify({ type: "hello", deviceId: device.value.deviceId })
        );
        yield* writer.write(new Socket.CloseEvent(1000, "hello sent"));
      })
    );

    return HttpServerResponse.empty();
  });

  const domainRoute = Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;

    if (isUpgrade(request)) {
      const ticket = ticketOf(request);
      const device = Option.isNone(ticket)
        ? Option.none<Device>()
        : yield* grants.redeemWsTicket(ticket.value);

      if (Option.isNone(device)) {
        return refuse(401, "ticket_refused");
      }

      return yield* api.fetch.pipe(
        Effect.provideService(
          HttpServerRequest.HttpServerRequest,
          request.modify({
            url: withoutTicket(request),
            headers: Headers.set(
              Headers.remove(request.headers, "authorization"),
              ADMITTED_DEVICE,
              grants.admit(device.value)
            ),
          })
        ),
        Effect.raceFirst(
          grants
            .awaitRevoked(device.value.deviceId)
            .pipe(Effect.as(HttpServerResponse.empty({ status: 101 })))
        )
      );
    }

    const headers = Headers.remove(request.headers, ADMITTED_DEVICE);
    const device = yield* grants.authenticate(headers);

    if (Option.isNone(device)) {
      return refuse(401, "unauthenticated");
    }

    return yield* api.fetch.pipe(
      Effect.provideService(
        HttpServerRequest.HttpServerRequest,
        request.modify({ headers })
      )
    );
  });

  const routes = Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const route = pathOf(request);

    if (route === "/api/auth/descriptor" && request.method === "GET") {
      return HttpServerResponse.jsonUnsafe(descriptor, { headers: noStore });
    }

    if (route === "/api/auth/pair" && request.method === "POST") {
      return yield* pairRoute;
    }

    if (route === "/api/auth/ws-ticket" && request.method === "POST") {
      return yield* wsTicketRoute;
    }

    if (route === "/api/ws") {
      return yield* wsRoute;
    }

    if (route === DOMAIN_PATH || route.startsWith(`${DOMAIN_PATH}/`)) {
      return yield* domainRoute;
    }

    return refuse(404, "not_found");
  });

  return routes.pipe(
    Effect.catchTags({
      SocketError: () => Effect.succeed(refuse(500, "socket_failed")),
    }),
    HttpMiddleware.cors({
      allowedOrigins: (origin) => config.allowedOrigins.includes(origin),
      allowedMethods: ["GET", "POST", "OPTIONS"],
      allowedHeaders: ["authorization", "content-type", "traceparent", "b3"],
      maxAge: 600,
    })
  );
};

export const makeSpikeHttpApp = Effect.gen(function* () {
  return {
    api: yield* CairnSpikeApi,
    grants: yield* DeviceGrants,
    config: yield* SpikeAuthConfig,
  };
}).pipe(Effect.map(spikeHttpApp));

export class SpikeServerUrl extends Context.Service<
  SpikeServerUrl,
  { readonly http: string; readonly ws: string }
>()("cairn/domain-sqlite/kill-gate/SpikeServerUrl") {}

export const SpikeServerLive = Layer.effect(
  SpikeServerUrl,
  Effect.gen(function* () {
    const server = yield* HttpServer.HttpServer;
    const { address } = server;
    const port = "port" in address ? address.port : 0;

    return {
      http: `http://127.0.0.1:${port}`,
      ws: `ws://127.0.0.1:${port}`,
    };
  })
).pipe(
  Layer.provideMerge(
    Layer.unwrap(Effect.map(makeSpikeHttpApp, HttpServer.serve()))
  ),
  Layer.provideMerge(
    Layer.unwrap(
      Effect.gen(function* () {
        const config = yield* SpikeAuthConfig;

        return NodeHttpServer.layer(() => createServer(), {
          host: "127.0.0.1",
          port: config.port ?? 0,
        });
      })
    )
  )
);
