import { createHash, createHmac, timingSafeEqual } from "node:crypto";

import { Option } from "effect";
import { Base64Url } from "effect/encoding";

export const PAIRING_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

export const PAIRING_CODE_LENGTH = 6;

export const TOKEN_SECRET_BYTES = 32;

export const DEVICE_TOKEN_PREFIX = "d";

export const PEER_TOKEN_PREFIX = "p";

export const ACCESS_TOKEN_PREFIX = "a";

export type TokenKind = "device" | "peer" | "access";

export type AuthorizationScheme = "Bearer" | "DPoP";

export interface Authorization {
  readonly scheme: AuthorizationScheme;
  readonly token: string;
}

export interface ParsedToken {
  readonly kind: TokenKind;
  readonly id: string;
  readonly secret: string;
}

const CROCKFORD_ALIASES: Readonly<Record<string, string>> = {
  O: "0",
  I: "1",
  L: "1",
};

export const pairingCodeOf = (bytes: Uint8Array): string =>
  Array.from(bytes.slice(0, PAIRING_CODE_LENGTH), (byte) =>
    PAIRING_ALPHABET.charAt(byte % PAIRING_ALPHABET.length)
  ).join("");

export const normalizePairingCode = (raw: string): string =>
  Array.from(raw.toUpperCase().replaceAll(/[\s-]/gu, ""), (char) =>
    char in CROCKFORD_ALIASES ? (CROCKFORD_ALIASES[char] ?? char) : char
  ).join("");

export const secretOf = (bytes: Uint8Array): string => Base64Url.encode(bytes);

export const hexOf = (bytes: Uint8Array): string =>
  Buffer.from(bytes).toString("hex");

export const digestOf = (secret: string): string =>
  createHash("sha256").update(secret).digest("base64url");

export const sameText = (left: string, right: string): boolean => {
  const a = Buffer.from(digestOf(left));
  const b = Buffer.from(digestOf(right));

  return timingSafeEqual(a, b);
};

export const signatureOf = (key: Uint8Array, payload: string): string =>
  createHmac("sha256", key).update(payload).digest("base64url");

export const deviceToken = (deviceId: string, secret: string): string =>
  `${DEVICE_TOKEN_PREFIX}.${deviceId}.${secret}`;

export const peerToken = (brainId: string, secret: string): string =>
  `${PEER_TOKEN_PREFIX}.${brainId}.${secret}`;

export const accessToken = (payload: string, signature: string): string =>
  `${ACCESS_TOKEN_PREFIX}.${payload}.${signature}`;

export const parseToken = (token: string): Option.Option<ParsedToken> => {
  const first = token.indexOf(".");
  const last = token.lastIndexOf(".");

  if (first <= 0 || last <= first + 1 || last === token.length - 1) {
    return Option.none();
  }

  const prefix = token.slice(0, first);
  const id = token.slice(first + 1, last);
  const secret = token.slice(last + 1);

  if (prefix === DEVICE_TOKEN_PREFIX) {
    return Option.some({ kind: "device", id, secret });
  }

  if (prefix === ACCESS_TOKEN_PREFIX) {
    return Option.some({ kind: "access", id, secret });
  }

  return prefix === PEER_TOKEN_PREFIX
    ? Option.some({ kind: "peer", id, secret })
    : Option.none();
};

export const authorizationOf = (
  header: string
): Option.Option<Authorization> => {
  const match = /^(?<scheme>Bearer|DPoP)\s+(?<token>\S+)$/iu.exec(
    header.trim()
  );
  const scheme = match?.groups?.scheme?.toLowerCase();
  const token = match?.groups?.token;

  if (scheme === undefined || token === undefined) {
    return Option.none();
  }

  return Option.some({
    scheme: scheme === "dpop" ? "DPoP" : "Bearer",
    token,
  });
};
