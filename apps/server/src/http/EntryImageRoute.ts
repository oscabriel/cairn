import { EntryId, NonNegativeInt, ThreadId } from "@cairn/protocol/Ids";
import { Effect, Option, Schema } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";

import { HarnessSeam } from "../brain/HarnessSeam.ts";
import { problem } from "./Problem.ts";

export const ENTRY_IMAGE_PATH =
  "/api/threads/:threadId/entries/:entryId/images/:index";

const Params = Schema.Struct({
  threadId: ThreadId,
  entryId: Schema.FiniteFromString.pipe(Schema.decodeTo(EntryId)),
  index: Schema.FiniteFromString.pipe(Schema.decodeTo(NonNegativeInt)),
});

const INLINE_IMAGE_TYPES: ReadonlySet<string> = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
]);

export const entryImageHeaders = (mimeType: string) => {
  const inline = INLINE_IMAGE_TYPES.has(mimeType.toLowerCase());

  return {
    contentType: inline ? mimeType : "application/octet-stream",
    headers: {
      "cache-control": "private, max-age=31536000, immutable",
      "content-disposition": inline ? "inline" : "attachment",
      "content-security-policy": "default-src 'none'; sandbox",
      "x-content-type-options": "nosniff",
    },
  };
};

const entryImageResponse = (seam: HarnessSeam["Service"]) =>
  Effect.gen(function* () {
    const params = yield* HttpRouter.schemaPathParams(Params).pipe(
      Effect.option
    );

    if (Option.isNone(params)) {
      return problem(
        400,
        "invalid_input",
        "The image address is malformed: it needs a thread id, an entry id and an image index."
      );
    }

    const { entryId, index, threadId } = params.value;

    return yield* seam.entryImage(threadId, entryId, index).pipe(
      Effect.map((image) =>
        HttpServerResponse.uint8Array(
          image.bytes,
          entryImageHeaders(image.mimeType)
        )
      ),
      Effect.catchTag("HarnessError", (failure) => {
        if (failure.reason === "unavailable") {
          return Effect.succeed(problem(503, "unavailable", failure.message));
        }

        if (
          failure.reason === "thread_not_found" ||
          failure.reason === "entry_not_found"
        ) {
          return Effect.succeed(problem(404, "not_found", failure.message));
        }

        return Effect.succeed(problem(500, "internal", failure.message));
      })
    );
  });

export const EntryImageRoute = HttpRouter.use((router) =>
  Effect.gen(function* () {
    const seam = yield* HarnessSeam;

    yield* router.add("GET", ENTRY_IMAGE_PATH, entryImageResponse(seam));
  })
);
