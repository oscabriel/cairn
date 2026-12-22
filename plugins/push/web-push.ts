import type { Subscription } from "./contract.ts";

const RECORD_BYTES = 4096;

const TOKEN_SECONDS = 12 * 60 * 60;

const TTL_SECONDS = 24 * 60 * 60;

const CONTACT = "mailto:push@example.com";

const PUSH_HOSTS = [
  "fcm.googleapis.com",
  "push.services.mozilla.com",
  "push.apple.com",
  "notify.windows.com",
] as const;

export interface VapidKeys {
  readonly publicKey: string;
  readonly privateKey: string;
}

export interface PushRequest {
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: Uint8Array<ArrayBuffer>;
}

const encoder = new TextEncoder();

const { subtle } = globalThis.crypto;

export const fromBase64Url = (text: string): Uint8Array<ArrayBuffer> =>
  new Uint8Array(Buffer.from(text, "base64url"));

const toBase64Url = (bytes: Uint8Array | string): string =>
  Buffer.from(bytes).toString("base64url");

const concat = (...parts: ReadonlyArray<Uint8Array>): Uint8Array<ArrayBuffer> =>
  new Uint8Array(Buffer.concat(parts));

export const isPushService = (endpoint: string): boolean => {
  const url = URL.parse(endpoint);

  return (
    url !== null &&
    url.protocol === "https:" &&
    url.port === "" &&
    PUSH_HOSTS.some(
      (host) => url.hostname === host || url.hostname.endsWith(`.${host}`)
    )
  );
};

export const isSubscription = ({ p256dh, auth }: Subscription): boolean => {
  const point = fromBase64Url(p256dh);

  return (
    point.length === 65 && point[0] === 4 && fromBase64Url(auth).length === 16
  );
};

export const newVapidKeys = async (): Promise<VapidKeys> => {
  const pair = await subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"]
  );

  const { d } = await subtle.exportKey("jwk", pair.privateKey);

  if (d === undefined) {
    throw new Error("push: the new key has no private part");
  }

  return {
    publicKey: toBase64Url(
      new Uint8Array(await subtle.exportKey("raw", pair.publicKey))
    ),
    privateKey: d,
  };
};

const derive = async (
  salt: Uint8Array<ArrayBuffer>,
  secret: Uint8Array<ArrayBuffer>,
  info: Uint8Array<ArrayBuffer>,
  length: number
): Promise<Uint8Array<ArrayBuffer>> => {
  const key = await subtle.importKey("raw", secret, "HKDF", false, [
    "deriveBits",
  ]);

  return new Uint8Array(
    await subtle.deriveBits(
      { name: "HKDF", hash: "SHA-256", salt, info },
      key,
      length * 8
    )
  );
};

const encrypted = async (
  { p256dh, auth }: Subscription,
  text: string
): Promise<Uint8Array<ArrayBuffer>> => {
  const plaintext = encoder.encode(text);

  if (plaintext.length > RECORD_BYTES - 17) {
    throw new Error("push: the message is too long");
  }

  const salt = globalThis.crypto.getRandomValues(new Uint8Array(16));
  const receiver = fromBase64Url(p256dh);

  const [sender, receiverKey] = await Promise.all([
    subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, [
      "deriveBits",
    ]),
    subtle.importKey(
      "raw",
      receiver,
      { name: "ECDH", namedCurve: "P-256" },
      false,
      []
    ),
  ]);

  const [senderPoint, shared] = await Promise.all([
    subtle
      .exportKey("raw", sender.publicKey)
      .then((point) => new Uint8Array(point)),
    subtle
      .deriveBits({ name: "ECDH", public: receiverKey }, sender.privateKey, 256)
      .then((bits) => new Uint8Array(bits)),
  ]);

  const secret = await derive(
    fromBase64Url(auth),
    shared,
    concat(encoder.encode("WebPush: info\0"), receiver, senderPoint),
    32
  );

  const [contentKey, nonce] = await Promise.all([
    derive(salt, secret, encoder.encode("Content-Encoding: aes128gcm\0"), 16),
    derive(salt, secret, encoder.encode("Content-Encoding: nonce\0"), 12),
  ]);

  const key = await subtle.importKey("raw", contentKey, "AES-GCM", false, [
    "encrypt",
  ]);

  const ciphertext = await subtle.encrypt(
    { name: "AES-GCM", iv: nonce },
    key,
    concat(plaintext, new Uint8Array([2]))
  );

  const size = new Uint8Array(4);
  new DataView(size.buffer).setUint32(0, RECORD_BYTES);

  return concat(
    salt,
    size,
    new Uint8Array([senderPoint.length]),
    senderPoint,
    new Uint8Array(ciphertext)
  );
};

const signedToken = async (
  endpoint: string,
  { publicKey, privateKey }: VapidKeys,
  now: number
): Promise<string> => {
  const point = fromBase64Url(publicKey);

  const key = await subtle.importKey(
    "jwk",
    {
      kty: "EC",
      crv: "P-256",
      d: privateKey,
      x: toBase64Url(point.slice(1, 33)),
      y: toBase64Url(point.slice(33, 65)),
    },
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"]
  );

  const unsigned = [
    { typ: "JWT", alg: "ES256" },
    {
      aud: new URL(endpoint).origin,
      exp: Math.floor(now / 1000) + TOKEN_SECONDS,
      sub: CONTACT,
    },
  ]
    .map((part) => toBase64Url(JSON.stringify(part)))
    .join(".");

  const signature = await subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    key,
    encoder.encode(unsigned)
  );

  return `${unsigned}.${toBase64Url(new Uint8Array(signature))}`;
};

export const pushRequest = async (
  to: Subscription,
  text: string,
  keys: VapidKeys,
  now: number
): Promise<PushRequest> => {
  const [body, token] = await Promise.all([
    encrypted(to, text),
    signedToken(to.endpoint, keys, now),
  ]);

  return {
    url: to.endpoint,
    headers: {
      Authorization: `vapid t=${token}, k=${keys.publicKey}`,
      "Content-Encoding": "aes128gcm",
      "Content-Type": "application/octet-stream",
      TTL: String(TTL_SECONDS),
      Urgency: "high",
    },
    body,
  };
};
