import {
  BindDeviceKey,
  Device,
  PairDevice,
  TouchDevice,
} from "@cairn/domain/aggregates/Device";
import { LinkPeerBrain, PeerBrain } from "@cairn/domain/aggregates/PeerBrain";
import {
  Actor,
  AuthMiddleware,
  CurrentActor,
  Unauthenticated,
} from "@cairn/domain/Auth";
import { BRAIN_KEY, BrainId, DeviceId } from "@cairn/domain/Ids";
import { DevicePlatform, HttpUrl, Origin, Title } from "@cairn/domain/Types";
import type { PeerCapabilities } from "@cairn/domain/Types";
import { SettingsView } from "@cairn/domain/views/SettingsView";
import type { BrainSettings } from "@cairn/domain/views/SettingsView";
import { CredentialVault } from "@cairn/harness/vault/CredentialVault";
import {
  Clock,
  Context,
  Deferred,
  Effect,
  Layer,
  Option,
  Redacted,
  Ref,
  Result,
  Schema,
  Stream,
} from "effect";
import { SecureRandom } from "effect/crypto";
import { Base64Url } from "effect/encoding";
import { Headers } from "effect/http";
import type { HttpServerRequest } from "effect/http";

import { BrainConfig, PROTOCOL_VERSION } from "../config/BrainConfig.ts";
import {
  isLoopbackAddress,
  isLoopbackOrigin,
  isTrustedPeer,
} from "../config/Loopback.ts";
import { DomainAccess } from "../model/DomainAccess.ts";
import { superviseForever } from "../ops/Supervise.ts";
import {
  checkProof,
  markProof,
  NO_PROOF_MARKS,
  PROOF_HEADER,
  proofUrlMatches,
} from "./DeviceProof.ts";
import type { CheckedProof, ProofFailure, ProofMarks } from "./DeviceProof.ts";
import {
  accessToken,
  authorizationOf,
  deviceToken,
  digestOf,
  hexOf,
  normalizePairingCode,
  pairingCodeOf,
  parseToken,
  PAIRING_CODE_LENGTH,
  sameText,
  secretOf,
  signatureOf,
  TOKEN_SECRET_BYTES,
} from "./Tokens.ts";

export const PAIRING_CODE_TTL_MILLIS = 5 * 60 * 1000;

export const WS_TICKET_TTL_MILLIS = 30 * 1000;

export const MAX_PAIRING_FAILURES = 5;

export const MAX_WS_TICKETS = 1024;

export const TOUCH_THROTTLE_MILLIS = 60 * 1000;

export const ACCESS_TTL_MILLIS = 10 * 60 * 1000;

export const PAIRED_ACCESS = "full" as const;

export const ADMISSION_HEADER = "x-cairn-admitted";

export const TAILSCALE_LOGIN_HEADER = "tailscale-user-login";

export const FORWARDED_HEADERS: ReadonlyArray<string> = [
  "x-forwarded-for",
  "forwarded",
  "x-real-ip",
];

export const LOCAL_DEVICE = DeviceId.make("local");

export const OWNER_DEVICE = DeviceId.make("owner");

export const PEER_CAPABILITIES: PeerCapabilities = {
  protocolVersion: PROTOCOL_VERSION,
  delegation: true,
  handoff: false,
};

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

export const PairedAccess = Schema.Literal(PAIRED_ACCESS);

export const PairedDevice = Schema.Struct({
  deviceId: DeviceId,
  token: Schema.String,
  brainId: BrainId,
  name: Schema.String,
  binding: DeviceBinding,
  access: PairedAccess,
});

export type PairedDevice = typeof PairedDevice.Type;

export const PairedPeer = Schema.Struct({
  brainId: BrainId,
  name: Schema.String,
  peer: Schema.Literal(true),
});

export type PairedPeer = typeof PairedPeer.Type;

export const PairingRefusal = Schema.Literals([
  "invalid_code",
  "self_link",
  "commit_failed",
  "proof_refused",
]);

export type PairingRefusal = typeof PairingRefusal.Type;

export class PairingRefused extends Schema.TaggedError<PairingRefused>()(
  "PairingRefused",
  { message: Schema.String, reason: PairingRefusal }
) {}

export const SessionRefusal = Schema.Literals([
  "unauthenticated",
  "proof_refused",
  "key_mismatch",
  "commit_failed",
]);

export type SessionRefusal = typeof SessionRefusal.Type;

export class SessionRefused extends Schema.TaggedError<SessionRefused>()(
  "SessionRefused",
  {
    message: Schema.String,
    reason: SessionRefusal,
    proof: Schema.Option(Schema.String),
  }
) {}

export const IssuedSession = Schema.Struct({
  accessToken: Schema.String,
  tokenType: Schema.Literal("DPoP"),
  expiresIn: Schema.Int,
  expiresAt: Schema.Int,
  deviceId: DeviceId,
  access: PairedAccess,
});

export type IssuedSession = typeof IssuedSession.Type;

