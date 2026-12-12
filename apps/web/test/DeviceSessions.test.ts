import { BrainId, DeviceId } from "@cairn/domain/Ids";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Layer, Option, Redacted, Result, Schema } from "effect";
import { Base64Url } from "effect/encoding";
import { HttpClient, HttpClientResponse } from "effect/http";

import { BrainUrl } from "../src/domain/BrainCatalog.ts";
import { BrainHttp } from "../src/queries/BrainHttp.ts";
import type { BrainTarget } from "../src/queries/BrainHttp.ts";
import {
  DeviceKeyFailed,
  DeviceKeyStore,
  memoryDeviceKeys,
  UNKEPT_DEVICE_KEYS,
} from "../src/queries/DeviceKeys.ts";
import type { DeviceKeyStoreShape } from "../src/queries/DeviceKeys.ts";

const BRAIN = BrainId.make("brain-attic");

const BASE = Schema.decodeSync(BrainUrl)("https://attic.example.test");

const DEVICE_TOKEN = "d.dev-attic.device-secret";

const ProofHeader = Schema.fromJsonString(
  Schema.Struct({
    typ: Schema.String,
    alg: Schema.String,
    jwk: Schema.Struct({
      kty: Schema.String,
      crv: Schema.String,
      x: Schema.String,
      y: Schema.String,
    }),
  })
);

const ProofClaims = Schema.fromJsonString(
  Schema.Struct({
    jti: Schema.String,
    htm: Schema.String,
    htu: Schema.String,
    iat: Schema.Int,
    ath: Schema.optionalKey(Schema.String),
  })
);

interface Seen {
  readonly method: string;
  readonly path: string;
  readonly authorization: Option.Option<string>;
  readonly proof: Option.Option<string>;
}

interface Script {
  readonly sessions: Array<number>;
  readonly whoami: Array<number>;
  readonly pairBinding: "key" | "token";
}

const textOf = (part: string): string =>
  Result.match(Base64Url.decode(part), {
    onFailure: () => "",
    onSuccess: (bytes) => new TextDecoder().decode(bytes),
  });

const proofParts = (proof: string) => {
  const [header = "", claims = "", signature = ""] = proof.split(".");

  return {
    header: Schema.decodeSync(ProofHeader)(textOf(header)),
    claims: Schema.decodeSync(ProofClaims)(textOf(claims)),
    signingInput: `${header}.${claims}`,
    signature,
  };
};

const signatureHolds = (proof: string) =>
  Effect.promise(async () => {
    const parts = proofParts(proof);
    const key = await globalThis.crypto.subtle.importKey(
      "jwk",
      { ...parts.header.jwk, ext: true },
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["verify"]
    );

    return await globalThis.crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      key,
      new Uint8Array(Result.getOrThrow(Base64Url.decode(parts.signature))),
      new TextEncoder().encode(parts.signingInput)
    );
  });

const hashOf = (token: string) =>
  Effect.promise(async () =>
    Base64Url.encode(
      new Uint8Array(
        await globalThis.crypto.subtle.digest(
          "SHA-256",
          new TextEncoder().encode(token)
        )
      )
    )
  );

const json = (body: unknown, status = 200) => Response.json(body, { status });

const fakeBrain = (script: Script, seen: Array<Seen>) => {
  let issued = 0;

  return HttpClient.make((request, url) => {
    const entry: Seen = {
      method: request.method,
      path: url.pathname,
      authorization: Option.fromUndefinedOr(request.headers.authorization),
      proof: Option.fromUndefinedOr(request.headers.dpop),
    };

    seen.push(entry);

    const reply = (() => {
      if (url.pathname === "/api/auth/pair") {
        return json({
          deviceId: "dev-attic",
          token: DEVICE_TOKEN,
          brainId: BRAIN,
          name: "Attic",
          binding: Option.isSome(entry.proof) ? script.pairBinding : "token",
          access: "full",
        });
      }

      if (url.pathname === "/api/auth/session") {
        const status = script.sessions.shift() ?? 200;

        issued += 1;

        return status === 200
          ? json({
              accessToken: `a.access-${String(issued)}.sig`,
              tokenType: "DPoP",
              expiresIn: 600,
              expiresAt: 0,
              deviceId: "dev-attic",
              access: "full",
            })
          : json({ code: "key_mismatch" }, status);
      }

      const status = script.whoami.shift() ?? 200;

      return status === 200
        ? json({
            brainId: BRAIN,
            name: "Attic",
            actor: { _tag: "Device", deviceId: "dev-attic" },
          })
        : json({ code: "unauthenticated" }, status);
    })();

    return Effect.succeed(HttpClientResponse.fromWeb(request, reply));
  });
};

