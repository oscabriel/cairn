import { Option } from "effect";

import { looksLikeZip, readZipDirectory } from "./ZipDirectory.ts";

export const DOCX_MIME_TYPE =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

export const XLSX_MIME_TYPE =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

export const PPTX_MIME_TYPE =
  "application/vnd.openxmlformats-officedocument.presentationml.presentation";

export const ZIP_MIME_TYPE = "application/zip";

export const OCTET_STREAM = "application/octet-stream";

const TEXT_APPLICATION_TYPES: ReadonlySet<string> = new Set([
  "application/json",
  "application/xml",
  "application/javascript",
  "application/typescript",
  "application/x-yaml",
  "application/yaml",
  "application/toml",
  "application/x-sh",
  "application/sql",
  "application/x-ndjson",
]);

const HEIC_BRANDS: ReadonlySet<string> = new Set([
  "heic",
  "heix",
  "heim",
  "heis",
  "hevc",
  "hevx",
  "hevm",
  "hevs",
]);

const HEIF_BRANDS: ReadonlySet<string> = new Set(["mif1", "msf1"]);

export type SniffedImageType =
  | "image/png"
  | "image/jpeg"
  | "image/gif"
  | "image/webp";

export type Sniffed =
  | { readonly kind: "image"; readonly mimeType: SniffedImageType }
  | { readonly kind: "pdf"; readonly mimeType: "application/pdf" }
  | { readonly kind: "docx"; readonly mimeType: typeof DOCX_MIME_TYPE }
  | { readonly kind: "text"; readonly mimeType: string }
  | { readonly kind: "file"; readonly mimeType: string }
  | { readonly kind: "heic" };

const startsWith = (bytes: Uint8Array, prefix: ReadonlyArray<number>, at = 0) =>
  bytes.length >= at + prefix.length &&
  prefix.every((byte, index) => bytes[at + index] === byte);

const ascii = (text: string) =>
  Array.from(text, (character) => character.codePointAt(0) ?? 0);

const latin1 = new TextDecoder("latin1");

const strictUtf8 = new TextDecoder("utf-8", { fatal: true });

export const decodeText = (bytes: Uint8Array): Option.Option<string> =>
  Option.filter(
    Option.liftThrowable(() => strictUtf8.decode(bytes))(),
    (text) => !text.includes("\u0000")
  );

export const bareMimeType = (mimeType: string): string =>
  (mimeType.split(";")[0] ?? "").trim().toLowerCase();

const textType = (claimed: string) => {
  const bare = bareMimeType(claimed);

  return bare.startsWith("text/") || TEXT_APPLICATION_TYPES.has(bare)
    ? bare
    : "text/plain";
};

const fileType = (claimed: string) => {
  const bare = bareMimeType(claimed);

  return bare.length === 0 || bare === "text/html" ? OCTET_STREAM : bare;
};

const isoBrands = (bytes: Uint8Array): ReadonlyArray<string> => {
  if (!startsWith(bytes, ascii("ftyp"), 4) || bytes.length < 12) {
    return [];
  }

  const boxSize = Math.min(
    bytes.length,
    new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0)
  );
  const brands = [latin1.decode(bytes.subarray(8, 12))];

  for (let offset = 16; offset + 4 <= boxSize; offset += 4) {
    brands.push(latin1.decode(bytes.subarray(offset, offset + 4)));
  }

  return brands;
};

export const isHeic = (bytes: Uint8Array): boolean => {
  const [major = "", ...compatible] = isoBrands(bytes);

  if (HEIC_BRANDS.has(major)) {
    return true;
  }

  return (
    HEIF_BRANDS.has(major) &&
    compatible.some((brand) => HEIC_BRANDS.has(brand)) &&
    !compatible.includes("avif")
  );
};

const sniffZip = (bytes: Uint8Array): Sniffed => {
  const entries = Option.getOrElse(readZipDirectory(bytes), () => []);
  const has = (name: string) => entries.some((entry) => entry.name === name);
  const under = (prefix: string) =>
    entries.some((entry) => entry.name.startsWith(prefix));

  if (has("word/document.xml")) {
    return { kind: "docx", mimeType: DOCX_MIME_TYPE };
  }

  if (under("xl/")) {
    return { kind: "file", mimeType: XLSX_MIME_TYPE };
  }

  if (under("ppt/")) {
    return { kind: "file", mimeType: PPTX_MIME_TYPE };
  }

  return { kind: "file", mimeType: ZIP_MIME_TYPE };
};

export const sniff = (bytes: Uint8Array, claimedMimeType: string): Sniffed => {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return { kind: "image", mimeType: "image/png" };
  }

  if (startsWith(bytes, [0xff, 0xd8, 0xff])) {
    return { kind: "image", mimeType: "image/jpeg" };
  }

  if (
    startsWith(bytes, ascii("GIF87a")) ||
    startsWith(bytes, ascii("GIF89a"))
  ) {
    return { kind: "image", mimeType: "image/gif" };
  }

  if (startsWith(bytes, ascii("RIFF")) && startsWith(bytes, ascii("WEBP"), 8)) {
    return { kind: "image", mimeType: "image/webp" };
  }

  if (startsWith(bytes, ascii("%PDF-"))) {
    return { kind: "pdf", mimeType: "application/pdf" };
  }

  if (isHeic(bytes)) {
    return { kind: "heic" };
  }

  if (looksLikeZip(bytes)) {
    return sniffZip(bytes);
  }

  return Option.match(decodeText(bytes), {
    onNone: (): Sniffed => ({
      kind: "file",
      mimeType: fileType(claimedMimeType),
    }),
    onSome: (): Sniffed => ({
      kind: "text",
      mimeType: textType(claimedMimeType),
    }),
  });
};