const AccessClaims = Schema.Struct({
  deviceId: DeviceId,
  thumbprint: Schema.String,
  expiresAt: Schema.Int,
});

type AccessClaims = typeof AccessClaims.Type;

const AccessClaimsJson = Schema.fromJsonString(AccessClaims);

const encodeAccessClaims = Schema.encodeSync(AccessClaimsJson);

const decodeAccessClaims = Schema.decodeUnknownOption(AccessClaimsJson);

export interface PairingCodeOptions {
  readonly ttlMillis?: number;
  readonly label?: string;
}

export interface IssuedCode {
  readonly code: string;
  readonly expiresAt: number;
  readonly access: typeof PAIRED_ACCESS;
}

export interface IssuedTicket {
  readonly ticket: string;
  readonly expiresAt: number;
}

interface PendingCode {
  readonly expiresAt: number;
  readonly label: Option.Option<string>;
}

interface CodeBook {
  readonly codes: ReadonlyMap<string, PendingCode>;
  readonly failures: number;
}

interface PendingTicket {
  readonly actor: Actor;
  readonly expiresAt: number;
}

interface Revocations {
  readonly revoked: ReadonlySet<string>;
  readonly waiters: ReadonlyMap<string, Deferred.Deferred<"revoked">>;
}

const ActorJson = Schema.fromJsonString(Actor);

const encodeActor = Schema.encodeSync(ActorJson);

const decodeActor = Schema.decodeUnknownOption(ActorJson);

const textDecoder = new TextDecoder();

export const actorKey = (actor: Actor): Option.Option<string> => {
  if (actor._tag === "Device") {
    return actor.deviceId === LOCAL_DEVICE || actor.deviceId === OWNER_DEVICE
      ? Option.none()
      : Option.some(`device:${actor.deviceId}`);
  }

  return actor._tag === "PeerBrain"
    ? Option.some(`peer:${actor.brainId}`)
    : Option.none();
};

const unexpired =
  (now: number) =>
  <A extends { readonly expiresAt: number }>(
    entries: ReadonlyMap<string, A>
  ): Map<string, A> =>
    new Map([...entries].filter(([, entry]) => entry.expiresAt > now));

export const isForwarded = (
  request: HttpServerRequest.HttpServerRequest
): boolean =>
  FORWARDED_HEADERS.some((name) => Headers.has(request.headers, name));

export const isLoopbackPeer = (
  request: HttpServerRequest.HttpServerRequest
): boolean => Option.exists(request.remoteAddress, isLoopbackAddress);

export const isTrustedProxyPeer = (
  request: HttpServerRequest.HttpServerRequest,
  trusted: ReadonlyArray<string>
): boolean =>
  Option.exists(request.remoteAddress, (address) =>
    isTrustedPeer(address, trusted)
  );

export const isDirectLoopback = (
  request: HttpServerRequest.HttpServerRequest
): boolean => isLoopbackPeer(request) && !isForwarded(request);

export const originOf = (
  request: HttpServerRequest.HttpServerRequest
): Option.Option<string> => Headers.get(request.headers, "origin");

const commitFailed = (what: string) => (cause: unknown) =>
  new PairingRefused({
    message: `Pairing failed while ${what}: ${String(cause)}. Try again with a new pairing code.`,
    reason: "commit_failed",
  });

const stripHeaders = (headers: Headers.Headers): Headers.Headers =>
  Headers.remove(
    Headers.remove(Headers.remove(headers, ADMISSION_HEADER), "authorization"),
    PROOF_HEADER
  );

export const pathOfRequest = (
  request: HttpServerRequest.HttpServerRequest
): string => new URL(request.url, "http://cairn.invalid").pathname;

const sessionRefused = (reason: SessionRefusal, message: string) =>
  new SessionRefused({ message, reason, proof: Option.none() });

const proofRefusedMessage = (failure: ProofFailure): string =>
  `The brain refused this device's proof of its key (${failure}). Check the device clock, reload, or pair this device again.`;

export type PairResult =
  | ({ readonly _tag: "Device" } & PairedDevice)
  | ({ readonly _tag: "Peer" } & PairedPeer);

export class AuthGate extends Context.Service<
  AuthGate,
  {
    readonly descriptor: AuthDescriptor;
    issuePairingCode(options?: PairingCodeOptions): Effect.Effect<IssuedCode>;
    pair(
      request: PairRequest,
      origin: Option.Option<string>
    ): Effect.Effect<PairResult, PairingRefused>;
    pairWithProof(
      request: PairRequest,
      from: HttpServerRequest.HttpServerRequest
    ): Effect.Effect<PairResult, PairingRefused>;
    openSession(
      from: HttpServerRequest.HttpServerRequest
    ): Effect.Effect<IssuedSession, SessionRefused>;
    authenticate(
      request: HttpServerRequest.HttpServerRequest
    ): Effect.Effect<Option.Option<Actor>>;
    issueWsTicket(actor: Actor): Effect.Effect<IssuedTicket>;
    redeemWsTicket(ticket: string): Effect.Effect<Option.Option<Actor>>;
    admit(
      request: HttpServerRequest.HttpServerRequest,
      actor: Actor,
      url?: string
    ): HttpServerRequest.HttpServerRequest;
    admitted(headers: Headers.Headers): Effect.Effect<Option.Option<Actor>>;
    stripForged(
      request: HttpServerRequest.HttpServerRequest
    ): HttpServerRequest.HttpServerRequest;
    originAllowed(origin: Option.Option<string>): boolean;
    corsAllows(origin: string): boolean;
    notifyRevoked(deviceId: DeviceId): Effect.Effect<void>;
    notifyPeerUnlinked(brainId: BrainId): Effect.Effect<void>;
    awaitRevoked(actor: Actor): Effect.Effect<void>;
    readonly pendingCodes: Effect.Effect<number>;
  }
