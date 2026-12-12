import {
  TERMINAL_INPUT_MAX_LENGTH,
  TerminalClientFrame,
  TerminalServerFrame,
} from "@cairn/terminal/TerminalFrames";
import type {
  TerminalCloseReason,
  TerminalEnd,
} from "@cairn/terminal/TerminalFrames";
import { Option, Result, Schema } from "effect";
import { Base64 } from "effect/encoding";

export {
  MAX_TERMINAL_COLUMNS,
  MAX_TERMINAL_ROWS,
  MAX_TERMINALS_PER_THREAD,
  TERMINAL_INPUT_MAX_LENGTH,
  TERMINAL_SOCKET_CLOSE,
  TerminalClientFrame,
  TerminalNumber,
  TerminalServerFrame,
  TerminalSize,
} from "@cairn/terminal/TerminalFrames";
export type { TerminalEnd } from "@cairn/terminal/TerminalFrames";

export const encodeClientFrame = Schema.encodeSync(
  Schema.fromJsonString(TerminalClientFrame)
);

export const decodeServerFrame = Schema.decodeUnknownOption(
  Schema.fromJsonString(TerminalServerFrame)
);

const startsPair = (data: string, at: number): boolean =>
  (data.codePointAt(at) ?? 0) > 0xff_ff;

export const inputChunks = (
  data: string,
  limit: number = TERMINAL_INPUT_MAX_LENGTH
): ReadonlyArray<string> => {
  const chunks: Array<string> = [];
  let start = 0;

  while (start < data.length) {
    let end = Math.min(start + limit, data.length);

    if (end < data.length && end - start > 1 && startsPair(data, end - 1)) {
      end -= 1;
    }

    chunks.push(data.slice(start, end));
    start = end;
  }

  return chunks;
};

export const inputFrames = (data: string): ReadonlyArray<string> =>
  inputChunks(data).map((chunk) =>
    encodeClientFrame({ _tag: "Input", data: chunk })
  );

export const replyFrames = (data: string): ReadonlyArray<string> =>
  inputChunks(data).map((chunk) =>
    encodeClientFrame({ _tag: "Reply", data: chunk })
  );

export const snapshotBytes = (
  snapshot: string | undefined
): Option.Option<Uint8Array> =>
  snapshot === undefined
    ? Option.none()
    : Result.getSuccess(Base64.decode(snapshot));

const CLOSE_TEXT: Readonly<Record<TerminalCloseReason, string>> = {
  archived: "The terminal closed because its thread was archived.",
  deleted: "The terminal closed because its thread was deleted.",
  idle: "The terminal closed after 30 minutes with no device attached.",
  stopping: "The terminal closed because the brain is stopping.",
  closed: "The terminal was closed, and its shell ended.",
  revoked: "The terminal closed because this device's access was revoked.",
};

export const endText = (end: TerminalEnd): string =>
  end._tag === "Exited"
    ? Option.match(end.signal, {
        onNone: () => `The shell exited with code ${String(end.exitCode)}.`,
        onSome: (signal) => `The shell was ended by signal ${String(signal)}.`,
      })
    : CLOSE_TEXT[end.reason];

const SHELL_FENCES = new Set([
  "sh",
  "bash",
  "zsh",
  "fish",
  "shell",
  "powershell",
  "pwsh",
]);

const HIDDEN_CHARACTERS = /[\p{Cc}\p{Cf}]/u;

export const runnableCommand = (
  language: Option.Option<string>,
  code: string,
  streaming: boolean
): Option.Option<string> => {
  const command = code.trim();

  return !streaming &&
    Option.exists(language, (fence) => SHELL_FENCES.has(fence.toLowerCase())) &&
    command !== "" &&
    !command.endsWith("\\") &&
    !HIDDEN_CHARACTERS.test(command)
    ? Option.some(command)
    : Option.none();
};

export const runInput = (command: string): string => `${command}\r`;

export const runFrame = (command: string): Option.Option<string> => {
  const data = runInput(command);

  return data.length > TERMINAL_INPUT_MAX_LENGTH
    ? Option.none()
    : Option.some(encodeClientFrame({ _tag: "Run", data }));
};

const LINE_BREAKS = /\r\n?/gu;

const OUTER_BLANK_LINES = /^\n+|\n+$/gu;

export const selectionText = (text: string): string =>
  text.replaceAll(LINE_BREAKS, "\n").replaceAll(OUTER_BLANK_LINES, "");

const longestBacktickRun = (text: string): number =>
  Math.max(0, ...Array.from(text.matchAll(/`+/gu), (run) => run[0].length));

export const terminalLabel = (terminalId: number): string =>
  `Terminal ${String(terminalId)}`;

export const terminalQuote = (terminalId: number, text: string): string => {
  const body = selectionText(text);
  const fence = "`".repeat(Math.max(3, longestBacktickRun(body) + 1));

  return `${terminalLabel(terminalId)}:\n\n${fence}text\n${body}\n${fence}`;
};
