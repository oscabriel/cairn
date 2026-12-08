import type { VapidKeys } from "@cairn/harness/vault/CredentialVault";
import { Duration, Effect, Redacted, Schema } from "effect";
import { SecureRandom } from "effect/crypto";

export const RECORD_SIZE = 4096;

export const MAX_PLAINTEXT_BYTES = RECORD_SIZE - 1 - 16;

export const VAPID_TOKEN_LIFETIME = Duration.hours(12);

export const WebPushOperation = Schema.Literals(["encrypt", "sign", "keys"]);

export class WebPushError extends Schema.TaggedError<WebPushError>()(
  "WebPushError",
  {
    message: Schema.String,
    operation: WebPushOperation,
    cause: Schema.Defect(),
  }
) {}

export interface PushTarget {
  readonly endpoint: string;
  readonly auth: string;
  readonly p256dh: string;
}

const encoder = new TextEncoder();

const { subtle } = globalThis.crypto;

export const fromBase64Url = (text: string): Uint8Array<ArrayBuffer> =>
  new Uint8Array(Buffer.from(text, "base64url"));

export const toBase64Url = (bytes: Uint8Array): string =>
  Buffer.from(bytes).toString("base64url");

const concat = (
  ...parts: ReadonlyArray<Uint8Array>
): Uint8Array<ArrayBuffer> => {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;

  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }

  return out;
};

const step =
  (operation: WebPushError["operation"], what: string) =>
  <A>(run: () => Promise<A>) =>
    Effect.tryPromise({
      try: run,
      catch: (cause) =>
        new WebPushError({
          message: `Web Push could not ${what}. Nothing was sent; check the keys involved.`,
          operation,
          cause,
        }),
    });

const encryptStep = step("encrypt", "encrypt the message");

const signStep = step("sign", "sign the VAPID token");

const keyStep = step("keys", "make a VAPID key pair");

const pointCoordinates = (point: Uint8Array) => ({
  x: toBase64Url(point.slice(1, 33)),
  y: toBase64Url(point.slice(33, 65)),
});

const hkdf = (
  salt: Uint8Array<ArrayBuffer>,
  ikm: Uint8Array<ArrayBuffer>,
  info: Uint8Array<ArrayBuffer>,
  bytes: number
) =>
  encryptStep(async () => {
    const key = await subtle.importKey("raw", ikm, "HKDF", false, [
      "deriveBits",
    ]);

    return new Uint8Array(
      await subtle.deriveBits(
        { name: "HKDF", hash: "SHA-256", salt, info },
        key,
        bytes * 8
      )
    );
  });

export const generateVapidKeys = Effect.fn("WebPush.generateVapidKeys")(
  function* (subject: string) {
    const pair = yield* keyStep(
      async () =>
        await subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
          "sign",
          "verify",
        ])
    );
    const publicKey = new Uint8Array(
      yield* keyStep(async () => await subtle.exportKey("raw", pair.publicKey))
    );
    const jwk = yield* keyStep(
      async () => await subtle.exportKey("jwk", pair.privateKey)
    );

    if (jwk.d === undefined) {
      return yield* new WebPushError({
        message: "Web Push made a VAPID key without a private part.",
        operation: "keys",
        cause: undefined,
      });
    }

    return {
      publicKey: toBase64Url(publicKey),
      privateKey: Redacted.make(jwk.d),
      subject,
    } satisfies VapidKeys;
  }
);

export const encryptPayload = Effect.fn("WebPush.encryptPayload")(function* (
  target: PushTarget,
  plaintext: Uint8Array<ArrayBuffer>
) {
  if (plaintext.length > MAX_PLAINTEXT_BYTES) {
    return yield* new WebPushError({
      message: `Web Push refused a ${String(plaintext.length)}-byte message: one record holds at most ${String(MAX_PLAINTEXT_BYTES)}. Send a shorter message.`,
      operation: "encrypt",
      cause: undefined,
    });
  }

  const random = yield* SecureRandom.SecureRandom;
  const salt = new Uint8Array(yield* random.randomBytes(16));
  const sender = yield* encryptStep(
    async () =>
      await subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, [
        "deriveBits",
      ])
  );
  const senderPublic = new Uint8Array(
    yield* encryptStep(
      async () => await subtle.exportKey("raw", sender.publicKey)
    )
  );
  const uaPublic = fromBase64Url(target.p256dh);
  const authSecret = fromBase64Url(target.auth);
  const uaKey = yield* encryptStep(
    async () =>
      await subtle.importKey(
        "raw",
        uaPublic,
        { name: "ECDH", namedCurve: "P-256" },
        false,
        []
      )
  );
  const ecdhSecret = new Uint8Array(
    yield* encryptStep(
      async () =>
        await subtle.deriveBits(
          { name: "ECDH", public: uaKey },
          sender.privateKey,
          256
        )
    )
  );
  const keyInfo = concat(
    encoder.encode("WebPush: info\0"),
    uaPublic,
    senderPublic
  );
  const ikm = yield* hkdf(authSecret, ecdhSecret, keyInfo, 32);
  const cek = yield* hkdf(
    salt,
    ikm,
    encoder.encode("Content-Encoding: aes128gcm\0"),
    16
  );
  const nonce = yield* hkdf(
    salt,
    ikm,
    encoder.encode("Content-Encoding: nonce\0"),
    12
  );
  const ciphertext = new Uint8Array(
    yield* encryptStep(async () => {
      const aes = await subtle.importKey("raw", cek, "AES-GCM", false, [
        "encrypt",
      ]);

      return await subtle.encrypt(
        { name: "AES-GCM", iv: nonce },
        aes,
        concat(plaintext, new Uint8Array([2]))
      );
    })
  );
  const header = new Uint8Array(16 + 4 + 1 + senderPublic.length);

  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, RECORD_SIZE);
  header[20] = senderPublic.length;
  header.set(senderPublic, 21);

  return concat(header, ciphertext);
});

export const vapidAuthorization = Effect.fn("WebPush.vapidAuthorization")(
  function* (endpoint: string, vapid: VapidKeys, nowMillis: number) {
    const publicKey = fromBase64Url(vapid.publicKey);
    const key = yield* signStep(
      async () =>
        await subtle.importKey(
          "jwk",
          {
            kty: "EC",
            crv: "P-256",
            d: Redacted.value(vapid.privateKey),
            ...pointCoordinates(publicKey),
          },
          { name: "ECDSA", namedCurve: "P-256" },
          false,
          ["sign"]
        )
    );
    const header = toBase64Url(
      encoder.encode(JSON.stringify({ typ: "JWT", alg: "ES256" }))
    );
    const exp = Math.floor(
      (nowMillis + Duration.toMillis(VAPID_TOKEN_LIFETIME)) / 1000
    );
    const claims = toBase64Url(
      encoder.encode(
        JSON.stringify({
          aud: new URL(endpoint).origin,
          exp,
          sub: vapid.subject,
        })
      )
    );
    const unsigned = `${header}.${claims}`;
    const signature = new Uint8Array(
      yield* signStep(
        async () =>
          await subtle.sign(
            { name: "ECDSA", hash: "SHA-256" },
            key,
            encoder.encode(unsigned)
          )
      )
    );

    return `vapid t=${unsigned}.${toBase64Url(signature)}, k=${vapid.publicKey}`;
  }
);
