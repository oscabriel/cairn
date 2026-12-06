import { imageEncodePlan } from "@cairn/client-logic/AttachmentFiles";
import type { ImageEncodePlan } from "@cairn/client-logic/AttachmentFiles";
import { Effect, Option, Predicate, Schema } from "effect";

class FitFailed extends Schema.TaggedError<FitFailed>()("FitFailed", {
  step: Schema.Literals(["decode", "canvas", "encode"]),
  cause: Schema.Defect(),
}) {}

type Surface =
  | {
      readonly kind: "offscreen";
      readonly canvas: OffscreenCanvas;
      readonly context: OffscreenCanvasRenderingContext2D;
    }
  | {
      readonly kind: "dom";
      readonly canvas: HTMLCanvasElement;
      readonly context: CanvasRenderingContext2D;
    };

const canFit = (): boolean =>
  Predicate.isFunction(globalThis.createImageBitmap) &&
  (Predicate.isFunction(globalThis.OffscreenCanvas) ||
    Predicate.isNotUndefined(globalThis.document));

const createSurface = (
  width: number,
  height: number
): Option.Option<Surface> => {
  if (Predicate.isFunction(globalThis.OffscreenCanvas)) {
    const canvas = new OffscreenCanvas(width, height);

    return Option.map(
      Option.fromNullishOr(canvas.getContext("2d")),
      (context): Surface => ({ kind: "offscreen", canvas, context })
    );
  }

  const canvas = document.createElement("canvas");

  canvas.width = width;
  canvas.height = height;

  return Option.map(
    Option.fromNullishOr(canvas.getContext("2d")),
    (context): Surface => ({ kind: "dom", canvas, context })
  );
};

const toBlob = (
  surface: Surface,
  plan: ImageEncodePlan
): Effect.Effect<Blob | null, FitFailed> => {
  if (surface.kind === "offscreen") {
    const { canvas } = surface;

    return Effect.tryPromise({
      try: async () =>
        await canvas.convertToBlob({
          type: plan.mimeType,
          quality: plan.quality,
        }),
      catch: (cause) => new FitFailed({ step: "encode", cause }),
    });
  }

  const { canvas } = surface;

  return Effect.callback<Blob | null>((resume) => {
    canvas.toBlob(
      (blob) => {
        resume(Effect.succeed(blob));
      },
      plan.mimeType,
      plan.quality
    );
  });
};

const encode = (surface: Surface, plan: ImageEncodePlan) =>
  Effect.map(toBlob(surface, plan), (blob) =>
    Option.filter(
      Option.fromNullishOr(blob),
      ({ type }) => type === plan.mimeType
    )
  );

const renamed = (name: string, mimeType: string): string => {
  const extension = mimeType === "image/png" ? ".png" : ".jpg";
  const dot = name.lastIndexOf(".");
  const base = dot > 0 ? name.slice(0, dot) : name || "image";

  return `${base}${extension}`;
};

const decode = (file: File) =>
  Effect.acquireRelease(
    Effect.tryPromise({
      try: async () =>
        await createImageBitmap(file, { imageOrientation: "from-image" }),
      catch: (cause) => new FitFailed({ step: "decode", cause }),
    }),
    (bitmap) =>
      Effect.sync(() => {
        bitmap.close();
      })
  );

export const fitImage = (file: File, mimeType: string): Effect.Effect<File> =>
  Effect.gen(function* () {
    if (!canFit()) {
      return file;
    }

    const bitmap = yield* decode(file);
    const source = { width: bitmap.width, height: bitmap.height };

    const plan = imageEncodePlan({
      mimeType,
      size: source,
      sizeBytes: file.size,
    });

    if (Option.isNone(plan)) {
      return file;
    }

    const { size } = plan.value;

    const surface = yield* Effect.fromOption(
      createSurface(size.width, size.height)
    ).pipe(
      Effect.mapError(
        () => new FitFailed({ step: "canvas", cause: "no 2d context" })
      )
    );

    if (plan.value.mimeType === "image/jpeg") {
      surface.context.fillStyle = "#ffffff";
      surface.context.fillRect(0, 0, size.width, size.height);
    }

    surface.context.imageSmoothingQuality = "high";
    surface.context.drawImage(bitmap, 0, 0, size.width, size.height);

    const blob = yield* encode(surface, plan.value);

    const resized =
      size.width !== source.width || size.height !== source.height;

    return Option.match(
      Option.filter(blob, (encoded) => resized || encoded.size < file.size),
      {
        onNone: () => file,
        onSome: (encoded) =>
          new File([encoded], renamed(file.name, plan.value.mimeType), {
            type: plan.value.mimeType,
            lastModified: file.lastModified,
          }),
      }
    );
  }).pipe(
    Effect.scoped,
    Effect.catchTag("FitFailed", () => Effect.succeed(file))
  );

export const createPreview = (
  file: File
): Effect.Effect<Option.Option<string>> =>
  Effect.sync(() => Option.some(URL.createObjectURL(file)));

export const revokePreview = (url: string): Effect.Effect<void> =>
  Effect.sync(() => {
    URL.revokeObjectURL(url);
  });
