import { createHash, createPublicKey, verify } from "node:crypto";

import { HashMap, Option, Result, Schema } from "effect";
import { Base64Url } from "effect/encoding";

export const PROOF_TYPE = "dpop+jwt";

export const PROOF_ALGORITHM = "ES256";

export const PROOF_WINDOW_SECONDS = 300;

export const PROOF_MAX_LENGTH = 4096;

export const PROOF_HEADER = "dpop";

export const ES256_SIGNATURE_BYTES = 64;

const Coordinate = Schema.String.check(
  Schema.isPattern(/^[A-Za-z0-9_-]{43}$/u)
);

export const ProofKey = Schema.Struct({
  kty: Schema.Literal("EC"),
  crv: Schema.Literal("P-256"),
  x: Coordinate,
  y: Coordinate,
});

export type ProofKey = typeof ProofKey.Type;

const ProofHeader = Schema.Struct({
  typ: Schema.Literal(PROOF_TYPE),
  alg: Schema.Literal(PROOF_ALGORITHM),
  jwk: Schema.Struct({
    ...ProofKey.fields,
    d: Schema.optionalKey(Schema.Never),
  }),
});

const ProofClaims = Schema.Struct({
  jti: Schema.String.check(Schema.isMinLength(16), Schema.isMaxLength(128)),
  htm: Schema.String.check(Schema.isMaxLength(16)),
  htu: Schema.String.check(Schema.isMaxLength(2048)),
  iat: Schema.Int,
  ath: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(128))),
});

const decodeHeader = Schema.decodeUnknownOption(
  Schema.fromJsonString(ProofHeader)
);

const decodeClaims = Schema.decodeUnknownOption(
  Schema.fromJsonString(ProofClaims)
);

export const ProofFailure = Schema.Literals([
  "missing",
  "malformed",
  "signature",
  "method",
  "url",
  "stale",
  "token_hash",
  "key_mismatch",
  "replayed",
]);

export type ProofFailure = typeof ProofFailure.Type;

export interface ProofExpectation {
  readonly method: string;
  readonly urlMatches: (htu: string) => boolean;
  readonly accessToken: Option.Option<string>;
  readonly thumbprint: Option.Option<string>;
  readonly nowSeconds: number;
}

export interface CheckedProof {
  readonly thumbprint: string;
  readonly jti: string;
  readonly iat: number;
}

const textDecoder = new TextDecoder();

const textOf = (segment: string): Option.Option<string> =>
  Result.match(Base64Url.decode(segment), {
    onFailure: () => Option.none(),
    onSuccess: (bytes) => Option.some(textDecoder.decode(bytes)),
  });

const sha256Of = (text: string): string =>
  createHash("sha256").update(text).digest("base64url");

export const thumbprintOf = (key: ProofKey): string =>
  sha256Of(
    `{"crv":"${key.crv}","kty":"${key.kty}","x":"${key.x}","y":"${key.y}"}`
  );

export const accessTokenHashOf = (token: string): string => sha256Of(token);

const signatureHolds = (
  key: ProofKey,
  signingInput: string,
  signature: Uint8Array
): boolean =>
  signature.length === ES256_SIGNATURE_BYTES &&
  Option.getOrElse(
    Option.liftThrowable(() =>
      verify(
        "sha256",
        Buffer.from(signingInput),
        {
          key: createPublicKey({
            key: { kty: key.kty, crv: key.crv, x: key.x, y: key.y },
            format: "jwk",
          }),
          dsaEncoding: "ieee-p1363",
        },
        signature
      )
    )(),
    () => false
  );

