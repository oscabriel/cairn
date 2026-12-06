import type { PushSubscriptionInput } from "@cairn/protocol/Push";
import {
  Clock,
  Context,
  Duration,
  Effect,
  Layer,
  Option,
  Schema,
} from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";

import { Vapid } from "./Vapid.ts";
import type { VapidKeys } from "./Vapid.ts";

export class WebPushError extends Schema.TaggedError<WebPushError>()(
  "WebPushError",
  {
    message: Schema.String,
    operation: Schema.Literals([
      "WebPush.encrypt",
      "WebPush.sign",
      "WebPush.send",
    ]),
    cause: Schema.Defect(),
  }
) {}

export const RECORD_SIZE = 4096;

export const MAX_PLAINTEXT_BYTES = RECORD_SIZE - 1 - 16;

export const VAPID_TOKEN_LIFETIME = Duration.hours(12);

const SEND_TIMEOUT = Duration.seconds(15);

const BODY_READ_TIMEOUT = Duration.seconds(2);

export type PushTarget = PushSubscriptionInput;

export interface SenderKeys {
  readonly salt: Uint8Array<ArrayBuffer>;
  readonly publicKey: Uint8Array<ArrayBuffer>;
  readonly privateKey: CryptoKey;
}

export type DrawSenderKeys = Effect.Effect<SenderKeys, WebPushError>;

export interface PushResponse {
  readonly status: number;
  readonly body: string;
}

export interface SendOptions {
  readonly ttlSeconds: number;
  readonly urgency: "very-low" | "low" | "normal" | "high";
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

const crypto =
  (operation: WebPushError["operation"], what: string) =>
  <A>(run: () => Promise<A>) =>
    Effect.tryPromise({
      try: run,
      catch: (cause) =>
        new WebPushError({
          message: `${operation} failed to ${what}. Nothing was sent; check the keys involved.`,
          operation,
          cause,
        }),
    });

const encryptStep = crypto("WebPush.encrypt", "encrypt the message");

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

const pointCoordinates = (point: Uint8Array) => ({
  x: toBase64Url(point.slice(1, 33)),
  y: toBase64Url(point.slice(33, 65)),
});

export const senderKeysFrom = (input: {
  readonly privateKey: string;
  readonly publicKey: string;
  readonly salt: string;
}): DrawSenderKeys =>
  Effect.gen(function* () {
    const publicKey = fromBase64Url(input.publicKey);

    const privateKey = yield* encryptStep(
      async () =>
        await subtle.importKey(
          "jwk",
          {
            kty: "EC",
            crv: "P-256",
            d: input.privateKey,
            ...pointCoordinates(publicKey),
          },
          { name: "ECDH", namedCurve: "P-256" },
          false,
          ["deriveBits"]
        )
    );

    return { salt: fromBase64Url(input.salt), publicKey, privateKey };
  });

const drawSenderKeys: DrawSenderKeys = Effect.gen(function* () {
  const pair = yield* encryptStep(
    async () =>
      await subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, [
        "deriveBits",
      ])
  );

  const publicKey = new Uint8Array(
    yield* encryptStep(
      async () => await subtle.exportKey("raw", pair.publicKey)
    )
  );

  // oxlint-disable-next-line automation/no-ambient-nondeterminism
  const salt = globalThis.crypto.getRandomValues(new Uint8Array(16));

  return { salt, publicKey, privateKey: pair.privateKey };
});

export const PushEntropy = Context.Reference<{
  readonly draw: DrawSenderKeys;
}>("cairn/server/push/WebPush/PushEntropy", {
  defaultValue: () => ({ draw: drawSenderKeys }),
});

export const encryptPayload = Effect.fn("WebPush.encryptPayload")(function* (
  target: PushTarget,
  plaintext: Uint8Array<ArrayBuffer>,
  sender: SenderKeys
) {
  if (plaintext.length > MAX_PLAINTEXT_BYTES) {
    return yield* new WebPushError({
      message: `WebPush.encrypt refused a ${String(plaintext.length)}-octet message: one record holds at most ${String(MAX_PLAINTEXT_BYTES)}. Send a shorter message.`,
      operation: "WebPush.encrypt",
      cause: undefined,
    });
  }

  const uaPublic = fromBase64Url(target.keys.p256dh);
  const authSecret = fromBase64Url(target.keys.auth);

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
    sender.publicKey
  );

  const ikm = yield* hkdf(authSecret, ecdhSecret, keyInfo, 32);

  const cek = yield* hkdf(
    sender.salt,
    ikm,
    encoder.encode("Content-Encoding: aes128gcm\0"),
    16
  );

  const nonce = yield* hkdf(
    sender.salt,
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

  const header = new Uint8Array(16 + 4 + 1 + sender.publicKey.length);

  header.set(sender.salt, 0);
  new DataView(header.buffer).setUint32(16, RECORD_SIZE);
  header[20] = sender.publicKey.length;
  header.set(sender.publicKey, 21);

  return concat(header, ciphertext);
});

const signStep = crypto("WebPush.sign", "sign the VAPID token");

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
            d: vapid.privateKey,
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

export class WebPush extends Context.Service<
  WebPush,
  {
    send(
      target: PushTarget,
      message: string,
      options: SendOptions
    ): Effect.Effect<PushResponse, WebPushError>;
  }
>()("cairn/server/push/WebPush") {
  static readonly layerNoDeps = Layer.effect(
    WebPush,
    Effect.gen(function* () {
      const vapid = yield* Vapid;
      const client = yield* HttpClient.HttpClient;

      const send = Effect.fn("WebPush.send")(function* (
        target: PushTarget,
        message: string,
        options: SendOptions
      ) {
        const entropy = yield* PushEntropy;
        const sender = yield* entropy.draw;

        const body = yield* encryptPayload(
          target,
          encoder.encode(message),
          sender
        );

        const authorization = yield* vapidAuthorization(
          target.endpoint,
          vapid.keys,
          yield* Clock.currentTimeMillis
        );

        const request = HttpClientRequest.post(target.endpoint).pipe(
          HttpClientRequest.setHeaders({
            authorization,
            "content-encoding": "aes128gcm",
            ttl: String(Math.max(0, Math.floor(options.ttlSeconds))),
            urgency: options.urgency,
          }),
          HttpClientRequest.bodyUint8Array(body, "application/octet-stream")
        );

        const response = yield* client.execute(request).pipe(
          Effect.timeoutOption(SEND_TIMEOUT),
          Effect.mapError(
            (cause) =>
              new WebPushError({
                message: `WebPush.send got no answer from ${new URL(target.endpoint).host}. The push may be retried.`,
                operation: "WebPush.send",
                cause,
              })
          )
        );

        if (Option.isNone(response)) {
          return yield* new WebPushError({
            message: `WebPush.send timed out after ${String(Duration.toSeconds(SEND_TIMEOUT))} s waiting for ${new URL(target.endpoint).host}. The push may be retried.`,
            operation: "WebPush.send",
            cause: undefined,
          });
        }

        const { status } = response.value;
        const ok = status >= 200 && status < 300;

        const text = ok
          ? ""
          : yield* response.value.text.pipe(
              Effect.map((full) => full.slice(0, 200)),
              Effect.timeoutOption(BODY_READ_TIMEOUT),
              Effect.map(Option.getOrElse(() => "")),
              Effect.orElseSucceed(() => "")
            );

        return { status, body: text };
      });

      return WebPush.of({ send });
    })
  );

  static readonly layer = WebPush.layerNoDeps.pipe(
    Layer.provide(FetchHttpClient.layer)
  );
}
