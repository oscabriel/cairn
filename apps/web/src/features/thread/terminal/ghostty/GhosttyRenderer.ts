import { Option } from "effect";

import { CELL_WIDE, CURSOR_STYLE, sameRgb } from "./GhosttyCore.ts";
import type {
  CellRange,
  GhosttyCell,
  GhosttyFrame,
  Rgb,
} from "./GhosttyCore.ts";

export interface CellMetrics {
  readonly width: number;
  readonly height: number;
  readonly baseline: number;
}

const POWERLINE_LINE_WIDTH = 1;

type ShapePoint = readonly [x: number, y: number];

type PowerlineShape =
  | { readonly kind: "fill"; readonly points: ReadonlyArray<ShapePoint> }
  | { readonly kind: "stroke"; readonly points: ReadonlyArray<ShapePoint> }
  | {
      readonly kind: "cap";
      readonly flatEdge: "left" | "right";
      readonly filled: boolean;
    };

const fill = (points: ReadonlyArray<ShapePoint>): PowerlineShape => ({
  kind: "fill",
  points,
});

const stroke = (points: ReadonlyArray<ShapePoint>): PowerlineShape => ({
  kind: "stroke",
  points,
});

export const POWERLINE_SHAPES: ReadonlyMap<string, PowerlineShape> = new Map([
  [
    "",
    fill([
      [0, 0],
      [1, 0.5],
      [0, 1],
    ]),
  ],
  [
    "",
    stroke([
      [0, 0],
      [1, 0.5],
      [0, 1],
    ]),
  ],
  [
    "",
    fill([
      [1, 0],
      [0, 0.5],
      [1, 1],
    ]),
  ],
  [
    "",
    stroke([
      [1, 0],
      [0, 0.5],
      [1, 1],
    ]),
  ],
  ["", { kind: "cap", flatEdge: "left", filled: true }],
  ["", { kind: "cap", flatEdge: "left", filled: false }],
  ["", { kind: "cap", flatEdge: "right", filled: true }],
  ["", { kind: "cap", flatEdge: "right", filled: false }],
  [
    "",
    fill([
      [0, 0],
      [1, 1],
      [0, 1],
    ]),
  ],
  [
    "",
    stroke([
      [0, 0],
      [1, 1],
    ]),
  ],
  [
    "",
    fill([
      [1, 0],
      [1, 1],
      [0, 1],
    ]),
  ],
  [
    "",
    stroke([
      [1, 0],
      [0, 1],
    ]),
  ],
  [
    "",
    fill([
      [0, 0],
      [1, 0],
      [0, 1],
    ]),
  ],
  [
    "",
    stroke([
      [1, 0],
      [0, 1],
    ]),
  ],
  [
    "",
    fill([
      [0, 0],
      [1, 0],
      [1, 1],
    ]),
  ],
  [
    "",
    stroke([
      [0, 0],
      [1, 1],
    ]),
  ],
]);

export const cssColor = (color: Rgb): string =>
  `rgb(${String(color.r)}, ${String(color.g)}, ${String(color.b)})`;

const sameTextStyle = (left: GhosttyCell, right: GhosttyCell): boolean =>
  sameRgb(left.foreground, right.foreground) &&
  left.bold === right.bold &&
  left.italic === right.italic &&
  left.invisible === right.invisible;