export const checkProof = (
  proof: Option.Option<string>,
  expected: ProofExpectation
): Result.Result<CheckedProof, ProofFailure> => {
  if (Option.isNone(proof) || proof.value.trim() === "") {
    return Result.fail("missing");
  }

  if (proof.value.length > PROOF_MAX_LENGTH) {
    return Result.fail("malformed");
  }

  const parts = proof.value.split(".");
  const [headerPart = "", claimsPart = "", signaturePart = ""] = parts;

  if (parts.length !== 3 || headerPart === "" || claimsPart === "") {
    return Result.fail("malformed");
  }

  const header = Option.flatMap(textOf(headerPart), decodeHeader);
  const claims = Option.flatMap(textOf(claimsPart), decodeClaims);
  const signature = Result.getOrUndefined(Base64Url.decode(signaturePart));

  if (
    Option.isNone(header) ||
    Option.isNone(claims) ||
    signature === undefined
  ) {
    return Result.fail("malformed");
  }

  const key = header.value.jwk;

  if (!signatureHolds(key, `${headerPart}.${claimsPart}`, signature)) {
    return Result.fail("signature");
  }

  const thumbprint = thumbprintOf(key);

  if (Option.exists(expected.thumbprint, (bound) => bound !== thumbprint)) {
    return Result.fail("key_mismatch");
  }

  if (claims.value.htm !== expected.method.toUpperCase()) {
    return Result.fail("method");
  }

  if (!expected.urlMatches(claims.value.htu)) {
    return Result.fail("url");
  }

  if (Math.abs(expected.nowSeconds - claims.value.iat) > PROOF_WINDOW_SECONDS) {
    return Result.fail("stale");
  }

  const tokenHashHolds = Option.match(expected.accessToken, {
    onNone: () => claims.value.ath === undefined,
    onSome: (token) => claims.value.ath === accessTokenHashOf(token),
  });

  return tokenHashHolds
    ? Result.succeed({
        thumbprint,
        jti: claims.value.jti,
        iat: claims.value.iat,
      })
    : Result.fail("token_hash");
};

export const MAX_PROOF_MARKS = 65_536;

export interface ProofMarks {
  readonly entries: HashMap.HashMap<string, number>;
  readonly nextExpiry: number;
}

export const NO_PROOF_MARKS: ProofMarks = {
  entries: HashMap.empty(),
  nextExpiry: Infinity,
};

const unexpiredMarks = (marks: ProofMarks, nowSeconds: number): ProofMarks => {
  if (marks.nextExpiry > nowSeconds) {
    return marks;
  }

  const expired: Array<string> = [];
  let nextExpiry = Infinity;

  for (const [key, expiry] of marks.entries) {
    if (expiry <= nowSeconds) {
      expired.push(key);
    } else {
      nextExpiry = Math.min(nextExpiry, expiry);
    }
  }

  return { entries: HashMap.removeMany(marks.entries, expired), nextExpiry };
};

export const markProof = (
  marks: ProofMarks,
  proof: CheckedProof,
  nowSeconds: number
): readonly [boolean, ProofMarks] => {
  const key = `${proof.thumbprint}:${proof.jti}`;
  const live = unexpiredMarks(marks, nowSeconds);

  if (
    HashMap.has(live.entries, key) ||
    HashMap.size(live.entries) >= MAX_PROOF_MARKS
  ) {
    return [false, live];
  }

  const expiry = proof.iat + PROOF_WINDOW_SECONDS + 1;

  return [
    true,
    {
      entries: HashMap.set(live.entries, key, expiry),
      nextExpiry: Math.min(live.nextExpiry, expiry),
    },
  ];
};

export interface RequestTarget {
  readonly host: Option.Option<string>;
  readonly path: string;
  readonly publicUrl: Option.Option<string>;
}

const parseUrl = Option.liftThrowable((raw: string) => new URL(raw));

export const proofUrlMatches =
  (target: RequestTarget) =>
  (htu: string): boolean =>
    Option.exists(parseUrl(htu), (url) => {
      const host = Option.map(target.host, (value) =>
        value.trim().toLowerCase()
      );
      const publicOrigin = Option.flatMap(target.publicUrl, parseUrl);
      const schemeHolds = Option.match(publicOrigin, {
        onNone: () => url.protocol === "https:" || url.protocol === "http:",
        onSome: (origin) =>
          origin.host === url.host
            ? origin.protocol === url.protocol
            : url.protocol === "https:" || url.protocol === "http:",
      });

      return (
        schemeHolds &&
        url.search === "" &&
        url.hash === "" &&
        url.username === "" &&
        url.password === "" &&
        Option.contains(host, url.host) &&
        url.pathname === target.path
      );
    });