>()("cairn/server/auth/AuthGate") {
  static readonly layer = Layer.effect(
    AuthGate,
    Effect.gen(function* () {
      const config = yield* BrainConfig;
      const vault = yield* CredentialVault;
      const access = yield* DomainAccess;
      const random = yield* SecureRandom.SecureRandom;
      const admissionKey = yield* random.randomBytes(32);
      const accessKey = yield* random.randomBytes(32);
      const proofMarks = yield* Ref.make<ProofMarks>(NO_PROOF_MARKS);
      const codeBook = yield* Ref.make<CodeBook>({
        codes: new Map(),
        failures: 0,
      });
      const tickets = yield* Ref.make<ReadonlyMap<string, PendingTicket>>(
        new Map()
      );
      const revocations = yield* Ref.make<Revocations>({
        revoked: new Set(),
        waiters: new Map(),
      });
      const touches = yield* Ref.make<ReadonlyMap<string, number>>(new Map());
      const ownerLogin = Option.orElse(
        config.trustedProxyUser,
        () => config.owner
      );

      const descriptor: AuthDescriptor = {
        brainId: config.brainId,
        name: config.name,
        protocolVersion: PROTOCOL_VERSION,
        authMode: config.authMode,
        authModes: [
          "pairing-code",
          "dpop",
          "bearer-token",
          "ws-ticket",
          ...(config.authMode === "proxy" ? ["trusted-proxy"] : []),
          ...(config.authMode === "tailscale" ? ["tailscale"] : []),
          ...(config.authMode === "local" ? ["loopback"] : []),
        ],
        pairingEnabled: true,
        version: config.version,
        ...Option.match(config.publicUrl, {
          onNone: () => ({}),
          onSome: (publicUrl) => ({ publicUrl }),
        }),
      };

      const isRevokedKey = (key: string) =>
        Effect.map(Ref.get(revocations), (current) => current.revoked.has(key));

      const fire = (key: string) =>
        Effect.flatMap(
          Ref.modify(revocations, (current) => [
            current.waiters.get(key),
            {
              revoked: new Set([...current.revoked, key]),
              waiters: new Map(
                [...current.waiters].filter(([waiting]) => waiting !== key)
              ),
            },
          ]),
          (waiter) =>
            waiter === undefined
              ? Effect.void
              : Effect.asVoid(Deferred.succeed(waiter, "revoked"))
        );

      const forgive = (key: string) =>
        Ref.update(revocations, (current) => ({
          revoked: new Set(
            [...current.revoked].filter((revoked) => revoked !== key)
          ),
          waiters: current.waiters,
        }));

      const notifyRevoked = Effect.fn("AuthGate.notifyRevoked")(function* (
        deviceId: DeviceId
      ) {
        yield* fire(`device:${deviceId}`);
        yield* vault
          .removeDevice(deviceId)
          .pipe(
            Effect.catchTag("VaultError", (error) =>
              Effect.logWarning(
                "could not drop a revoked device's secret",
                error
              )
            )
          );
      });

      const notifyPeerUnlinked = Effect.fn("AuthGate.notifyPeerUnlinked")(
        function* (brainId: BrainId) {
          yield* fire(`peer:${brainId}`);
          yield* vault
            .removePeer(brainId)
            .pipe(
              Effect.catchTag("VaultError", (error) =>
                Effect.logWarning(
                  "could not drop an unlinked peer's secret",
                  error
                )
              )
            );
        }
      );

      const awaitRevoked = (actor: Actor): Effect.Effect<void> =>
        Option.match(actorKey(actor), {
          onNone: () => Effect.never,
          onSome: (key) =>
            Effect.gen(function* () {
              const fresh = yield* Deferred.make<"revoked">();
              const waiter = yield* Ref.modify(revocations, (current) => {
                if (current.revoked.has(key)) {
                  return [Option.none<Deferred.Deferred<"revoked">>(), current];
                }

                const existing = current.waiters.get(key);

                return existing === undefined
                  ? [
                      Option.some(fresh),
                      {
                        revoked: current.revoked,
                        waiters: new Map([...current.waiters, [key, fresh]]),
                      },
                    ]
                  : [Option.some(existing), current];
              });

              if (Option.isSome(waiter)) {
                yield* Effect.asVoid(Deferred.await(waiter.value));
              }
            }),
        });

      const issuePairingCode = Effect.fn("AuthGate.issuePairingCode")(
        function* (options: PairingCodeOptions = {}) {
          const now = yield* Clock.currentTimeMillis;
          const code = pairingCodeOf(
            yield* random.randomBytes(PAIRING_CODE_LENGTH)
          );
          const expiresAt =
            now + (options.ttlMillis ?? PAIRING_CODE_TTL_MILLIS);

          yield* Ref.update(codeBook, (book) => ({
            codes: new Map([
              ...unexpired(now)(book.codes),
              [
                code,
                { expiresAt, label: Option.fromUndefinedOr(options.label) },
              ],
            ]),
            failures: book.failures,
          }));

          return { code, expiresAt, access: PAIRED_ACCESS };
        }
      );

      const redeemCode = Effect.fn("AuthGate.redeemCode")(function* (
        raw: string
      ) {
        const now = yield* Clock.currentTimeMillis;
        const code = normalizePairingCode(raw);
        const redeemed = yield* Ref.modify(codeBook, (book) => {
          const live = unexpired(now)(book.codes);

          if (live.has(code)) {
            live.delete(code);

            return [true, { codes: live, failures: book.failures }];
          }

          const failures = book.failures + 1;

          return failures >= MAX_PAIRING_FAILURES
            ? [false, { codes: new Map<string, PendingCode>(), failures: 0 }]
            : [false, { codes: live, failures }];
        });

        if (!redeemed) {
          return yield* new PairingRefused({
            message:
              "Pairing refused: the code is wrong, used or expired. Ask the brain for a new pairing code.",
            reason: "invalid_code",
          });
        }

        return code;
      });

      const inspectProof = Effect.fn("AuthGate.inspectProof")(function* (
        request: HttpServerRequest.HttpServerRequest,
        token: Option.Option<string>,
        thumbprint: Option.Option<string>
      ) {
        const nowSeconds = Math.floor((yield* Clock.currentTimeMillis) / 1000);
        const checked = checkProof(Headers.get(request.headers, PROOF_HEADER), {
          method: request.method,
          urlMatches: proofUrlMatches({
            host: Headers.get(request.headers, "host"),
            path: pathOfRequest(request),
            publicUrl: config.publicUrl,
          }),
          accessToken: token,
          thumbprint,
          nowSeconds,
        });

        return checked;
      });

      const rememberProof = (proof: CheckedProof) =>
        Effect.gen(function* () {
          const now = Math.floor((yield* Clock.currentTimeMillis) / 1000);

          return yield* Ref.modify(proofMarks, (marks) =>
            markProof(marks, proof, now)
          );
        });

      const verifyProof = Effect.fn("AuthGate.verifyProof")(function* (
        request: HttpServerRequest.HttpServerRequest,
        token: Option.Option<string>,
        thumbprint: Option.Option<string>
      ) {
        const checked = yield* inspectProof(request, token, thumbprint);

        if (Result.isFailure(checked)) {
          return checked;
        }

        return (yield* rememberProof(checked.success))
          ? checked
          : Result.fail<ProofFailure>("replayed");
      });

      const bindKey = Effect.fn("AuthGate.bindKey")(function* (
        deviceId: DeviceId,
        thumbprint: string
      ) {
        const stored = yield* vault
          .modifyDevice(deviceId, (device) =>
            Option.isSome(device.keyThumbprint)
              ? device
              : { ...device, keyThumbprint: Option.some(thumbprint) }
          )
          .pipe(
            Effect.mapError(
              (cause) =>
                new SessionRefused({
                  message: `Binding this device to its key failed while storing it: ${String(cause)}. Try again.`,
                  reason: "commit_failed",
                  proof: Option.none(),
                })
            )
          );

        if (
          !Option.exists(
            Option.flatMap(stored, (device) => device.keyThumbprint),
            (bound) => bound === thumbprint
          )
        ) {
          return yield* new SessionRefused({
            message:
              "This device's credential is bound to a different key. Pair this device again.",
            reason: "key_mismatch",
            proof: Option.some("key_mismatch"),
          });
        }

        yield* Effect.logInfo("bound a device to its key").pipe(
          Effect.annotateLogs({ event: "device_key_bound", deviceId })
        );

        return thumbprint;
      });

      const recordBinding = (deviceId: DeviceId, thumbprint: string) =>
        access
          .run(
            Effect.gen(function* () {
              const devices = yield* Device;

              yield* devices.send(new BindDeviceKey({ deviceId, thumbprint }), {
                commandId: `bind:${deviceId}`,
              });
            })
          )
          .pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning(
                "could not record a device's key binding",
                cause
              )
            )
          );

      const pairDevice = Effect.fn("AuthGate.pairDevice")(function* (
        request: PairRequest,
        origin: Option.Option<string>,
        thumbprint: Option.Option<string>
      ) {
        const id = `dev-${hexOf(yield* random.randomBytes(8))}`;
        const deviceId = DeviceId.make(
          Option.match(thumbprint, {
            onNone: () => id,
            onSome: (fingerprint) => `${id}:${fingerprint}`,
          })
        );
        const secret = secretOf(yield* random.randomBytes(TOKEN_SECRET_BYTES));
        const allowedOrigin = Option.filter(
          Option.flatMap(origin, Schema.decodeOption(Origin)),
          (value) => config.allowedOrigins.includes(value)
        );

        yield* vault
          .setDevice(deviceId, {
            tokenDigest: Redacted.make(digestOf(secret)),
            keyThumbprint: thumbprint,
            push: Option.none(),
          })
          .pipe(Effect.mapError(commitFailed("storing the device secret")));

        yield* access
          .run(
            Effect.gen(function* () {
              const devices = yield* Device;

              yield* devices.send(
                new PairDevice({
                  deviceId,
                  label: request.label,
                  platform: request.platform ?? "desktop",
                  allowedOrigin,
                }),
                { commandId: `pair:${deviceId}` }
              );

              if (Option.isSome(thumbprint)) {
                yield* devices.send(
                  new BindDeviceKey({ deviceId, thumbprint: thumbprint.value }),
                  { commandId: `bind:${deviceId}` }
                );
              }
            })
          )
          .pipe(
            Effect.tapError(() => Effect.ignore(vault.removeDevice(deviceId))),
            Effect.mapError(commitFailed("recording the device"))
          );

        yield* forgive(`device:${deviceId}`);
        yield* Effect.logInfo("paired a device").pipe(
          Effect.annotateLogs({
            event: "device_paired",
            deviceId,
            binding: Option.isSome(thumbprint) ? "key" : "token",
          })
        );

        return {
          _tag: "Device" as const,
          deviceId,
          token: deviceToken(deviceId, secret),
          brainId: config.brainId,
          name: config.name,
          binding: Option.isSome(thumbprint)
            ? ("key" as const)
            : ("token" as const),
          access: PAIRED_ACCESS,
        };
      });

      const linkPeer = Effect.fn("AuthGate.linkPeer")(function* (
        peer: PeerHandshake
      ) {
        if (peer.brainId === config.brainId) {
          return yield* new PairingRefused({
            message:
              "Pairing refused: a brain cannot link to itself. Link two different brains.",
            reason: "self_link",
          });
        }

        yield* access
          .run(
            Effect.gen(function* () {
              const peers = yield* PeerBrain;

              yield* peers
                .send(
                  new LinkPeerBrain({
                    brainId: peer.brainId,
                    selfBrainId: config.brainId,
                    name: peer.name,
                    baseUrl: peer.baseUrl,
                    capabilities: PEER_CAPABILITIES,
                    handshake: "ok",
                  })
                )
                .pipe(
                  Effect.catchTag("PeerExists", () =>
                    Effect.logInfo("peer already linked; rotating its secret")
                  )
                );
            })
          )
          .pipe(Effect.mapError(commitFailed("recording the peer link")));

        yield* vault
          .setPeer(peer.brainId, { bearerToken: Redacted.make(peer.secret) })
          .pipe(Effect.mapError(commitFailed("storing the peer secret")));
        yield* forgive(`peer:${peer.brainId}`);
        yield* Effect.logInfo("linked a peer brain").pipe(
          Effect.annotateLogs({ event: "peer_linked", peer: peer.brainId })
        );

        return {
          _tag: "Peer" as const,
          brainId: config.brainId,
          name: config.name,
          peer: true as const,
        };
      });

      const pair = Effect.fn("AuthGate.pair")(function* (
        request: PairRequest,
        origin: Option.Option<string>
      ) {
        yield* redeemCode(request.code);

        return request.peer === undefined
          ? yield* pairDevice(request, origin, Option.none())
          : yield* linkPeer(request.peer);
      });

      const pairWithProof = Effect.fn("AuthGate.pairWithProof")(function* (
        request: PairRequest,
        from: HttpServerRequest.HttpServerRequest
      ) {
        const offered = Headers.has(from.headers, PROOF_HEADER);
        const proof = offered
          ? yield* inspectProof(from, Option.none(), Option.none())
          : Result.fail<ProofFailure>("missing");

        if (offered && Result.isFailure(proof)) {
          return yield* new PairingRefused({
            message: proofRefusedMessage(proof.failure),
            reason: "proof_refused",
          });
        }

        yield* redeemCode(request.code);

        if (Result.isSuccess(proof) && !(yield* rememberProof(proof.success))) {
          return yield* new PairingRefused({
            message: proofRefusedMessage("replayed"),
            reason: "proof_refused",
          });
        }

        return request.peer === undefined
          ? yield* pairDevice(
              request,
              originOf(from),
              Option.map(Result.getSuccess(proof), (held) => held.thumbprint)
            )
          : yield* linkPeer(request.peer);
      });

      const touch = (deviceId: DeviceId) =>
        Effect.gen(function* () {
          const now = yield* Clock.currentTimeMillis;
          const due = yield* Ref.modify(touches, (seen) => {
            const last = seen.get(deviceId);

            return last !== undefined && now - last < TOUCH_THROTTLE_MILLIS
              ? [false, seen]
              : [true, new Map([...seen, [deviceId, now]])];
          });

          if (due) {
            yield* access
              .run(
                Effect.gen(function* () {
                  const devices = yield* Device;

                  yield* devices.send(new TouchDevice({ deviceId }));
                })
              )
              .pipe(
                Effect.catch((error) =>
                  Effect.logDebug("could not touch a device", error)
                ),
                Effect.forkDetach
              );
          }
        });

      const verifyDevice = Effect.fn("AuthGate.verifyDevice")(function* (
        id: string,
        secret: string
      ) {
        const deviceId = Schema.decodeOption(DeviceId)(id);

        if (Option.isNone(deviceId)) {
          return Option.none<Actor>();
        }

        if (yield* isRevokedKey(`device:${deviceId.value}`)) {
          return Option.none<Actor>();
        }

        const stored = yield* vault.device(deviceId.value);
        const valid = Option.filter(stored, (device) =>
          sameText(Redacted.value(device.tokenDigest), digestOf(secret))
        );

        if (Option.isNone(valid)) {
          return Option.none<Actor>();
        }

        if (Option.isSome(valid.value.keyThumbprint)) {
          yield* Effect.logWarning(
            "refused a bearer token for a key-bound device"
          ).pipe(
            Effect.annotateLogs({
              event: "bearer_refused",
              deviceId: deviceId.value,
            })
          );

          return Option.none<Actor>();
        }

        yield* touch(deviceId.value);

        return Option.some<Actor>({ _tag: "Device", deviceId: deviceId.value });
      });

      const accessClaimsOf = (
        payload: string,
        signature: string,
        now: number
      ): Option.Option<AccessClaims> => {
        if (!sameText(signature, signatureOf(accessKey, payload))) {
          return Option.none();
        }

        return Option.filter(
          Result.match(Base64Url.decode(payload), {
            onFailure: () => Option.none<AccessClaims>(),
            onSuccess: (bytes) => decodeAccessClaims(textDecoder.decode(bytes)),
          }),
          (claims) => claims.expiresAt > now
        );
      };

      const verifyAccess = Effect.fn("AuthGate.verifyAccess")(function* (
        request: HttpServerRequest.HttpServerRequest,
        token: string,
        payload: string,
        signature: string
      ) {
        const now = yield* Clock.currentTimeMillis;
        const claims = accessClaimsOf(payload, signature, now);

        if (Option.isNone(claims)) {
          return Option.none<Actor>();
        }

        const { deviceId, thumbprint } = claims.value;

        if (yield* isRevokedKey(`device:${deviceId}`)) {
          return Option.none<Actor>();
        }

        const proof = yield* verifyProof(
          request,
          Option.some(token),
          Option.some(thumbprint)
        );

        if (Result.isFailure(proof)) {
          yield* Effect.logDebug("refused a device proof").pipe(
            Effect.annotateLogs({
              event: "proof_refused",
              deviceId,
              failure: proof.failure,
            })
          );

          return Option.none<Actor>();
        }

        yield* touch(deviceId);

        return Option.some<Actor>({ _tag: "Device", deviceId });
      });

      const openSession = Effect.fn("AuthGate.openSession")(function* (
        from: HttpServerRequest.HttpServerRequest
      ) {
        const presented = Option.flatMap(
          Headers.get(from.headers, "authorization"),
          authorizationOf
        );
        const parsed = Option.flatMap(
          Option.filter(presented, (held) => held.scheme === "DPoP"),
          (held) =>
            Option.map(
              Option.filter(
                parseToken(held.token),
                (token) => token.kind === "device"
              ),
              (token) => ({ ...token, raw: held.token })
            )
        );
        const deviceId = Option.flatMap(parsed, (token) =>
          Schema.decodeOption(DeviceId)(token.id)
        );

        if (Option.isNone(parsed) || Option.isNone(deviceId)) {
          return yield* sessionRefused(
            "unauthenticated",
            "Open a session with Authorization: DPoP <device token> and a DPoP proof."
          );
        }

        const stored = Option.filter(
          yield* vault.device(deviceId.value),
          (device) =>
            sameText(
              Redacted.value(device.tokenDigest),
              digestOf(parsed.value.secret)
            )
        );

        if (
          Option.isNone(stored) ||
          (yield* isRevokedKey(`device:${deviceId.value}`))
        ) {
          return yield* sessionRefused(
            "unauthenticated",
            "The brain does not know this device. Pair it again."
          );
        }

        const proof = yield* verifyProof(
          from,
          Option.some(parsed.value.raw),
          stored.value.keyThumbprint
        );

        if (Result.isFailure(proof)) {
          return yield* new SessionRefused({
            message: proofRefusedMessage(proof.failure),
            reason:
              proof.failure === "key_mismatch"
                ? "key_mismatch"
                : "proof_refused",
            proof: Option.some(proof.failure),
          });
        }

        if (Option.isNone(stored.value.keyThumbprint)) {
          yield* bindKey(deviceId.value, proof.success.thumbprint);
        }

        yield* recordBinding(deviceId.value, proof.success.thumbprint);

        const now = yield* Clock.currentTimeMillis;
        const expiresAt = now + ACCESS_TTL_MILLIS;
        const payload = Base64Url.encode(
          encodeAccessClaims({
            deviceId: deviceId.value,
            thumbprint: proof.success.thumbprint,
            expiresAt,
          })
        );

        yield* touch(deviceId.value);

        return {
          accessToken: accessToken(payload, signatureOf(accessKey, payload)),
          tokenType: "DPoP" as const,
          expiresIn: Math.floor(ACCESS_TTL_MILLIS / 1000),
          expiresAt,
          deviceId: deviceId.value,
          access: PAIRED_ACCESS,
        };
      });

      const verifyPeer = Effect.fn("AuthGate.verifyPeer")(function* (
        id: string,
        secret: string
      ) {
        const brainId = Schema.decodeOption(BrainId)(id);

        if (Option.isNone(brainId)) {
          return Option.none<Actor>();
        }

        if (yield* isRevokedKey(`peer:${brainId.value}`)) {
          return Option.none<Actor>();
        }

        const stored = yield* vault.peer(brainId.value);

        return Option.exists(stored, (peer) =>
          sameText(Redacted.value(peer.bearerToken), secret)
        )
          ? Option.some<Actor>({ _tag: "PeerBrain", brainId: brainId.value })
          : Option.none<Actor>();
      });

      const ownerActor: Actor = { _tag: "Device", deviceId: OWNER_DEVICE };

      const ambientActor = (
        request: HttpServerRequest.HttpServerRequest
      ): Option.Option<Actor> => {
        if (config.authMode === "local") {
          return isDirectLoopback(request)
            ? Option.some<Actor>({ _tag: "Device", deviceId: LOCAL_DEVICE })
            : Option.none();
        }

        if (config.authMode === "proxy") {
          if (!isTrustedProxyPeer(request, config.trustedProxyIps)) {
            return Option.none();
          }

          const login = Option.flatMap(config.trustedProxyHeader, (name) =>
            Headers.get(request.headers, name)
          );

          return Option.isSome(login) &&
            Option.exists(ownerLogin, (owner) => owner === login.value)
            ? Option.some(ownerActor)
            : Option.none();
        }

        if (config.authMode === "tailscale") {
          const login = Headers.get(request.headers, TAILSCALE_LOGIN_HEADER);

          return isLoopbackPeer(request) &&
            Option.isSome(login) &&
            Option.exists(config.owner, (owner) => owner === login.value)
            ? Option.some(ownerActor)
            : Option.none();
        }

        return Option.none();
      };

      const authenticate = Effect.fn("AuthGate.authenticate")(function* (
        request: HttpServerRequest.HttpServerRequest
      ) {
        const presented = Option.flatMap(
          Headers.get(request.headers, "authorization"),
          authorizationOf
        );

        if (Option.isNone(presented)) {
          return ambientActor(request);
        }

        const parsed = parseToken(presented.value.token);

        if (Option.isNone(parsed)) {
          return Option.none<Actor>();
        }

        const { kind, id, secret } = parsed.value;

        if (presented.value.scheme === "DPoP") {
          return kind === "access"
            ? yield* verifyAccess(request, presented.value.token, id, secret)
            : Option.none<Actor>();
        }

        if (kind === "device") {
          return yield* verifyDevice(id, secret);
        }

        return kind === "peer"
          ? yield* verifyPeer(id, secret)
          : Option.none<Actor>();
      });

      const issueWsTicket = Effect.fn("AuthGate.issueWsTicket")(function* (
        actor: Actor
      ) {
        const now = yield* Clock.currentTimeMillis;
        const ticket = secretOf(yield* random.randomBytes(TOKEN_SECRET_BYTES));
        const expiresAt = now + WS_TICKET_TTL_MILLIS;

        yield* Ref.update(tickets, (current) => {
          const live = [...unexpired(now)(current)];
          const kept = live.slice(
            Math.max(0, live.length - (MAX_WS_TICKETS - 1))
          );

          return new Map([...kept, [ticket, { actor, expiresAt }]]);
        });

        return { ticket, expiresAt };
      });

      const redeemWsTicket = Effect.fn("AuthGate.redeemWsTicket")(function* (
        ticket: string
      ) {
        const now = yield* Clock.currentTimeMillis;
        const pass = yield* Ref.modify(tickets, (current) => {
          const live = unexpired(now)(current);
          const found = Option.fromUndefinedOr(live.get(ticket));

          live.delete(ticket);

          return [found, live];
        });

        if (Option.isNone(pass)) {
          return Option.none<Actor>();
        }

        return Option.isSome(actorKey(pass.value.actor)) &&
          (yield* isRevokedKey(
            Option.getOrElse(actorKey(pass.value.actor), () => "")
          ))
          ? Option.none<Actor>()
          : Option.some(pass.value.actor);
      });

      const admit = (
        request: HttpServerRequest.HttpServerRequest,
        actor: Actor,
        url?: string
      ): HttpServerRequest.HttpServerRequest => {
        const payload = Base64Url.encode(encodeActor(actor));
        const seal = `${payload}.${signatureOf(admissionKey, payload)}`;

        return request.modify({
          ...(url === undefined ? {} : { url }),
          headers: Headers.set(
            stripHeaders(request.headers),
            ADMISSION_HEADER,
            seal
          ),
        });
      };

      const admitted = Effect.fn("AuthGate.admitted")(function* (
        headers: Headers.Headers
      ) {
        const seal = Headers.get(headers, ADMISSION_HEADER);

        if (Option.isNone(seal)) {
          return Option.none<Actor>();
        }

        const dot = seal.value.lastIndexOf(".");
        const payload = seal.value.slice(0, Math.max(0, dot));
        const signature = seal.value.slice(dot + 1);

        if (
          dot <= 0 ||
          !sameText(signature, signatureOf(admissionKey, payload))
        ) {
          return Option.none<Actor>();
        }

        const actor = Result.match(Base64Url.decode(payload), {
          onFailure: () => Option.none<Actor>(),
          onSuccess: (bytes) => decodeActor(textDecoder.decode(bytes)),
        });

        if (Option.isNone(actor)) {
          return actor;
        }

        const key = actorKey(actor.value);

        return Option.isSome(key) && (yield* isRevokedKey(key.value))
          ? Option.none<Actor>()
          : actor;
      });

      const corsAllows = (origin: string): boolean =>
        config.allowedOrigins.includes(origin) ||
        (config.authMode === "local" && isLoopbackOrigin(origin));

      const originAllowed = (origin: Option.Option<string>): boolean =>
        Option.match(origin, { onNone: () => true, onSome: corsAllows });

      const applySettings = Effect.fn("AuthGate.applySettings")(function* (
        settings: BrainSettings
      ) {
        for (const line of settings.devices) {
          if (
            line.device._tag === "Revoked" &&
            !(yield* isRevokedKey(`device:${line.deviceId}`))
          ) {
            yield* notifyRevoked(line.deviceId);
          }
        }

        for (const line of settings.peers) {
          if (
            line.peer._tag === "Unlinked" &&
            !(yield* isRevokedKey(`peer:${line.brainId}`))
          ) {
            yield* notifyPeerUnlinked(line.brainId);
          }
        }
      });

      const firstPairingCode = access.run(
        Effect.gen(function* () {
          const view = yield* SettingsView;
          const first = yield* view.get(BRAIN_KEY);
          const paired = Option.exists(first, (settings) =>
            settings.devices.some((line) => line.device._tag === "Paired")
          );

          if (!paired && config.authMode !== "local") {
            const issued = yield* issuePairingCode({ label: "first device" });

            yield* Effect.logInfo(
              `pairing code ${issued.code} (valid five minutes)`
            ).pipe(Effect.annotateLogs({ event: "pairing_code_issued" }));
          }
        })
      );

      const watchRevocations = access.run(
        Effect.gen(function* () {
          const view = yield* SettingsView;

          yield* Stream.runForEach(view.watch(BRAIN_KEY), (settings) =>
            Option.match(settings, {
              onNone: () => Effect.void,
              onSome: applySettings,
            })
          );
        })
      );

      yield* firstPairingCode.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("could not issue the first pairing code", cause)
        ),
        Effect.andThen(
          superviseForever("the revocation watch", watchRevocations)
        ),
        Effect.forkScoped
      );

      return AuthGate.of({
        descriptor,
        issuePairingCode,
        pair,
        pairWithProof,
        openSession,
        authenticate,
        issueWsTicket,
        redeemWsTicket,
        admit,
        admitted,
        stripForged: (request) =>
          request.modify({
            headers: Headers.remove(request.headers, ADMISSION_HEADER),
          }),
        originAllowed,
        corsAllows,
        notifyRevoked,
        notifyPeerUnlinked,
        awaitRevoked,
        pendingCodes: Effect.map(Ref.get(codeBook), (book) => book.codes.size),
      });
    })
  );
}

export const AuthMiddlewareLive = Layer.effect(
  AuthMiddleware,
  Effect.gen(function* () {
    const gate = yield* AuthGate;

    return AuthMiddleware.of((effect, { headers }) =>
      Effect.flatMap(
        gate.admitted(headers),
        Option.match({
          onNone: () => Effect.fail(new Unauthenticated()),
          onSome: (actor) => Effect.provideService(effect, CurrentActor, actor),
        })
      )
    );
  })
);
