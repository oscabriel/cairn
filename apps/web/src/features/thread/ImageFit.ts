import {
  HEIC_MIME_PATTERN,
  HEIC_NAME_PATTERN,
  IMAGE_FIT_LONG_EDGE,
  MAX_ATTACHMENT_BYTES,
  MAX_IMAGE_BYTES,
} from "@cairn/domain/AttachmentLimits";
import { Effect, Option, Schema } from "effect";

export const OCTET_STREAM = "application/octet-stream";

export const MAX_HEIC_DECODE_PIXELS = 64_000_000;

export const HEIC_HEADER_BYTES = 1024 * 1024;

export const HEIC_JPEG_QUALITY = 0.92;

export const JPEG_QUALITIES: ReadonlyArray<number> = [0.92, 0.85, 0.78, 0.68];

export const FALLBACK_SCALES: ReadonlyArray<number> = [1, 0.75, 0.55];

const EXTENSION_TYPES: Readonly<Record<string, string>> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  heic: "image/heic",
  heif: "image/heif",
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  txt: "text/plain",
  md: "text/markdown",
  csv: "text/csv",
  json: "application/json",
};

const FITTED_TYPES: ReadonlySet<string> = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
]);

export class AttachmentRefused extends Schema.TaggedError<AttachmentRefused>()(
  "AttachmentRefused",
  {
    fileName: Schema.String,
    message: Schema.String,
    retryable: Schema.Boolean,
  }
) {}

const extensionOf = (name: string): string => {
  const dot = name.lastIndexOf(".");

  return dot <= 0 ? "" : name.slice(dot + 1).toLowerCase();
};

export const inferMimeType = (name: string, type: string): string => {
  const given = type.trim().toLowerCase();

  if (given !== "" && given !== OCTET_STREAM) {
    return given;
  }

  return EXTENSION_TYPES[extensionOf(name)] ?? OCTET_STREAM;
};

export const isHeic = (name: string, mimeType: string): boolean =>
  HEIC_MIME_PATTERN.test(mimeType) || HEIC_NAME_PATTERN.test(name);

export const isImageType = (mimeType: string): boolean =>
  mimeType.startsWith("image/");

export const renamed = (name: string, extension: string): string => {
  const dot = name.lastIndexOf(".");

  return `${dot <= 0 ? name : name.slice(0, dot)}.${extension}`;
};

export const formatBytes = (bytes: number): string => {
  if (bytes < 1024) {
    return `${String(bytes)} B`;
  }

  if (bytes < 1024 * 1024) {
    return `${String(Math.round(bytes / 1024))} KB`;
  }

  const mebibytes = bytes / (1024 * 1024);

  return `${mebibytes < 10 ? mebibytes.toFixed(1) : String(Math.round(mebibytes))} MB`;
};

export const sizeRefusalOf = (
  name: string,
  sizeBytes: number
): Option.Option<string> => {
  if (sizeBytes === 0) {
    return Option.some(`${name} is empty, so there is nothing to attach.`);
  }

  return sizeBytes > MAX_ATTACHMENT_BYTES
    ? Option.some(
        `${name} is ${formatBytes(sizeBytes)}, more than the 50 MB one attachment may be.`
      )
    : Option.none();
};

interface Box {
  readonly type: string;
  readonly start: number;
  readonly end: number;
}

const FULL_BOX_HEADER = 4;

const boxesIn = (
  view: DataView,
  start: number,
  end: number
): Option.Option<ReadonlyArray<Box>> => {
  const boxes: Array<Box> = [];
  let at = start;

  while (at + 8 <= end) {
    const declared = view.getUint32(at);
    const type = String.fromCodePoint(
      view.getUint8(at + 4),
      view.getUint8(at + 5),
      view.getUint8(at + 6),
      view.getUint8(at + 7)
    );
    const size = declared === 0 ? end - at : declared;

    if (size < 8 || at + size > end) {
      return boxes.length > 0 && declared !== 1
        ? Option.some([...boxes, { type, start: at + 8, end }])
        : Option.none();
    }

    boxes.push({ type, start: at + 8, end: at + size });
    at += size;
  }

  return Option.some(boxes);
};

