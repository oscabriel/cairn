import { IMAGE_FIT_LONG_EDGE } from "@cairn/protocol/Attachments";
import { createNodePhotonImages } from "@earendil-works/pi-durable/images/node";
import { DEFAULT_IMAGE_LIMITS } from "@earendil-works/pi-durable/tools";
import type { ImageProcessor } from "@earendil-works/pi-durable/tools";
import {
  Context,
  Effect,
  Layer,
  Option,
  Schema,
  SynchronizedRef,
} from "effect";

export interface PreparedImage {
  readonly bytes: Uint8Array;
  readonly mimeType: string;
}

export class ImagePrepareError extends Schema.TaggedError<ImagePrepareError>()(
  "ImagePrepareError",
  {
    message: Schema.String,
    reason: Schema.Literals(["unreadable", "unavailable"]),
    cause: Schema.optional(Schema.Defect()),
  }
) {}

const LIMITS = {
  maxWidth: IMAGE_FIT_LONG_EDGE,
  maxHeight: IMAGE_FIT_LONG_EDGE,
  maxBytes: DEFAULT_IMAGE_LIMITS.maxBytes,
};

export const PhotonInWorker = Context.Reference<boolean>(
  "cairn/server/attachments/ImagePrepare/PhotonInWorker",
  { defaultValue: () => true }
);

export class ImagePrepare extends Context.Service<
  ImagePrepare,
  {
    prepare(
      bytes: Uint8Array,
      mimeType: string
    ): Effect.Effect<PreparedImage, ImagePrepareError>;
  }
>()("cairn/server/attachments/ImagePrepare") {
  static readonly layer = Layer.effect(
    ImagePrepare,
    Effect.gen(function* () {
      const worker = yield* PhotonInWorker;

      const processor = yield* SynchronizedRef.make(
        Option.none<ImageProcessor>()
      );

      const acquire = SynchronizedRef.modifyEffect(processor, (current) =>
        Option.match(current, {
          onSome: (ready) => Effect.succeed([ready, current] as const),
          onNone: () =>
            Effect.tryPromise({
              try: async () => await createNodePhotonImages({ worker }),
              catch: (cause) =>
                new ImagePrepareError({
                  message:
                    "ImagePrepare could not start the image processor. Nothing was stored; attach the image again.",
                  reason: "unavailable",
                  cause,
                }),
            }).pipe(
              Effect.map((ready) => [ready, Option.some(ready)] as const)
            ),
        })
      );

      const prepare = Effect.fn("ImagePrepare.prepare")(function* (
        bytes: Uint8Array,
        mimeType: string
      ) {
        const ready = yield* acquire;

        const own = Uint8Array.from(bytes);

        const prepared = yield* Effect.tryPromise({
          try: async () => await ready.prepare(own, mimeType, LIMITS),
          catch: (cause) =>
            new ImagePrepareError({
              message:
                "ImagePrepare could not decode the image. Attach it as a PNG or JPEG.",
              reason: "unreadable",
              cause,
            }),
        });

        if (prepared === undefined) {
          return yield* new ImagePrepareError({
            message:
              "ImagePrepare could not decode the image or fit it to the model's limits. Attach it as a PNG or JPEG.",
            reason: "unreadable",
          });
        }

        return {
          bytes: new Uint8Array(Buffer.from(prepared.data, "base64")),
          mimeType: prepared.mimeType,
        };
      });

      return ImagePrepare.of({ prepare });
    })
  );
}
