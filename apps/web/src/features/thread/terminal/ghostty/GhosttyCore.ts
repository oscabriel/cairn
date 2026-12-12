import { Option } from "effect";

import {
  consumedMods,
  ghosttyKeyOfEvent,
  MODS,
  unshiftedCodepoint,
} from "./GhosttyKeys.ts";
import type { KeyboardLayout } from "./GhosttyKeys.ts";
import type { GhosttyRuntime } from "./GhosttyRuntime.ts";

const SUCCESS = 0;

const OUT_OF_SPACE = -3;

export const MAX_SCROLLBACK_BYTES = 10_000_000;

const PALETTE_BYTES = 256 * 3;

const USIZE_BYTES = 4;

const SCRATCH_BYTES = 16;

const CODEPOINT_BUFFER_BYTES = 12;

const CELL_QUERY = {
  keys: 0,
  values: 20,
  graphemesLength: 40,
  selected: 44,
  background: 48,
  foreground: 52,
  written: 56,
  size: 60,
} as const;

const STYLE_FLAG = {
  bold: 1,
  italic: 2,
  faint: 4,
  inverse: 16,
  invisible: 32,
  strikethrough: 64,
  overline: 128,
  underline: 256,
} as const;

const UNDERLINE_STATES = 8;

const STYLE_COLOR_PALETTE = 1;

const STYLE_COLOR_RGB = 2;

const POINT_VIEWPORT = 1;

const POINT_SCREEN = 2;

export type PointTag = typeof POINT_VIEWPORT | typeof POINT_SCREEN;

export const CELL_WIDE = {
  narrow: 0,
  wide: 1,
  spacerTail: 2,
  spacerHead: 3,
} as const;

export const CURSOR_STYLE = {
  bar: 0,
  block: 1,
  underline: 2,
  blockHollow: 3,
} as const;

export const MODE = {
  applicationCursorKeys: 1,
  keypadTransmit: 66,
  mouseAnyEvent: 1003,
  focusReports: 1004,
  pixelMouseReports: 1016,
  bracketedPaste: 2004,
  synchronizedOutput: 2026,
} as const;

