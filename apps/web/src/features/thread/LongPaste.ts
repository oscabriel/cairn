import { MAX_ATTACHMENTS_PER_MESSAGE } from "@cairn/domain/AttachmentLimits";
import { MESSAGE_TEXT_MAX_LENGTH } from "@cairn/domain/Types";
import { Option } from "effect";

export const LONG_PASTE_BYTES = 32 * 1024;

export const LENGTH_NOTICE_WITHIN = 5000;

export const PASTED_NAME_LENGTH = 40;

export const PASTED_TEXT_TYPE = "text/plain";

const FALLBACK_NAME = "pasted-text";

const encoder = new TextEncoder();

export const utf8Bytes = (text: string): number => encoder.encode(text).length;

export interface PasteFacts {
  readonly text: string;
  readonly draftLength: number;
  readonly attachmentCount: number;
  readonly inFlight: boolean;
}

export const pastesAsFile = (facts: PasteFacts): boolean =>
  !facts.inFlight &&
  facts.attachmentCount < MAX_ATTACHMENTS_PER_MESSAGE &&
  facts.text.trim() !== "" &&
  (facts.draftLength + facts.text.length > MESSAGE_TEXT_MAX_LENGTH ||
    utf8Bytes(facts.text) >= LONG_PASTE_BYTES);

const stemOf = (text: string): string => {
  const firstLine = text
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .find((line) => line !== "");
  const stem = (firstLine ?? "")
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N}]+/gu, "-")
    .slice(0, PASTED_NAME_LENGTH)
    .replaceAll(/^-+|-+$/gu, "");

  return stem === "" ? FALLBACK_NAME : stem;
};

export const pastedFileName = (
  text: string,
  taken: ReadonlyArray<string>
): string => {
  const stem = stemOf(text);
  const names = new Set(taken.map((name) => name.toLowerCase()));
  let name = `${stem}.txt`;

  for (let sequence = 2; names.has(name); sequence += 1) {
    name = `${stem}-${String(sequence)}.txt`;
  }

  return name;
};

export const pastedFile = (text: string, taken: ReadonlyArray<string>): File =>
  new File([text], pastedFileName(text, taken), { type: PASTED_TEXT_TYPE });

export interface ChordKeys {
  readonly key: string;
  readonly code: string;
  readonly shift: boolean;
  readonly ctrl: boolean;
  readonly alt: boolean;
  readonly meta: boolean;
}

export const isPasteInlineChord = (keys: ChordKeys): boolean =>
  keys.ctrl !== keys.meta &&
  keys.shift &&
  !keys.alt &&
  (keys.code === "" ? keys.key.toLowerCase() === "v" : keys.code === "KeyV");

export interface TextSelection {
  readonly start: number;
  readonly end: number;
}

export interface InsertedText {
  readonly text: string;
  readonly caret: number;
}

export const insertedText = (
  draft: string,
  selection: TextSelection,
  pasted: string
): InsertedText => {
  const start = Math.max(0, Math.min(draft.length, selection.start));
  const end = Math.max(start, Math.min(draft.length, selection.end));

  return {
    text: `${draft.slice(0, start)}${pasted}${draft.slice(end)}`,
    caret: start + pasted.length,
  };
};

export interface LengthNotice {
  readonly text: string;
  readonly over: boolean;
}

const grouped = (count: number): string =>
  String(count).replaceAll(/\B(?=(?:\d{3})+(?!\d))/gu, ",");

export const lengthNoticeOf = (length: number): Option.Option<LengthNotice> => {
  const left = MESSAGE_TEXT_MAX_LENGTH - length;

  if (left > LENGTH_NOTICE_WITHIN) {
    return Option.none();
  }

  return Option.some(
    left >= 0
      ? {
          text: `${grouped(left)} ${left === 1 ? "character" : "characters"} left`,
          over: false,
        }
      : {
          text: `${grouped(-left)} ${left === -1 ? "character" : "characters"} over the ${grouped(MESSAGE_TEXT_MAX_LENGTH)} a message may hold. Shorten it, or attach the long text as a file.`,
          over: true,
        }
  );
};