const childOf = (
  view: DataView,
  parent: Box,
  type: string,
  skip = 0
): Option.Option<Box> =>
  Option.flatMap(boxesIn(view, parent.start + skip, parent.end), (boxes) =>
    Option.fromUndefinedOr(boxes.find((box) => box.type === type))
  );

export const heicPixelCount = (bytes: Uint8Array): Option.Option<number> => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const ipco = Option.flatMap(
    Option.flatMap(
      Option.flatMap(
        Option.flatMap(boxesIn(view, 0, bytes.byteLength), (top) =>
          Option.fromUndefinedOr(top.find((box) => box.type === "meta"))
        ),
        (meta) => childOf(view, meta, "iprp", FULL_BOX_HEADER)
      ),
      (iprp) => childOf(view, iprp, "ipco")
    ),
    (found) => boxesIn(view, found.start, found.end)
  );

  return Option.flatMap(ipco, (properties) => {
    const sizes = properties
      .filter(
        (box) =>
          box.type === "ispe" && box.end - box.start >= FULL_BOX_HEADER + 8
      )
      .map(
        (box) =>
          view.getUint32(box.start + FULL_BOX_HEADER) *
          view.getUint32(box.start + FULL_BOX_HEADER + 4)
      );

    return sizes.length === 0 ? Option.none() : Option.some(Math.max(...sizes));
  });
};

export const heicRefusalOf = (
  name: string,
  pixels: Option.Option<number>
): Option.Option<string> =>
  Option.match(pixels, {
    onNone: () =>
      Option.some(
        `${name} does not look like a HEIC photo Cairn can read. Export it as JPEG or PNG and attach it again.`
      ),
    onSome: (count) =>
      count > MAX_HEIC_DECODE_PIXELS
        ? Option.some(
            `${name} is ${String(Math.round(count / 1_000_000))} megapixels, more than the 64 megapixels Cairn converts. Export a smaller copy and attach it again.`
          )
        : Option.none(),
  });

export const fittedSize = (
  width: number,
  height: number,
  longEdge: number
): { readonly width: number; readonly height: number } => {
  const scale = Math.min(1, longEdge / Math.max(width, height));

  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
};

const refused = (fileName: string, message: string, retryable = false) =>
  new AttachmentRefused({ fileName, message, retryable });

const unreadable = (name: string) =>
  refused(
    name,
    `${name} could not be read as an image. Attach it again, or export it as JPEG or PNG.`
  );

const convertHeic = Effect.fnUntraced(function* (file: File) {
  const header = yield* Effect.tryPromise({
    try: async () => await file.slice(0, HEIC_HEADER_BYTES).arrayBuffer(),
    catch: () => unreadable(file.name),
  });
  const refusal = heicRefusalOf(
    file.name,
    heicPixelCount(new Uint8Array(header))
  );

  if (Option.isSome(refusal)) {
    return yield* refused(file.name, refusal.value);
  }

  const converter = yield* Effect.tryPromise({
    try: async () => await import("heic-to/csp"),
    catch: () =>
      refused(
        file.name,
        `The HEIC converter did not load, so ${file.name} was not converted. Check the connection and attach it again.`,
        true
      ),
  });
  const jpeg = yield* Effect.tryPromise({
    try: async () =>
      await converter.heicTo({
        blob: file,
        type: "image/jpeg",
        quality: HEIC_JPEG_QUALITY,
      }),
    catch: () =>
      refused(
        file.name,
        `${file.name} could not be converted from HEIC. Export it as JPEG or PNG and attach it again.`
      ),
  });

  return new File([jpeg], renamed(file.name, "jpg"), { type: "image/jpeg" });
});

interface Drawn {
  readonly encode: (
    type: string,
    quality: number
  ) => Effect.Effect<Option.Option<Blob>, AttachmentRefused>;
}

const painted = <
  C extends OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D,
>(
  context: C,
  bitmap: ImageBitmap,
  width: number,
  height: number,
  matte: boolean
): C => {
  context.imageSmoothingQuality = "high";

  if (matte) {
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, width, height);
  }

  context.drawImage(bitmap, 0, 0, width, height);

  return context;
};

