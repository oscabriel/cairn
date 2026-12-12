import { Effect, Function, Option } from "effect";

import {
  DEFAULT_TERMINAL_FONT_SIZE,
  MAX_TERMINAL_FONT_SIZE,
  MIN_TERMINAL_FONT_SIZE,
} from "../../../../domain/ClientSettings.ts";
import { makeGhosttyCore, sameRgb } from "./GhosttyCore.ts";
import type {
  CellPoint,
  CellRange,
  GhosttyCore,
  GhosttyFrame,
  GhosttyTheme,
  MouseReport,
  Scrollbar,
} from "./GhosttyCore.ts";
import { isOneCharacter, keyboardLayout, keyNamesOf } from "./GhosttyKeys.ts";
import type { KeyFacts } from "./GhosttyKeys.ts";
import { gridSizeOf, measureCell, renderFrame } from "./GhosttyRenderer.ts";
import type { CellMetrics } from "./GhosttyRenderer.ts";
import { GhosttyUnavailable, ghosttyRuntime } from "./GhosttyRuntime.ts";
import {
  fontStackOf,
  isMonospaceStack,
  loadFontStack,
  loadSymbols,
  needsSymbols,
} from "./TerminalFonts.ts";
import { linkAt, sameLink } from "./TerminalLinks.ts";
import type { TerminalLink } from "./TerminalLinks.ts";

export const CONTENT_PADDING = 4;

const MIN_SCROLLBAR_THUMB = 18;

const CURSOR_BLINK_EVERY = 500;

const SYNCHRONIZED_OUTPUT_LIMIT = 500;

const RESIZE_SETTLE = 150;

const COMPOSITION_ECHO_WINDOW = 100;

const MULTI_CLICK_INTERVAL = 500;

const DRAG_THRESHOLD = 4;

const AUTOSCROLL_EVERY = 80;

const AUTOSCROLL_RAMP = 50;

const AUTOSCROLL_MAX_ROWS = 15;

export interface TerminalFont {
  readonly family: string;
  readonly size: number;
  readonly appCodeFont: string;
}

export interface GridSize {
  readonly cols: number;
  readonly rows: number;
}

export interface SurfaceOptions {
  readonly theme: GhosttyTheme;
  readonly font: TerminalFont;
  readonly apple: boolean;
  readonly middleClickPaste: boolean;
  readonly onData: (data: string) => void;
  readonly onReply: (data: string) => void;
  readonly onResize: (size: Option.Option<GridSize>) => void;
  readonly onSelectionChange: (text: string) => void;
  readonly beforeKey: (event: KeyboardEvent) => boolean;
  readonly onLinkActivate: (url: string) => void;
}

export interface GhosttySurface {
  readonly write: (data: string) => void;
  readonly resetAndWrite: (data: string) => void;
  readonly restore: (snapshot: Uint8Array) => boolean;
  readonly setTheme: (theme: GhosttyTheme) => void;
  readonly setFont: (font: TerminalFont) => void;
  readonly setSharedGrid: (grid: Option.Option<GridSize>) => void;
  readonly measuredSize: () => Option.Option<GridSize>;
  readonly resendSize: () => void;
  readonly focus: () => void;
  readonly hasSelection: () => boolean;
  readonly selection: () => string;
  readonly selectAll: () => void;
  readonly clearSelection: () => void;
  readonly scrollToBottom: () => void;
  readonly dispose: () => void;
}

export const terminalFontSize = (size: number): number =>
  Number.isFinite(size)
    ? Math.max(
        MIN_TERMINAL_FONT_SIZE,
        Math.min(MAX_TERMINAL_FONT_SIZE, Math.round(size))
      )
    : DEFAULT_TERMINAL_FONT_SIZE;

export interface ScrollbarGeometry {
  readonly thumbHeight: number;
  readonly thumbTop: number;
  readonly maxOffset: number;
}

export const scrollbarGeometry = (
  state: Scrollbar,
  trackHeight: number
): Option.Option<ScrollbarGeometry> => {
  const total = Math.max(0, state.total);
  const len = Math.max(0, Math.min(state.len, total));
  const maxOffset = Math.max(0, total - len);

  if (trackHeight <= 0 || len <= 0 || maxOffset === 0) {
    return Option.none();
  }

  const thumbHeight = Math.min(
    trackHeight,
    Math.max(MIN_SCROLLBAR_THUMB, (trackHeight * len) / total)
  );
  const travel = Math.max(0, trackHeight - thumbHeight);
  const offset = Math.max(0, Math.min(state.offset, maxOffset));

  return Option.some({
    thumbHeight,
    thumbTop: travel * (offset / maxOffset),
    maxOffset,
  });
};

export const scrollbarOffsetAt = (
  state: Scrollbar,
  trackHeight: number,
  pointerY: number,
  grabOffset: number
): number =>
  Option.match(scrollbarGeometry(state, trackHeight), {
    onNone: () => 0,
    onSome: (geometry) => {
      const travel = Math.max(0, trackHeight - geometry.thumbHeight);

      if (travel === 0) {
        return 0;
      }

      const thumbTop = Math.max(0, Math.min(pointerY - grabOffset, travel));

      return Math.round((thumbTop / travel) * geometry.maxOffset);
    },
  });

export const contentOriginY = (
  mountHeight: number,
  rows: number,
  cellHeight: number,
  anchorBottom: boolean
): number =>
  anchorBottom
    ? CONTENT_PADDING +
      Math.max(0, mountHeight - CONTENT_PADDING * 2 - rows * cellHeight)
    : CONTENT_PADDING;

export const wheelDeltaRows = (
  event: Pick<WheelEvent, "deltaY" | "deltaMode">,
  cellHeight: number,
  viewportRows: number,
  remainder: number
): { readonly rows: number; readonly remainder: number } => {
  const scale =
    [1, cellHeight, viewportRows * cellHeight][event.deltaMode] ?? 1;
  const total = remainder + (event.deltaY * scale) / cellHeight;
  const rows = Math.trunc(total);

  return { rows, remainder: total - rows };
};

export const wheelArrows = (
  rows: number,
  applicationCursorKeys: boolean
): string => {
  if (rows === 0) {
    return "";
  }

  const up = applicationCursorKeys ? "\u001BOA" : "\u001B[A";
  const down = applicationCursorKeys ? "\u001BOB" : "\u001B[B";

  return (rows < 0 ? up : down).repeat(Math.abs(rows));
};

export const autoscrollRows = (
  clientY: number,
  top: number,
  bottom: number
): number => {
  const below = clientY > bottom ? clientY - bottom : 0;
  const distance = clientY < top ? clientY - top : below;

  if (distance === 0) {
    return 0;
  }

  const ramp = Math.max(-1, Math.min(1, distance / AUTOSCROLL_RAMP));

  return Math.sign(ramp) + Math.round(ramp * (AUTOSCROLL_MAX_ROWS - 1));
};

export interface ClickSequence {
  readonly count: number;
  readonly time: number;
  readonly x: number;
  readonly y: number;
}

export const nextClick = (
  previous: Option.Option<ClickSequence>,
  event: Pick<PointerEvent, "clientX" | "clientY" | "timeStamp">
): ClickSequence => {
  const repeats = Option.exists(
    previous,
    (held) =>
      event.timeStamp - held.time <= MULTI_CLICK_INTERVAL &&
      Math.hypot(event.clientX - held.x, event.clientY - held.y) <=
        DRAG_THRESHOLD
  );
  const count = Option.match(previous, {
    onNone: () => 1,
    onSome: (held) => (held.count >= 3 ? 1 : held.count + 1),
  });

  return {
    count: repeats ? count : 1,
    time: event.timeStamp,
    x: event.clientX,
    y: event.clientY,
  };
};

export const mouseButtonOf = (button: number): Option.Option<number> =>
  Option.fromUndefinedOr([1, 3, 2, 4, 5][button]);

const BUTTONS_HELD: ReadonlyArray<readonly [number, number]> = [
  [1, 1],
  [4, 3],
  [2, 2],
  [8, 4],
  [16, 5],
];

