import { AttachmentId, BrainId } from "@cairn/domain/Ids";
import { Effect, Option, Schema, Stream } from "effect";
import { Mount } from "effect/ui";

import { BrainAccess } from "../../queries/BrainAccess.ts";
import { BrainHttp } from "../../queries/BrainHttp.ts";
import { AttachmentQueue } from "./AttachmentQueue.ts";
import { markImageLoad } from "./TranscriptImage.ts";

const AttachmentImageArgs = Schema.Struct({
  brainId: BrainId,
  localId: Schema.Option(Schema.String),
  attachmentId: Schema.Option(AttachmentId),
});

type AttachmentImageArgs = typeof AttachmentImageArgs.Type;

export const LoadAttachmentImage = Mount.makeStream(
  "LoadAttachmentImage",
  { args: AttachmentImageArgs },
  (node: HTMLImageElement, _first, changes) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const access = yield* BrainAccess;
        const http = yield* BrainHttp;
        const queue = yield* AttachmentQueue;

        const remote = (brainId: BrainId, attachmentId: AttachmentId) =>
          Effect.gen(function* () {
            const target = yield* access.targetOf(brainId);
            const minted = yield* http.mintAssetUrl(target, {
              resource: {
                _tag: "Attachment",
                attachmentId,
                variant: "original",
              },
            });

            return Option.some(`${target.baseUrl}${minted.url}`);
          }).pipe(
            Effect.catchTags({
              BrainUnavailable: () => Effect.succeed(Option.none<string>()),
              BrainRequestFailed: () => Effect.succeed(Option.none<string>()),
            })
          );

        const load = ({
          attachmentId,
          brainId,
          localId,
        }: AttachmentImageArgs) =>
          Effect.gen(function* () {
            yield* Effect.sync(() => {
              markImageLoad(node, "loading");
            });

            const local = Option.isSome(localId)
              ? yield* queue.previewOf(localId.value)
              : Option.none<string>();
            const fetched =
              Option.isNone(local) && Option.isSome(attachmentId)
                ? yield* remote(brainId, attachmentId.value)
                : Option.none<string>();
            const shown = Option.orElse(local, () => fetched);

            yield* Effect.sync(() => {
              if (Option.isSome(shown)) {
                node.src = shown.value;
                markImageLoad(node, "loaded");
              } else {
                node.removeAttribute("src");
                markImageLoad(node, "failed");
              }
            });

            return Option.isSome(shown);
          });

        return changes.pipe(
          Stream.switchMap((args) => Stream.fromEffect(load(args)))
        );
      })
    )
);
