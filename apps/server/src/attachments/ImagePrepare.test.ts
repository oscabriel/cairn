import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";

import { testLimit } from "../EventuallyTestKit.ts";
import { ImagePrepare } from "./ImagePrepare.ts";

const PIXEL =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

describe("ImagePrepare in Photon's worker", () => {
  it.live(
    "fits a small image handed over as a Buffer, whose memory is a view on Node's pool",
    () =>
      Effect.gen(function* () {
        const images = yield* ImagePrepare;

        const bytes = Buffer.concat([Buffer.from(PIXEL, "base64")]);

        assert.isBelow(bytes.byteLength, bytes.buffer.byteLength);

        const prepared = yield* images.prepare(bytes, "image/png");

        assert.isAbove(prepared.bytes.byteLength, 0);
        assert.match(prepared.mimeType, /^image\//u);
      }).pipe(Effect.provide(ImagePrepare.layer)),
    testLimit(30_000)
  );
});