export const heldButtonOf = (buttons: number): Option.Option<number> =>
  Option.fromUndefinedOr(
    BUTTONS_HELD.find(([mask]) => Math.floor(buttons / mask) % 2 === 1)?.[1]
  );

export const nextMotion = (
  action: "press" | "release" | "motion",
  report: MouseReport,
  previous: Option.Option<MouseReport>
): {
  readonly send: boolean;
  readonly motion: Option.Option<MouseReport>;
} => ({
  send:
    report.data.length > 0 &&
    (action !== "motion" ||
      !Option.exists(
        previous,
        (held) => held.data === report.data && held.binary === report.binary
      )),
  motion: action === "motion" ? Option.some(report) : Option.none(),
});

export const isCopyShortcut = (event: KeyFacts, apple: boolean): boolean => {
  const names = keyNamesOf(event);

  if (names.has("insert") && !apple) {
    return event.ctrlKey && !event.altKey && !event.shiftKey && !event.metaKey;
  }

  if (!names.has("c")) {
    return false;
  }

  return apple ? event.metaKey : event.ctrlKey;
};

export const isPasteShortcut = (event: KeyFacts, apple: boolean): boolean => {
  const names = keyNamesOf(event);

  if (names.has("insert") && !apple) {
    return event.shiftKey && !event.ctrlKey && !event.metaKey;
  }

  if (!names.has("v")) {
    return false;
  }

  return apple ? event.metaKey : event.ctrlKey && event.shiftKey;
};

const clearTimer = (timer: number): number => {
  if (timer !== 0) {
    window.clearTimeout(timer);
  }

  return 0;
};

const writeClipboard = async (text: string): Promise<boolean> => {
  try {
    await navigator.clipboard.writeText(text);

    return true;
  } catch {
    return false;
  }
};

const readClipboard = async (): Promise<Option.Option<string>> => {
  try {
    return Option.some(await navigator.clipboard.readText());
  } catch {
    return Option.none();
  }
};

const isCompositionKey = (
  event: Pick<KeyboardEvent, "isComposing" | "key" | "keyCode">,
  composing: boolean
): boolean =>
  event.isComposing ||
  composing ||
  event.key === "Process" ||
  // eslint-disable-next-line typescript/no-deprecated
  event.keyCode === 229;

const isCompositionCommit = (event: Pick<InputEvent, "inputType">): boolean =>
  event.inputType === "" ||
  event.inputType === "insertCompositionText" ||
  event.inputType === "insertFromComposition";

const reportsMouse = (
  tracking: boolean,
  event: Pick<MouseEvent, "ctrlKey" | "metaKey" | "shiftKey">
): boolean => tracking && !event.shiftKey && !event.ctrlKey && !event.metaKey;

const isPrimaryPress = (
  event: Pick<MouseEvent, "button" | "ctrlKey">,
  apple: boolean
): boolean => event.button === 0 && !(event.ctrlKey && apple);

const pointerMods = (event: MouseEvent): number =>
  (event.shiftKey ? 1 : 0) +
  (event.ctrlKey ? 2 : 0) +
  (event.altKey ? 4 : 0) +
  (event.metaKey ? 8 : 0);

const SCROLLBAR_CLASS =
  "group absolute top-1 right-px bottom-1 z-1 w-(--app-scrollbar-width) cursor-default touch-none";

const SCROLLBAR_THUMB_CLASS =
  "absolute inset-x-px top-0 rounded-[3px] bg-(--app-scrollbar-thumb) transition-[background-color] duration-[120ms] ease-out group-hover:bg-(--app-scrollbar-thumb-hover) group-focus-visible:bg-(--app-scrollbar-thumb-hover)";

interface Parts {
  readonly mount: HTMLElement;
  readonly canvas: HTMLCanvasElement;
  readonly input: HTMLTextAreaElement;
  readonly scrollbar: HTMLDivElement;
  readonly thumb: HTMLDivElement;
  readonly context: CanvasRenderingContext2D;
}

const partsOf = (mount: HTMLElement): Option.Option<Parts> => {
  const canvas = document.createElement("canvas");

  canvas.className = "block size-full cursor-text";
  canvas.style.touchAction = "pan-x pinch-zoom";
  canvas.setAttribute("aria-hidden", "true");

  const input = document.createElement("textarea");

  input.setAttribute("aria-label", "Terminal input");
  input.setAttribute("autocapitalize", "off");
  input.setAttribute("autocomplete", "off");
  input.setAttribute("autocorrect", "off");
  input.spellcheck = false;
  input.style.cssText =
    "position:absolute;left:4px;top:4px;width:1px;height:1px;opacity:0;padding:0;border:0;resize:none;pointer-events:none;font-size:16px;caret-color:transparent;";

  const scrollbar = document.createElement("div");

  scrollbar.className = SCROLLBAR_CLASS;
  scrollbar.setAttribute("role", "scrollbar");
  scrollbar.setAttribute("aria-orientation", "vertical");
  scrollbar.setAttribute("aria-label", "Terminal scrollback");
  scrollbar.tabIndex = 0;
  scrollbar.hidden = true;

  const thumb = document.createElement("div");

  thumb.className = SCROLLBAR_THUMB_CLASS;
  scrollbar.append(thumb);
  mount.replaceChildren(canvas, input, scrollbar);

  return Option.map(
    Option.fromNullOr(canvas.getContext("2d", { alpha: false })),
    (context) => ({ mount, canvas, input, scrollbar, thumb, context })
  );
};

