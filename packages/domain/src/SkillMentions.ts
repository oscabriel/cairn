export interface TextRange {
  readonly start: number;
  readonly end: number;
}

export interface SkillMention extends TextRange {
  readonly name: string;
}

export type LiteralKind = "fence" | "code" | "inlineMath" | "displayMath";

export interface LiteralSpan extends TextRange {
  readonly kind: LiteralKind;
}

const FENCE = /^ {0,3}(?<marker>`{3,}|~{3,})/u;

const WHITESPACE = /\s/u;

const DIGIT = /[0-9]/u;

const BLANK_LINE = /\n[ \t]*\n/u;

const SKILL_NAME = /^[a-zA-Z0-9][a-zA-Z0-9:_-]*$/u;

const LETTER = /[a-zA-Z]/u;

const CURRENCY_AMOUNT = /^[0-9][0-9_]*(?:[kKmMbBtT]|[eE][0-9]+)?$/u;

const SIGILED_WORD = /(?<=^|\s)\p{Sc}(?<name>\S+)/gu;

const MAY_MENTION = /\p{Sc}[a-zA-Z0-9]/u;

export const SKILL_MENTION_SIGIL = "$";

export const STARTS_WITH_SKILL_SIGIL = /^\p{Sc}/u;

const fencedRanges = (text: string): Array<LiteralSpan> => {
  const ranges: Array<LiteralSpan> = [];
  let open: { readonly marker: string; readonly start: number } | undefined;
  let at = 0;

  for (const line of text.split("\n")) {
    const marker = FENCE.exec(line)?.groups?.marker;
    const lineEnd = at + line.length;

    if (open === undefined) {
      if (marker !== undefined) {
        open = { marker, start: at };
      }
    } else if (
      marker !== undefined &&
      marker.startsWith(open.marker.charAt(0)) &&
      marker.length >= open.marker.length
    ) {
      ranges.push({ start: open.start, end: lineEnd, kind: "fence" });
      open = undefined;
    }

    at = lineEnd + 1;
  }

  return open === undefined
    ? ranges
    : [...ranges, { start: open.start, end: text.length, kind: "fence" }];
};

const runEnd = (text: string, from: number, char: string): number => {
  let end = from;

  while (text.charAt(end) === char) {
    end += 1;
  }

  return end;
};

const codeSpanEnd = (text: string, from: number, limit: number): number => {
  const run = runEnd(text, from, "`") - from;
  let at = from + run;

  while (at < limit) {
    const next = text.indexOf("`", at);

    if (next === -1 || next >= limit) {
      return -1;
    }

    const closing = runEnd(text, next, "`");

    if (closing - next === run) {
      return closing;
    }

    at = closing;
  }

  return -1;
};

const inlineMathEnd = (text: string, from: number, limit: number): number => {
  const first = text.charAt(from + 1);

  if (first === "" || WHITESPACE.test(first)) {
    return -1;
  }

  let at = from + 1;

  while (at < limit) {
    const char = text.charAt(at);

    if (char === "\n") {
      return -1;
    }

    if (char === "\\") {
      at += 2;
      continue;
    }

    if (char === "$") {
      return !WHITESPACE.test(text.charAt(at - 1)) &&
        !DIGIT.test(text.charAt(at + 1))
        ? at + 1
        : -1;
    }

    at += 1;
  }

  return -1;
};

const closedEnd = (
  text: string,
  from: number,
  open: number,
  close: string,
  limit: number
): number => {
  const found = text.indexOf(close, from + open);

  return found === -1 ||
    found + close.length > limit ||
    BLANK_LINE.test(text.slice(from, found))
    ? -1
    : found + close.length;
};

const spanOf = (
  start: number,
  end: number,
  kind: LiteralKind
): LiteralSpan | undefined => (end === -1 ? undefined : { start, end, kind });

const literalAt = (
  text: string,
  at: number,
  limit: number
): LiteralSpan | undefined => {
  const pair = text.slice(at, at + 2);

  if (text.charAt(at) === "`") {
    return spanOf(at, codeSpanEnd(text, at, limit), "code");
  }

  if (pair === "$$") {
    return spanOf(at, closedEnd(text, at, 2, "$$", limit), "displayMath");
  }

  const opensWord = at === 0 || WHITESPACE.test(text.charAt(at - 1));

  if (pair === "\\(" && opensWord) {
    return spanOf(at, closedEnd(text, at, 2, "\\)", limit), "inlineMath");
  }

  if (pair === "\\[" && opensWord) {
    return spanOf(at, closedEnd(text, at, 2, "\\]", limit), "displayMath");
  }

  return text.charAt(at) === "$"
    ? spanOf(at, inlineMathEnd(text, at, limit), "inlineMath")
    : undefined;
};

const proseRanges = (
  text: string,
  from: number,
  limit: number
): Array<LiteralSpan> => {
  const ranges: Array<LiteralSpan> = [];
  let at = from;

  while (at < limit) {
    const span = literalAt(text, at, limit);

    if (span !== undefined) {
      ranges.push(span);
      at = span.end;
    } else if (text.charAt(at) === "\\") {
      at += 2;
    } else if (text.charAt(at) === "`") {
      at = runEnd(text, at, "`");
    } else {
      at += 1;
    }
  }

  return ranges;
};

export const literalSpans = (text: string): ReadonlyArray<LiteralSpan> => {
  const fenced = fencedRanges(text);
  const ranges: Array<LiteralSpan> = [];
  let at = 0;
  const last: LiteralSpan = {
    start: text.length,
    end: text.length,
    kind: "fence",
  };

  for (const fence of [...fenced, last]) {
    ranges.push(...proseRanges(text, at, fence.start));

    if (fence.end > fence.start) {
      ranges.push(fence);
    }

    at = fence.end;
  }

  return ranges;
};

export const literalRanges = (text: string): ReadonlyArray<TextRange> =>
  literalSpans(text);

export const isInsideRanges = (
  ranges: ReadonlyArray<TextRange>,
  position: number
): boolean =>
  ranges.some((range) => position >= range.start && position < range.end);

export const isSkillMentionName = (name: string): boolean =>
  SKILL_NAME.test(name) && LETTER.test(name) && !CURRENCY_AMOUNT.test(name);

export const mayHoldSkillMention = (text: string): boolean =>
  MAY_MENTION.test(text);

export const skillMentionsOf = (text: string): ReadonlyArray<SkillMention> => {
  if (!mayHoldSkillMention(text)) {
    return [];
  }

  const literal = literalRanges(text);

  return [...text.matchAll(SIGILED_WORD)].flatMap((match) => {
    const name = match.groups?.name ?? "";

    return isSkillMentionName(name) && !isInsideRanges(literal, match.index)
      ? [{ name, start: match.index, end: match.index + match[0].length }]
      : [];
  });
};
