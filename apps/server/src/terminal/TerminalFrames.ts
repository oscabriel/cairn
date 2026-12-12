import { Schema } from "effect";

export const MAX_TERMINALS_PER_THREAD = 8;

export const MAX_TERMINAL_COLUMNS = 1000;

export const MAX_TERMINAL_ROWS = 500;

export const TERMINAL_INPUT_MAX_LENGTH = 65_536;

export const TerminalId = Schema.Int.check(
  Schema.isBetween({ minimum: 1, maximum: MAX_TERMINALS_PER_THREAD })
).pipe(Schema.brand("TerminalId"));

export type TerminalId = typeof TerminalId.Type;

export const TerminalColumns = Schema.Int.check(
  Schema.isBetween({ minimum: 1, maximum: MAX_TERMINAL_COLUMNS })
);

export const TerminalRows = Schema.Int.check(
  Schema.isBetween({ minimum: 1, maximum: MAX_TERMINAL_ROWS })
);

export const TerminalSize = Schema.Struct({
  cols: TerminalColumns,
  rows: TerminalRows,
});

export type TerminalSize = typeof TerminalSize.Type;

export const DEFAULT_TERMINAL_SIZE: TerminalSize = { cols: 120, rows: 30 };

export const TerminalInputFrame = Schema.TaggedStruct("Input", {
  data: Schema.String.check(Schema.isMaxLength(TERMINAL_INPUT_MAX_LENGTH)),
});

export const TerminalResizeFrame = Schema.TaggedStruct("Resize", {
  cols: TerminalColumns,
  rows: TerminalRows,
});

export const TerminalAckFrame = Schema.TaggedStruct("Ack", {
  chars: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
});

export const TerminalPingFrame = Schema.TaggedStruct("Ping", {});

export const TerminalClientFrame = Schema.Union([
  TerminalInputFrame,
  TerminalResizeFrame,
  TerminalAckFrame,
  TerminalPingFrame,
]);

export type TerminalClientFrame = typeof TerminalClientFrame.Type;

export const TerminalCloseReason = Schema.Literals([
  "archived",
  "deleted",
  "idle",
  "stopping",
]);

export type TerminalCloseReason = typeof TerminalCloseReason.Type;

export const TerminalExited = Schema.TaggedStruct("Exited", {
  exitCode: Schema.Int,
  signal: Schema.OptionFromNullOr(Schema.Int),
});

export const TerminalClosed = Schema.TaggedStruct("Closed", {
  reason: TerminalCloseReason,
});

export const TerminalEnd = Schema.Union([TerminalExited, TerminalClosed]);

export type TerminalEnd = typeof TerminalEnd.Type;

export const TerminalAttached = Schema.TaggedStruct("Attached", {
  terminalId: TerminalId,
  cols: TerminalColumns,
  rows: TerminalRows,
  scrollback: Schema.String,
});

export const TerminalOutput = Schema.TaggedStruct("Output", {
  data: Schema.String,
});

export const TerminalHeartbeat = Schema.TaggedStruct("Heartbeat", {});

export const TerminalServerFrame = Schema.Union([
  TerminalAttached,
  TerminalOutput,
  TerminalHeartbeat,
  TerminalExited,
  TerminalClosed,
]);

export type TerminalServerFrame = typeof TerminalServerFrame.Type;

export const TERMINAL_SOCKET_CLOSE = {
  ended: 1000,
  lagging: 4408,
  revoked: 4401,
} as const;