const surfaceOf = (
  parts: Parts,
  core: GhosttyCore,
  initial: {
    readonly metrics: CellMetrics;
    readonly fontStack: string;
    readonly fontSize: number;
  },
  options: SurfaceOptions
): GhosttySurface => {
  const { canvas, context, input, mount, scrollbar, thumb } = parts;
  const reducedMotion = Option.fromNullishOr(
    globalThis.matchMedia("(prefers-reduced-motion: reduce)")
  );

  let disposed = false;
  let { metrics, fontStack, fontSize } = initial;
  let { font, theme } = options;
  let fontEpoch = 0;
  let cols = 1;
  let rows = 1;
  let measured: GridSize = { cols: 1, rows: 1 };
  let shared: Option.Option<GridSize> = Option.none();
  let hasSize = false;
  let measuredOnce = false;
  let resizeNotified = false;
  let resizeTimer = 0;
  let frame: Option.Option<GhosttyFrame> = Option.none();
  let animationFrame = 0;
  let synchronizedTimer = 0;
  let cursorTimer = 0;
  let cursorOn = true;
  let renderedCursorY: Option.Option<number> = Option.none();
  let forceFull = true;
  let scrollbarDirty = true;
  let scrollbarState: Option.Option<Scrollbar> = Option.none();
  let scrollbarPointer: Option.Option<number> = Option.none();
  let scrollbarGrab = 0;
  let originY = CONTENT_PADDING;
  let mountHeight = 0;
  let canvasConfigured = false;
  let canvasRatio = 0;
  let pendingCanvas: Option.Option<{
    readonly width: number;
    readonly height: number;
    readonly ratio: number;
  }> = Option.none();
  let focused = document.activeElement === input;
  let composing = false;
  let compositionEcho: Option.Option<string> = Option.none();
  let compositionTimer = 0;
  let selectionEnd: Option.Option<CellPoint> = Option.none();
  let selectionAnchor: Option.Option<CellPoint> = Option.none();
  let selectionMode: "cell" | "word" | "line" = "cell";
  let selectionBase: Option.Option<CellRange> = Option.none();
  let selectionMoved = false;
  let selectionPointer: Option.Option<{ x: number; y: number }> = Option.none();
  let autoscrollTimer = 0;
  let autoscrollDelta = 0;
  let clicks: Option.Option<ClickSequence> = Option.none();
  let reportingPointer: Option.Option<number> = Option.none();
  let reportingButton: Option.Option<number> = Option.none();
  let linkPress: Option.Option<{
    readonly pointerId: number;
    readonly link: TerminalLink;
    readonly x: number;
    readonly y: number;
    readonly clicks: number;
  }> = Option.none();
  let hoveredLink: Option.Option<TerminalLink> = Option.none();
  let hoverPointer: Option.Option<{ x: number; y: number }> = Option.none();
  let lastMotion: Option.Option<MouseReport> = Option.none();
  let anyEventTracking = core.isMouseAnyEventTracking();
  let wheelRemainder = 0;
  let touch: Option.Option<{
    readonly pointerId: number;
    readonly startX: number;
    readonly startY: number;
    lastY: number;
    remainder: number;
    moved: boolean;
  }> = Option.none();
  let pasteToken = 0;
  let pasteGesture: Option.Option<{ code: string; readText: string }> =
    Option.none();
  let copyToken = 0;
  let clearAfterCopy = false;
  let primedCopy = "";
  let symbolsRequested = false;
  let inputLeft = -1;
  let inputTop = -1;
  let ratioMedia: Option.Option<MediaQueryList> = Option.none();
  const encodedKeys = new Set<string>();
  const notifySelection = (): void => {
    options.onSelectionChange(core.selectionText(true));
  };
  const late: {
    paint: () => void;
    extendSelectionTo: (clientX: number, clientY: number) => void;
    watchRatio: () => void;
  } = {
    paint: Function.constVoid,
    extendSelectionTo: Function.constVoid,
    watchRatio: Function.constVoid,
  };

  const readScrollbar = (): Option.Option<Scrollbar> => {
    scrollbarState = core.scrollbar();

    return scrollbarState;
  };

  const blinkEnabled = (): boolean =>
    hasSize &&
    focused &&
    !Option.exists(reducedMotion, (media) => media.matches) &&
    Option.exists(
      frame,
      (shown) => shown.cursorBlinking && shown.cursorVisible
    );

  const cancelSynchronized = (): void => {
    synchronizedTimer = clearTimer(synchronizedTimer);
  };

  const cancelRender = (): void => {
    cancelSynchronized();

    if (animationFrame !== 0) {
      globalThis.cancelAnimationFrame(animationFrame);
      animationFrame = 0;
    }

    cursorTimer = clearTimer(cursorTimer);
  };

  const deferSynchronized = (paint: () => void): boolean => {
    if (!core.isSynchronizedOutput()) {
      cancelSynchronized();

      return false;
    }

    if (animationFrame !== 0) {
      globalThis.cancelAnimationFrame(animationFrame);
      animationFrame = 0;
    }

    cursorTimer = clearTimer(cursorTimer);

    if (synchronizedTimer === 0) {
      synchronizedTimer = window.setTimeout(() => {
        synchronizedTimer = 0;
        core.endSynchronizedOutput();
        paint();
      }, SYNCHRONIZED_OUTPUT_LIMIT);
    }

    return true;
  };

  const requestRenderLater = (): void => {
    if (
      disposed ||
      !hasSize ||
      deferSynchronized(late.paint) ||
      animationFrame !== 0
    ) {
      return;
    }

    animationFrame = globalThis.requestAnimationFrame(() => {
      animationFrame = 0;
      late.paint();
    });
  };

  const scheduleBlink = (requestRender: () => void): void => {
    cursorTimer = clearTimer(cursorTimer);

    if (!blinkEnabled()) {
      return;
    }

    cursorTimer = window.setTimeout(() => {
      cursorTimer = 0;
      cursorOn = !cursorOn;
      requestRender();
    }, CURSOR_BLINK_EVERY);
  };

  const positionInput = (): void => {
    Option.map(frame, (shown) => {
      if (!shown.cursorVisible || shown.cursorX < 0 || shown.cursorY < 0) {
        return;
      }

      const left = CONTENT_PADDING + shown.cursorX * metrics.width;
      const top = originY + shown.cursorY * metrics.height;

      if (left !== inputLeft || top !== inputTop) {
        inputLeft = left;
        inputTop = top;
        input.style.left = `${String(left)}px`;
        input.style.top = `${String(top)}px`;
        input.style.height = `${String(metrics.height)}px`;
      }
    });
  };

  const updateScrollbar = (): void => {
    const geometry = Option.flatMap(readScrollbar(), (state) =>
      Option.map(
        scrollbarGeometry(
          state,
          Math.max(0, mount.clientHeight - CONTENT_PADDING * 2)
        ),
        (shape) => ({ state, shape })
      )
    );

    scrollbar.hidden = Option.isNone(geometry);
    Option.map(geometry, ({ state, shape }) => {
      scrollbar.setAttribute("aria-valuemin", "0");
      scrollbar.setAttribute("aria-valuemax", String(shape.maxOffset));
      scrollbar.setAttribute(
        "aria-valuenow",
        String(Math.max(0, Math.min(state.offset, shape.maxOffset)))
      );
      thumb.style.height = `${String(shape.thumbHeight)}px`;
      thumb.style.transform = `translateY(${String(shape.thumbTop)}px)`;
    });
  };

  const repaintWithSymbols = async (): Promise<void> => {
    const loaded = await loadSymbols(document.fonts);

    if (loaded && !disposed) {
      forceFull = true;
      requestRenderLater();
    }
  };

  const requestSymbols = (shown: GhosttyFrame): void => {
    if (symbolsRequested) {
      return;
    }

    const wanted = [...shown.dirtyRows].some((row) =>
      needsSymbols(shown.rowData[row]?.text ?? "")
    );

    if (!wanted) {
      return;
    }

    symbolsRequested = true;
    void repaintWithSymbols();
  };

  const cellAt = (clientX: number, clientY: number): CellPoint => {
    const bounds = canvas.getBoundingClientRect();

    return {
      x: Math.max(
        0,
        Math.min(
          cols - 1,
          Math.floor((clientX - bounds.left - CONTENT_PADDING) / metrics.width)
        )
      ),
      y: Math.max(
        0,
        Math.min(
          rows - 1,
          Math.floor((clientY - bounds.top - originY) / metrics.height)
        )
      ),
    };
  };

  const gridCellAt = (
    clientX: number,
    clientY: number
  ): Option.Option<CellPoint> => {
    const bounds = canvas.getBoundingClientRect();
    const x = clientX - bounds.left - CONTENT_PADDING;
    const y = clientY - bounds.top - originY;

    return x < 0 ||
      y < 0 ||
      x >= cols * metrics.width ||
      y >= rows * metrics.height
      ? Option.none()
      : Option.some({
          x: Math.floor(x / metrics.width),
          y: Math.floor(y / metrics.height),
        });
  };

  const hyperlinkSpan = (
    shown: GhosttyFrame,
    cell: CellPoint,
    uri: string
  ): TerminalLink => {
    const start = { ...cell };
    const end = { ...cell };
    const sameUri = (point: CellPoint) =>
      Option.contains(core.hyperlinkAt(point.x, point.y), uri);

    while (true) {
      const wrapsBack =
        start.y > 0 && shown.rowData[start.y]?.isWrapContinuation === true;
      const previous =
        start.x > 0
          ? Option.some({ x: start.x - 1, y: start.y })
          : Option.liftPredicate(
              { x: cols - 1, y: start.y - 1 },
              () => wrapsBack
            );

      if (!Option.exists(previous, sameUri)) {
        break;
      }

      Object.assign(start, Option.getOrThrow(previous));
    }

    while (true) {
      const wrapsOn =
        end.y + 1 < rows && shown.rowData[end.y]?.wrapsToNext === true;
      const next =
        end.x + 1 < cols
          ? Option.some({ x: end.x + 1, y: end.y })
          : Option.liftPredicate({ x: 0, y: end.y + 1 }, () => wrapsOn);

      if (!Option.exists(next, sameUri)) {
        break;
      }

      Object.assign(end, Option.getOrThrow(next));
    }

    return { text: uri, range: { start, end } };
  };

  const findLinkAt = (
    clientX: number,
    clientY: number
  ): Option.Option<TerminalLink> =>
    Option.flatMap(frame, (shown) =>
      Option.flatMap(gridCellAt(clientX, clientY), (cell) =>
        Option.match(core.hyperlinkAt(cell.x, cell.y), {
          onSome: (uri) => Option.some(hyperlinkSpan(shown, cell, uri)),
          onNone: () => linkAt(shown.rowData, cell.y, cell.x),
        })
      )
    );

  const setHoveredLink = (
    link: Option.Option<TerminalLink>,
    requestRender: () => void
  ): void => {
    canvas.style.cursor = Option.isSome(link) ? "pointer" : "";

    if (sameLink(hoveredLink, link)) {
      return;
    }

    hoveredLink = link;
    forceFull = true;
    requestRender();
  };

  const refreshHoveredLink = (requestRender: () => void): void => {
    const link = Option.flatMap(hoverPointer, (pointer) =>
      findLinkAt(pointer.x, pointer.y)
    );

    setHoveredLink(link, requestRender);
  };

  const paint = (): void => {
    if (disposed) {
      return;
    }

    if (animationFrame !== 0) {
      globalThis.cancelAnimationFrame(animationFrame);
      animationFrame = 0;
    }

    if (mount.clientWidth === 0 || mount.clientHeight === 0) {
      hasSize = false;
      forceFull = true;
      cancelRender();

      return;
    }

    if (deferSynchronized(paint)) {
      return;
    }

    const configured = pendingCanvas;

    Option.map(configured, (next) => {
      pendingCanvas = Option.none();
      canvas.width = next.width;
      canvas.height = next.height;
      context.setTransform(next.ratio, 0, 0, next.ratio, 0, 0);
      canvasConfigured = true;
      canvasRatio = next.ratio;
    });

    const previousBackground = Option.map(frame, (shown) => shown.background);
    const shown = core.frame();

    frame = Option.some(shown);

    if (
      Option.exists(
        previousBackground,
        (background) => !sameRgb(background, shown.background)
      )
    ) {
      forceFull = true;
    }

    if (!blinkEnabled()) {
      cursorOn = true;
    }

    const anchorBottom = Option.exists(
      readScrollbar(),
      (state) => state.total > state.len
    );
    const nextOrigin = contentOriginY(
      mountHeight,
      rows,
      metrics.height,
      anchorBottom
    );

    if (nextOrigin !== originY) {
      originY = nextOrigin;
      forceFull = true;
    }

    refreshHoveredLink(requestRenderLater);
    requestSymbols(shown);
    renderFrame({
      context,
      frame: shown,
      metrics,
      fontSize,
      fontFamily: fontStack,
      padding: CONTENT_PADDING,
      originY,
      forceFull,
      cursorOn,
      previousCursorY: renderedCursorY,
      focused,
      selectionBackground: theme.selectionBackground,
      hoveredLink: Option.map(hoveredLink, (link) => link.range),
    });
    positionInput();
    renderedCursorY =
      cursorOn && shown.cursorVisible && shown.cursorY >= 0
        ? Option.some(shown.cursorY)
        : Option.none();

    if (scrollbarDirty) {
      scrollbarDirty = false;
      updateScrollbar();
    }

    forceFull = false;
    scheduleBlink(requestRenderLater);
  };

  late.paint = paint;

  const notifyResize = (): void => {
    resizeNotified = true;
    resizeTimer = clearTimer(resizeTimer);
    resizeTimer = window.setTimeout(() => {
      resizeTimer = 0;

      if (!disposed) {
        options.onResize(Option.some(measured));
      }
    }, RESIZE_SETTLE);
  };

  const applyGrid = (): boolean => {
    const nextCols = Math.min(
      Option.match(shared, {
        onNone: () => measured.cols,
        onSome: (grid) => grid.cols,
      }),
      measured.cols
    );
    const nextRows = Math.min(
      Option.match(shared, {
        onNone: () => measured.rows,
        onSome: (grid) => grid.rows,
      }),
      measured.rows
    );

    if (nextCols === cols && nextRows === rows) {
      return false;
    }

    cols = nextCols;
    rows = nextRows;
    core.resize(cols, rows, metrics.width, metrics.height);
    forceFull = true;
    scrollbarDirty = true;

    return true;
  };

  const fit = (): boolean => {
    if (disposed) {
      return false;
    }

    const width = mount.clientWidth;
    const height = mount.clientHeight;

    if (width <= 0 || height <= 0) {
      if (measuredOnce) {
        resizeTimer = clearTimer(resizeTimer);
        resizeNotified = false;
        measuredOnce = false;
        options.onResize(Option.none());
      }

      hasSize = false;
      forceFull = true;
      cancelRender();

      return false;
    }

    hasSize = true;

    const ratio = globalThis.devicePixelRatio || 1;
    const pixelWidth = Math.max(1, Math.round(width * ratio));
    const pixelHeight = Math.max(1, Math.round(height * ratio));
    let shouldPaint = false;

    if (
      canvas.width !== pixelWidth ||
      canvas.height !== pixelHeight ||
      !canvasConfigured ||
      canvasRatio !== ratio
    ) {
      pendingCanvas = Option.some({
        width: pixelWidth,
        height: pixelHeight,
        ratio,
      });
      forceFull = true;
      scrollbarDirty = true;
      shouldPaint = true;
    } else {
      pendingCanvas = Option.none();
    }

    const grid = gridSizeOf(width, height, metrics, CONTENT_PADDING);

    mountHeight = height;
    measuredOnce = true;

    if (
      grid.cols !== measured.cols ||
      grid.rows !== measured.rows ||
      !resizeNotified
    ) {
      measured = grid;
      notifyResize();
    }

    if (applyGrid()) {
      shouldPaint = true;
    }

    if (shouldPaint || forceFull) {
      paint();
    }

    return true;
  };

  const applyFontMetrics = (): void => {
    metrics = measureCell(context, fontSize, fontStack);
    core.resize(cols, rows, metrics.width, metrics.height);
    inputLeft = -1;
    inputTop = -1;
    forceFull = true;
    scrollbarDirty = true;
    fit();
    requestRenderLater();
  };

  const resolveStack = (wanted: TerminalFont): string => {
    const stack = fontStackOf(wanted.family, wanted.appCodeFont);

    return wanted.family.trim() === "" || isMonospaceStack(context, stack)
      ? stack
      : fontStackOf("", wanted.appCodeFont);
  };

  const adoptFont = async (
    wanted: TerminalFont,
    size: number,
    epoch: number
  ): Promise<void> => {
    await loadFontStack(
      document.fonts,
      fontStackOf(wanted.family, wanted.appCodeFont),
      size
    );

    if (disposed || epoch !== fontEpoch) {
      return;
    }

    font = wanted;
    fontSize = size;
    fontStack = resolveStack(wanted);
    applyFontMetrics();
  };

  const setFont = (wanted: TerminalFont): void => {
    if (disposed) {
      return;
    }

    fontEpoch += 1;

    const epoch = fontEpoch;
    const size = terminalFontSize(wanted.size);

    void adoptFont(wanted, size, epoch);
  };

  const onFontsLoaded = (): void => {
    if (disposed) {
      return;
    }

    const stack = resolveStack(font);
    const next = measureCell(context, fontSize, stack);

    if (
      stack === fontStack &&
      next.width === metrics.width &&
      next.height === metrics.height &&
      next.baseline === metrics.baseline
    ) {
      forceFull = true;
      requestRenderLater();

      return;
    }

    fontStack = stack;
    applyFontMetrics();
  };

  const scrollViewport = (deltaRows: number): void => {
    const state = readScrollbar();
    const delta = Option.match(state, {
      onNone: () => Math.trunc(deltaRows),
      onSome: (held) => {
        const maxOffset = Math.max(0, held.total - held.len);
        const offset = Math.max(
          0,
          Math.min(held.offset + Math.trunc(deltaRows), maxOffset)
        );

        scrollbarState = Option.some({ ...held, offset });

        return offset - held.offset;
      },
    });

    if (delta === 0) {
      return;
    }

    core.scroll(delta);
    forceFull = true;
    scrollbarDirty = true;
    requestRenderLater();
  };

  const selectionChanged = (): void => {
    notifySelection();
    forceFull = true;
    requestRenderLater();
  };

  const primeCopy = (text: string): void => {
    primedCopy = text;
    input.value = text;

    if (text !== "") {
      input.select();
    }
  };

  const clearPrimedCopy = (): void => {
    if (primedCopy !== "" && input.value === primedCopy) {
      input.value = "";
    }

    primedCopy = "";
  };

  const setAutoscroll = (delta: number): void => {
    autoscrollDelta = delta;

    if (delta === 0) {
      if (autoscrollTimer !== 0) {
        window.clearInterval(autoscrollTimer);
        autoscrollTimer = 0;
      }

      return;
    }

    if (autoscrollTimer === 0) {
      autoscrollTimer = window.setInterval(() => {
        if (disposed || autoscrollDelta === 0) {
          return;
        }

        scrollViewport(autoscrollDelta);
        Option.map(selectionPointer, (pointer) => {
          late.extendSelectionTo(pointer.x, pointer.y);
        });
      }, AUTOSCROLL_EVERY);
    }
  };

  const clearSelection = (): void => {
    clearPrimedCopy();
    core.clearSelection();
    selectionEnd = Option.none();
    selectionAnchor = Option.none();
    selectionMode = "cell";
    selectionBase = Option.none();
    setAutoscroll(0);
    selectionChanged();
  };

  const selection = (): string => core.selectionText(true);

  const hasSelection = (): boolean => selection().length > 0;

  const selectAll = (): void => {
    clearPrimedCopy();

    const range = core.selectAll();

    selectionAnchor = Option.map(range, (held) => held.start);
    selectionEnd = Option.flatMap(range, (held) =>
      core.screenToViewport(held.end)
    );
    selectionMode = "cell";
    selectionBase = Option.none();
    setAutoscroll(0);
    selectionChanged();
  };

  const beginSelection = (
    pointer: { readonly clientX: number; readonly clientY: number },
    clickCount: number
  ): void => {
    const cell = cellAt(pointer.clientX, pointer.clientY);

    selectionMoved = false;
    selectionMode = "cell";

    if (clickCount >= 3) {
      selectionMode = "line";
    } else if (clickCount === 2) {
      selectionMode = "word";
    }

    const range =
      selectionMode === "line"
        ? core.selectLine(cell.x, cell.y)
        : Option.filter(
            core.selectWord(cell.x, cell.y),
            () => selectionMode === "word"
          );

    Option.match(range, {
      onSome: (held) => {
        selectionBase = Option.some(held.screen);
        selectionEnd = Option.some(held.viewport.end);
        selectionAnchor = Option.some(held.screen.start);
        notifySelection();
      },
      onNone: () => {
        selectionMode = "cell";
        selectionBase = Option.none();
        selectionEnd = Option.some(cell);

        const screen = core.viewportToScreen(cell);

        selectionAnchor = screen;
        Option.match(screen, {
          onSome: (point) => {
            core.setSelection(point, point, 2);
          },
          onNone: () => {
            core.setSelection(cell, cell, 1);
          },
        });
      },
    });
    forceFull = true;
    requestRenderLater();
  };

  const extendSelectionTo = (clientX: number, clientY: number): void => {
    if (Option.isNone(selectionAnchor)) {
      return;
    }

    const held = selectionAnchor.value;
    const anchorNow = Option.map(core.selectionRange(), (range) => range.start);

    if (Option.isNone(anchorNow)) {
      return;
    }

    const rowDelta = anchorNow.value.y - held.y;

    if (rowDelta !== 0) {
      selectionBase = Option.map(selectionBase, ({ start, end }) => ({
        start: { x: start.x, y: start.y + rowDelta },
        end: { x: end.x, y: end.y + rowDelta },
      }));
    }

    const cell = cellAt(clientX, clientY);

    selectionMoved = true;
    selectionEnd = Option.some(cell);

    const range =
      selectionMode === "line"
        ? core.selectLine(cell.x, cell.y)
        : Option.filter(
            core.selectWord(cell.x, cell.y),
            () => selectionMode === "word"
          );
    const cellScreen = core.viewportToScreen(cell);

    if (Option.isNone(cellScreen)) {
      return;
    }

    const point = cellScreen.value;
    const beforeBase = Option.exists(
      selectionBase,
      (base) =>
        point.y < base.start.y ||
        (point.y === base.start.y && point.x < base.start.x)
    );
    const anchor = Option.match(selectionBase, {
      onNone: () => anchorNow.value,
      onSome: (base) => (beforeBase ? base.end : base.start),
    });
    const end = Option.match(range, {
      onNone: () => point,
      onSome: (found) => (beforeBase ? found.screen.start : found.screen.end),
    });

    selectionAnchor = Option.some(anchor);
    core.setSelection(anchor, end, 2);
    selectionChanged();
  };

  late.extendSelectionTo = extendSelectionTo;

  const sendMouse = (
    action: "press" | "release" | "motion",
    button: Option.Option<number>,
    event: MouseEvent
  ): void => {
    const bounds = canvas.getBoundingClientRect();
    const report = core.encodeMouse({
      action,
      button,
      mods: pointerMods(event),
      x: Math.max(0, event.clientX - bounds.left),
      y: Math.max(0, event.clientY - bounds.top),
      screenWidth: bounds.width,
      screenHeight: bounds.height,
      cellWidth: metrics.width,
      cellHeight: metrics.height,
      paddingLeft: CONTENT_PADDING,
      paddingRight: CONTENT_PADDING,
      paddingTop: originY,
      paddingBottom: Math.max(
        0,
        bounds.height - originY - rows * metrics.height
      ),
      anyButtonPressed: event.buttons !== 0,
    });
    const resolved = nextMotion(action, report, lastMotion);

    lastMotion = resolved.motion;

    if (resolved.send && !report.binary) {
      options.onData(report.data);
    }
  };

  const syncMouseTracking = (): boolean => {
    const tracking = core.isMouseAnyEventTracking();

    if (tracking !== anyEventTracking) {
      lastMotion = Option.none();
    }

    anyEventTracking = tracking;

    return tracking;
  };

  const focus = (): void => {
    if (!disposed) {
      input.focus({ preventScroll: true });
    }
  };

  const sendPaste = (text: string): void => {
    if (text.length > 0) {
      const encoded = core.encodePaste(text);

      if (encoded.length > 0) {
        options.onData(encoded);
      }
    }
  };

  const pasteSelection = (): void => {
    const text = selection();

    if (text !== "") {
      pasteToken += 1;
      sendPaste(text);
    }
  };

  const scrollRows = (count: number, event: MouseEvent): void => {
    if (count === 0) {
      return;
    }

    if (reportsMouse(core.isMouseTracking(), event)) {
      const button = Option.some(count < 0 ? 4 : 5);

      for (let step = 0; step < Math.abs(count); step += 1) {
        sendMouse("press", button, event);
      }

      return;
    }

    if (core.isAlternateScreen()) {
      options.onData(wheelArrows(count, core.isApplicationCursorKeys()));

      return;
    }

    scrollViewport(count);
  };

  const copyUnclaimed = async (text: string, token: number): Promise<void> => {
    await Promise.resolve();

    if (disposed || copyToken !== token) {
      return;
    }

    const wrote = await writeClipboard(text);

    if (disposed || copyToken !== token) {
      return;
    }

    if (wrote && clearAfterCopy) {
      clearSelection();
    }

    clearAfterCopy = false;
  };

  const copyShortcut = (event: KeyboardEvent): void => {
    const text = selection();

    primeCopy(text);

    if (event.shiftKey || event.key.toLowerCase() === "insert") {
      event.preventDefault();
      // eslint-disable-next-line typescript/no-deprecated
      document.execCommand("copy");

      return;
    }

    clearAfterCopy = !event.shiftKey && !options.apple;
    copyToken += 1;

    const token = copyToken;

    void copyUnclaimed(text, token);
  };

  const pasteRead = async (
    gesture: { readonly code: string; readText: string },
    token: number
  ): Promise<void> => {
    const text = await readClipboard();

    if (Option.isNone(text) || disposed || pasteToken !== token) {
      return;
    }

    pasteToken += 1;

    if (Option.contains(pasteGesture, gesture)) {
      gesture.readText = text.value;
    }

    sendPaste(text.value);
  };

  const pasteShortcut = (event: KeyboardEvent): void => {
    const gesture = { code: event.code, readText: "" };

    pasteGesture = Option.some(gesture);
    pasteToken += 1;

    const token = pasteToken;

    void pasteRead(gesture, token);
  };

  const historyKey = (event: KeyboardEvent, primary: boolean): boolean => {
    const pageHistory =
      event.shiftKey &&
      !event.altKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      (event.key === "PageUp" || event.key === "PageDown");
    const jumpHistory =
      event.shiftKey &&
      !event.altKey &&
      primary &&
      (event.key === "Home" || event.key === "End");

    if ((!pageHistory && !jumpHistory) || core.isAlternateScreen()) {
      return false;
    }

    return Option.match(readScrollbar(), {
      onNone: () => false,
      onSome: (state) => {
        event.preventDefault();
        event.stopPropagation();

        const page = Math.max(1, state.len) * (event.key === "PageUp" ? -1 : 1);
        const jump =
          event.key === "Home"
            ? -state.offset
            : state.total - state.len - state.offset;

        scrollViewport(jumpHistory ? jump : page);

        return true;
      },
    });
  };

  const shortcutKey = (event: KeyboardEvent): boolean => {
    const primary = options.apple
      ? event.metaKey && !event.ctrlKey
      : event.ctrlKey && !event.metaKey;
    const selectAllKey =
      keyNamesOf(event).has("a") &&
      primary &&
      !event.altKey &&
      (options.apple ? !event.shiftKey : event.shiftKey);

    if (selectAllKey) {
      event.preventDefault();
      event.stopPropagation();
      selectAll();

      return true;
    }

    if (historyKey(event, primary)) {
      return true;
    }

    if (isCopyShortcut(event, options.apple) && hasSelection()) {
      copyShortcut(event);

      return true;
    }

    const copyChord =
      primary &&
      !event.altKey &&
      (options.apple
        ? !event.shiftKey
        : event.shiftKey || event.key.toLowerCase() === "insert");

    if (copyChord && isCopyShortcut(event, options.apple)) {
      event.preventDefault();
      event.stopPropagation();

      return true;
    }

    if (isPasteShortcut(event, options.apple)) {
      pasteShortcut(event);

      return true;
    }

    return false;
  };

  const onKeyDown = (event: KeyboardEvent): void => {
    if (!event.repeat) {
      encodedKeys.delete(event.code);
    }

    const altGraphText =
      event.getModifierState("AltGraph") && isOneCharacter(event.key);

    if (
      altGraphText ||
      !options.beforeKey(event) ||
      isCompositionKey(event, composing)
    ) {
      return;
    }

    if (shortcutKey(event)) {
      return;
    }

    clearPrimedCopy();

    const data = core.encodeKey(event, "press", {
      apple: options.apple,
      layout: keyboardLayout(),
    });

    if (data.length === 0) {
      return;
    }

    encodedKeys.add(event.code);
    event.preventDefault();
    event.stopPropagation();
    options.onData(data);
  };

  const onKeyUp = (event: KeyboardEvent): void => {
    if (
      Option.exists(pasteGesture, (gesture) => gesture.code === event.code) ||
      event.key === "Meta" ||
      event.key === "Control" ||
      event.key === "Shift"
    ) {
      pasteGesture = Option.none();
    }

    if (!encodedKeys.delete(event.code) || isCompositionKey(event, composing)) {
      return;
    }

    const data = core.encodeKey(event, "release", {
      apple: options.apple,
      layout: keyboardLayout(),
    });

    if (data.length > 0) {
      event.preventDefault();
      event.stopPropagation();
      options.onData(data);
    }
  };

  const onWindowKeyUp = (event: KeyboardEvent): void => {
    if (!event.composedPath().includes(input)) {
      encodedKeys.delete(event.code);
    }
  };

  const onWindowKeyDown = (event: KeyboardEvent): void => {
    if (!event.repeat) {
      encodedKeys.delete(event.code);
    }
  };

  const setFocused = (next: boolean): void => {
    if (focused === next) {
      return;
    }

    focused = next;

    const data = core.encodeFocus(next);

    if (data.length > 0) {
      options.onData(data);
    }
  };

  const onFocus = (): void => {
    setFocused(true);
    cursorOn = true;
    requestRenderLater();
  };

  const onBlur = (): void => {
    setFocused(false);
    pasteGesture = Option.none();
    refreshHoveredLink(requestRenderLater);
    cursorOn = true;
    requestRenderLater();
  };

  const onCopy = (event: ClipboardEvent): void => {
    const text = hasSelection() ? selection() : input.value;

    primeCopy(text);

    if (text === "" || event.clipboardData === null) {
      return;
    }

    event.clipboardData.setData("text/plain", text);
    event.preventDefault();
    copyToken += 1;

    if (clearAfterCopy) {
      clearAfterCopy = false;
      clearSelection();
    }
  };

  const onPaste = (event: ClipboardEvent): void => {
    event.preventDefault();

    const text = event.clipboardData?.getData("text/plain") ?? "";

    if (text === "") {
      return;
    }

    if (Option.exists(pasteGesture, (gesture) => gesture.readText === text)) {
      pasteGesture = Option.none();

      return;
    }

    pasteToken += 1;
    sendPaste(text);
  };

  const clearCompositionEcho = (): void => {
    compositionTimer = clearTimer(compositionTimer);
    compositionEcho = Option.none();
  };

  const onCompositionStart = (): void => {
    clearPrimedCopy();
    clearCompositionEcho();
    composing = true;
  };

  const onCompositionEnd = (event: CompositionEvent): void => {
    composing = false;

    const data = input.value || event.data;

    if (data.length > 0) {
      options.onData(data);
    }

    input.value = "";
    compositionEcho = Option.some(data);
    compositionTimer = window.setTimeout(() => {
      compositionEcho = Option.none();
      compositionTimer = 0;
    }, COMPOSITION_ECHO_WINDOW);
  };

  const onInput = (event: Event): void => {
    const typed = event instanceof InputEvent ? event : undefined;

    if (composing || typed?.isComposing === true) {
      return;
    }

    const data = input.value || (typed?.data ?? "");

    if (
      Option.contains(compositionEcho, data) &&
      typed !== undefined &&
      isCompositionCommit(typed)
    ) {
      clearCompositionEcho();
      input.value = "";

      return;
    }

    clearCompositionEcho();

    if (data.length > 0) {
      options.onData(data);
    }

    input.value = "";
  };

  const recordClick = (event: PointerEvent): number => {
    const next = nextClick(clicks, event);

    clicks = Option.some(next);

    return next.count;
  };

  const onPointerDown = (event: PointerEvent): void => {
    if (event.pointerType === "touch") {
      event.preventDefault();

      if (!event.isPrimary || Option.isSome(touch)) {
        return;
      }

      touch = Option.some({
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        lastY: event.clientY,
        remainder: 0,
        moved: false,
      });
      hoverPointer = Option.none();
      setHoveredLink(Option.none(), requestRenderLater);
      canvas.setPointerCapture(event.pointerId);

      return;
    }

    focus();

    if (reportsMouse(core.isMouseTracking(), event)) {
      const button = mouseButtonOf(event.button);

      if (Option.isNone(button)) {
        return;
      }

      event.preventDefault();
      event.stopPropagation();
      hoverPointer = Option.none();
      setHoveredLink(Option.none(), requestRenderLater);
      canvas.style.cursor = "default";
      reportingPointer = Option.some(event.pointerId);
      reportingButton = button;
      sendMouse("press", button, event);
      canvas.setPointerCapture(event.pointerId);

      return;
    }

    if (event.button === 1 && options.middleClickPaste) {
      pasteSelection();

      return;
    }

    if (!isPrimaryPress(event, options.apple)) {
      return;
    }

    const count = recordClick(event);
    const link = findLinkAt(event.clientX, event.clientY);

    if (Option.isSome(link) && !event.shiftKey && count === 1) {
      event.preventDefault();
      event.stopPropagation();
      linkPress = Option.some({
        pointerId: event.pointerId,
        link: link.value,
        x: event.clientX,
        y: event.clientY,
        clicks: count,
      });
      canvas.setPointerCapture(event.pointerId);

      return;
    }

    hoverPointer = Option.none();
    setHoveredLink(Option.none(), requestRenderLater);
    beginSelection(event, count);
    canvas.setPointerCapture(event.pointerId);
  };

  const onTouchMove = (event: PointerEvent): void => {
    Option.map(
      Option.filter(touch, (held) => held.pointerId === event.pointerId),
      (held) => {
        event.preventDefault();
        held.moved ||=
          Math.hypot(event.clientX - held.startX, event.clientY - held.startY) >
          DRAG_THRESHOLD;

        if (!held.moved) {
          return;
        }

        const delta = wheelDeltaRows(
          { deltaY: held.lastY - event.clientY, deltaMode: 0 },
          metrics.height,
          rows,
          held.remainder
        );

        held.lastY = event.clientY;
        held.remainder = delta.remainder;
        scrollRows(delta.rows, event);
      }
    );
  };

  const onPointerMove = (event: PointerEvent): void => {
    if (event.pointerType === "touch") {
      onTouchMove(event);

      return;
    }

    if (
      Option.exists(linkPress, (held) => held.pointerId === event.pointerId)
    ) {
      const held = Option.getOrThrow(linkPress);

      if (
        Math.hypot(event.clientX - held.x, event.clientY - held.y) <=
        DRAG_THRESHOLD
      ) {
        return;
      }

      linkPress = Option.none();
      hoverPointer = Option.none();
      setHoveredLink(Option.none(), requestRenderLater);
      beginSelection({ clientX: held.x, clientY: held.y }, held.clicks);
    }

    const tracking = syncMouseTracking();

    if (
      Option.contains(reportingPointer, event.pointerId) ||
      reportsMouse(tracking, event)
    ) {
      event.preventDefault();
      hoverPointer = Option.some({ x: event.clientX, y: event.clientY });
      setHoveredLink(Option.none(), requestRenderLater);
      canvas.style.cursor = "default";
      sendMouse("motion", heldButtonOf(event.buttons), event);

      return;
    }

    lastMotion = Option.none();

    if (
      Option.isNone(selectionAnchor) ||
      !canvas.hasPointerCapture(event.pointerId)
    ) {
      hoverPointer = Option.some({ x: event.clientX, y: event.clientY });
      refreshHoveredLink(requestRenderLater);

      return;
    }

    hoverPointer = Option.none();
    setHoveredLink(Option.none(), requestRenderLater);
    selectionPointer = Option.some({ x: event.clientX, y: event.clientY });

    const bounds = canvas.getBoundingClientRect();

    setAutoscroll(
      autoscrollRows(
        event.clientY,
        Math.max(bounds.top, 0) + CONTENT_PADDING,
        Math.min(bounds.bottom, globalThis.innerHeight) - CONTENT_PADDING
      )
    );

    const cell = cellAt(event.clientX, event.clientY);

    if (
      Option.exists(
        selectionEnd,
        (held) => held.x === cell.x && held.y === cell.y
      )
    ) {
      return;
    }

    extendSelectionTo(event.clientX, event.clientY);
  };

  const onPointerLeave = (): void => {
    lastMotion = Option.none();
    hoverPointer = Option.none();
    setHoveredLink(Option.none(), requestRenderLater);
  };

  const release = (pointerId: number): void => {
    if (canvas.hasPointerCapture(pointerId)) {
      canvas.releasePointerCapture(pointerId);
    }
  };

  const onTouchEnd = (event: PointerEvent): void => {
    Option.map(
      Option.filter(touch, (held) => held.pointerId === event.pointerId),
      (held) => {
        touch = Option.none();
        event.preventDefault();
        release(event.pointerId);

        if (event.type === "pointercancel" || held.moved) {
          return;
        }

        focus();

        if (reportsMouse(core.isMouseTracking(), event)) {
          sendMouse("press", Option.some(1), event);
          sendMouse("release", Option.some(1), event);

          return;
        }

        Option.match(findLinkAt(event.clientX, event.clientY), {
          onSome: (link) => {
            options.onLinkActivate(link.text);
          },
          onNone: () => {
            if (hasSelection()) {
              clearSelection();
            }
          },
        });
      }
    );
  };

  const onPointerUp = (event: PointerEvent): void => {
    if (event.pointerType === "touch") {
      onTouchEnd(event);

      return;
    }

    setAutoscroll(0);

    if (
      Option.exists(linkPress, (held) => held.pointerId === event.pointerId)
    ) {
      const held = Option.getOrThrow(linkPress);

      event.preventDefault();
      event.stopPropagation();
      linkPress = Option.none();
      release(event.pointerId);

      if (
        event.type !== "pointercancel" &&
        sameLink(
          Option.some(held.link),
          findLinkAt(event.clientX, event.clientY)
        )
      ) {
        options.onLinkActivate(held.link.text);
      }

      return;
    }

    if (Option.contains(reportingPointer, event.pointerId)) {
      event.preventDefault();
      event.stopPropagation();
      sendMouse("release", reportingButton, event);
      reportingPointer = Option.none();
      reportingButton = Option.none();
      release(event.pointerId);
      hoverPointer =
        event.type === "pointercancel"
          ? Option.none()
          : Option.some({ x: event.clientX, y: event.clientY });
      refreshHoveredLink(requestRenderLater);

      return;
    }

    release(event.pointerId);

    if (event.button === 1 && options.middleClickPaste) {
      event.preventDefault();

      return;
    }

    if (!isPrimaryPress(event, options.apple)) {
      return;
    }

    if (!selectionMoved && selectionMode === "cell") {
      clearSelection();

      return;
    }

    notifySelection();
  };

  const onWheel = (event: WheelEvent): void => {
    if (event.deltaY === 0) {
      return;
    }

    event.preventDefault();

    const delta = wheelDeltaRows(event, metrics.height, rows, wheelRemainder);

    wheelRemainder = delta.remainder;
    scrollRows(delta.rows, event);
  };

  const onMouseDown = (event: MouseEvent): void => {
    if (
      event.button === 0 ||
      (event.button === 1 && options.middleClickPaste)
    ) {
      event.preventDefault();
    }

    focus();
  };

  const onMouseUp = (event: MouseEvent): void => {
    if (event.button === 1 && options.middleClickPaste) {
      event.preventDefault();
    }
  };

  const onContextMenu = (event: MouseEvent): void => {
    if (reportsMouse(core.isMouseTracking(), event)) {
      event.preventDefault();
    }
  };

  const scrollbarToPointer = (clientY: number, bounds: DOMRect): void => {
    Option.map(scrollbarState, (state) => {
      scrollViewport(
        scrollbarOffsetAt(
          state,
          bounds.height,
          clientY - bounds.top,
          scrollbarGrab
        ) - state.offset
      );
    });
  };

  const onScrollbarPointerDown = (event: PointerEvent): void => {
    if (event.button !== 0) {
      return;
    }

    const bounds = scrollbar.getBoundingClientRect();
    const geometry = Option.flatMap(readScrollbar(), (state) =>
      scrollbarGeometry(state, bounds.height)
    );

    Option.map(geometry, (shape) => {
      event.preventDefault();
      event.stopPropagation();
      scrollbarPointer = Option.some(event.pointerId);
      scrollbarGrab =
        event.target === thumb
          ? event.clientY - bounds.top - shape.thumbTop
          : shape.thumbHeight / 2;
      scrollbar.setPointerCapture(event.pointerId);
      scrollbarToPointer(event.clientY, bounds);
    });
  };

  const onScrollbarPointerMove = (event: PointerEvent): void => {
    if (Option.contains(scrollbarPointer, event.pointerId)) {
      event.preventDefault();
      scrollbarToPointer(event.clientY, scrollbar.getBoundingClientRect());
    }
  };

  const onScrollbarPointerUp = (event: PointerEvent): void => {
    if (!Option.contains(scrollbarPointer, event.pointerId)) {
      return;
    }

    event.preventDefault();
    scrollbarPointer = Option.none();

    if (scrollbar.hasPointerCapture(event.pointerId)) {
      scrollbar.releasePointerCapture(event.pointerId);
    }
  };

  const SCROLLBAR_STEPS: Readonly<
    Record<string, (state: Scrollbar) => number>
  > = {
    ArrowUp: () => -1,
    ArrowDown: () => 1,
    PageUp: (state) => -Math.max(1, state.len),
    PageDown: (state) => Math.max(1, state.len),
    Home: (state) => -state.offset,
    End: (state) => state.total - state.len - state.offset,
  };

  const onScrollbarKeyDown = (event: KeyboardEvent): void => {
    const step = SCROLLBAR_STEPS[event.key];

    if (step === undefined) {
      return;
    }

    Option.map(readScrollbar(), (state) => {
      event.preventDefault();
      event.stopPropagation();
      scrollViewport(step(state));
    });
  };

  const onWindowPointerRelease = (): void => {
    if (disposed || resizeTimer === 0) {
      return;
    }

    fit();

    if (resizeTimer !== 0) {
      resizeTimer = clearTimer(resizeTimer);
      options.onResize(Option.some(measured));
    }
  };

  const onReducedMotionChange = (): void => {
    cursorOn = true;
    requestRenderLater();
  };

  const onRatioChange = (): void => {
    late.watchRatio();
    fit();
  };

  const watchRatio = (): void => {
    Option.map(ratioMedia, (media) => {
      media.removeEventListener("change", onRatioChange);
    });
    ratioMedia = Option.fromNullishOr(
      globalThis.matchMedia(
        `(resolution: ${String(globalThis.devicePixelRatio)}dppx)`
      )
    );
    Option.map(ratioMedia, (media) => {
      media.addEventListener("change", onRatioChange);
    });
  };

  late.watchRatio = watchRatio;

  const events = new AbortController();
  const listen = <K extends keyof HTMLElementEventMap>(
    target: HTMLElement,
    name: K,
    react: (event: HTMLElementEventMap[K]) => void,
    passive = true
  ) => {
    target.addEventListener(name, react, { signal: events.signal, passive });
  };
  const listenWindow = <K extends keyof WindowEventMap>(
    name: K,
    react: (event: WindowEventMap[K]) => void,
    capture = false
  ) => {
    globalThis.addEventListener(name, react, {
      signal: events.signal,
      capture,
    });
  };

  listen(input, "keydown", onKeyDown, false);
  listen(input, "keyup", onKeyUp, false);
  listenWindow("keyup", onWindowKeyUp, true);
  listenWindow("keydown", onWindowKeyDown, true);
  listen(input, "focus", onFocus);
  listen(input, "blur", onBlur);
  listen(input, "input", onInput);
  listen(input, "paste", onPaste, false);
  listen(input, "copy", onCopy, false);
  listen(input, "compositionstart", onCompositionStart);
  listen(input, "compositionend", onCompositionEnd);
  listen(canvas, "pointerdown", onPointerDown, false);
  listen(canvas, "pointermove", onPointerMove, false);
  listen(canvas, "pointerleave", onPointerLeave);
  listen(canvas, "pointerup", onPointerUp, false);
  listen(canvas, "pointercancel", onPointerUp, false);
  listen(canvas, "wheel", onWheel, false);
  listen(canvas, "mousedown", onMouseDown, false);
  listen(canvas, "mouseup", onMouseUp, false);
  listen(canvas, "contextmenu", onContextMenu, false);
  listen(scrollbar, "wheel", onWheel, false);
  listen(scrollbar, "pointerdown", onScrollbarPointerDown, false);
  listen(scrollbar, "pointermove", onScrollbarPointerMove, false);
  listen(scrollbar, "pointerup", onScrollbarPointerUp, false);
  listen(scrollbar, "pointercancel", onScrollbarPointerUp, false);
  listen(scrollbar, "keydown", onScrollbarKeyDown, false);
  listenWindow("pointerup", onWindowPointerRelease);
  listenWindow("pointercancel", onWindowPointerRelease);
  document.fonts.addEventListener("loadingdone", onFontsLoaded, {
    signal: events.signal,
  });
  Option.map(reducedMotion, (media) => {
    media.addEventListener("change", onReducedMotionChange, {
      signal: events.signal,
    });
  });
  watchRatio();

  const resizes = new ResizeObserver(() => {
    fit();
  });

  resizes.observe(mount);

  const afterWrite = (): void => {
    syncMouseTracking();
    cursorOn = true;
    scrollbarDirty = true;
    requestRenderLater();
  };

  const dispose = (): void => {
    if (disposed) {
      return;
    }

    disposed = true;
    events.abort();
    resizes.disconnect();
    Option.map(ratioMedia, (media) => {
      media.removeEventListener("change", onRatioChange);
    });
    setAutoscroll(0);
    compositionTimer = clearTimer(compositionTimer);

    if (resizeTimer !== 0) {
      resizeTimer = clearTimer(resizeTimer);
      options.onResize(Option.some(measured));
    }

    cancelRender();
    core.dispose();
    canvas.remove();
    input.remove();
    scrollbar.remove();
  };

  fit();

  return {
    write: (data) => {
      if (disposed) {
        return;
      }

      core.write(
        data,
        synchronizedTimer === 0
          ? Option.none()
          : Option.some(cancelSynchronized)
      );
      afterWrite();
    },
    resetAndWrite: (data) => {
      if (disposed) {
        return;
      }

      cancelSynchronized();
      lastMotion = Option.none();
      core.resetAndWrite(data);
      forceFull = true;
      afterWrite();
    },
    restore: (snapshot) => {
      if (disposed) {
        return false;
      }

      cancelSynchronized();
      lastMotion = Option.none();

      const restored = core.restore(snapshot);

      if (restored) {
        core.resize(cols, rows, metrics.width, metrics.height);
        forceFull = true;
        afterWrite();
      }

      return restored;
    },
    setTheme: (next) => {
      if (disposed) {
        return;
      }

      theme = next;
      core.setTheme(next);
      forceFull = true;
      requestRenderLater();
    },
    setFont,
    setSharedGrid: (grid) => {
      if (disposed) {
        return;
      }

      const unchanged = Option.match(grid, {
        onNone: () => Option.isNone(shared),
        onSome: (next) =>
          Option.exists(
            shared,
            (held) => held.cols === next.cols && held.rows === next.rows
          ),
      });

      if (unchanged) {
        return;
      }

      shared = grid;

      if (hasSize && applyGrid()) {
        requestRenderLater();
      }
    },
    measuredSize: () => (measuredOnce ? Option.some(measured) : Option.none()),
    resendSize: () => {
      resizeNotified = false;
      fit();
    },
    focus,
    hasSelection,
    selection,
    selectAll,
    clearSelection,
    scrollToBottom: () => {
      core.scrollToBottom();
      forceFull = true;
      scrollbarDirty = true;
      requestRenderLater();
    },
    dispose,
  };
};

