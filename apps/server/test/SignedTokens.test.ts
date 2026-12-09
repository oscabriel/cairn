import { statSync } from "node:fs";
import path from "node:path";

import { AttachmentId } from "@cairn/domain/Ids";
import { NodeServices } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Layer, Option, Result } from "effect";
import { SecureRandom } from "effect/crypto";

import {
  loadSigningKey,
  signWith,
  verifyWith,
} from "../src/auth/SignedTokens.ts";
import type { SignedClaims } from "../src/auth/SignedTokens.ts";
import { tempDir } from "./TestKit.ts";

const KEY = new Uint8Array(32).fill(7);

const asset: SignedClaims = {
  _tag: "Asset",
  resource: {
    _tag: "Attachment",
    attachmentId: AttachmentId.make("att-one"),
    variant: "original",
  },
  threadId: Option.none(),
  download: true,
  expiresAt: 2000,
};

const reasonOf = (verified: ReturnType<typeof verifyWith>) =>
  Result.isFailure(verified) ? verified.failure.reason : "accepted";

describe("signed tokens", () => {
  it("accepts its own token until it expires", () => {
    const token = signWith(KEY, asset);

    assert.deepStrictEqual(
      Result.getOrUndefined(verifyWith(KEY, token, 1000)),
      asset
    );
    assert.strictEqual(reasonOf(verifyWith(KEY, token, 2000)), "expired");
  });

  it("refuses a token another key signed or someone edited", () => {
    const token = signWith(KEY, asset);
    const [payload = "", signature = ""] = token.split(".");
    const edited = `${Buffer.from(
      Buffer.from(payload, "base64url")
        .toString("utf-8")
        .replace("att-one", "att-two")
    ).toString("base64url")}.${signature}`;

    assert.strictEqual(
      reasonOf(verifyWith(new Uint8Array(32).fill(8), token, 1000)),
      "invalid"
    );
    assert.strictEqual(reasonOf(verifyWith(KEY, edited, 1000)), "invalid");
    assert.strictEqual(reasonOf(verifyWith(KEY, "garbage", 1000)), "invalid");
  });

  it.effect("keeps one private key file across boots", () =>
    Effect.gen(function* () {
      const keyFile = path.join(
        yield* tempDir("cairn-signing-"),
        "asset-signing.key"
      );
      const first = yield* loadSigningKey(keyFile);
      const second = yield* loadSigningKey(keyFile);

      assert.strictEqual(first.length, 32);
      assert.deepStrictEqual(second, first);
      assert.strictEqual((statSync(keyFile).mode % 0o1000).toString(8), "600");
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(NodeServices.layer, SecureRandom.layerWebCrypto)
      )
    )
  );
});
