export const PASTED_TEXT_ATTACHMENT_THRESHOLD_BYTES = 32 * 1024;

export type PastedTextDisposition = "attachment" | "inline";

export interface PasteShortcutKeys {
  readonly key: string;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
}

export const isPasteAsTextShortcut = (
  event: PasteShortcutKeys,
  isMac: boolean
): boolean =>
  event.key.toLowerCase() === "v" &&
  event.shiftKey &&
  !event.altKey &&
  (isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey);

const utf8Length = (codePoint: number): number => {
  if (codePoint < 0x80) {
    return 1;
  }

  if (codePoint < 0x8_00) {
    return 2;
  }

  return codePoint < 0x1_00_00 ? 3 : 4;
};

export const utf8ByteLength = (text: string): number => {
  let bytes = 0;

  for (const character of text) {
    bytes += utf8Length(character.codePointAt(0) ?? 0);
  }

  return bytes;
};

export interface PasteFacts {
  readonly text: string;
  readonly canAttach: boolean;
  readonly bypassAutoAttachment: boolean;
  readonly wouldExceedInputLimit: boolean;
}

export const pastedTextDisposition = (
  facts: PasteFacts
): PastedTextDisposition => {
  if (
    facts.bypassAutoAttachment ||
    !facts.canAttach ||
    facts.text.length === 0
  ) {
    return "inline";
  }

  return facts.wouldExceedInputLimit ||
    facts.text.length >= PASTED_TEXT_ATTACHMENT_THRESHOLD_BYTES ||
    utf8ByteLength(facts.text) >= PASTED_TEXT_ATTACHMENT_THRESHOLD_BYTES
    ? "attachment"
    : "inline";
};

export const nextPastedTextFileName = (
  existingNames: ReadonlyArray<string>
): string => {
  const names = new Set(existingNames.map((name) => name.toLowerCase()));

  if (!names.has("pasted-text.txt")) {
    return "pasted-text.txt";
  }

  let sequence = 2;

  while (names.has(`pasted-text-${sequence}.txt`)) {
    sequence += 1;
  }

  return `pasted-text-${sequence}.txt`;
};

export interface TextSelection {
  readonly start: number;
  readonly end: number;
}

const clampSelection = (
  length: number,
  selection: TextSelection
): TextSelection => {
  const start = Math.max(0, Math.min(length, selection.start));

  return { start, end: Math.max(start, Math.min(length, selection.end)) };
};

export interface PastedValue {
  readonly value: string;
  readonly cursor: number;
}

export const replaceTextSelection = (
  value: string,
  selection: TextSelection,
  text: string
): PastedValue => {
  const { end, start } = clampSelection(value.length, selection);

  return {
    value: `${value.slice(0, start)}${text}${value.slice(end)}`,
    cursor: start + text.length,
  };
};

export const wouldTextPasteExceedLimit = (
  valueLength: number,
  selection: TextSelection,
  textLength: number,
  maxLength: number
): boolean => {
  const { end, start } = clampSelection(valueLength, selection);

  return valueLength - (end - start) + textLength > maxLength;
};
