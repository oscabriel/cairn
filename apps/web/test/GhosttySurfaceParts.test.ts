import { assert, describe, it } from "@effect/vitest";
import { Effect, Option } from "effect";

import { NO_MOUSE_REPORT } from "../src/features/thread/terminal/ghostty/GhosttyCore.ts";
import { POWERLINE_SHAPES } from "../src/features/thread/terminal/ghostty/GhosttyRenderer.ts";
import {
  autoscrollRows,
  contentOriginY,
  heldButtonOf,
  isCopyShortcut,
  isPasteShortcut,
  mouseButtonOf,
  nextClick,
  nextMotion,
  scrollbarGeometry,
  scrollbarOffsetAt,
  terminalFontSize,
  wheelArrows,
  wheelDeltaRows,
} from "../src/features/thread/terminal/ghostty/GhosttySurface.ts";
import type { ScrollbarGeometry } from "../src/features/thread/terminal/ghostty/GhosttySurface.ts";
import {
  canvasFamilies,
  fontStackOf,
  needsSymbols,
} from "../src/features/thread/terminal/ghostty/TerminalFonts.ts";
import {
  extractUrls,
  linkAt,
  trimLinkTail,
} from "../src/features/thread/terminal/ghostty/TerminalLinks.ts";
import type { TerminalLink } from "../src/features/thread/terminal/ghostty/TerminalLinks.ts";
import {
  isDarkColor,
  rgbOfHex,
} from "../src/features/thread/terminal/TerminalMount.ts";
import { coreOf, loadRuntime } from "./GhosttyKit.ts";

const keyFacts = (
  key: string,
  code: string,
  mods: {
    readonly ctrl?: boolean;
    readonly shift?: boolean;
    readonly alt?: boolean;
    readonly meta?: boolean;
  } = {}
) => ({
  key,
  code,
  ctrlKey: mods.ctrl ?? false,
  shiftKey: mods.shift ?? false,
  altKey: mods.alt ?? false,
  metaKey: mods.meta ?? false,
});

describe("the terminal's clipboard shortcuts", () => {
  it("copies and pastes with the platform's chords, leaving Ctrl+C to the shell elsewhere", () => {
    assert.deepStrictEqual(
      {
        linuxCopy: [
          isCopyShortcut(
            keyFacts("C", "KeyC", { ctrl: true, shift: true }),
            false
          ),
          isCopyShortcut(keyFacts("c", "KeyC", { ctrl: true }), false),
          isCopyShortcut(keyFacts("Insert", "Insert", { ctrl: true }), false),
        ],
        appleCopy: [
          isCopyShortcut(keyFacts("c", "KeyC", { meta: true }), true),
          isCopyShortcut(keyFacts("c", "KeyC", { ctrl: true }), true),
        ],
        linuxPaste: [
          isPasteShortcut(
            keyFacts("V", "KeyV", { ctrl: true, shift: true }),
            false
          ),
          isPasteShortcut(keyFacts("v", "KeyV", { ctrl: true }), false),
          isPasteShortcut(keyFacts("Insert", "Insert", { shift: true }), false),
        ],
        applePaste: isPasteShortcut(
          keyFacts("v", "KeyV", { meta: true }),
          true
        ),
      },
      {
        linuxCopy: [true, true, true],
        appleCopy: [true, false],
        linuxPaste: [true, false, true],
        applePaste: true,
      }
    );
  });
});

describe("the terminal's scrolling", () => {
  it("sizes and places the scrollbar thumb, and maps a drag back to an offset", () => {
    const state = { total: 100, len: 20, offset: 40 };

    assert.deepStrictEqual(
      {
        nothingToScroll: scrollbarGeometry(
          { total: 20, len: 20, offset: 0 },
          200
        ),
        geometry: scrollbarGeometry(state, 200),
        tinyThumb: Option.map(
          scrollbarGeometry({ total: 10_000, len: 20, offset: 0 }, 200),
          (shape) => shape.thumbHeight
        ),
        dragTop: scrollbarOffsetAt(state, 200, 0, 0),
        dragBottom: scrollbarOffsetAt(state, 200, 500, 0),
      },
      {
        nothingToScroll: Option.none<ScrollbarGeometry>(),
        geometry: Option.some({ thumbHeight: 40, thumbTop: 80, maxOffset: 80 }),
        tinyThumb: Option.some(18),
        dragTop: 0,
        dragBottom: 80,
      }
    );
  });

  it("turns wheel motion into whole rows, keeping the remainder", () => {
    const first = wheelDeltaRows({ deltaY: 24, deltaMode: 0 }, 16, 30, 0);
    const second = wheelDeltaRows(
      { deltaY: 8, deltaMode: 0 },
      16,
      30,
      first.remainder
    );

    assert.deepStrictEqual(
      {
        first,
        second,
        lines: wheelDeltaRows({ deltaY: -3, deltaMode: 1 }, 16, 30, 0).rows,
        page: wheelDeltaRows({ deltaY: 1, deltaMode: 2 }, 16, 30, 0).rows,
      },
      {
        first: { rows: 1, remainder: 0.5 },
        second: { rows: 1, remainder: 0 },
        lines: -3,
        page: 30,
      }
    );
  });

  it("sends arrows for the wheel on the alternate screen", () => {
    assert.deepStrictEqual(
      [wheelArrows(-2, false), wheelArrows(1, true), wheelArrows(0, false)],
      ["\u001B[A\u001B[A", "\u001BOB", ""]
    );
  });

  it("anchors a short screen to the bottom once history exists", () => {
    assert.deepStrictEqual(
      [contentOriginY(300, 10, 16, false), contentOriginY(300, 10, 16, true)],
      [4, 4 + 300 - 8 - 160]
    );
  });

  it("scrolls faster the further a selection drags past the edge", () => {
    assert.deepStrictEqual(
      [
        autoscrollRows(150, 100, 200),
        autoscrollRows(90, 100, 200),
        autoscrollRows(500, 100, 200),
      ],
      [0, -4, 15]
    );
  });
});