const harness = (
  keys: DeviceKeyStoreShape,
  script: Script,
  seen: Array<Seen>
) =>
  BrainHttp.layerNoDeps.pipe(
    Layer.provide(
      Layer.succeed(HttpClient.HttpClient, fakeBrain(script, seen))
    ),
    Layer.provide(Layer.succeed(DeviceKeyStore, keys))
  );

const holding = (token: string): BrainTarget => ({
  baseUrl: BASE,
  token: Option.some(Redacted.make(token)),
});

const script = (overrides: Partial<Script> = {}): Script => ({
  sessions: [],
  whoami: [],
  pairBinding: "key",
  ...overrides,
});

describe("device sessions", () => {
  it.effect(
    "pairs with a proof of a kept key, then signs each request with short-lived DPoP access and never sends the device token as a bearer",
    () => {
      const seen: Array<Seen> = [];
      const keys = memoryDeviceKeys();

      return Effect.gen(function* () {
        const http = yield* BrainHttp;
        const paired = yield* http.pairDevice(
          { baseUrl: BASE, token: Option.none() },
          { code: "ABC123", label: "Phone" }
        );
        const kept = yield* keys.find(DeviceId.make("dev-attic"));

        yield* http.whoami(holding(paired.token));
        yield* http.whoami(holding(paired.token));

        const [pairing, session, first, second] = seen;
        const proofs = [pairing, session, first, second].map((request) =>
          proofParts(
            Option.getOrElse(request?.proof ?? Option.none(), () => "")
          )
        );
        const signaturesHold = yield* Effect.forEach(
          [pairing, session, first, second],
          (request) =>
            signatureHolds(
              Option.getOrElse(request?.proof ?? Option.none(), () => "")
            )
        );

        expect({
          binding: paired.binding,
          access: paired.access,
          kept: Option.map(kept, (key) => key.jwk),
          requests: seen.map((request) => [
            request.method,
            request.path,
            Option.getOrNull(request.authorization),
          ]),
          oneKey: new Set(proofs.map((proof) => proof.header.jwk.x)).size,
          keptKeyIsProofKey: Option.exists(
            kept,
            (key) => key.jwk.x === proofs[0]?.header.jwk.x
          ),
          typesAndAlgorithms: proofs.map((proof) => [
            proof.header.typ,
            proof.header.alg,
          ]),
          targets: proofs.map((proof) => [proof.claims.htm, proof.claims.htu]),
          tokenHashes: proofs.map((proof) => proof.claims.ath ?? null),
          distinctJtis: new Set(proofs.map((proof) => proof.claims.jti)).size,
          signaturesHold,
        }).toStrictEqual({
          binding: "key",
          access: "full",
          kept: Option.some(proofs[0]?.header.jwk),
          requests: [
            ["POST", "/api/auth/pair", null],
            ["POST", "/api/auth/session", `DPoP ${DEVICE_TOKEN}`],
            ["GET", "/api/auth/whoami", "DPoP a.access-1.sig"],
            ["GET", "/api/auth/whoami", "DPoP a.access-1.sig"],
          ],
          oneKey: 1,
          keptKeyIsProofKey: true,
          typesAndAlgorithms: Array.from({ length: 4 }, () => [
            "dpop+jwt",
            "ES256",
          ]),
          targets: [
            ["POST", `${BASE}/api/auth/pair`],
            ["POST", `${BASE}/api/auth/session`],
            ["GET", `${BASE}/api/auth/whoami`],
            ["GET", `${BASE}/api/auth/whoami`],
          ],
          tokenHashes: [
            null,
            yield* hashOf(DEVICE_TOKEN),
            yield* hashOf("a.access-1.sig"),
            yield* hashOf("a.access-1.sig"),
          ],
          distinctJtis: 4,
          signaturesHold: [true, true, true, true],
        });
      }).pipe(Effect.provide(harness(keys, script(), seen)));
    }
  );

  it.effect(
    "renews refused access once with the kept key and retries the request, sharing one session across concurrent requests",
    () => {
      const seen: Array<Seen> = [];
      const keys = memoryDeviceKeys();

      return Effect.gen(function* () {
        const http = yield* BrainHttp;

        yield* Effect.all(
          [
            http.whoami(holding(DEVICE_TOKEN)),
            http.whoami(holding(DEVICE_TOKEN)),
            http.whoami(holding(DEVICE_TOKEN)),
          ],
          { concurrency: "unbounded" }
        );

        const before = seen.length;

        yield* http.whoami(holding(DEVICE_TOKEN));

        expect({
          sessionsAtFirst: seen
            .slice(0, before)
            .filter((request) => request.path === "/api/auth/session").length,
          renewal: seen
            .slice(before)
            .map((request) => [
              request.path,
              Option.getOrNull(request.authorization),
            ]),
        }).toStrictEqual({
          sessionsAtFirst: 1,
          renewal: [
            ["/api/auth/whoami", "DPoP a.access-1.sig"],
            ["/api/auth/session", `DPoP ${DEVICE_TOKEN}`],
            ["/api/auth/whoami", "DPoP a.access-2.sig"],
          ],
        });
      }).pipe(
        Effect.provide(
          harness(keys, script({ whoami: [200, 200, 200, 401] }), seen)
        )
      );
    }
  );

  it.effect(
    "binds a device paired before keys on its first request, and keeps the binding for later visits",
    () => {
      const seen: Array<Seen> = [];
      const keys = memoryDeviceKeys();

      return Effect.gen(function* () {
        const http = yield* BrainHttp;
        const before = yield* keys.find(DeviceId.make("dev-attic"));

        yield* http.whoami(holding(DEVICE_TOKEN));

        const after = yield* keys.find(DeviceId.make("dev-attic"));
        const sessionProof = proofParts(
          Option.getOrElse(seen[0]?.proof ?? Option.none(), () => "")
        );

        expect({
          before: Option.isSome(before),
          after: Option.map(after, (key) => key.jwk.x),
          paths: seen.map((request) => request.path),
          bearerSent: seen.some((request) =>
            Option.exists(request.authorization, (value) =>
              value.startsWith("Bearer")
            )
          ),
        }).toStrictEqual({
          before: false,
          after: Option.some(sessionProof.header.jwk.x),
          paths: ["/api/auth/session", "/api/auth/whoami"],
          bearerSent: false,
        });
      }).pipe(Effect.provide(harness(keys, script(), seen)));
    }
  );

  it.effect(
    "reports a refused session as unauthenticated without falling back to the bearer token",
    () => {
      const seen: Array<Seen> = [];

      return Effect.gen(function* () {
        const http = yield* BrainHttp;
        const failed = yield* Effect.flip(http.whoami(holding(DEVICE_TOKEN)));

        expect({
          reason: failed.reason,
          code: failed.code,
          paths: seen.map((request) => [
            request.path,
            Option.getOrNull(request.authorization),
          ]),
        }).toStrictEqual({
          reason: "unauthenticated",
          code: Option.some("key_mismatch"),
          paths: [["/api/auth/session", `DPoP ${DEVICE_TOKEN}`]],
        });
      }).pipe(
        Effect.provide(
          harness(memoryDeviceKeys(), script({ sessions: [401] }), seen)
        )
      );
    }
  );

  it.effect("does not send a bearer token when saving a key fails", () => {
    const seen: Array<Seen> = [];
    const keys = {
      ...memoryDeviceKeys(),
      keep: () =>
        Effect.fail(
          new DeviceKeyFailed({ operation: "store", cause: "Quota exceeded" })
        ),
    };

    return Effect.gen(function* () {
      const http = yield* BrainHttp;

      yield* Effect.flip(http.whoami(holding(DEVICE_TOKEN)));

      expect(seen).toStrictEqual([]);
    }).pipe(Effect.provide(harness(keys, script(), seen)));
  });

  it.effect(
    "checks that the browser kept its key before spending the pairing code",
    () => {
      const seen: Array<Seen> = [];
      const keys = { ...memoryDeviceKeys(), find: () => Effect.succeedNone };

      return Effect.gen(function* () {
        const http = yield* BrainHttp;
        const failed = yield* Effect.flip(
          http.pairDevice(
            { baseUrl: BASE, token: Option.none() },
            { code: "ABC123", label: "Phone" }
          )
        );

        expect([failed.code, seen]).toStrictEqual([
          Option.some("key_not_created"),
          [],
        ]);
      }).pipe(Effect.provide(harness(keys, script(), seen)));
    }
  );

  it.effect(
    "recovers from a failed key read and reuses the key for later requests",
    () => {
      const seen: Array<Seen> = [];
      const keys = memoryDeviceKeys();
      let reads = 0;
      const unreliable: DeviceKeyStoreShape = {
        ...keys,
        find: (deviceId) =>
          Effect.suspend(() => {
            reads += 1;

            return reads === 1
              ? Effect.fail(
                  new DeviceKeyFailed({
                    operation: "read",
                    cause: "Storage unavailable",
                  })
                )
              : keys.find(deviceId);
          }),
      };

      return Effect.gen(function* () {
        const http = yield* BrainHttp;

        yield* Effect.flip(http.whoami(holding(DEVICE_TOKEN)));
        yield* http.whoami(holding(DEVICE_TOKEN));
        yield* http.whoami(holding(DEVICE_TOKEN));

        expect([reads, seen.map((entry) => entry.path)]).toStrictEqual([
          2,
          ["/api/auth/session", "/api/auth/whoami", "/api/auth/whoami"],
        ]);
      }).pipe(Effect.provide(harness(unreliable, script(), seen)));
    }
  );

  it.effect("asks for pairing again when a bound key is missing", () => {
    const seen: Array<Seen> = [];

    return Effect.gen(function* () {
      const http = yield* BrainHttp;
      const token = `d.dev-0123456789abcdef:${"A".repeat(43)}.device-secret`;
      const failure = yield* Effect.flip(http.whoami(holding(token)));

      expect([failure.reason, failure.code, seen]).toStrictEqual([
        "unauthenticated",
        Option.some("key_missing"),
        [],
      ]);
    }).pipe(Effect.provide(harness(memoryDeviceKeys(), script(), seen)));
  });

  it.effect(
    "keeps a browser that cannot hold a key, and a token that is not a device token, on its bearer token",
    () => {
      const seen: Array<Seen> = [];

      return Effect.gen(function* () {
        const http = yield* BrainHttp;
        const paired = yield* http.pairDevice(
          { baseUrl: BASE, token: Option.none() },
          { code: "ABC123", label: "Phone" }
        );

        yield* http.whoami(holding(paired.token));
        yield* http.whoami(holding("opaque-token"));

        expect(
          seen.map((request) => [
            request.path,
            Option.getOrNull(request.authorization),
            Option.isSome(request.proof),
          ])
        ).toStrictEqual([
          ["/api/auth/pair", null, false],
          ["/api/auth/whoami", `Bearer ${DEVICE_TOKEN}`, false],
          ["/api/auth/whoami", "Bearer opaque-token", false],
        ]);
      }).pipe(Effect.provide(harness(UNKEPT_DEVICE_KEYS, script(), seen)));
    }
  );
});
