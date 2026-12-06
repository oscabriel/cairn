import {
  IMAGE_MIME_TYPES,
  MAX_ATTACHMENTS_PER_TURN,
  MAX_FILE_BYTES,
  MAX_IMAGE_BYTES,
} from "@cairn/protocol/Attachments";
import { Option, Record } from "effect";

import {
  downscalableImageMimeType,
  fitImageAttachmentSize,
} from "./ImageSize.ts";
import type { ImageSize } from "./ImageSize.ts";

export interface FileFacts {
  readonly name: string;
  readonly type: string;
  readonly size: number;
}

export type AttachmentFileKind = "image" | "unsupported-image" | "file";

const IMAGE_MIME_TYPE_BY_EXTENSION: Readonly<Record<string, string>> = {
  gif: "image/gif",
  jpeg: "image/jpeg",
  jpg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
};

const SUPPORTED_IMAGE_MIME_TYPES: ReadonlySet<string> = new Set(
  IMAGE_MIME_TYPES
);

const HEIC_MIME_TYPE = /^image\/hei[cf]$/iu;

const HEIC_EXTENSION = /\.(?:heic|heif)$/iu;

const isGenericType = (type: string): boolean => {
  const normalized = type.toLowerCase();

  return normalized === "" || normalized === "application/octet-stream";
};

export const inferImageMimeTypeFromName = (
  name: string
): Option.Option<string> => {
  const dot = name.lastIndexOf(".");

  return dot <= 0
    ? Option.none()
    : Record.get(
        IMAGE_MIME_TYPE_BY_EXTENSION,
        name.slice(dot + 1).toLowerCase()
      );
};

export const isHeicFile = (file: Pick<FileFacts, "name" | "type">): boolean =>
  HEIC_MIME_TYPE.test(file.type) ||
  (isGenericType(file.type) && HEIC_EXTENSION.test(file.name));

export const attachmentMimeType = (
  file: Pick<FileFacts, "name" | "type">
): string => {
  const own = file.type.toLowerCase();

  return isGenericType(own)
    ? Option.getOrElse(inferImageMimeTypeFromName(file.name), () =>
        own === "" ? "application/octet-stream" : own
      )
    : own;
};

export const classifyAttachmentFile = (
  file: Pick<FileFacts, "name" | "type">
): AttachmentFileKind => {
  if (isHeicFile(file)) {
    return "unsupported-image";
  }

  const mimeType = attachmentMimeType(file);

  if (!mimeType.startsWith("image/")) {
    return "file";
  }

  return SUPPORTED_IMAGE_MIME_TYPES.has(mimeType)
    ? "image"
    : "unsupported-image";
};

export const shouldHandleAttachmentPaste = (input: {
  readonly files: ReadonlyArray<Pick<FileFacts, "name" | "type">>;
  readonly plainText: string;
}): boolean => {
  if (input.files.some((file) => classifyAttachmentFile(file) !== "file")) {
    return true;
  }

  return input.plainText.length === 0 && input.files.length > 0;
};

export interface AdmittedFile {
  readonly index: number;
  readonly kind: "image" | "file";
  readonly mimeType: string;
}

export interface Admission {
  readonly admitted: ReadonlyArray<AdmittedFile>;
  readonly refusals: ReadonlyArray<string>;
}

const megabytes = (bytes: number): string =>
  `${Math.round(bytes / 1024 / 1024)} MB`;

const refusalFor = (
  file: FileFacts,
  kind: AttachmentFileKind,
  slotsLeft: number
): Option.Option<string> => {
  if (slotsLeft <= 0) {
    return Option.some(
      `${file.name}: a message holds at most ${MAX_ATTACHMENTS_PER_TURN} attachments.`
    );
  }

  if (kind === "unsupported-image") {
    return Option.some(
      isHeicFile(file)
        ? `${file.name}: HEIC photos are not supported. Export the photo as JPEG or PNG and attach it again.`
        : `${file.name}: attach images as PNG, JPEG, GIF or WebP.`
    );
  }

  if (attachmentMimeType(file).startsWith("video/")) {
    return Option.some(`${file.name}: videos are not supported.`);
  }

  if (file.size === 0) {
    return Option.some(`${file.name}: the file is empty.`);
  }

  return file.size > MAX_FILE_BYTES
    ? Option.some(
        `${file.name}: files over ${megabytes(MAX_FILE_BYTES)} are refused.`
      )
    : Option.none();
};

export const admitAttachmentFiles = (
  files: ReadonlyArray<FileFacts>,
  alreadyStaged: number
): Admission => {
  const admitted: Array<AdmittedFile> = [];
  const refusals: Array<string> = [];

  for (const [index, file] of files.entries()) {
    const kind = classifyAttachmentFile(file);

    const refusal = refusalFor(
      file,
      kind,
      MAX_ATTACHMENTS_PER_TURN - alreadyStaged - admitted.length
    );

    if (Option.isSome(refusal)) {
      refusals.push(refusal.value);
    } else {
      admitted.push({
        index,
        kind: kind === "image" ? "image" : "file",
        mimeType: attachmentMimeType(file),
      });
    }
  }

  return { admitted, refusals };
};

export const imageTooLarge = (sizeBytes: number): Option.Option<string> =>
  sizeBytes > MAX_IMAGE_BYTES
    ? Option.some(
        `Images over ${megabytes(MAX_IMAGE_BYTES)} are refused, even after fitting.`
      )
    : Option.none();

export const SMALL_IMAGE_BYTES = 512 * 1024;

export const IMAGE_JPEG_QUALITY = 0.85;

export interface ImageEncodePlan {
  readonly size: ImageSize;
  readonly mimeType: "image/png" | "image/jpeg";
  readonly quality: number;
}

export const imageEncodePlan = (image: {
  readonly mimeType: string;
  readonly size: ImageSize;
  readonly sizeBytes: number;
}): Option.Option<ImageEncodePlan> =>
  Option.flatMap(downscalableImageMimeType(image.mimeType), (mimeType) => {
    const fitted = fitImageAttachmentSize(image.size);
    const small = image.sizeBytes <= SMALL_IMAGE_BYTES;

    if (Option.isNone(fitted) && small) {
      return Option.none();
    }

    return Option.some({
      size: Option.getOrElse(fitted, () => image.size),
      mimeType: mimeType === "image/png" && small ? "image/png" : "image/jpeg",
      quality: IMAGE_JPEG_QUALITY,
    });
  });

export const formatUploadProgress = (progress: number): string => {
  const bounded = Math.max(
    0,
    Math.min(1, Number.isFinite(progress) ? progress : 0)
  );

  return `${Math.floor(bounded * 100)}%`;
};

export const formatFileSize = (bytes: number): string => {
  if (bytes < 1024) {
    return `${bytes} B`;
  }

  return bytes < 1024 * 1024
    ? `${Math.round(bytes / 1024)} KB`
    : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
};