describe("the terminal's pointer", () => {
  it("counts double and triple clicks close in time and place", () => {
    const first = nextClick(Option.none(), {
      clientX: 10,
      clientY: 10,
      timeStamp: 0,
    });
    const second = nextClick(Option.some(first), {
      clientX: 11,
      clientY: 10,
      timeStamp: 200,
    });
    const third = nextClick(Option.some(second), {
      clientX: 11,
      clientY: 11,
      timeStamp: 400,
    });
    const late = nextClick(Option.some(third), {
      clientX: 11,
      clientY: 11,
      timeStamp: 2000,
    });

    assert.deepStrictEqual(
      [first.count, second.count, third.count, late.count],
      [1, 2, 3, 1]
    );
  });

  it("maps browser buttons to terminal buttons and skips repeated motion", () => {
    const report = { data: "\u001B[<32;1;1M", binary: false };

    assert.deepStrictEqual(
      {
        buttons: [0, 1, 2, 3, 4, 5].map(mouseButtonOf),
        held: [0, 1, 2, 4].map(heldButtonOf),
        firstMotion: nextMotion("motion", report, Option.none()).send,
        sameMotion: nextMotion("motion", report, Option.some(report)).send,
        empty: nextMotion("press", NO_MOUSE_REPORT, Option.none()).send,
      },
      {
        buttons: [
          Option.some(1),
          Option.some(3),
          Option.some(2),
          Option.some(4),
          Option.some(5),
          Option.none(),
        ],
        held: [Option.none(), Option.some(1), Option.some(2), Option.some(3)],
        firstMotion: true,
        sameMotion: false,
        empty: false,
      }
    );
  });
});

describe("the terminal's fonts", () => {
  it("builds a canvas font stack from a chosen font or the app's code font", () => {
    assert.deepStrictEqual(
      {
        families: canvasFamilies(
          'ui-monospace, "Iosevka Term", JetBrains Mono, Menlo, monospace'
        ),
        chosen: fontStackOf("Fira Code", "Menlo").startsWith('"Fira Code", '),
        fallback: fontStackOf("  ", "Menlo").startsWith("Menlo, "),
        symbols: fontStackOf("", "").includes('"Symbols Nerd Font Mono"'),
      },
      {
        families: '"Iosevka Term", "JetBrains Mono", Menlo',
        chosen: true,
        fallback: true,
        symbols: true,
      }
    );
  });

  it("asks for the symbols font only for prompt glyphs", () => {
    assert.deepStrictEqual(
      [needsSymbols("plain text"), needsSymbols("main "), needsSymbols("")],
      [false, true, true]
    );
  });

  it("draws every Powerline separator itself", () => {
    assert.deepStrictEqual(
      ["", "", "", ""].map((glyph) => POWERLINE_SHAPES.has(glyph)),
      [true, true, true, true]
    );
  });

  it("clamps the terminal text size", () => {
    assert.deepStrictEqual(
      [
        terminalFontSize(2),
        terminalFontSize(15.4),
        terminalFontSize(99),
        terminalFontSize(Number.NaN),
      ],
      [8, 15, 28, 13]
    );
  });
});

describe("the terminal's theme", () => {
  it("reads palette colors and tells a dark surface from a light one", () => {
    assert.deepStrictEqual(
      {
        red: rgbOfHex("#cd3131"),
        dark: isDarkColor({ r: 14, g: 18, b: 24 }),
        light: isDarkColor({ r: 250, g: 250, b: 250 }),
      },
      { red: { r: 205, g: 49, b: 49 }, dark: true, light: false }
    );
  });
});

describe("the terminal's links", () => {
  it("trims prose punctuation and unbalanced closers from a link", () => {
    assert.deepStrictEqual(
      [
        trimLinkTail("https://example.com/a."),
        trimLinkTail("https://example.com/a)"),
        trimLinkTail("https://en.wikipedia.org/wiki/A_(b)"),
        trimLinkTail("https://example.com/**"),
      ],
      [
        "https://example.com/a",
        "https://example.com/a",
        "https://en.wikipedia.org/wiki/A_(b)",
        "https://example.com/",
      ]
    );
  });

  it("finds only web links in a line", () => {
    assert.deepStrictEqual(
      extractUrls("see https://a.test/x, ftp://b.test and http://c.test.").map(
        (match) => match.text
      ),
      ["https://a.test/x", "http://c.test"]
    );
  });

  it.effect("finds a link under a cell, across a wrapped row", () =>
    Effect.gen(function* () {
      const runtime = yield* loadRuntime;
      const core = yield* coreOf(runtime, { cols: 12, rows: 3 });

      core.write("go https://example.com/x now", Option.none());

      const rows = core.frame().rowData;

      assert.deepStrictEqual(
        {
          onLink: Option.map(linkAt(rows, 1, 2), (link) => link.text),
          range: Option.map(linkAt(rows, 0, 5), (link) => link.range),
          beside: linkAt(rows, 0, 0),
        },
        {
          onLink: Option.some("https://example.com/x"),
          range: Option.some({ start: { x: 3, y: 0 }, end: { x: 11, y: 1 } }),
          beside: Option.none<TerminalLink>(),
        }
      );
    }).pipe(Effect.scoped)
  );
});