const drawn = (
  fileName: string,
  bitmap: ImageBitmap,
  width: number,
  height: number,
  matte: boolean
): Option.Option<Drawn> => {
  if (typeof OffscreenCanvas === "function") {
    const canvas = new OffscreenCanvas(width, height);

    return Option.map(
      Option.fromNullishOr(canvas.getContext("2d")),
      (context) => {
        painted(context, bitmap, width, height, matte);

        return {
          encode: (type: string, quality: number) =>
            Effect.tryPromise({
              try: async () => await canvas.convertToBlob({ type, quality }),
              catch: () => unreadable(fileName),
            }).pipe(Effect.asSome),
        };
      }
    );
  }

  const canvas = globalThis.document.createElement("canvas");

  canvas.width = width;
  canvas.height = height;

  return Option.map(
    Option.fromNullishOr(canvas.getContext("2d")),
    (context) => {
      painted(context, bitmap, width, height, matte);

      return {
        encode: (type: string, quality: number) =>
          Effect.callback<Option.Option<Blob>>((resume) => {
            canvas.toBlob(
              (blob) => {
                resume(Effect.succeed(Option.fromNullishOr(blob)));
              },
              type,
              quality
            );
          }),
      };
    }
  );
};

const encodeAt = Effect.fnUntraced(function* (
  file: File,
  bitmap: ImageBitmap,
  scale: number,
  type: string,
  quality: number
) {
  const size = fittedSize(
    bitmap.width * scale,
    bitmap.height * scale,
    IMAGE_FIT_LONG_EDGE
  );
  const canvas = drawn(
    file.name,
    bitmap,
    size.width,
    size.height,
    type === "image/jpeg"
  );

  return Option.isNone(canvas)
    ? Option.none<Blob>()
    : yield* canvas.value.encode(type, quality);
});

const attemptsFor = (
  mimeType: string
): ReadonlyArray<{ readonly type: string; readonly quality: number }> => [
  ...(mimeType === "image/png" ? [{ type: "image/png", quality: 1 }] : []),
  ...JPEG_QUALITIES.map((quality) => ({ type: "image/jpeg", quality })),
];

const fitBitmap = Effect.fnUntraced(function* (file: File, mimeType: string) {
  const bitmap = yield* Effect.acquireRelease(
    Effect.tryPromise({
      try: async () =>
        await createImageBitmap(file, { imageOrientation: "from-image" }),
      catch: () => unreadable(file.name),
    }),
    (held) =>
      Effect.sync(() => {
        held.close();
      })
  );

  if (
    Math.max(bitmap.width, bitmap.height) <= IMAGE_FIT_LONG_EDGE &&
    file.size <= MAX_IMAGE_BYTES
  ) {
    return file;
  }

  for (const scale of FALLBACK_SCALES) {
    for (const attempt of attemptsFor(mimeType)) {
      const blob = yield* encodeAt(
        file,
        bitmap,
        scale,
        attempt.type,
        attempt.quality
      );

      if (Option.isSome(blob) && blob.value.size <= MAX_IMAGE_BYTES) {
        return new File(
          [blob.value],
          attempt.type === mimeType
            ? file.name
            : renamed(file.name, attempt.type === "image/png" ? "png" : "jpg"),
          { type: attempt.type }
        );
      }
    }
  }

  return yield* refused(
    file.name,
    `${file.name} stays over 10 MB even made smaller. Export a smaller copy and attach it again.`
  );
});

export const fitAttachment = Effect.fn("ImageFit.fitAttachment")(function* (
  file: File
) {
  const sizeRefusal = sizeRefusalOf(file.name, file.size);

  if (Option.isSome(sizeRefusal)) {
    return yield* refused(file.name, sizeRefusal.value);
  }

  const mimeType = inferMimeType(file.name, file.type);
  const typed =
    mimeType === file.type
      ? file
      : new File([file], file.name, { type: mimeType });
  const converted = isHeic(file.name, mimeType)
    ? yield* convertHeic(typed)
    : typed;

  if (FITTED_TYPES.has(converted.type)) {
    return yield* fitBitmap(converted, converted.type);
  }

  if (isImageType(converted.type) && converted.size > MAX_IMAGE_BYTES) {
    return yield* refused(
      file.name,
      `${file.name} is ${formatBytes(converted.size)}, more than the 10 MB an image may be.`
    );
  }

  return converted;
}, Effect.scoped);
