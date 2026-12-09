import { literalSpans } from "@cairn/domain/SkillMentions";
import { Option, Predicate } from "effect";

export interface MathSpan {
  readonly source: string;
  readonly tex: string;
  readonly display: boolean;
}

export type MathPart = string | MathSpan;

const MATH_FENCE = /(?:`{3,}|~{3,})[ \t]*math\b/u;

const FENCE = /^ {0,3}(?<marker>`{3,}|~{3,})/u;

const SENTINEL_OPEN = "";

const SENTINEL_CLOSE = "";

const SENTINEL = /(?<encoded>[^]*)/gu;

const ENCODED_BASE = 0xe1_00;

const ANY_CHAR = /[\s\S]/gu;

const DELIMITERS: ReadonlyArray<{
  readonly open: string;
  readonly close: string;
  readonly display: boolean;
}> = [
  { open: "$$", close: "$$", display: true },
  { open: "\\[", close: "\\]", display: true },
  { open: "\\(", close: "\\)", display: false },
  { open: "$", close: "$", display: false },
];

export const mayContainMath = (text: string): boolean =>
  text.includes("$") ||
  text.includes("\\(") ||
  text.includes("\\[") ||
  MATH_FENCE.test(text);

export const mathOfSource = (source: string): Option.Option<MathSpan> => {
  const delimiter = DELIMITERS.find(
    ({ open, close }) =>
      source.length >= open.length + close.length &&
      source.startsWith(open) &&
      source.endsWith(close)
  );

  if (delimiter === undefined) {
    return Option.none();
  }

  const tex = source
    .slice(delimiter.open.length, source.length - delimiter.close.length)
    .trim();

  return tex === ""
    ? Option.none()
    : Option.some({ source, tex, display: delimiter.display });
};

const uriEncoded = Option.liftThrowable((source: string) =>
  encodeURIComponent(source)
);

const shifted = (text: string, by: number): string =>
  text.replaceAll(ANY_CHAR, (char) =>
    String.fromCodePoint((char.codePointAt(0) ?? 0) + by)
  );

const encoded = (source: string): Option.Option<string> =>
  Option.map(
    uriEncoded(source),
    (ascii) => SENTINEL_OPEN + shifted(ascii, ENCODED_BASE) + SENTINEL_CLOSE
  );

const decoded = Option.liftThrowable((value: string) =>
  decodeURIComponent(shifted(value, -ENCODED_BASE))
);

export const markMath = (text: string): string => {
  if (!mayContainMath(text) || text.includes(SENTINEL_OPEN)) {
    return text;
  }

  let out = "";
  let at = 0;

  for (const span of literalSpans(text)) {
    if (span.kind !== "inlineMath" && span.kind !== "displayMath") {
      continue;
    }

    const source = text.slice(span.start, span.end);
    const marked = Option.flatMap(mathOfSource(source), () => encoded(source));

    if (Option.isSome(marked)) {
      out += text.slice(at, span.start) + marked.value;
      at = span.end;
    }
  }

  return at === 0 ? text : out + text.slice(at);
};

export const mathParts = (value: string): ReadonlyArray<MathPart> => {
  if (!value.includes(SENTINEL_OPEN)) {
    return [value];
  }

  const parts: Array<MathPart> = [];
  let at = 0;

  for (const found of value.matchAll(SENTINEL)) {
    const source = Option.getOrElse(
      decoded(found.groups?.encoded ?? ""),
      () => found[0]
    );

    if (found.index > at) {
      parts.push(value.slice(at, found.index));
    }

    parts.push(Option.getOrElse(mathOfSource(source), (): MathPart => source));
    at = found.index + found[0].length;
  }

  if (at < value.length) {
    parts.push(value.slice(at));
  }

  return parts;
};

export const soleDisplayMath = (value: string): Option.Option<MathSpan> => {
  const parts = mathParts(value.trim());
  const [only] = parts;

  return parts.length === 1 &&
    only !== undefined &&
    !Predicate.isString(only) &&
    only.display
    ? Option.some(only)
    : Option.none();
};

export const unmarkMath = (value: string): string =>
  value.includes(SENTINEL_OPEN)
    ? value.replaceAll(SENTINEL, (whole, inner: string) =>
        Option.getOrElse(decoded(inner), () => whole)
      )
    : value;

export const endsInOpenFence = (text: string): boolean => {
  let open: Option.Option<string> = Option.none();

  for (const line of text.split("\n")) {
    const marker = FENCE.exec(line)?.groups?.marker;

    if (marker === undefined) {
      continue;
    }

    if (Option.isNone(open)) {
      open = Option.some(marker);
    } else if (
      marker.startsWith(open.value.charAt(0)) &&
      marker.length >= open.value.length
    ) {
      open = Option.none();
    }
  }

  return Option.isSome(open);
};