export const openGhosttySurface = (
  mount: HTMLElement,
  options: SurfaceOptions
): Effect.Effect<GhosttySurface, GhosttyUnavailable> =>
  Effect.gen(function* () {
    const parts = yield* Effect.fromOption(partsOf(mount)).pipe(
      Effect.mapError(
        (cause) => new GhosttyUnavailable({ reason: "canvas", cause })
      )
    );
    const fontSize = terminalFontSize(options.font.size);
    const candidate = fontStackOf(
      options.font.family,
      options.font.appCodeFont
    );

    yield* Effect.promise(async () => {
      await loadFontStack(document.fonts, candidate, fontSize);
    });

    const fontStack =
      options.font.family.trim() === "" ||
      isMonospaceStack(parts.context, candidate)
        ? candidate
        : fontStackOf("", options.font.appCodeFont);
    const metrics = measureCell(parts.context, fontSize, fontStack);
    const grid = gridSizeOf(
      mount.clientWidth,
      mount.clientHeight,
      metrics,
      CONTENT_PADDING
    );
    const runtime = yield* ghosttyRuntime;
    const core = makeGhosttyCore(runtime, {
      cols: grid.cols,
      rows: grid.rows,
      cellWidth: metrics.width,
      cellHeight: metrics.height,
      theme: options.theme,
      onReply: options.onReply,
    });

    return surfaceOf(parts, core, { metrics, fontStack, fontSize }, options);
  });
