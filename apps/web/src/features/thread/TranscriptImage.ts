import { BrainId, ThreadId } from "@cairn/domain/Ids";
import { Effect, Schema, Stream } from "effect";
import { Mount } from "effect/ui";

import { BrainAccess } from "../../queries/BrainAccess.ts";
import { BrainHttp } from "../../queries/BrainHttp.ts";

export type ImageLoad = "loading" | "loaded" | "failed";

export const IMAGE_LOAD_ATTRIBUTE = "data-image-load";

const ImageArgs = Schema.Struct({
  brainId: BrainId,
  threadId: ThreadId,
  entryId: Schema.Finite,
  index: Schema.Finite,
});

type ImageArgs = typeof ImageArgs.Type;

export const markImageLoad = (node: HTMLImageElement, load: ImageLoad) => {
  node.setAttribute(IMAGE_LOAD_ATTRIBUTE, load);
  node.parentElement?.setAttribute(IMAGE_LOAD_ATTRIBUTE, load);
};

interface ShownUrl {
  url: string;
}

const revoke = (shown: ShownUrl) => {
  if (shown.url !== "") {
    URL.revokeObjectURL(shown.url);
    shown.url = "";
  }
};

export const LoadTranscriptImage = Mount.makeStream(
  "LoadTranscriptImage",
  { args: ImageArgs },
  (node: HTMLImageElement, _first, changes) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const access = yield* BrainAccess;
        const http = yield* BrainHttp;
        const shown = yield* Effect.acquireRelease(
          Effect.sync((): ShownUrl => ({ url: "" })),
          (held) =>
            Effect.sync(() => {
              revoke(held);
            })
        );

        yield* Effect.acquireRelease(
          Effect.sync(() => {
            const failed = () => {
              if (node.getAttribute(IMAGE_LOAD_ATTRIBUTE) !== "loading") {
                markImageLoad(node, "failed");
              }
            };

            node.addEventListener("error", failed);

            return failed;
          }),
          (failed) =>
            Effect.sync(() => {
              node.removeEventListener("error", failed);
            })
        );

        const load = ({ brainId, entryId, index, threadId }: ImageArgs) =>
          Effect.gen(function* () {
            yield* Effect.sync(() => {
              markImageLoad(node, "loading");
            });

            const target = yield* access.targetOf(brainId);
            const image = yield* http.fetchTranscriptImage(target, threadId, {
              entryId,
              index,
            });

            yield* Effect.sync(() => {
              revoke(shown);
              shown.url = URL.createObjectURL(
                new Blob([image.bytes], { type: image.mimeType })
              );
              node.src = shown.url;
              markImageLoad(node, "loaded");
            });

            return "loaded" as const;
          }).pipe(
            Effect.catchTags({
              BrainUnavailable: () => Effect.succeed("failed" as const),
              BrainRequestFailed: () => Effect.succeed("failed" as const),
            }),
            Effect.tap((outcome) =>
              outcome === "failed"
                ? Effect.sync(() => {
                    revoke(shown);
                    node.removeAttribute("src");
                    markImageLoad(node, "failed");
                  })
                : Effect.void
            )
          );

        return changes.pipe(
          Stream.switchMap((args) => Stream.fromEffect(load(args)))
        );
      })
    )
);
