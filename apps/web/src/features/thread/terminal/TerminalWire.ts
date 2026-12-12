import { Option, Schema } from "effect";

export const MAX_TERMINALS_PER_THREAD = 8;

export const TERMINAL_INPUT_MAX_LENGTH = 65_536;

export const MAX_TERMINAL_COLUMNS = 1000;

export const MAX_TERMINAL_ROWS = 500;

export const TerminalNumber = Schema.Int.check(
  Schema.isBetween({ minimum: 1, maximum: MAX_TERMINALS_PER_THREAD })
);

export type TerminalNumber = typeof TerminalNumber.Type;

export const TerminalSize = Schema.Struct({
  cols: Schema.Int.check(
    Schema.isBetween({ minimum: 1, maximum: MAX_TERMINAL_COLUMNS })
  ),
  rows: Schema.Int.check(
    Schema.isBetween({ minimum: 1, maximum: MAX_TERMINAL_ROWS })
  ),
});

export type TerminalSize = typeof TerminalSize.Type;

export const TerminalClientFrame = Schema.Union([
  Schema.TaggedStruct("Input", { data: Schema.String }),
  Schema.TaggedStruct("Resize", { cols: Schema.Int, rows: Schema.Int }),
  Schema.TaggedStruct("Ack", { chars: Schema.Int }),
  Schema.TaggedStruct("Ping", {}),
]);

export type TerminalClientFrame = typeof TerminalClientFrame.Type;

export const TerminalServerFrame = Schema.Union([
  Schema.TaggedStruct("Attached", {
    terminalId: Schema.Int,
    cols: Schema.Int,
    rows: Schema.Int,
    scrollback: Schema.String,
  }),
  Schema.TaggedStruct("Output", { data: Schema.String }),
  Schema.TaggedStruct("Heartbeat", {}),
  Schema.TaggedStruct("Exited", {
    exitCode: Schema.Int,
    signal: Schema.OptionFromNullOr(Schema.Int),
  }),
  Schema.TaggedStruct("Closed", { reason: Schema.String }),
]);

export type TerminalServerFrame = typeof TerminalServerFrame.Type;

export const TERMINAL_SOCKET_CLOSE = {
  ended: 1000,
  lagging: 4408,
  revoked: 4401,
} as const;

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

export type TerminalEnd = Extract<
  TerminalServerFrame,
  { readonly _tag: "Exited" | "Closed" }
>;

const CLOSE_TEXT: Readonly<Record<string, string>> = {
  archived: "The terminal closed because its thread was archived.",
  deleted: "The terminal closed because its thread was deleted.",
  idle: "The terminal closed after 30 minutes with no device attached.",
  stopping: "The terminal closed because the brain is stopping.",
};

export const endText = (end: TerminalEnd): string =>
  end._tag === "Exited"
    ? Option.match(end.signal, {
        onNone: () => `The shell exited with code ${String(end.exitCode)}.`,
        onSome: (signal) => `The shell was ended by signal ${String(signal)}.`,
      })
    : (CLOSE_TEXT[end.reason] ?? "The terminal closed.");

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
