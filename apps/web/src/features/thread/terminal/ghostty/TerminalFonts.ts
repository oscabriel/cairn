import { Option } from "effect";

import symbolsFontUrl from "./SymbolsNerdFontMono-Regular.woff2?url";

export const SYMBOLS_FAMILY = "Symbols Nerd Font Mono";

export const GLYPH_FALLBACKS = [
  `"${SYMBOLS_FAMILY}"`,
  '"Symbols Nerd Font"',
  '"JetBrainsMono Nerd Font"',
  '"FiraCode Nerd Font"',
  '"MesloLGS NF"',
  '"PowerlineSymbols"',
  "monospace",
].join(", ");

export const PLATFORM_MONOSPACE = [
  '"SF Mono"',
  '"SFMono-Regular"',
  "Menlo",
  "Consolas",
  '"Liberation Mono"',
].join(", ");

const GENERIC_FAMILIES = new Set([
  "monospace",
  "serif",
  "sans-serif",
  "cursive",
  "fantasy",
  "system-ui",
  "math",
  "emoji",
  "fangsong",
]);

const UNPARSEABLE_KEYWORDS = new Set([
  "ui-monospace",
  "ui-serif",
  "ui-sans-serif",
  "ui-rounded",
  "-apple-system",
  "blinkmacsystemfont",
]);

const QUOTED = /^(?<quote>["']).*\k<quote>$/u;

const IDENTIFIER = /^[A-Za-z][A-Za-z0-9-]*$/u;

export const canvasFamilies = (list: string): string =>
  list
    .split(",")
    .map((name) => name.trim())
    .filter(
      (name) =>
        name !== "" &&
        !UNPARSEABLE_KEYWORDS.has(name.toLowerCase()) &&
        !GENERIC_FAMILIES.has(name.toLowerCase())
    )
    .map((name) => {
      if (QUOTED.test(name)) {
        return name;
      }

      return IDENTIFIER.test(name) ? name : `"${name.replaceAll('"', "")}"`;
    })
    .join(", ");

export const fontStackOf = (custom: string, appCodeFont: string): string => {
  const chosen = canvasFamilies(custom);
  const base = chosen === "" ? canvasFamilies(appCodeFont) : chosen;

  return [base, PLATFORM_MONOSPACE, GLYPH_FALLBACKS]
    .filter((part) => part !== "")
    .join(", ");
};

const MONOSPACE_PROBES = ["i", "W", "m", "1", "."] as const;

export const isMonospaceStack = (
  context: CanvasRenderingContext2D,
  stack: string
): boolean => {
  context.font = `normal 400 32px ${stack}`;

  const advances = MONOSPACE_PROBES.map(
    (glyph) => context.measureText(glyph).width
  );
  const widest = Math.max(...advances);
  const narrowest = Math.min(...advances);

  return widest === 0 || widest - narrowest <= widest * 0.02;
};

const LOAD_SAMPLE = "iMW0@# .";

const LOAD_VARIANTS = [
  "normal 400",
  "normal 700",
  "italic 400",
  "italic 700",
] as const;

export const loadFontStack = async (
  fonts: FontFaceSet,
  stack: string,
  size: number
): Promise<void> => {
  await Promise.allSettled(
    LOAD_VARIANTS.map(
      async (variant) =>
        await fonts.load(`${variant} ${String(size)}px ${stack}`, LOAD_SAMPLE)
    )
  );
};

export const SYMBOL_RANGES: ReadonlyArray<readonly [number, number]> = [
  [0xe0_00, 0xf8_ff],
  [0xf_00_00, 0xf_ff_fd],
  [0x23_fb, 0x23_fe],
  [0x26_a1, 0x26_a1],
  [0x2b_58, 0x2b_58],
  [0x27_3c, 0x27_3c],
];

export const needsSymbols = (text: string): boolean => {
  for (const character of text) {
    const code = character.codePointAt(0) ?? 0;

    if (SYMBOL_RANGES.some(([low, high]) => code >= low && code <= high)) {
      return true;
    }
  }

  return false;
};

const unicodeRange = SYMBOL_RANGES.map(
  ([low, high]) =>
    `U+${low.toString(16).toUpperCase()}-${high.toString(16).toUpperCase()}`
).join(", ");

let symbols: Option.Option<Promise<boolean>> = Option.none();

const fetchSymbols = async (fonts: FontFaceSet): Promise<boolean> => {
  const face = new FontFace(SYMBOLS_FAMILY, `url(${symbolsFontUrl})`, {
    unicodeRange,
  });
  const loaded = await face
    .load()
    .then(Option.some<FontFace>)
    .catch(() => Option.none<FontFace>());

  return Option.match(loaded, {
    onNone: () => false,
    onSome: (ready) => {
      fonts.add(ready);

      return true;
    },
  });
};

export const loadSymbols = async (fonts: FontFaceSet): Promise<boolean> =>
  await Option.getOrElse(symbols, async () => {
    const pending = fetchSymbols(fonts);

    symbols = Option.some(pending);

    return await pending;
  });
