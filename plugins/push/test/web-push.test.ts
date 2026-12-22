import assert from "node:assert/strict";
import {
  createDecipheriv,
  createECDH,
  createPublicKey,
  hkdfSync,
  randomBytes,
  verify,
} from "node:crypto";
import { it } from "node:test";

import {
  fromBase64Url,
  isPushService,
  newVapidKeys,
  pushRequest,
} from "../web-push.ts";

const receiver = () => {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  const auth = randomBytes(16);

  const read = (body: Uint8Array): string => {
    const sender = body.subarray(21, 86);
    const salt = body.subarray(0, 16);

    const secret = hkdfSync(
      "sha256",
      ecdh.computeSecret(sender),
      auth,
      Buffer.concat([
        Buffer.from("WebPush: info\0"),
        ecdh.getPublicKey(),
        sender,
      ]),
      32
    );

    const part = (name: string, length: number) =>
      Buffer.from(
        hkdfSync(
          "sha256",
          Buffer.from(secret),
          salt,
          Buffer.from(`Content-Encoding: ${name}\0`),
          length
        )
      );

    const decipher = createDecipheriv(
      "aes-128-gcm",
      part("aes128gcm", 16),
      part("nonce", 12)
    );

    decipher.setAuthTag(body.subarray(-16));

    const plain = Buffer.concat([
      decipher.update(body.subarray(86, -16)),
      decipher.final(),
    ]);

    assert.equal(plain.at(-1), 2);

    return plain.subarray(0, -1).toString();
  };

  return {
    read,
    subscription: {
      endpoint: "https://fcm.googleapis.com/fcm/send/abc",
      p256dh: ecdh.getPublicKey("base64url"),
      auth: auth.toString("base64url"),
    },
  };
};

it("writes a message only its browser can read, signed by this server", async () => {
  const { read, subscription } = receiver();
  const keys = await newVapidKeys();
  const now = Date.UTC(2026, 0, 1);

  const { headers, body } = await pushRequest(subscription, "héllo", keys, now);

  assert.equal(read(body), "héllo");

  const token = /^vapid t=(?<token>[^,]+), k=(?<key>.+)$/u.exec(
    headers.Authorization ?? ""
  )?.groups;

  assert.equal(token?.key, keys.publicKey);
  const [head = "", claims = "", signature = ""] = (token.token ?? "").split(
    "."
  );

  assert.deepEqual(JSON.parse(Buffer.from(claims, "base64url").toString()), {
    aud: "https://fcm.googleapis.com",
    exp: now / 1000 + 12 * 60 * 60,
    sub: "mailto:push@example.com",
  });

  const point = Buffer.from(fromBase64Url(keys.publicKey));

  assert.ok(
    verify(
      "sha256",
      Buffer.from(`${head}.${claims}`),
      {
        key: createPublicKey({
          format: "jwk",
          key: {
            kty: "EC",
            crv: "P-256",
            x: point.subarray(1, 33).toString("base64url"),
            y: point.subarray(33).toString("base64url"),
          },
        }),
        dsaEncoding: "ieee-p1363",
      },
      Buffer.from(signature, "base64url")
    )
  );
});

it("sends to the browsers' own push services only", () => {
  const allowed = [
    "https://fcm.googleapis.com/fcm/send/abc",
    "https://web.push.apple.com/abc",
    "https://updates.push.services.mozilla.com/wpush/v2/abc",
    "https://wns2-am3p.notify.windows.com/w/?token=abc",
  ];

  const refused = [
    "http://fcm.googleapis.com/fcm/send/abc",
    "https://fcm.googleapis.com:8443/abc",
    "https://fcm.googleapis.com.example.org/abc",
    "https://localhost/abc",
    "https://user@127.0.0.1/abc",
    "not an address",
  ];

  assert.deepEqual(allowed.filter(isPushService), allowed);
  assert.deepEqual(refused.filter(isPushService), []);
});
