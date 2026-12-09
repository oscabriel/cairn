import { describe, expect, it } from "@effect/vitest";

import { imageReplyOf } from "../src/routes/TranscriptRoutes.ts";

describe("transcript images", () => {
  it("serves an allowed image type inline in a sandbox", () => {
    const reply = imageReplyOf("image/PNG");

    expect(reply.contentType).toBe("image/png");
    expect(reply.headers["content-security-policy"]).toBe("sandbox");
    expect(reply.headers["content-disposition"]).toBeUndefined();
  });

  it("downloads any other type as bytes", () => {
    for (const mimeType of ["image/svg+xml", "text/html", ""]) {
      const reply = imageReplyOf(mimeType);

      expect(reply.contentType).toBe("application/octet-stream");
      expect(reply.headers["content-disposition"]).toBe("attachment");
      expect(reply.headers["x-content-type-options"]).toBe("nosniff");
    }
  });
});
