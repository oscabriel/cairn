import path from "node:path";

import { BRAIN_KEY, DeviceId } from "@cairn/domain/Ids";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Option, Schema } from "effect";

import {
  bearer,
  bootBrain,
  eventually,
  pairDevice,
  postJson,
  send,
  withApi,
} from "./EndToEndKit.ts";
import type { Brain } from "./EndToEndKit.ts";
import {
  makeProofKey,
  nextJti,
  nowSeconds,
  signProof,
  tokenHashOf,
} from "./ProofKit.ts";
import type { ProofKey } from "./ProofKit.ts";
import { tempDir, testLimit } from "./TestKit.ts";

const BINDING_LIMIT = testLimit(120_000);

const BoundPairing = Schema.Struct({
  deviceId: Schema.String,
  token: Schema.String,
  binding: Schema.Literals(["key", "token"]),
  access: Schema.Literal("full"),
});

const Session = Schema.Struct({
  accessToken: Schema.String,
  tokenType: Schema.Literal("DPoP"),
  expiresIn: Schema.Int,
  access: Schema.Literal("full"),
});

const Refusal = Schema.Struct({ code: Schema.String });

const codeOf = (body: unknown): Option.Option<string> =>
  Option.map(Schema.decodeUnknownOption(Refusal)(body), (found) => found.code);

const proofFor = Effect.fnUntraced(function* (
  key: ProofKey,
  method: string,
  url: string,
  token: Option.Option<string>,
  iatShift: number
) {
  const now: number = yield* nowSeconds;
  const iat = now + iatShift;

  return yield* signProof(key, {
    htm: method,
    htu: url,
    iat,
    jti: nextJti(),
    ...Option.match(token, {
      onNone: () => ({}),
      onSome: (held) => ({ ath: tokenHashOf(held) }),
    }),
  });
});

const pairWithKey = Effect.fnUntraced(function* (
  brain: Brain,
  key: ProofKey,
  label: string
) {
  const url = `${brain.server.baseUrl}/api/auth/pair`;
  const issued = yield* brain.server.authGate.issuePairingCode();
  const reply = yield* postJson(
    url,
    { code: issued.code, label },
    { dpop: yield* proofFor(key, "POST", url, Option.none(), 0) }
  );

  return yield* Schema.decodeUnknownEffect(BoundPairing)(reply.body);
});

const openSession = Effect.fnUntraced(function* (
  brain: Brain,
  key: ProofKey,
  deviceToken: string
) {
  const url = `${brain.server.baseUrl}/api/auth/session`;

  return yield* postJson(
    url,
    {},
    {
      authorization: `DPoP ${deviceToken}`,
      dpop: yield* proofFor(key, "POST", url, Option.some(deviceToken), 0),
    }
  );
});

const accessOf = Effect.fnUntraced(function* (
  brain: Brain,
  key: ProofKey,
  deviceToken: string
) {
  const opened = yield* openSession(brain, key, deviceToken);

  return yield* Schema.decodeUnknownEffect(Session)(opened.body);
});

const whoamiWith = Effect.fnUntraced(function* (
  brain: Brain,
  headers: Record<string, string>
) {
  const reply = yield* send(`${brain.server.baseUrl}/api/auth/whoami`, {
    headers,
  });

  return reply.status;
});

const signedHeaders = Effect.fnUntraced(function* (
  brain: Brain,
  key: ProofKey,
  accessToken: string,
  method: string,
  pathname: string
) {
  return {
    authorization: `DPoP ${accessToken}`,
    dpop: yield* proofFor(
      key,
      method,
      `${brain.server.baseUrl}${pathname}`,
      Option.some(accessToken),
      0
    ),
  };
});

