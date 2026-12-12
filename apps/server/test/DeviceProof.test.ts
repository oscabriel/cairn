import { describe, expect, it } from "@effect/vitest";
import { Effect, HashMap, Option, Result } from "effect";

import {
  checkProof,
  markProof,
  MAX_PROOF_MARKS,
  NO_PROOF_MARKS,
  PROOF_WINDOW_SECONDS,
  proofUrlMatches,
  thumbprintOf,
} from "../src/auth/DeviceProof.ts";
import type { ProofExpectation } from "../src/auth/DeviceProof.ts";
import { makeProofKey, signProof, tokenHashOf } from "./ProofKit.ts";

const NOW = 1_800_000_000;

const URL_HERE = "https://code.example.test/api/auth/whoami";

const TOKEN = "a.payload.signature";

const expectation = (
  overrides: Partial<ProofExpectation> = {}
): ProofExpectation => ({
  method: "GET",
  urlMatches: proofUrlMatches({
    host: Option.some("code.example.test"),
    path: "/api/auth/whoami",
    publicUrl: Option.some("https://code.example.test"),
  }),
  accessToken: Option.some(TOKEN),
  thumbprint: Option.none(),
  nowSeconds: NOW,
  ...overrides,
});

const failureOf = (
  result: ReturnType<typeof checkProof>
): Option.Option<string> =>
  Result.match(result, {
    onFailure: (failure) => Option.some(failure),
    onSuccess: () => Option.none(),
  });

describe(checkProof, () => {
  it.effect(
    "accepts a fresh proof for this method, URL and token, and names each way a proof fails",
    () =>
      Effect.gen(function* () {
        const key = yield* makeProofKey;
        const other = yield* makeProofKey;
        const claims = {
          htm: "GET",
          htu: URL_HERE,
          iat: NOW,
          jti: "proof-000000000001",
          ath: tokenHashOf(TOKEN),
        };
        const good = yield* signProof(key, claims);
        const signed = (changes: Partial<typeof claims>) =>
          signProof(key, { ...claims, ...changes });
        const withPrivatePart = yield* signProof(key, claims, {
          ...key.jwk,
          d: "private-part",
        });
        const [header = "", payload = ""] = good.split(".");
        const forged = `${header}.${payload}.${"A".repeat(86)}`;
        const check = (
          proof: string,
          overrides: Partial<ProofExpectation> = {}
        ) => failureOf(checkProof(Option.some(proof), expectation(overrides)));
        const accepted = checkProof(Option.some(good), expectation());

        expect({
          accepted: Result.map(accepted, (proof) => proof.thumbprint),
          missing: failureOf(checkProof(Option.none(), expectation())),
          garbage: check("not.a.proof"),
          forged: check(forged),
          privatePart: check(withPrivatePart),
          method: check(good, { method: "POST" }),
          otherPath: check(
            yield* signed({
              htu: "https://code.example.test/api/auth/ws-ticket",
            })
          ),
          plainHttp: check(
            yield* signed({ htu: "http://code.example.test/api/auth/whoami" })
          ),
          withQuery: check(yield* signed({ htu: `${URL_HERE}?x=1` })),
          otherHost: check(
            yield* signed({ htu: "https://evil.example.test/api/auth/whoami" })
          ),
          stale: check(yield* signed({ iat: NOW - PROOF_WINDOW_SECONDS - 1 })),
          future: check(yield* signed({ iat: NOW + PROOF_WINDOW_SECONDS + 1 })),
          otherToken: check(good, {
            accessToken: Option.some("a.other.token"),
          }),
          noToken: check(good, { accessToken: Option.none() }),
          otherKey: check(good, {
            thumbprint: Option.some(
              thumbprintOf({
                kty: "EC",
                crv: "P-256",
                x: other.jwk.x,
                y: other.jwk.y,
              })
            ),
          }),
        }).toStrictEqual({
          accepted: Result.succeed(
            thumbprintOf({
              kty: "EC",
              crv: "P-256",
              x: key.jwk.x,
              y: key.jwk.y,
            })
          ),
          missing: Option.some("missing"),
          garbage: Option.some("malformed"),
          forged: Option.some("signature"),
          privatePart: Option.some("malformed"),
          method: Option.some("method"),
          otherPath: Option.some("url"),
          plainHttp: Option.some("url"),
          withQuery: Option.some("url"),
          otherHost: Option.some("url"),
          stale: Option.some("stale"),
          future: Option.some("stale"),
          otherToken: Option.some("token_hash"),
          noToken: Option.some("token_hash"),
          otherKey: Option.some("key_mismatch"),
        });
      })
  );

  it("keeps every live mark when the proof limit is reached", () => {
    const proof = { thumbprint: "key", jti: "first", iat: NOW };
    const full = {
      entries: HashMap.fromIterable(
        Array.from(
          { length: MAX_PROOF_MARKS },
          (_, index) =>
            [index === 0 ? "key:first" : `key:${index}`, NOW + 1] as const
        )
      ),
      nextExpiry: NOW + 1,
    };
    const other = { ...proof, jti: "new" };
    const [accepted, kept] = markProof(full, other, NOW);
    const [repeated] = markProof(kept, proof, NOW);
    const [afterExpiry] = markProof(kept, other, NOW + 1);

    expect([accepted, repeated, afterExpiry]).toStrictEqual([
      false,
      false,
      true,
    ]);
  });

  it.effect(
    "marks each proof once and forgets marks once they could no longer pass",
    () =>
      Effect.gen(function* () {
        const proof = {
          thumbprint: "key-1",
          jti: "proof-000000000001",
          iat: NOW,
        };
        const [first, marked] = markProof(NO_PROOF_MARKS, proof, NOW);
        const [again] = markProof(marked, proof, NOW + 10);
        const [otherKey] = markProof(
          marked,
          { ...proof, thumbprint: "key-2" },
          NOW
        );
        const [, later] = markProof(
          marked,
          {
            ...proof,
            jti: "proof-000000000002",
            iat: NOW + PROOF_WINDOW_SECONDS + 1,
          },
          NOW + PROOF_WINDOW_SECONDS + 1
        );

        expect({
          first,
          again,
          otherKey,
          forgotten: [...HashMap.keys(later.entries)],
        }).toStrictEqual({
          first: true,
          again: false,
          otherKey: true,
          forgotten: ["key-1:proof-000000000002"],
        });
      })
  );
});

describe(proofUrlMatches, () => {
  it("takes the public URL's scheme behind a proxy and the Host header's name and port elsewhere", () => {
    const behindProxy = proofUrlMatches({
      host: Option.some("Code.Example.Test"),
      path: "/api/auth/session",
      publicUrl: Option.some("https://code.example.test"),
    });
    const onLoopback = proofUrlMatches({
      host: Option.some("127.0.0.1:3774"),
      path: "/api/auth/session",
      publicUrl: Option.some("https://code.example.test"),
    });

    expect({
      proxied: behindProxy("https://code.example.test/api/auth/session"),
      proxiedPlain: behindProxy("http://code.example.test/api/auth/session"),
      loopback: onLoopback("http://127.0.0.1:3774/api/auth/session"),
      loopbackOtherPort: onLoopback("http://127.0.0.1:3775/api/auth/session"),
      fragment: behindProxy("https://code.example.test/api/auth/session#x"),
    }).toStrictEqual({
      proxied: true,
      proxiedPlain: false,
      loopback: true,
      loopbackOtherPort: false,
      fragment: false,
    });
  });
});
