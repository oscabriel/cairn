import { createHash } from "node:crypto";

import { Clock, Effect, Layer } from "effect";
import { KeyFormat, SecureRandom, Signature } from "effect/crypto";
import { Base64Url } from "effect/encoding";

export interface ProofJwk {
  readonly kty: string;
  readonly crv: string;
  readonly x: string;
  readonly y: string;
}

export interface ProofKey {
  readonly privateKey: Signature.PrivateKey;
  readonly jwk: ProofJwk;
}

export interface ProofClaims {
  readonly htm: string;
  readonly htu: string;
  readonly iat: number;
  readonly jti: string;
  readonly ath?: string;
}

const signing = Signature.layerWebCrypto.pipe(
  Layer.provide(SecureRandom.layerWebCrypto)
);

const encoder = new TextEncoder();

const segment = (value: unknown): string =>
  Base64Url.encode(encoder.encode(JSON.stringify(value)));

export const makeProofKey = Effect.gen(function* () {
  const signature = yield* Signature.Signature;
  const pair = yield* signature.generateKeyPair(Signature.ecdsaP256);
  const jwk = yield* KeyFormat.encode(KeyFormat.jwk, pair.publicKey);

  return {
    privateKey: pair.privateKey,
    jwk: {
      kty: jwk.kty ?? "",
      crv: jwk.crv ?? "",
      x: jwk.x ?? "",
      y: jwk.y ?? "",
    },
  } satisfies ProofKey;
}).pipe(Effect.orDie, Effect.provide(signing));

export const tokenHashOf = (token: string): string =>
  createHash("sha256").update(token).digest("base64url");

export const signProof = (
  key: ProofKey,
  claims: ProofClaims,
  jwk: ProofJwk | Readonly<Record<string, string>> = key.jwk
) =>
  Effect.gen(function* () {
    const signature = yield* Signature.Signature;
    const signingInput = `${segment({ typ: "dpop+jwt", alg: "ES256", jwk })}.${segment(claims)}`;
    const signed = yield* signature.sign(
      key.privateKey,
      encoder.encode(signingInput)
    );

    return `${signingInput}.${Base64Url.encode(signed)}`;
  }).pipe(Effect.orDie, Effect.provide(signing));

let counter = 0;

export const nextJti = (): string => {
  counter += 1;

  return `proof-${String(counter).padStart(12, "0")}`;
};

export const nowSeconds = Effect.map(Clock.currentTimeMillis, (millis) =>
  Math.floor(millis / 1000)
);
