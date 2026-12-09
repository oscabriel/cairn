import { MAX_EXTRACT_CHARS, MAX_EXTRACT_PAGES } from "./Limits.ts";

export interface AttachmentBlockParts {
  readonly name: string;
  readonly mimeType: string;
  readonly path: string;
  readonly text: string;
}

export interface AttachmentPathLineParts {
  readonly kind: "image" | "file";
  readonly name: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly path: string;
  readonly note: string;
}

export interface InlineText {
  readonly text: string;
  readonly inlineChars: number;
}

const escapeAttribute = (value: string) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("\n", "&#10;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");

const count = (value: number) => value.toLocaleString("en-US");

export const sizeLabel = (bytes: number): string =>
  bytes < 1024 * 1024
    ? `${count(Math.max(1, Math.round(bytes / 1024)))} KB`
    : `${(bytes / 1024 / 1024).toLocaleString("en-US", { maximumFractionDigits: 1 })} MB`;

export const attachmentBlock = (parts: AttachmentBlockParts): string =>
  `<attachment name="${escapeAttribute(parts.name)}" type="${escapeAttribute(parts.mimeType)}" path="${escapeAttribute(parts.path)}">\n${parts.text}\n</attachment>`;

export const attachmentPathLine = (parts: AttachmentPathLineParts): string =>
  `[Attached ${parts.kind} "${parts.name.replaceAll("\n", " ")}" (${parts.mimeType}, ${sizeLabel(parts.sizeBytes)}) is saved at: ${parts.path}${parts.note}]`;

export const inlineText = (
  full: string,
  budget: number,
  path: string,
  extractionCut: boolean
): InlineText => {
  const shown = full.slice(0, Math.max(0, budget));
  const notes: Array<string> = [];

  if (shown.length < full.length) {
    notes.push(
      shown.length === 0
        ? `[Not shown inline: this message's attachments already fill their share of the context. The full text (${count(full.length)} characters) is at ${path}.]`
        : `[Truncated after ${count(shown.length)} of ${count(full.length)} characters. The full text is at ${path}.]`
    );
  }

  if (extractionCut) {
    notes.push(
      `[The extracted text stops at ${count(MAX_EXTRACT_PAGES)} pages or ${count(MAX_EXTRACT_CHARS)} characters; the original has more.]`
    );
  }

  return {
    text: notes.length === 0 ? shown : `${shown}\n\n${notes.join("\n")}`,
    inlineChars: shown.length,
  };
};