describe("device key binding", () => {
  it.live(
    "pairs a device to its key, gives it short-lived DPoP access and never takes its token as a bearer",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-bound-");
        const brain = yield* bootBrain({ dataDir: path.join(dir, "brain") });
        const key = yield* makeProofKey;
        const stranger = yield* makeProofKey;
        const paired = yield* pairWithKey(brain, key, "Bound phone");
        const session = yield* accessOf(brain, key, paired.token);
        const whoami = "/api/auth/whoami";
        const signed = yield* signedHeaders(
          brain,
          key,
          session.accessToken,
          "GET",
          whoami
        );
        const accepted = yield* whoamiWith(brain, signed);
        const replayed = yield* whoamiWith(brain, signed);
        const bearerToken = yield* whoamiWith(brain, bearer(paired.token));
        const bearerAccess = yield* whoamiWith(
          brain,
          bearer(session.accessToken)
        );
        const unproved = yield* whoamiWith(brain, {
          authorization: `DPoP ${session.accessToken}`,
        });
        const strangerKey = yield* whoamiWith(
          brain,
          yield* signedHeaders(
            brain,
            stranger,
            session.accessToken,
            "GET",
            whoami
          )
        );
        const otherPath = yield* whoamiWith(
          brain,
          yield* signedHeaders(
            brain,
            key,
            session.accessToken,
            "GET",
            "/api/auth/descriptor"
          )
        );
        const stale = yield* whoamiWith(brain, {
          authorization: `DPoP ${session.accessToken}`,
          dpop: yield* proofFor(
            key,
            "GET",
            `${brain.server.baseUrl}${whoami}`,
            Option.some(session.accessToken),
            -600
          ),
        });
        const deviceTokenAsDpop = yield* whoamiWith(brain, {
          authorization: `DPoP ${paired.token}`,
          dpop: yield* proofFor(
            key,
            "GET",
            `${brain.server.baseUrl}${whoami}`,
            Option.some(paired.token),
            0
          ),
        });
        const ticketPath = "/api/auth/ws-ticket";
        const ticket = yield* postJson(
          `${brain.server.baseUrl}${ticketPath}`,
          {},
          yield* signedHeaders(
            brain,
            key,
            session.accessToken,
            "POST",
            ticketPath
          )
        );
        const bearerTicket = yield* postJson(
          `${brain.server.baseUrl}${ticketPath}`,
          {},
          bearer(paired.token)
        );
        const strangerSession = yield* openSession(
          brain,
          stranger,
          paired.token
        );
        const legacy = yield* pairDevice(brain, "Token laptop");
        const settings = yield* eventually(
          "the bound device in SettingsView",
          withApi(brain, legacy.token, (api) =>
            api.SettingsView.get(BRAIN_KEY)
          ),
          (found) =>
            found !== null &&
            found.devices.length === 2 &&
            found.devices.some(
              (line) =>
                line.deviceId === paired.deviceId &&
                line.device._tag === "Paired" &&
                line.device.keyBound
            )
        );

        yield* brain.stop;

        expect({
          binding: paired.binding,
          access: paired.access,
          tokenType: session.tokenType,
          expiresIn: session.expiresIn,
          accepted,
          replayed,
          bearerToken,
          bearerAccess,
          unproved,
          strangerKey,
          otherPath,
          stale,
          deviceTokenAsDpop,
          ticket: ticket.status,
          bearerTicket: bearerTicket.status,
          strangerSession: [
            strangerSession.status,
            codeOf(strangerSession.body),
          ],
          bindings: settings?.devices.map((line) =>
            line.device._tag === "Paired" ? line.device.keyBound : "revoked"
          ),
        }).toStrictEqual({
          binding: "key",
          access: "full",
          tokenType: "DPoP",
          expiresIn: 600,
          accepted: 200,
          replayed: 401,
          bearerToken: 401,
          bearerAccess: 401,
          unproved: 401,
          strangerKey: 401,
          otherPath: 401,
          stale: 401,
          deviceTokenAsDpop: 401,
          ticket: 200,
          bearerTicket: 401,
          strangerSession: [401, Option.some("key_mismatch")],
          bindings: [true, false],
        });
      }).pipe(Effect.scoped),
    BINDING_LIMIT
  );

  it.live(
    "binds a device paired with a bearer token on its first proved session and refuses the bearer token after",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-migrate-");
        const brain = yield* bootBrain({ dataDir: path.join(dir, "brain") });
        const key = yield* makeProofKey;
        const latecomer = yield* makeProofKey;
        const legacy = yield* pairDevice(brain, "Old phone");
        const before = yield* whoamiWith(brain, bearer(legacy.token));
        const migrated = yield* openSession(brain, key, legacy.token);
        const after = yield* whoamiWith(brain, bearer(legacy.token));
        const again = yield* openSession(brain, key, legacy.token);
        const hijack = yield* openSession(brain, latecomer, legacy.token);
        const stored = yield* brain.server.vault.device(
          DeviceId.make(legacy.deviceId)
        );

        yield* brain.stop;

        expect({
          before,
          migrated: migrated.status,
          after,
          again: again.status,
          hijack: [hijack.status, codeOf(hijack.body)],
          bound: Option.isSome(
            Option.flatMap(stored, (device) => device.keyThumbprint)
          ),
        }).toStrictEqual({
          before: 200,
          migrated: 200,
          after: 401,
          again: 200,
          hijack: [401, Option.some("key_mismatch")],
          bound: true,
        });
      }).pipe(Effect.scoped),
    BINDING_LIMIT
  );

  it.live(
    "ends a revoked device's access tokens and refuses it a new session",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-revoke-bound-");
        const brain = yield* bootBrain({ dataDir: path.join(dir, "brain") });
        const key = yield* makeProofKey;
        const paired = yield* pairWithKey(brain, key, "Lost phone");
        const session = yield* accessOf(brain, key, paired.token);
        const admin = yield* pairDevice(brain, "Desk");
        const whoami = "/api/auth/whoami";
        const before = yield* whoamiWith(
          brain,
          yield* signedHeaders(brain, key, session.accessToken, "GET", whoami)
        );

        yield* withApi(brain, admin.token, (api) =>
          api.RevokeDevice({ deviceId: DeviceId.make(paired.deviceId) })
        );

        const after = yield* eventually(
          "the revoked device's access to end",
          Effect.flatMap(
            signedHeaders(brain, key, session.accessToken, "GET", whoami),
            (headers) => whoamiWith(brain, headers)
          ),
          (status) => status === 401
        );
        const reopened = yield* openSession(brain, key, paired.token);

        yield* brain.stop;

        expect({ before, after, reopened: reopened.status }).toStrictEqual({
          before: 200,
          after: 401,
          reopened: 401,
        });
      }).pipe(Effect.scoped),
    BINDING_LIMIT
  );

  it.live(
    "refuses a pairing whose proof fails without spending the code",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-pair-proof-");
        const brain = yield* bootBrain({ dataDir: path.join(dir, "brain") });
        const key = yield* makeProofKey;
        const url = `${brain.server.baseUrl}/api/auth/pair`;
        const issued = yield* brain.server.authGate.issuePairingCode();
        const wrongUrl = yield* postJson(
          url,
          { code: issued.code, label: "Phone" },
          {
            dpop: yield* proofFor(
              key,
              "POST",
              `${brain.server.baseUrl}/api/auth/session`,
              Option.none(),
              0
            ),
          }
        );
        const validProof = yield* proofFor(key, "POST", url, Option.none(), 0);
        const invalidCode = yield* postJson(
          url,
          { code: "invalid", label: "Phone" },
          { dpop: validProof }
        );
        const retried = yield* postJson(
          url,
          { code: issued.code, label: "Phone" },
          { dpop: validProof }
        );
        const pairedCode = yield* brain.server.authGate.issuePairingCode();

        yield* brain.stop;

        expect({
          invalidCode: codeOf(invalidCode.body),
          wrongUrl: [wrongUrl.status, codeOf(wrongUrl.body)],
          retried: retried.status,
          binding: Option.map(
            Schema.decodeUnknownOption(BoundPairing)(retried.body),
            (found) => found.binding
          ),
          disclosed: pairedCode.access,
        }).toStrictEqual({
          invalidCode: Option.some("invalid_code"),
          wrongUrl: [401, Option.some("proof_refused")],
          retried: 200,
          binding: Option.some("key"),
          disclosed: "full",
        });
      }).pipe(Effect.scoped),
    BINDING_LIMIT
  );
});
