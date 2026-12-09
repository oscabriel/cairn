export const MAX_ATTACHMENTS_PER_MESSAGE = 20;

export const MAX_ATTACHMENT_BYTES = 50 * 1024 * 1024;

export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

export const IMAGE_FIT_LONG_EDGE = 1568;

export const UPLOAD_URL_TTL_MILLIS = 10 * 60_000;

export const UNCLAIMED_TTL_MILLIS = 24 * 60 * 60_000;

export const ASSET_URL_TTL_MILLIS = 60 * 60_000;

export const IMAGE_MIME_TYPES: ReadonlyArray<string> = [
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
];

export const HEIC_MIME_PATTERN = /^image\/hei[cf](?:-sequence)?$/iu;

export const HEIC_NAME_PATTERN = /\.hei[cf]$/iu;