export interface Rgb {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

export interface GhosttyTheme {
  readonly foreground: Rgb;
  readonly background: Rgb;
  readonly cursor: Rgb;
  readonly palette: ReadonlyArray<Rgb>;
  readonly selectionBackground: string;
}

export interface GhosttyCell {
  readonly text: string;
  readonly wide: number;
  readonly foreground: Rgb;
  readonly background: Rgb;
  readonly bold: boolean;
  readonly italic: boolean;
  readonly invisible: boolean;
  readonly strikethrough: boolean;
  readonly overline: boolean;
  readonly underline: boolean;
  readonly underlineColor: Option.Option<Rgb>;
  readonly selected: boolean;
}

export interface GhosttyRow {
  readonly cells: ReadonlyArray<GhosttyCell>;
  readonly text: string;
  readonly isWrapContinuation: boolean;
  readonly wrapsToNext: boolean;
}

export interface GhosttyFrame {
  readonly cols: number;
  readonly rows: number;
  readonly foreground: Rgb;
  readonly background: Rgb;
  readonly cursor: Rgb;
  readonly cursorX: number;
  readonly cursorY: number;
  readonly cursorVisible: boolean;
  readonly cursorBlinking: boolean;
  readonly cursorStyle: number;
  readonly dirtyRows: ReadonlySet<number>;
  readonly rowData: ReadonlyArray<GhosttyRow>;
}

export interface CellPoint {
  readonly x: number;
  readonly y: number;
}

export interface CellRange {
  readonly start: CellPoint;
  readonly end: CellPoint;
}

export interface SelectedRange {
  readonly viewport: CellRange;
  readonly screen: CellRange;
}

export interface Scrollbar {
  readonly total: number;
  readonly offset: number;
  readonly len: number;
}

export interface MouseInput {
  readonly action: "press" | "release" | "motion";
  readonly button: Option.Option<number>;
  readonly mods: number;
  readonly x: number;
  readonly y: number;
  readonly screenWidth: number;
  readonly screenHeight: number;
  readonly cellWidth: number;
  readonly cellHeight: number;
  readonly paddingLeft: number;
  readonly paddingRight: number;
  readonly paddingTop: number;
  readonly paddingBottom: number;
  readonly anyButtonPressed: boolean;
}

export interface MouseReport {
  readonly data: string;
  readonly binary: boolean;
}

export const NO_MOUSE_REPORT: MouseReport = { data: "", binary: false };

const decoder = new TextDecoder("utf-8", { ignoreBOM: true });

const strictDecoder = new TextDecoder("utf-8", {
  fatal: true,
  ignoreBOM: true,
});

const encoder = new TextEncoder();

// eslint-disable-next-line no-control-regex
const MODIFIED_F3 = /^\u001B\[13;(?<mods>\d+)~$/u;

export const bitSet = (value: number, bit: number): boolean =>
  Math.floor(value / bit) % 2 === 1;

export const sameRgb = (left: Rgb, right: Rgb): boolean =>
  left.r === right.r && left.g === right.g && left.b === right.b;

const channel = (top: number, bottom: number): number =>
  Math.floor((top * 155 + bottom * 100) / 255);

const blend = (front: Rgb, back: Rgb): Rgb => ({
  r: channel(front.r, back.r),
  g: channel(front.g, back.g),
  b: channel(front.b, back.b),
});

export const mouseReportOf = (bytes: Uint8Array): MouseReport => {
  const binary = { data: String.fromCodePoint(...bytes), binary: true };

  if (bytes.some((byte) => byte >= 0x80)) {
    const decoded = Option.liftThrowable(() => strictDecoder.decode(bytes))();

    return Option.match(decoded, {
      onNone: () => binary,
      onSome: (data) => ({ data, binary: false }),
    });
  }

  return { data: decoder.decode(bytes), binary: false };
};

interface EncoderAxis {
  readonly position: number;
  readonly screen: number;
  readonly cell: number;
  readonly paddingStart: number;
  readonly paddingEnd: number;
}

export const encoderAxis = (
  position: number,
  screen: number,
  cell: number,
  paddingStart: number,
  paddingEnd: number,
  pixelReports: boolean
): EncoderAxis => {
  const wholeCell = Math.max(1, Math.round(cell));

  if (pixelReports) {
    return { position, screen, cell: wholeCell, paddingStart, paddingEnd };
  }

  const scale = wholeCell / cell;
  const start = Math.round(paddingStart);
  const end = Math.round(paddingEnd);

  return {
    position: Math.max(0, start + (position - paddingStart) * scale),
    screen:
      start +
      end +
      Math.floor((screen - paddingStart - paddingEnd) / cell) * wholeCell,
    cell: wholeCell,
    paddingStart: start,
    paddingEnd: end,
  };
};

const CELL_TEXT_CHUNK = 4096;

const cellText = (
  view: DataView,
  length: number,
  byteOffset: number
): string => {
  if (length === 1) {
    return String.fromCodePoint(view.getUint32(byteOffset, true));
  }

  let text = "";

  for (let start = 0; start < length; start += CELL_TEXT_CHUNK) {
    const count = Math.min(CELL_TEXT_CHUNK, length - start);
    const codes = Array.from({ length: count }, (_, at) =>
      view.getUint32(byteOffset + (start + at) * 4, true)
    );

    text += String.fromCodePoint(...codes);
  }

  return text;
};

const emptyCell = (foreground: Rgb, background: Rgb): GhosttyCell => ({
  text: "",
  wide: CELL_WIDE.narrow,
  foreground,
  background,
  bold: false,
  italic: false,
  invisible: false,
  strikethrough: false,
  overline: false,
  underline: false,
  underlineColor: Option.none(),
  selected: false,
});

const failed = (operation: string, result: number): never => {
  throw new Error(
    `GhosttyCore: ${operation} failed with result ${String(result)}`
  );
};

const succeed = (operation: string, result: number): void => {
  if (result !== SUCCESS) {
    failed(operation, result);
  }
};

const DEFAULT_FOREGROUND: Rgb = { r: 229, g: 231, b: 235 };

const DEFAULT_BACKGROUND: Rgb = { r: 0, g: 0, b: 0 };

const clampDimension = (value: number): number =>
  Math.max(1, Math.min(65_535, Math.round(value)));

export interface KeyEncoding {
  readonly apple: boolean;
  readonly layout: Option.Option<KeyboardLayout>;
}

export interface GhosttyCore {
  readonly write: (
    data: string | Uint8Array,
    onSynchronizedEnd: Option.Option<() => void>
  ) => void;
  readonly resetAndWrite: (data: string) => void;
  readonly restore: (snapshot: Uint8Array) => boolean;
  readonly resize: (
    cols: number,
    rows: number,
    cellWidth: number,
    cellHeight: number
  ) => void;
  readonly setTheme: (theme: GhosttyTheme) => void;
  readonly scroll: (deltaRows: number) => void;
  readonly scrollToBottom: () => void;
  readonly isViewportActive: () => boolean;
  readonly scrollbar: () => Option.Option<Scrollbar>;
  readonly isMouseTracking: () => boolean;
  readonly isMouseAnyEventTracking: () => boolean;
  readonly isSynchronizedOutput: () => boolean;
  readonly endSynchronizedOutput: () => void;
  readonly isAlternateScreen: () => boolean;
  readonly isApplicationCursorKeys: () => boolean;
  readonly encodeKey: (
    event: KeyboardEvent,
    action: "press" | "release",
    encoding: KeyEncoding
  ) => string;
  readonly encodePaste: (data: string) => string;
  readonly encodeFocus: (focused: boolean) => string;
  readonly encodeMouse: (input: MouseInput) => MouseReport;
  readonly setSelection: (
    anchor: CellPoint,
    end: CellPoint,
    tag: PointTag
  ) => void;
  readonly selectAll: () => Option.Option<CellRange>;
  readonly selectionRange: () => Option.Option<CellRange>;
  readonly selectWord: (
    col: number,
    row: number
  ) => Option.Option<SelectedRange>;
  readonly selectLine: (
    col: number,
    row: number
  ) => Option.Option<SelectedRange>;
  readonly hyperlinkAt: (col: number, row: number) => Option.Option<string>;
  readonly clearSelection: () => void;
  readonly frame: () => GhosttyFrame;
  readonly selectionText: (unwrap: boolean) => string;
  readonly viewportToScreen: (point: CellPoint) => Option.Option<CellPoint>;
  readonly screenToViewport: (point: CellPoint) => Option.Option<CellPoint>;
  readonly dispose: () => void;
}

export const makeGhosttyCore = (
  runtime: GhosttyRuntime,
  options: {
    readonly cols: number;
    readonly rows: number;
    readonly cellWidth: number;
    readonly cellHeight: number;
    readonly theme: GhosttyTheme;
    readonly onReply: (data: string) => void;
  }
): GhosttyCore => {
  const terminalOption = (key: string) =>
    runtime.enumValue("GhosttyTerminalOption", key);
  const terminalData = (key: string) =>
    runtime.enumValue("GhosttyTerminalData", key);
  const renderData = (key: string) =>
    runtime.enumValue("GhosttyRenderStateData", key);
  const rowData = (key: string) =>
    runtime.enumValue("GhosttyRenderStateRowData", key);
  const cellData = (key: string) =>
    runtime.enumValue("GhosttyRenderStateRowCellsData", key);

  const OPTION = {
    colorForeground: terminalOption("COLOR_FOREGROUND"),
    colorBackground: terminalOption("COLOR_BACKGROUND"),
    colorCursor: terminalOption("COLOR_CURSOR"),
    colorPalette: terminalOption("COLOR_PALETTE"),
    selection: terminalOption("SELECTION"),
    defaultCursorBlink: terminalOption("DEFAULT_CURSOR_BLINK"),
    scrollbackMaxBytes: terminalOption("SCROLLBACK_MAX_BYTES"),
    mode: terminalOption("MODE"),
  };
  const DATA = {
    activeScreen: terminalData("ACTIVE_SCREEN"),
    kittyKeyboardFlags: terminalData("KITTY_KEYBOARD_FLAGS"),
    scrollbar: terminalData("SCROLLBAR"),
    mouseTracking: terminalData("MOUSE_TRACKING"),
    colorPaletteDefault: terminalData("COLOR_PALETTE_DEFAULT"),
    selection: terminalData("SELECTION"),
    viewportActive: terminalData("VIEWPORT_ACTIVE"),
    mode: terminalData("MODE"),
  };
  const RENDER = {
    cols: renderData("COLS"),
    rows: renderData("ROWS"),
    dirty: renderData("DIRTY"),
    rowIterator: renderData("ROW_ITERATOR"),
    background: renderData("COLOR_BACKGROUND"),
    foreground: renderData("COLOR_FOREGROUND"),
    cursor: renderData("COLOR_CURSOR"),
    cursorHasValue: renderData("COLOR_CURSOR_HAS_VALUE"),
    palette: renderData("COLOR_PALETTE"),
    cursorStyle: renderData("CURSOR_VISUAL_STYLE"),
    cursorVisible: renderData("CURSOR_VISIBLE"),
    cursorBlinking: renderData("CURSOR_BLINKING"),
    cursorInViewport: renderData("CURSOR_VIEWPORT_HAS_VALUE"),
    cursorX: renderData("CURSOR_VIEWPORT_X"),
    cursorY: renderData("CURSOR_VIEWPORT_Y"),
  };
  const ROW = {
    dirty: rowData("DIRTY"),
    raw: rowData("RAW"),
    cells: rowData("CELLS"),
  };
  const CELL = {
    raw: cellData("RAW"),
    style: cellData("STYLE"),
    graphemesLength: cellData("GRAPHEMES_LEN"),
    graphemes: cellData("GRAPHEMES_BUF"),
    background: cellData("BG_COLOR"),
    foreground: cellData("FG_COLOR"),
    selected: cellData("SELECTED"),
  };
  const RAW_ROW_WRAP = runtime.enumValue("GhosttyRowData", "WRAP");
  const RAW_ROW_WRAP_CONTINUATION = runtime.enumValue(
    "GhosttyRowData",
    "WRAP_CONTINUATION"
  );
  const RAW_CELL_WIDE = runtime.enumValue("GhosttyCellData", "WIDE");
  const RENDER_STATE_OPT_DIRTY = runtime.enumValue(
    "GhosttyRenderStateOption",
    "DIRTY"
  );
  const ROW_OPT_DIRTY = runtime.enumValue(
    "GhosttyRenderStateRowOption",
    "DIRTY"
  );
  const DIRTY_FULL = runtime.enumValue("GhosttyRenderStateDirty", "FULL");
  const SCREEN_ALTERNATE = runtime.enumValue(
    "GhosttyTerminalScreen",
    "ALTERNATE"
  );
  const SCROLL_BOTTOM = runtime.enumValue(
    "GhosttyTerminalScrollViewportTag",
    "BOTTOM"
  );
  const SCROLL_DELTA = runtime.enumValue(
    "GhosttyTerminalScrollViewportTag",
    "DELTA"
  );
  const FORMATTER = {
    unwrap: runtime.enumValue("GhosttyFormatterOption", "UNWRAP"),
    selection: runtime.enumValue("GhosttyFormatterOption", "SELECTION"),
  };
  const MOUSE_ENCODER = {
    size: runtime.enumValue("GhosttyMouseEncoderOption", "SIZE"),
    anyButtonPressed: runtime.enumValue(
      "GhosttyMouseEncoderOption",
      "ANY_BUTTON_PRESSED"
    ),
    trackLastCell: runtime.enumValue(
      "GhosttyMouseEncoderOption",
      "TRACK_LAST_CELL"
    ),
  };
  const GRID_REF_SIZE = runtime.layout("GhosttyGridRef").size;
  const SELECTION_SIZE = runtime.layout("GhosttySelection").size;
  const STYLE_SIZE = runtime.layout("GhosttyStyle").size;
  const SCROLLBAR_SIZE = runtime.layout("GhosttyTerminalScrollbar").size;
  const STYLE_FLAGS_OFFSET = runtime.field("GhosttyStyle", "flags").offset;
  const STYLE_UNDERLINE_OFFSET = runtime.field(
    "GhosttyStyle",
    "underline_color"
  ).offset;
  const MODE_FIELD = runtime.field("GhosttyTerminalModeConfig", "mode").offset;
  const MODE_VALUE = runtime.field("GhosttyTerminalModeConfig", "value").offset;

  let disposed = false;
  let terminalSlot = 0;
  let terminal = 0;
  let writerId = 0;
  let rows: Array<GhosttyRow> = [];
  let rowColors: Option.Option<{
    readonly foreground: Rgb;
    readonly background: Rgb;
  }> = Option.none();
  let palette: Option.Option<Uint8Array> = Option.none();
  let graphemes = 0;
  let graphemeCapacity = 0;
  let { theme } = options;
  let grid = {
    cols: options.cols,
    rows: options.rows,
    cellWidth: options.cellWidth,
    cellHeight: options.cellHeight,
  };

  const slots: Array<number> = [];
  const opaque = (): number => {
    const slot = runtime.allocOpaque();

    slots.push(slot);

    return slot;
  };

  const ensureActive = (): void => {
    if (disposed) {
      throw new Error("GhosttyCore: the terminal was disposed");
    }
  };

  const created = (
    operation: string,
    slot: number,
    make: (slot: number) => number
  ): number => {
    succeed(operation, make(slot));

    return runtime.readPointer(slot);
  };

  const renderStateSlot = opaque();
  const renderState = created(
    "ghostty_render_state_new",
    renderStateSlot,
    (slot) => runtime.call("ghostty_render_state_new", 0, slot)
  );
  const rowIteratorSlot = opaque();

  succeed(
    "ghostty_render_state_row_iterator_new",
    runtime.call("ghostty_render_state_row_iterator_new", 0, rowIteratorSlot)
  );

  const rowCellsSlot = opaque();

  succeed(
    "ghostty_render_state_row_cells_new",
    runtime.call("ghostty_render_state_row_cells_new", 0, rowCellsSlot)
  );

  const keyEncoder = created("ghostty_key_encoder_new", opaque(), (slot) =>
    runtime.call("ghostty_key_encoder_new", 0, slot)
  );
  const keyEvent = created("ghostty_key_event_new", opaque(), (slot) =>
    runtime.call("ghostty_key_event_new", 0, slot)
  );
  const mouseEncoder = created("ghostty_mouse_encoder_new", opaque(), (slot) =>
    runtime.call("ghostty_mouse_encoder_new", 0, slot)
  );
  const mouseEvent = created("ghostty_mouse_event_new", opaque(), (slot) =>
    runtime.call("ghostty_mouse_event_new", 0, slot)
  );
  const scratch = runtime.alloc(SCRATCH_BYTES);
  const codepointBuffer = runtime.alloc(CODEPOINT_BUFFER_BYTES);
  const style = runtime.alloc(STYLE_SIZE);
  const cellQuery = runtime.alloc(CELL_QUERY.size);
  const scrollbarState = runtime.alloc(SCROLLBAR_SIZE);

  const cellQueryKeys = [
    [CELL.style, style],
    [CELL.graphemesLength, cellQuery + CELL_QUERY.graphemesLength],
    [CELL.selected, cellQuery + CELL_QUERY.selected],
    [CELL.background, cellQuery + CELL_QUERY.background],
    [CELL.foreground, cellQuery + CELL_QUERY.foreground],
  ] as const;

  for (const [index, [key, pointer]] of cellQueryKeys.entries()) {
    const view = runtime.memoryView();

    view.setUint32(cellQuery + CELL_QUERY.keys + index * 4, key, true);
    view.setUint32(cellQuery + CELL_QUERY.values + index * 4, pointer, true);
  }

  const setBoolOption = (option: number, value: boolean): void => {
    const flag = runtime.alloc(1);

    runtime.bytes(flag, 1)[0] = value ? 1 : 0;
    runtime.call("ghostty_terminal_set", terminal, option, flag);
    runtime.free(flag, 1);
  };

  const applyPalette = (colors: ReadonlyArray<Rgb>): void => {
    const table = runtime.alloc(PALETTE_BYTES);

    runtime.call(
      "ghostty_terminal_get",
      terminal,
      DATA.colorPaletteDefault,
      table
    );

    const bytes = runtime.bytes(table, PALETTE_BYTES);

    for (const [index, color] of colors.slice(0, 16).entries()) {
      bytes.set([color.r, color.g, color.b], index * 3);
    }
    runtime.call("ghostty_terminal_set", terminal, OPTION.colorPalette, table);
    runtime.free(table, PALETTE_BYTES);
  };

  const applyTheme = (): void => {
    const color = runtime.alloc(3);

    const colors = [
      [OPTION.colorForeground, theme.foreground],
      [OPTION.colorBackground, theme.background],
      [OPTION.colorCursor, theme.cursor],
    ] as const;

    for (const [option, value] of colors) {
      runtime.bytes(color, 3).set([value.r, value.g, value.b]);
      runtime.call("ghostty_terminal_set", terminal, option, color);
    }
    runtime.free(color, 3);

    if (theme.palette.length > 0) {
      applyPalette(theme.palette);
    }
  };

  const applyGrid = (): void => {
    succeed(
      "ghostty_terminal_resize",
      runtime.call(
        "ghostty_terminal_resize",
        terminal,
        clampDimension(grid.cols),
        clampDimension(grid.rows),
        Math.max(1, Math.round(grid.cellWidth)),
        Math.max(1, Math.round(grid.cellHeight))
      )
    );
  };

  const adopt = (slot: number): void => {
    terminalSlot = slot;
    terminal = runtime.readPointer(slot);

    const limit = runtime.alloc(USIZE_BYTES);

    runtime.view(limit, USIZE_BYTES).setUint32(0, MAX_SCROLLBACK_BYTES, true);

    const result = runtime.call(
      "ghostty_terminal_set",
      terminal,
      OPTION.scrollbackMaxBytes,
      limit
    );

    runtime.free(limit, USIZE_BYTES);
    succeed("ghostty_terminal_set(scrollback)", result);
    setBoolOption(OPTION.defaultCursorBlink, true);
    applyTheme();
  };

  const attachWriter = (): void => {
    writerId = runtime.attachPtyWriter(terminal, options.onReply);
  };

  const detachWriter = (): void => {
    if (writerId !== 0) {
      runtime.detachPtyWriter(terminal, writerId);
      writerId = 0;
    }
  };

  const firstSlot = runtime.allocOpaque();

  succeed(
    "ghostty_terminal_new",
    runtime.call(
      "ghostty_terminal_new",
      0,
      firstSlot,
      clampDimension(grid.cols),
      clampDimension(grid.rows)
    )
  );
  adopt(firstSlot);
  attachWriter();
  applyGrid();

  const modeConfig = (mode: number, value: boolean): void => {
    const view = runtime.memoryView();

    view.setUint16(scratch + MODE_FIELD, mode, true);
    view.setUint8(scratch + MODE_VALUE, value ? 1 : 0);
  };

  const modeEnabled = (mode: number): boolean => {
    modeConfig(mode, false);

    return (
      runtime.call("ghostty_terminal_get", terminal, DATA.mode, scratch) ===
        SUCCESS && runtime.memoryBytes()[scratch + MODE_VALUE] !== 0
    );
  };

  const flagOf = (data: number): boolean => {
    runtime.memoryBytes()[scratch] = 0;

    return (
      runtime.call("ghostty_terminal_get", terminal, data, scratch) ===
        SUCCESS && runtime.memoryBytes()[scratch] !== 0
    );
  };

  const encodeOutput = (
    encode: (output: number, size: number, written: number) => number
  ): Uint8Array => {
    const written = runtime.alloc(USIZE_BYTES);
    const sized = encode(0, 0, written);
    const size = runtime.view(written, 4).getUint32(0, true);

    if (sized !== OUT_OF_SPACE || size === 0) {
      runtime.free(written, USIZE_BYTES);

      return new Uint8Array();
    }

    const output = runtime.alloc(size);
    const result = encode(output, size, written);
    const length = runtime.view(written, 4).getUint32(0, true);
    const encoded =
      result === SUCCESS
        ? Uint8Array.from(runtime.bytes(output, length))
        : new Uint8Array();

    runtime.free(output, size);
    runtime.free(written, USIZE_BYTES);

    return encoded;
  };

  const write = (
    data: string | Uint8Array,
    onSynchronizedEnd: Option.Option<() => void>
  ): void => {
    ensureActive();

    const bytes = typeof data === "string" ? encoder.encode(data) : data;

    if (bytes.length === 0) {
      return;
    }

    const pointer = runtime.alloc(bytes.length);

    runtime.bytes(pointer, bytes.length).set(bytes);

    let synchronized =
      Option.isSome(onSynchronizedEnd) && modeEnabled(MODE.synchronizedOutput);
    let start = 0;

    while (start < bytes.length) {
      const nextEscape = synchronized ? bytes.indexOf(0x1b, start + 1) : -1;
      const end = nextEscape === -1 ? bytes.length : nextEscape;

      runtime.call(
        "ghostty_terminal_vt_write",
        terminal,
        pointer + start,
        end - start
      );
      start = end;

      if (synchronized && !modeEnabled(MODE.synchronizedOutput)) {
        synchronized = false;
        Option.map(onSynchronizedEnd, (ended) => {
          ended();
        });
      }
    }

    runtime.free(pointer, bytes.length);
  };

  const quietly = (run: () => void): void => {
    detachWriter();
    run();

    if (!disposed) {
      attachWriter();
    }
  };

  const resetAndWrite = (data: string): void => {
    ensureActive();
    runtime.call("ghostty_terminal_reset", terminal);
    setBoolOption(OPTION.defaultCursorBlink, true);
    rows = [];
    quietly(() => {
      write(data, Option.none());
    });
  };

  const restore = (snapshot: Uint8Array): boolean => {
    ensureActive();

    if (snapshot.length === 0) {
      return false;
    }

    const source = runtime.alloc(snapshot.length);
    const decoderSlot = runtime.allocOpaque();
    const restoredSlot = runtime.allocOpaque();

    runtime.bytes(source, snapshot.length).set(snapshot);

    const opened =
      runtime.call(
        "ghostty_snapshot_decoder_new_buf",
        0,
        decoderSlot,
        source,
        snapshot.length
      ) === SUCCESS;
    const snapshotDecoder = opened ? runtime.readPointer(decoderSlot) : 0;
    const decoded =
      opened &&
      runtime.call(
        "ghostty_snapshot_decoder_decode",
        snapshotDecoder,
        restoredSlot
      ) === SUCCESS &&
      runtime.readPointer(restoredSlot) !== 0;

    if (snapshotDecoder !== 0) {
      runtime.call("ghostty_snapshot_decoder_free", snapshotDecoder);
    }

    runtime.freeOpaque(decoderSlot);
    runtime.free(source, snapshot.length);

    if (!decoded) {
      runtime.freeOpaque(restoredSlot);

      return false;
    }

    detachWriter();
    runtime.call("ghostty_terminal_free", terminal);
    runtime.freeOpaque(terminalSlot);
    adopt(restoredSlot);
    applyGrid();
    attachWriter();
    rows = [];
    rowColors = Option.none();

    return true;
  };

  const resize = (
    cols: number,
    rowCount: number,
    cellWidth: number,
    cellHeight: number
  ): void => {
    ensureActive();
    grid = { cols, rows: rowCount, cellWidth, cellHeight };
    applyGrid();
  };

  const setTheme = (next: GhosttyTheme): void => {
    ensureActive();
    theme = next;
    applyTheme();
  };

  const scrollTo = (tag: number, delta: number): void => {
    ensureActive();

    const { size } = runtime.layout("GhosttyTerminalScrollViewport");
    const value = runtime.field("GhosttyTerminalScrollViewport", "value");
    const scroll = runtime.alloc(size);

    runtime.setField(scroll, "GhosttyTerminalScrollViewport", "tag", tag);
    runtime.view(scroll + value.offset, value.size).setInt32(0, delta, true);
    runtime.call("ghostty_terminal_scroll_viewport", terminal, scroll);
    runtime.free(scroll, size);
  };

  const scrollbar = (): Option.Option<Scrollbar> => {
    ensureActive();
    runtime.bytes(scrollbarState, SCROLLBAR_SIZE).fill(0);

    if (
      runtime.call(
        "ghostty_terminal_get",
        terminal,
        DATA.scrollbar,
        scrollbarState
      ) !== SUCCESS
    ) {
      return Option.none();
    }

    const read = (name: string) =>
      runtime.readField(scrollbarState, "GhosttyTerminalScrollbar", name);

    return Option.some({
      total: read("total"),
      offset: read("offset"),
      len: read("len"),
    });
  };

  const isAlternateScreen = (): boolean => {
    ensureActive();
    runtime.bytes(scratch, 4).fill(0);

    return (
      runtime.call(
        "ghostty_terminal_get",
        terminal,
        DATA.activeScreen,
        scratch
      ) === SUCCESS &&
      runtime.view(scratch, 4).getUint32(0, true) === SCREEN_ALTERNATE
    );
  };

  const kittyKeyboardFlags = (): number => {
    runtime.memoryBytes()[scratch] = 0;
    runtime.call(
      "ghostty_terminal_get",
      terminal,
      DATA.kittyKeyboardFlags,
      scratch
    );

    return runtime.memoryBytes()[scratch] ?? 0;
  };

  const encodeKey = (
    event: KeyboardEvent,
    action: "press" | "release",
    encoding: KeyEncoding
  ): string => {
    ensureActive();
    runtime.call("ghostty_key_encoder_set_from_terminal", keyEncoder, terminal);

    const actionCode = action === "release" ? 0 : 1;

    runtime.call(
      "ghostty_key_event_set_action",
      keyEvent,
      actionCode === 1 && event.repeat ? 2 : actionCode
    );
    runtime.call(
      "ghostty_key_event_set_key",
      keyEvent,
      ghosttyKeyOfEvent(event)
    );

    const mods =
      (event.shiftKey ? MODS.shift : 0) +
      (event.ctrlKey ? MODS.ctrl : 0) +
      (event.altKey ? MODS.alt : 0) +
      (event.metaKey ? MODS.meta : 0) +
      (event.getModifierState("CapsLock") ? MODS.capsLock : 0) +
      (event.getModifierState("NumLock") ? MODS.numLock : 0);

    runtime.call("ghostty_key_event_set_mods", keyEvent, mods);
    runtime.call(
      "ghostty_key_event_set_consumed_mods",
      keyEvent,
      consumedMods(event, encoding.apple)
    );
    runtime.call(
      "ghostty_key_event_set_composing",
      keyEvent,
      event.isComposing ? 1 : 0
    );
    runtime.call(
      "ghostty_key_event_set_unshifted_codepoint",
      keyEvent,
      unshiftedCodepoint(event, encoding.layout)
    );

    const text = encoder.encode(event.key.length === 1 ? event.key : "");
    const textPointer = text.length === 0 ? 0 : runtime.alloc(text.length);

    if (textPointer !== 0) {
      runtime.bytes(textPointer, text.length).set(text);
    }

    const utf8 = runtime.alloc(8);
    const utf8View = runtime.view(utf8, 8);

    utf8View.setUint32(0, textPointer, true);
    utf8View.setUint32(4, text.length, true);
    runtime.call("ghostty_key_event_set_utf8", keyEvent, utf8);
    runtime.free(utf8, 8);

    const encoded = decoder.decode(
      encodeOutput((output, size, written) =>
        runtime.call(
          "ghostty_key_encoder_encode",
          keyEncoder,
          keyEvent,
          output,
          size,
          written
        )
      )
    );

    if (textPointer !== 0) {
      runtime.free(textPointer, text.length);
    }

    const modified = MODIFIED_F3.exec(encoded)?.groups?.mods;

    return modified !== undefined &&
      modeEnabled(MODE.keypadTransmit) &&
      kittyKeyboardFlags() === 0
      ? `\u001B[1;${modified}R`
      : encoded;
  };

  const encodePaste = (data: string): string => {
    ensureActive();

    const input = encoder.encode(data);

    if (input.length === 0) {
      return "";
    }

    const inputPointer = runtime.alloc(input.length);

    runtime.bytes(inputPointer, input.length).set(input);

    const bracketed = modeEnabled(MODE.bracketedPaste) ? 1 : 0;
    const encoded = decoder.decode(
      encodeOutput((output, size, written) =>
        runtime.call(
          "ghostty_paste_encode",
          inputPointer,
          input.length,
          bracketed,
          output,
          size,
          written
        )
      )
    );

    runtime.free(inputPointer, input.length);

    return encoded;
  };

  const encodeFocus = (focused: boolean): string => {
    ensureActive();

    return modeEnabled(MODE.focusReports)
      ? decoder.decode(
          encodeOutput((output, size, written) =>
            runtime.call(
              "ghostty_focus_encode",
              focused ? 0 : 1,
              output,
              size,
              written
            )
          )
        )
      : "";
  };

  const encodeMouse = (input: MouseInput): MouseReport => {
    ensureActive();
    runtime.call(
      "ghostty_mouse_encoder_set_from_terminal",
      mouseEncoder,
      terminal
    );

    const pixelReports = modeEnabled(MODE.pixelMouseReports);
    const x = encoderAxis(
      input.x,
      input.screenWidth,
      input.cellWidth,
      input.paddingLeft,
      input.paddingRight,
      pixelReports
    );
    const y = encoderAxis(
      input.y,
      input.screenHeight,
      input.cellHeight,
      input.paddingTop,
      input.paddingBottom,
      pixelReports
    );
    const sizeLayout = runtime.layout("GhosttyMouseEncoderSize");
    const size = runtime.alloc(sizeLayout.size);

    const fields = [
      ["size", sizeLayout.size],
      ["screen_width", x.screen],
      ["screen_height", y.screen],
      ["cell_width", x.cell],
      ["cell_height", y.cell],
      ["padding_top", y.paddingStart],
      ["padding_bottom", y.paddingEnd],
      ["padding_right", x.paddingEnd],
      ["padding_left", x.paddingStart],
    ] as const;

    for (const [name, value] of fields) {
      runtime.setField(
        size,
        "GhosttyMouseEncoderSize",
        name,
        Math.max(0, Math.round(value))
      );
    }
    runtime.call(
      "ghostty_mouse_encoder_set",
      mouseEncoder,
      MOUSE_ENCODER.size,
      size
    );
    runtime.free(size, sizeLayout.size);
    runtime.memoryBytes()[scratch] = input.anyButtonPressed ? 1 : 0;
    runtime.call(
      "ghostty_mouse_encoder_set",
      mouseEncoder,
      MOUSE_ENCODER.anyButtonPressed,
      scratch
    );
    runtime.memoryBytes()[scratch] = 1;
    runtime.call(
      "ghostty_mouse_encoder_set",
      mouseEncoder,
      MOUSE_ENCODER.trackLastCell,
      scratch
    );
    runtime.call(
      "ghostty_mouse_event_set_action",
      mouseEvent,
      runtime.enumValue("GhosttyMouseAction", input.action.toUpperCase())
    );
    Option.match(input.button, {
      onNone: () =>
        runtime.call("ghostty_mouse_event_clear_button", mouseEvent),
      onSome: (button) =>
        runtime.call("ghostty_mouse_event_set_button", mouseEvent, button),
    });
    runtime.call("ghostty_mouse_event_set_mods", mouseEvent, input.mods);

    const positionSize = runtime.layout("GhosttyMousePosition").size;
    const position = runtime.alloc(positionSize);

    runtime.setField(position, "GhosttyMousePosition", "x", x.position);
    runtime.setField(position, "GhosttyMousePosition", "y", y.position);
    runtime.call("ghostty_mouse_event_set_position", mouseEvent, position);
    runtime.free(position, positionSize);

    return mouseReportOf(
      encodeOutput((output, outputSize, written) =>
        runtime.call(
          "ghostty_mouse_encoder_encode",
          mouseEncoder,
          mouseEvent,
          output,
          outputSize,
          written
        )
      )
    );
  };

  const gridRef = (point: CellPoint, tag: PointTag): number => {
    const pointLayout = runtime.layout("GhosttyPoint");
    const value = runtime.field("GhosttyPoint", "value");
    const pointer = runtime.alloc(pointLayout.size);

    runtime.setField(pointer, "GhosttyPoint", "tag", tag);
    runtime.setField(
      pointer + value.offset,
      "GhosttyPointCoordinate",
      "x",
      Math.max(0, point.x)
    );
    runtime.setField(
      pointer + value.offset,
      "GhosttyPointCoordinate",
      "y",
      Math.max(0, point.y)
    );

    const ref = runtime.alloc(GRID_REF_SIZE);
    const result = runtime.call(
      "ghostty_terminal_grid_ref",
      terminal,
      pointer,
      ref
    );

    runtime.free(pointer, pointLayout.size);

    if (result !== SUCCESS) {
      runtime.free(ref, GRID_REF_SIZE);

      return failed("ghostty_terminal_grid_ref", result);
    }

    return ref;
  };

  const pointOfRef = (ref: number, tag: PointTag): Option.Option<CellPoint> => {
    const { size } = runtime.layout("GhosttyPointCoordinate");
    const coordinate = runtime.alloc(size);
    const result = runtime.call(
      "ghostty_terminal_point_from_grid_ref",
      terminal,
      ref,
      tag,
      coordinate
    );
    const point =
      result === SUCCESS
        ? Option.some({
            x: runtime.readField(coordinate, "GhosttyPointCoordinate", "x"),
            y: runtime.readField(coordinate, "GhosttyPointCoordinate", "y"),
          })
        : Option.none();

    runtime.free(coordinate, size);

    return point;
  };

  const rangeOfSelection = (
    selection: number,
    tag: PointTag
  ): Option.Option<CellRange> =>
    Option.all({
      start: pointOfRef(
        selection + runtime.field("GhosttySelection", "start").offset,
        tag
      ),
      end: pointOfRef(
        selection + runtime.field("GhosttySelection", "end").offset,
        tag
      ),
    });

  const withSelection = <A>(use: (selection: number) => A): A => {
    const selection = runtime.alloc(SELECTION_SIZE);
    const result = use(selection);

    runtime.free(selection, SELECTION_SIZE);

    return result;
  };

  const setSelection = (
    anchor: CellPoint,
    end: CellPoint,
    tag: PointTag
  ): void => {
    ensureActive();

    const startRef = gridRef(anchor, tag);
    const endRef = gridRef(end, tag);
    const startField = runtime.field("GhosttySelection", "start");
    const endField = runtime.field("GhosttySelection", "end");

    withSelection((selection) => {
      runtime
        .bytes(selection + startField.offset, startField.size)
        .set(runtime.bytes(startRef, startField.size));
      runtime
        .bytes(selection + endField.offset, endField.size)
        .set(runtime.bytes(endRef, endField.size));
      runtime.call(
        "ghostty_terminal_set",
        terminal,
        OPTION.selection,
        selection
      );
    });
    runtime.free(startRef, GRID_REF_SIZE);
    runtime.free(endRef, GRID_REF_SIZE);
  };

  const selectAll = (): Option.Option<CellRange> => {
    ensureActive();

    return withSelection((selection) => {
      if (
        runtime.call("ghostty_terminal_select_all", terminal, selection) !==
        SUCCESS
      ) {
        return Option.none();
      }

      const range = rangeOfSelection(selection, POINT_SCREEN);

      if (Option.isSome(range)) {
        runtime.call(
          "ghostty_terminal_set",
          terminal,
          OPTION.selection,
          selection
        );
      }

      return range;
    });
  };

  const selectionRange = (): Option.Option<CellRange> => {
    ensureActive();

    return withSelection((selection) =>
      runtime.call(
        "ghostty_terminal_get",
        terminal,
        DATA.selection,
        selection
      ) === SUCCESS
        ? rangeOfSelection(selection, POINT_SCREEN)
        : Option.none()
    );
  };

  const selectAt = (
    optionsName:
      | "GhosttyTerminalSelectWordOptions"
      | "GhosttyTerminalSelectLineOptions",
    operation: "ghostty_terminal_select_word" | "ghostty_terminal_select_line",
    col: number,
    row: number
  ): Option.Option<SelectedRange> => {
    ensureActive();

    const optionsSize = runtime.layout(optionsName).size;
    const selectOptions = runtime.alloc(optionsSize);
    const ref = gridRef({ x: col, y: row }, POINT_VIEWPORT);
    const refField = runtime.field(optionsName, "ref");

    runtime.setField(selectOptions, optionsName, "size", optionsSize);
    runtime
      .bytes(selectOptions + refField.offset, refField.size)
      .set(runtime.bytes(ref, refField.size));

    const range = withSelection((selection) => {
      if (
        runtime.call(operation, terminal, selectOptions, selection) !== SUCCESS
      ) {
        return Option.none();
      }

      const found = Option.all({
        viewport: rangeOfSelection(selection, POINT_VIEWPORT),
        screen: rangeOfSelection(selection, POINT_SCREEN),
      });

      runtime.call(
        "ghostty_terminal_set",
        terminal,
        OPTION.selection,
        selection
      );

      return found;
    });

    runtime.free(ref, GRID_REF_SIZE);
    runtime.free(selectOptions, optionsSize);

    return range;
  };

  const hyperlinkAt = (col: number, row: number): Option.Option<string> => {
    ensureActive();

    const ref = gridRef({ x: col, y: row }, POINT_VIEWPORT);
    const uri = encodeOutput((output, size, written) =>
      runtime.call("ghostty_grid_ref_hyperlink_uri", ref, output, size, written)
    );

    runtime.free(ref, GRID_REF_SIZE);

    return uri.length > 0 ? Option.some(decoder.decode(uri)) : Option.none();
  };

  const clearSelection = (): void => {
    ensureActive();
    runtime.call("ghostty_terminal_set", terminal, OPTION.selection, 0);
  };

  const renderU16 = (data: number): number => {
    runtime.memoryView().setUint16(scratch, 0, true);
    succeed(
      "ghostty_render_state_get",
      runtime.call("ghostty_render_state_get", renderState, data, scratch)
    );

    return runtime.memoryView().getUint16(scratch, true);
  };

  const renderU32 = (data: number): number => {
    runtime.memoryView().setUint32(scratch, 0, true);
    succeed(
      "ghostty_render_state_get",
      runtime.call("ghostty_render_state_get", renderState, data, scratch)
    );

    return runtime.memoryView().getUint32(scratch, true);
  };

  const renderBool = (data: number): boolean => {
    runtime.memoryBytes()[scratch] = 0;
    succeed(
      "ghostty_render_state_get",
      runtime.call("ghostty_render_state_get", renderState, data, scratch)
    );

    return runtime.memoryBytes()[scratch] !== 0;
  };

  const readRgb = (pointer: number): Rgb => {
    const view = runtime.memoryView();

    return {
      r: view.getUint8(pointer),
      g: view.getUint8(pointer + 1),
      b: view.getUint8(pointer + 2),
    };
  };

  const renderColor = (data: number, fallback: Rgb): Rgb => {
    runtime.memoryBytes().fill(0, scratch, scratch + 3);

    return runtime.call(
      "ghostty_render_state_get",
      renderState,
      data,
      scratch
    ) === SUCCESS
      ? readRgb(scratch)
      : fallback;
  };

  const cellColor = (iterator: number, data: number, fallback: Rgb): Rgb => {
    runtime.memoryBytes().fill(0, scratch, scratch + 3);

    return runtime.call(
      "ghostty_render_state_row_cells_get",
      iterator,
      data,
      scratch
    ) === SUCCESS
      ? readRgb(scratch)
      : fallback;
  };

  const styleColor = (pointer: number): Option.Option<Rgb> => {
    const tag = runtime.memoryView().getUint8(pointer);

    if (tag === STYLE_COLOR_RGB) {
      return Option.some(readRgb(pointer + 1));
    }

    if (tag !== STYLE_COLOR_PALETTE) {
      return Option.none();
    }

    const index = runtime.memoryView().getUint8(pointer + 1);

    if (Option.isNone(palette)) {
      const table = runtime.alloc(PALETTE_BYTES);

      palette =
        runtime.call(
          "ghostty_render_state_get",
          renderState,
          RENDER.palette,
          table
        ) === SUCCESS
          ? Option.some(Uint8Array.from(runtime.bytes(table, PALETTE_BYTES)))
          : Option.none();
      runtime.free(table, PALETTE_BYTES);
    }

    return Option.map(palette, (bytes) => ({
      r: bytes[index * 3] ?? 0,
      g: bytes[index * 3 + 1] ?? 0,
      b: bytes[index * 3 + 2] ?? 0,
    }));
  };

  const rawFlag = (rawRow: bigint, data: number): boolean => {
    runtime.memoryBytes()[scratch + 8] = 0;
    succeed(
      "ghostty_row_get",
      runtime.call("ghostty_row_get", rawRow, data, scratch + 8)
    );

    return runtime.memoryBytes()[scratch + 8] !== 0;
  };

  const graphemeText = (iterator: number, length: number): string => {
    const bufferSize = length * 4;

    if (bufferSize > graphemeCapacity) {
      const capacity = Math.max(bufferSize, graphemeCapacity * 2);
      const buffer = runtime.alloc(capacity);

      runtime.free(graphemes, graphemeCapacity);
      graphemes = buffer;
      graphemeCapacity = capacity;
    }

    const codepoints = runtime.view(codepointBuffer, CODEPOINT_BUFFER_BYTES);

    codepoints.setUint32(0, graphemes, true);
    codepoints.setUint32(4, length, true);
    codepoints.setUint32(8, 0, true);

    return runtime.call(
      "ghostty_render_state_row_cells_get",
      iterator,
      CELL.graphemes,
      codepointBuffer
    ) === SUCCESS
      ? cellText(runtime.memoryView(), length, graphemes)
      : "";
  };

  const wideOf = (iterator: number): number => {
    succeed(
      "ghostty_render_state_row_cells_get(raw)",
      runtime.call(
        "ghostty_render_state_row_cells_get",
        iterator,
        CELL.raw,
        scratch
      )
    );

    const rawCell = runtime.memoryView().getBigUint64(scratch, true);

    runtime.memoryView().setUint32(scratch + 8, 0, true);
    succeed(
      "ghostty_cell_get(wide)",
      runtime.call("ghostty_cell_get", rawCell, RAW_CELL_WIDE, scratch + 8)
    );

    return runtime.memoryView().getUint32(scratch + 8, true);
  };

  const readRow = (
    iterator: number,
    cols: number,
    defaultForeground: Rgb,
    defaultBackground: Rgb
  ): GhosttyRow => {
    succeed(
      "ghostty_render_state_row_get(raw)",
      runtime.call("ghostty_render_state_row_get", iterator, ROW.raw, scratch)
    );

    const rawRow = runtime.memoryView().getBigUint64(scratch, true);
    const isWrapContinuation = rawFlag(rawRow, RAW_ROW_WRAP_CONTINUATION);
    const wrapsToNext = rawFlag(rawRow, RAW_ROW_WRAP);

    succeed(
      "ghostty_render_state_row_get(cells)",
      runtime.call(
        "ghostty_render_state_row_get",
        iterator,
        ROW.cells,
        rowCellsSlot
      )
    );

    const cellsIterator = runtime.readPointer(rowCellsSlot);
    const cellsNext = runtime.fn("ghostty_render_state_row_cells_next");
    const cellsGetMulti = runtime.fn(
      "ghostty_render_state_row_cells_get_multi"
    );
    const cells: Array<GhosttyCell> = [];

    while (cells.length < cols && cellsNext(cellsIterator) !== 0) {
      runtime.memoryBytes().fill(0, style, style + STYLE_SIZE);

      const result = cellsGetMulti(
        cellsIterator,
        5,
        cellQuery + CELL_QUERY.keys,
        cellQuery + CELL_QUERY.values,
        cellQuery + CELL_QUERY.written
      );
      const queried = runtime.memoryView();
      const written = queried.getUint32(cellQuery + CELL_QUERY.written, true);

      if (written < 3) {
        succeed("ghostty_render_state_row_cells_get_multi", result);
      }

      const graphemeLength = queried.getUint32(
        cellQuery + CELL_QUERY.graphemesLength,
        true
      );
      const selected = queried.getUint8(cellQuery + CELL_QUERY.selected) !== 0;
      const queriedBackground =
        written >= 4
          ? readRgb(cellQuery + CELL_QUERY.background)
          : defaultBackground;
      let queriedForeground = defaultForeground;

      if (written === 5) {
        queriedForeground = readRgb(cellQuery + CELL_QUERY.foreground);
      } else if (written === 3) {
        queriedForeground = cellColor(
          cellsIterator,
          CELL.foreground,
          defaultForeground
        );
      }

      const text =
        graphemeLength > 0 ? graphemeText(cellsIterator, graphemeLength) : "";
      const previousHasText = (cells.at(-1)?.text.length ?? 0) > 0;
      const wide =
        text.length === 0 && (previousHasText || cells.length === cols - 1)
          ? wideOf(cellsIterator)
          : CELL_WIDE.narrow;
      const flags = runtime
        .memoryView()
        .getUint16(style + STYLE_FLAGS_OFFSET, true);
      const inverse = bitSet(flags, STYLE_FLAG.inverse);
      const background = inverse ? queriedForeground : queriedBackground;
      const swappedForeground = inverse ? queriedBackground : queriedForeground;
      const foreground = bitSet(flags, STYLE_FLAG.faint)
        ? blend(swappedForeground, background)
        : swappedForeground;
      const underline =
        Math.floor(flags / STYLE_FLAG.underline) % UNDERLINE_STATES !== 0;

      cells.push({
        text,
        wide,
        foreground,
        background,
        bold: bitSet(flags, STYLE_FLAG.bold),
        italic: bitSet(flags, STYLE_FLAG.italic),
        invisible: bitSet(flags, STYLE_FLAG.invisible),
        strikethrough: bitSet(flags, STYLE_FLAG.strikethrough),
        overline: bitSet(flags, STYLE_FLAG.overline),
        underline,
        underlineColor: underline
          ? styleColor(style + STYLE_UNDERLINE_OFFSET)
          : Option.none(),
        selected,
      });
    }

    while (cells.length < cols) {
      cells.push(emptyCell(defaultForeground, defaultBackground));
    }

    return {
      cells,
      text: cells
        .map((cell) => (cell.text === "" ? " " : cell.text))
        .join("")
        .trimEnd(),
      isWrapContinuation,
      wrapsToNext,
    };
  };

  const frame = (): GhosttyFrame => {
    ensureActive();
    succeed(
      "ghostty_render_state_update",
      runtime.call("ghostty_render_state_update", renderState, terminal)
    );

    const cols = renderU16(RENDER.cols);
    const rowCount = renderU16(RENDER.rows);
    const foreground = renderColor(RENDER.foreground, DEFAULT_FOREGROUND);
    const background = renderColor(RENDER.background, DEFAULT_BACKGROUND);
    const colorsChanged = Option.exists(
      rowColors,
      (held) =>
        !sameRgb(held.foreground, foreground) ||
        !sameRgb(held.background, background)
    );

    rowColors = Option.some({ foreground, background });

    const dirty = colorsChanged ? DIRTY_FULL : renderU32(RENDER.dirty);
    const cursor = renderBool(RENDER.cursorHasValue)
      ? renderColor(RENDER.cursor, foreground)
      : foreground;
    const cursorInViewport = renderBool(RENDER.cursorInViewport);
    const cursorVisible = renderBool(RENDER.cursorVisible) && cursorInViewport;
    const cursorX = cursorInViewport ? renderU16(RENDER.cursorX) : -1;
    const cursorY = cursorInViewport ? renderU16(RENDER.cursorY) : -1;

    if (
      rows.length !== rowCount ||
      rows.some((row) => row.cells.length !== cols)
    ) {
      rows = Array.from({ length: rowCount }, () => ({
        cells: Array.from({ length: cols }, () =>
          emptyCell(foreground, background)
        ),
        text: "",
        isWrapContinuation: false,
        wrapsToNext: false,
      }));
    }

    const dirtyRows = new Set<number>();

    palette = Option.none();

    if (dirty !== 0) {
      succeed(
        "ghostty_render_state_get(row iterator)",
        runtime.call(
          "ghostty_render_state_get",
          renderState,
          RENDER.rowIterator,
          rowIteratorSlot
        )
      );

      const iterator = runtime.readPointer(rowIteratorSlot);
      const nextRow = runtime.fn("ghostty_render_state_row_iterator_next");
      let rowIndex = 0;

      while (rowIndex < rowCount && nextRow(iterator) !== 0) {
        runtime.memoryBytes()[scratch] = 0;

        const rowDirty =
          dirty === DIRTY_FULL ||
          (runtime.call(
            "ghostty_render_state_row_get",
            iterator,
            ROW.dirty,
            scratch
          ) === SUCCESS &&
            runtime.memoryBytes()[scratch] !== 0);

        if (rowDirty) {
          rows[rowIndex] = readRow(iterator, cols, foreground, background);
          dirtyRows.add(rowIndex);
          runtime.memoryBytes()[scratch] = 0;
          runtime.call(
            "ghostty_render_state_row_set",
            iterator,
            ROW_OPT_DIRTY,
            scratch
          );
        }

        rowIndex += 1;
      }

      runtime.memoryView().setUint32(scratch, 0, true);
      runtime.call(
        "ghostty_render_state_set",
        renderState,
        RENDER_STATE_OPT_DIRTY,
        scratch
      );
    }

    return {
      cols,
      rows: rowCount,
      foreground,
      background,
      cursor,
      cursorX,
      cursorY,
      cursorVisible,
      cursorBlinking: renderBool(RENDER.cursorBlinking),
      cursorStyle: renderU32(RENDER.cursorStyle),
      dirtyRows,
      rowData: rows,
    };
  };

  const selectionText = (unwrap: boolean): string => {
    ensureActive();

    return withSelection((selection) => {
      if (
        runtime.call(
          "ghostty_terminal_get",
          terminal,
          DATA.selection,
          selection
        ) !== SUCCESS
      ) {
        return "";
      }

      const formatterSlot = runtime.allocOpaque();
      const formatter = created(
        "ghostty_formatter_terminal_new",
        formatterSlot,
        (slot) =>
          runtime.call("ghostty_formatter_terminal_new", 0, slot, terminal)
      );

      runtime.call(
        "ghostty_formatter_set",
        formatter,
        FORMATTER.selection,
        selection
      );
      runtime.memoryBytes()[scratch] = unwrap ? 1 : 0;
      runtime.call(
        "ghostty_formatter_set",
        formatter,
        FORMATTER.unwrap,
        scratch
      );

      const text = decoder.decode(
        encodeOutput((output, size, written) =>
          runtime.call(
            "ghostty_formatter_format_buf",
            formatter,
            output,
            size,
            written
          )
        )
      );

      runtime.call("ghostty_formatter_free", formatter);
      runtime.freeOpaque(formatterSlot);

      return text;
    });
  };

  const convert = (
    point: CellPoint,
    from: PointTag,
    to: PointTag
  ): Option.Option<CellPoint> => {
    ensureActive();

    const ref = gridRef(point, from);
    const converted = pointOfRef(ref, to);

    runtime.free(ref, GRID_REF_SIZE);

    return converted;
  };

  const dispose = (): void => {
    if (disposed) {
      return;
    }

    disposed = true;
    runtime.call("ghostty_mouse_event_free", mouseEvent);
    runtime.call("ghostty_mouse_encoder_free", mouseEncoder);
    runtime.call("ghostty_key_event_free", keyEvent);
    runtime.call("ghostty_key_encoder_free", keyEncoder);

    const cells = runtime.readPointer(rowCellsSlot);

    if (cells !== 0) {
      runtime.call("ghostty_render_state_row_cells_free", cells);
    }

    const iterator = runtime.readPointer(rowIteratorSlot);

    if (iterator !== 0) {
      runtime.call("ghostty_render_state_row_iterator_free", iterator);
    }

    runtime.call("ghostty_render_state_free", renderState);
    detachWriter();
    runtime.call("ghostty_terminal_free", terminal);
    runtime.freeOpaque(terminalSlot);
    runtime.free(style, STYLE_SIZE);
    runtime.free(cellQuery, CELL_QUERY.size);
    runtime.free(scrollbarState, SCROLLBAR_SIZE);
    runtime.free(scratch, SCRATCH_BYTES);
    runtime.free(codepointBuffer, CODEPOINT_BUFFER_BYTES);
    runtime.free(graphemes, graphemeCapacity);
    for (const slot of slots) {
      runtime.freeOpaque(slot);
    }
  };

  return {
    write,
    resetAndWrite,
    restore,
    resize,
    setTheme,
    scroll: (deltaRows) => {
      scrollTo(SCROLL_DELTA, Math.trunc(deltaRows));
    },
    scrollToBottom: () => {
      scrollTo(SCROLL_BOTTOM, 0);
    },
    isViewportActive: () => {
      ensureActive();

      return flagOf(DATA.viewportActive);
    },
    scrollbar,
    isMouseTracking: () => {
      ensureActive();

      return flagOf(DATA.mouseTracking);
    },
    isMouseAnyEventTracking: () => {
      ensureActive();

      return modeEnabled(MODE.mouseAnyEvent);
    },
    isSynchronizedOutput: () => {
      ensureActive();

      return modeEnabled(MODE.synchronizedOutput);
    },
    endSynchronizedOutput: () => {
      ensureActive();
      modeConfig(MODE.synchronizedOutput, false);
      succeed(
        "ghostty_terminal_set(mode)",
        runtime.call("ghostty_terminal_set", terminal, OPTION.mode, scratch)
      );
    },
    isAlternateScreen,
    isApplicationCursorKeys: () => {
      ensureActive();

      return modeEnabled(MODE.applicationCursorKeys);
    },
    encodeKey,
    encodePaste,
    encodeFocus,
    encodeMouse,
    setSelection,
    selectAll,
    selectionRange,
    selectWord: (col, row) =>
      selectAt(
        "GhosttyTerminalSelectWordOptions",
        "ghostty_terminal_select_word",
        col,
        row
      ),
    selectLine: (col, row) =>
      selectAt(
        "GhosttyTerminalSelectLineOptions",
        "ghostty_terminal_select_line",
        col,
        row
      ),
    hyperlinkAt,
    clearSelection,
    frame,
    selectionText,
    viewportToScreen: (point) => convert(point, POINT_VIEWPORT, POINT_SCREEN),
    screenToViewport: (point) => convert(point, POINT_SCREEN, POINT_VIEWPORT),
    dispose,
  };
};
