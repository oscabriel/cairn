import { Option, Schema } from "effect";

import { AttachmentId, PositiveInt, TrimmedNonEmptyString } from "./Ids.ts";

export const MAX_ATTACHMENTS_PER_TURN = 20;

export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

export const MAX_FILE_BYTES = 50 * 1024 * 1024;

export const MAX_INLINE_CHARS_PER_ATTACHMENT = 40_000;

export const MAX_INLINE_CHARS_PER_TURN = 120_000;

export const UPLOAD_URL_TTL_MILLIS = 10 * 60_000;

export const IMAGE_FIT_LONG_EDGE = 1568;

export const IMAGE_MIME_TYPES = [
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
] as const;

export const AttachmentKind = Schema.Literals([
  "image",
  "text",
  "pdf",
  "docx",
  "file",
]);

export type AttachmentKind = typeof AttachmentKind.Type;

const AttachmentName = TrimmedNonEmptyString.check(Schema.isMaxLength(255));

const MimeType = TrimmedNonEmptyString.check(Schema.isMaxLength(100));

const Sha256 = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/u));

export const CreateUploadUrlInput = Schema.Struct({
  name: AttachmentName,
  mimeType: MimeType,
  sizeBytes: PositiveInt.check(Schema.isLessThanOrEqualTo(MAX_FILE_BYTES)),
  pasteToRequestMs: Schema.optionalKey(
    Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0))
  ),
});

export type CreateUploadUrlInput = typeof CreateUploadUrlInput.Type;

export const CreateUploadUrlResult = Schema.Struct({
  attachmentId: AttachmentId,
  uploadPath: Schema.String.check(
    Schema.isPattern(/^\/api\/attachments\/upload\/[A-Za-z0-9._-]+$/u)
  ),
  expiresAt: Schema.DateTimeUtc,
});

export type CreateUploadUrlResult = typeof CreateUploadUrlResult.Type;

export const UploadClaims = Schema.Struct({
  version: Schema.Literal(1),
  kind: Schema.Literal("attachment-upload"),
  attachmentId: AttachmentId,
  name: AttachmentName,
  mimeType: MimeType,
  sizeBytes: PositiveInt,
  expiresAt: Schema.DateTimeUtc,
});

export type UploadClaims = typeof UploadClaims.Type;

export const AttachmentRef = Schema.Struct({
  id: AttachmentId,
  name: AttachmentName,
  mimeType: MimeType,
  sizeBytes: PositiveInt,
  kind: AttachmentKind,
  sha256: Sha256,
});

export type AttachmentRef = typeof AttachmentRef.Type;

export const DiscardAttachmentInput = Schema.Struct({
  attachmentId: AttachmentId,
});

export type DiscardAttachmentInput = typeof DiscardAttachmentInput.Type;

export interface AttachmentTextParts {
  readonly name: string;
  readonly mimeType: string;
  readonly path: string;
  readonly text: string;
}

const FOOTER = "\n</attachment>";

const HEADER =
  /^<attachment name="(?<name>[^"\n]*)" type="(?<mimeType>[^"\n]*)" path="(?<path>[^"\n]*)">\n/u;

const escapeAttribute = (value: string) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("\n", "&#10;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");

const unescapeAttribute = (value: string) =>
  value
    .replaceAll("&gt;", ">")
    .replaceAll("&lt;", "<")
    .replaceAll("&#10;", "\n")
    .replaceAll("&quot;", '"')
    .replaceAll("&amp;", "&");

export const attachmentText = (parts: AttachmentTextParts): string =>
  `<attachment name="${escapeAttribute(parts.name)}" type="${escapeAttribute(parts.mimeType)}" path="${escapeAttribute(parts.path)}">\n${parts.text}${FOOTER}`;

export const parseAttachmentText = (
  value: string
): Option.Option<AttachmentTextParts> => {
  const match = HEADER.exec(value);

  if (match === null || !value.endsWith(FOOTER)) {
    return Option.none();
  }

  const { name = "", mimeType = "", path = "" } = match.groups ?? {};
  const [header] = match;

  return Option.some({
    name: unescapeAttribute(name),
    mimeType: unescapeAttribute(mimeType),
    path: unescapeAttribute(path),
    text: value.slice(header.length, value.length - FOOTER.length),
  });
};

export interface AttachmentPathLineParts {
  readonly kind: "image" | "file";
  readonly name: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly path: string;
  readonly note: string;
}

export interface AttachmentPathLineName {
  readonly kind: "image" | "file";
  readonly name: string;
}

const kibibytes = (bytes: number) =>
  `${(bytes / 1024).toLocaleString("en-US", { maximumFractionDigits: 0 })} KB`;

const PATH_LINE =
  /^\[Attached (?<kind>image|file) "(?<name>[^\n]*)" \([^\n]*\) is saved at: [^\n]*\]$/u;

export const attachmentPathLine = (parts: AttachmentPathLineParts): string =>
  `[Attached ${parts.kind} "${parts.name}" (${parts.mimeType}, ${kibibytes(parts.sizeBytes)}) is saved at: ${parts.path}${parts.note}]`;

export const parseAttachmentPathLine = (
  value: string
): Option.Option<AttachmentPathLineName> => {
  const groups = PATH_LINE.exec(value)?.groups;

  if (groups === undefined) {
    return Option.none();
  }

  return Option.some({
    kind: groups.kind === "image" ? "image" : "file",
    name: groups.name ?? "",
  });
};

export const isAddedUserPart = (text: string): boolean =>
  Option.isSome(parseAttachmentText(text)) ||
  Option.isSome(parseAttachmentPathLine(text));