interface Box {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

const drawCap = (
  context: CanvasRenderingContext2D,
  shape: Extract<PowerlineShape, { readonly kind: "cap" }>,
  box: Box,
  seamOverlap: number
): void => {
  const inset = shape.filled ? 0 : POWERLINE_LINE_WIDTH / 2;
  const leftFlat = shape.flatEdge === "left";
  const base = leftFlat ? box.left : box.left + box.width;
  const start = leftFlat ? -Math.PI / 2 : Math.PI / 2;

  context.ellipse(
    base,
    box.top + box.height / 2,
    box.width - inset,
    box.height / 2 - inset,
    0,
    start,
    start + Math.PI
  );

  if (shape.filled) {
    context.closePath();

    const inward = leftFlat ? -1 : 1;

    context.rect(
      Math.min(base, base + inward * seamOverlap),
      box.top,
      seamOverlap,
      box.height
    );
  }
};

export const drawPowerline = (
  context: CanvasRenderingContext2D,
  shape: PowerlineShape,
  color: string,
  box: Box,
  seamOverlap: number
): void => {
  const filled =
    shape.kind === "fill" || (shape.kind === "cap" && shape.filled);

  context.save();

  if (!filled) {
    context.beginPath();
    context.rect(box.left, box.top, box.width, box.height);
    context.clip();
  }

  context.beginPath();

  if (shape.kind === "cap") {
    drawCap(context, shape, box, seamOverlap);
  } else {
    for (const [x, y] of shape.points) {
      context.lineTo(box.left + x * box.width, box.top + y * box.height);
    }
  }

  if (filled) {
    context.fillStyle = color;
    context.fill();
  } else {
    context.strokeStyle = color;
    context.lineWidth = POWERLINE_LINE_WIDTH;
    context.lineCap = "butt";
    context.stroke();
  }

  context.restore();
};

export const textRunEnd = (
  cells: ReadonlyArray<GhosttyCell>,
  start: number,
  sameStyle: (cell: GhosttyCell) => boolean
): number => {
  let end = start + 1;

  while (end < cells.length) {
    const next = cells[end];

    if (next === undefined) {
      break;
    }

    const endsRun =
      next.text.length === 0 ||
      POWERLINE_SHAPES.has(next.text) ||
      !sameStyle(next);

    if (next.wide !== CELL_WIDE.spacerTail && endsRun) {
      break;
    }

    end += 1;
  }

  return end;
};

export const isWideGlyph = (
  cells: ReadonlyArray<GhosttyCell>,
  index: number
): boolean => cells[index + 1]?.wide === CELL_WIDE.spacerTail;

const fillRunText = (
  context: CanvasRenderingContext2D,
  cells: ReadonlyArray<GhosttyCell>,
  run: { readonly start: number; readonly end: number; readonly text: string },
  left: number,
  baseline: number,
  cellWidth: number
): void => {
  let segment = run.start;

  while (segment < run.end) {
    let segmentEnd = segment;

    while (segmentEnd < run.end && !isWideGlyph(cells, segmentEnd)) {
      segmentEnd += 1;
    }

    if (segmentEnd > segment) {
      const whole = segment === run.start && segmentEnd === run.end;
      const segmentText = whole
        ? run.text
        : cells
            .slice(segment, segmentEnd)
            .map((cell) => cell.text)
            .join("");

      context.fillText(
        segmentText,
        left + (segment - run.start) * cellWidth,
        baseline,
        (segmentEnd - segment) * cellWidth
      );
    }

    if (segmentEnd === run.end) {
      break;
    }

    context.textAlign = "center";
    context.fillText(
      cells[segmentEnd]?.text ?? "",
      left + (segmentEnd - run.start + 1) * cellWidth,
      baseline,
      cellWidth * 2
    );
    context.textAlign = "start";
    segment = segmentEnd + 2;
  }
};

const NO_LINES = { strikethrough: false, overline: false } as const;

const fillDecorations = (
  context: CanvasRenderingContext2D,
  cell: Pick<GhosttyCell, "strikethrough" | "overline">,
  underline: boolean,
  box: Box
): void => {
  if (underline) {
    context.fillRect(box.left, box.top + box.height - 2, box.width, 1);
  }

  if (cell.strikethrough) {
    context.fillRect(
      box.left,
      box.top + Math.floor(box.height * 0.55),
      box.width,
      1
    );
  }

  if (cell.overline) {
    context.fillRect(box.left, box.top + 1, box.width, 1);
  }
};

export const fontOfCell = (
  cell: Pick<GhosttyCell, "bold" | "italic">,
  fontSize: number,
  fontFamily: string
): string =>
  `${cell.italic ? "italic" : "normal"} ${cell.bold ? "700" : "400"} ${String(fontSize)}px ${fontFamily}`;

export const measureCell = (
  context: CanvasRenderingContext2D,
  fontSize: number,
  fontFamily: string
): CellMetrics => {
  context.font = `normal 400 ${String(fontSize)}px ${fontFamily}`;

  const { width } = context.measureText("M");
  const vertical = context.measureText("Mg");
  const ascent = vertical.actualBoundingBoxAscent || fontSize;
  const glyphHeight = ascent + vertical.actualBoundingBoxDescent;
  const height = Math.max(
    1,
    Math.round(fontSize * 1.35),
    Math.ceil(glyphHeight)
  );

  return {
    width: Math.max(1, width),
    height,
    baseline: Math.round((height - glyphHeight) / 2 + ascent),
  };
};

export const gridSizeOf = (
  width: number,
  height: number,
  metrics: CellMetrics,
  padding: number
): { readonly cols: number; readonly rows: number } => ({
  cols: Math.max(1, Math.floor((width - padding * 2) / metrics.width)),
  rows: Math.max(1, Math.floor((height - padding * 2) / metrics.height)),
});

export const inRange = (
  range: Option.Option<CellRange>,
  row: number,
  column: number
): boolean =>
  Option.exists(
    range,
    ({ start, end }) =>
      row >= start.y &&
      row <= end.y &&
      (row > start.y || column >= start.x) &&
      (row < end.y || column <= end.x)
  );

export interface RenderRequest {
  readonly context: CanvasRenderingContext2D;
  readonly frame: GhosttyFrame;
  readonly metrics: CellMetrics;
  readonly fontSize: number;
  readonly fontFamily: string;
  readonly padding: number;
  readonly originY: number;
  readonly forceFull: boolean;
  readonly cursorOn: boolean;
  readonly previousCursorY: Option.Option<number>;
  readonly focused: boolean;
  readonly selectionBackground: string;
  readonly hoveredLink: Option.Option<CellRange>;
}

const rowsToDraw = (request: RenderRequest): ReadonlyArray<number> => {
  const { frame } = request;
  const rows = request.forceFull
    ? Array.from({ length: frame.rows }, (_, index) => index)
    : [...frame.dirtyRows];
  const cursorRow = frame.cursorVisible ? frame.cursorY : -1;
  const extra = [
    Option.getOrElse(request.previousCursorY, () => -1),
    cursorRow,
  ];

  for (const row of extra) {
    if (row >= 0 && !rows.includes(row)) {
      rows.push(row);
    }
  }

  return rows;
};

const drawBackgrounds = (
  request: RenderRequest,
  cells: ReadonlyArray<GhosttyCell>,
  top: number,
  height: number
): void => {
  const { context, frame, metrics, padding } = request;
  let start = 0;

  while (start < cells.length) {
    const first = cells[start];

    if (first === undefined) {
      break;
    }

    let end = start + 1;

    while (end < cells.length) {
      const next = cells[end];

      if (
        next === undefined ||
        next.selected !== first.selected ||
        !sameRgb(next.background, first.background)
      ) {
        break;
      }

      end += 1;
    }

    const box = {
      left: padding + start * metrics.width,
      width: (end - start) * metrics.width,
    };

    if (!sameRgb(first.background, frame.background)) {
      context.fillStyle = cssColor(first.background);
      context.fillRect(box.left, top, box.width, height);
    }

    if (first.selected) {
      context.fillStyle = request.selectionBackground;
      context.fillRect(box.left, top, box.width, height);
    }

    start = end;
  }
};

const drawTexts = (
  request: RenderRequest,
  cells: ReadonlyArray<GhosttyCell>,
  top: number,
  height: number
): void => {
  const { context, metrics, padding } = request;
  let start = 0;

  while (start < cells.length) {
    const first = cells[start];

    if (first === undefined) {
      break;
    }

    if (first.text.length === 0) {
      start += 1;
      continue;
    }

    const shape = POWERLINE_SHAPES.get(first.text);

    if (shape !== undefined) {
      if (!first.invisible) {
        drawPowerline(
          context,
          shape,
          cssColor(first.foreground),
          {
            left: padding + start * metrics.width,
            top,
            width: metrics.width,
            height,
          },
          1
        );
      }

      start += 1;
      continue;
    }

    const end = textRunEnd(cells, start, (cell) => sameTextStyle(cell, first));
    const text = cells
      .slice(start, end)
      .map((cell) => cell.text)
      .join("");

    if (!first.invisible && text.trim().length > 0) {
      context.save();
      context.beginPath();
      context.rect(
        padding + start * metrics.width,
        top,
        (end - start) * metrics.width,
        height
      );
      context.clip();
      context.font = fontOfCell(first, request.fontSize, request.fontFamily);
      context.fillStyle = cssColor(first.foreground);
      fillRunText(
        context,
        cells,
        { start, end, text },
        padding + start * metrics.width,
        top + metrics.baseline,
        metrics.width
      );
      context.restore();
    }

    start = end;
  }
};

const drawLines = (
  request: RenderRequest,
  rowIndex: number,
  cells: ReadonlyArray<GhosttyCell>,
  top: number,
  height: number
): void => {
  const { context, metrics, padding } = request;

  for (const [column, cell] of cells.entries()) {
    const hovered = inRange(request.hoveredLink, rowIndex, column);

    if (
      cell.invisible ||
      (!cell.underline && !cell.strikethrough && !cell.overline && !hovered)
    ) {
      continue;
    }

    const box = {
      left: padding + column * metrics.width,
      top,
      width: metrics.width,
      height,
    };
    const underline = cell.underline || hovered;

    if (underline && Option.isSome(cell.underlineColor)) {
      context.fillStyle = cssColor(cell.underlineColor.value);
      fillDecorations(context, NO_LINES, true, box);
    }

    context.fillStyle = cssColor(cell.foreground);
    fillDecorations(
      context,
      cell,
      underline && Option.isNone(cell.underlineColor),
      box
    );
  }
};

const drawBlockCursor = (
  request: RenderRequest,
  cells: ReadonlyArray<GhosttyCell>,
  box: Box,
  wide: boolean
): void => {
  const { context, frame, metrics } = request;
  const cell = cells[frame.cursorX];

  context.fillRect(box.left, box.top, box.width, box.height);
  context.fillStyle = cssColor(frame.background);

  if (cell === undefined || cell.invisible) {
    return;
  }

  if (cell.text !== "") {
    const shape = POWERLINE_SHAPES.get(cell.text);

    if (shape === undefined) {
      context.font = fontOfCell(cell, request.fontSize, request.fontFamily);
      context.textAlign = wide ? "center" : "start";
      context.save();
      context.beginPath();
      context.rect(box.left, box.top, box.width, box.height);
      context.clip();
      context.fillText(
        cell.text,
        wide ? box.left + metrics.width : box.left,
        box.top + metrics.baseline,
        box.width
      );
      context.restore();
      context.textAlign = "start";
    } else {
      drawPowerline(
        context,
        shape,
        cssColor(frame.background),
        { ...box, width: metrics.width },
        0
      );
    }
  }

  fillDecorations(
    context,
    cell,
    cell.underline ||
      inRange(request.hoveredLink, frame.cursorY, frame.cursorX),
    box
  );
};

export const renderFrame = (request: RenderRequest): void => {
  const { context, frame, metrics, padding } = request;
  const transform = context.getTransform();
  const rowTop = (row: number) =>
    Math.round((request.originY + row * metrics.height) * transform.d) /
    transform.d;
  const rowWidth = context.canvas.width / transform.a;

  if (request.forceFull) {
    context.save();
    context.resetTransform();
    context.fillStyle = cssColor(frame.background);
    context.fillRect(0, 0, context.canvas.width, context.canvas.height);
    context.restore();
  }

  context.textBaseline = "alphabetic";

  for (const rowIndex of rowsToDraw(request)) {
    const row = frame.rowData[rowIndex];

    if (row === undefined) {
      continue;
    }

    const top = rowTop(rowIndex);
    const height = rowTop(rowIndex + 1) - top;

    context.fillStyle = cssColor(frame.background);
    context.fillRect(0, top, rowWidth, height);
    drawBackgrounds(request, row.cells, top, height);
    drawTexts(request, row.cells, top, height);
    drawLines(request, rowIndex, row.cells, top, height);
  }

  if (
    !request.cursorOn ||
    !frame.cursorVisible ||
    frame.cursorX < 0 ||
    frame.cursorY < 0
  ) {
    return;
  }

  const top = rowTop(frame.cursorY);
  const cells = frame.rowData[frame.cursorY]?.cells ?? [];
  const wide = isWideGlyph(cells, frame.cursorX);
  const box = {
    left: padding + frame.cursorX * metrics.width,
    top,
    width: wide ? metrics.width * 2 : metrics.width,
    height: rowTop(frame.cursorY + 1) - top,
  };

  context.fillStyle = cssColor(frame.cursor);

  if (!request.focused || frame.cursorStyle === CURSOR_STYLE.blockHollow) {
    context.strokeStyle = cssColor(frame.cursor);
    context.strokeRect(
      box.left + 0.5,
      box.top + 0.5,
      box.width - 1,
      box.height - 1
    );
  } else if (frame.cursorStyle === CURSOR_STYLE.bar) {
    context.fillRect(box.left, box.top, 2, box.height);
  } else if (frame.cursorStyle === CURSOR_STYLE.underline) {
    context.fillRect(box.left, box.top + box.height - 2, box.width, 2);
  } else {
    drawBlockCursor(request, cells, box, wide);
  }
};
