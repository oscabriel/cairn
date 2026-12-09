export interface TextRange {
  readonly start: number;
  readonly end: number;
}

export interface SkillMention extends TextRange {
  readonly name: string;
}

const FENCE = /^ {0,3}(?<marker>`{3,}|~{3,})/u;

const WHITESPACE = /\s/u;

const DIGIT = /[0-9]/u;

const SKILL_NAME = /^[a-zA-Z0-9][a-zA-Z0-9:_-]*$/u;

const LETTER = /[a-zA-Z]/u;

const CURRENCY_AMOUNT = /^[0-9][0-9_]*(?:[kKmMbBtT]|[eE][0-9]+)?$/u;

const SIGILED_WORD = /(?<=^|\s)\p{Sc}(?<name>\S+)/gu;

const MAY_MENTION = /\p{Sc}[a-zA-Z0-9]/u;

export const SKILL_MENTION_SIGIL = "$";

export const STARTS_WITH_SKILL_SIGIL = /^\p{Sc}/u;

const fencedRanges = (text: string): Array<TextRange> => {
  const ranges: Array<TextRange> = [];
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
      ranges.push({ start: open.start, end: lineEnd });
      open = undefined;
    }

    at = lineEnd + 1;
  }

  return open === undefined
    ? ranges
    : [...ranges, { start: open.start, end: text.length }];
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

    if (
      char === "$" &&
      !WHITESPACE.test(text.charAt(at - 1)) &&
      !DIGIT.test(text.charAt(at + 1))
    ) {
      return at + 1;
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

  return found === -1 || found + close.length > limit
    ? -1
    : found + close.length;
};

const literalEnd = (text: string, at: number, limit: number): number => {
  const pair = text.slice(at, at + 2);

  if (text.charAt(at) === "`") {
    return codeSpanEnd(text, at, limit);
  }

  if (pair === "$$") {
    return closedEnd(text, at, 2, "$$", limit);
  }

  if (pair === "\\(") {
    return closedEnd(text, at, 2, "\\)", limit);
  }

  if (pair === "\\[") {
    return closedEnd(text, at, 2, "\\]", limit);
  }

  return text.charAt(at) === "$" ? inlineMathEnd(text, at, limit) : -1;
};

const proseRanges = (
  text: string,
  from: number,
  limit: number
): Array<TextRange> => {
  const ranges: Array<TextRange> = [];
  let at = from;

  while (at < limit) {
    const end = literalEnd(text, at, limit);

    if (end !== -1) {
      ranges.push({ start: at, end });
      at = end;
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

export const literalRanges = (text: string): ReadonlyArray<TextRange> => {
  const fenced = fencedRanges(text);
  const ranges: Array<TextRange> = [];
  let at = 0;

  for (const fence of [...fenced, { start: text.length, end: text.length }]) {
    ranges.push(...proseRanges(text, at, fence.start));

    if (fence.end > fence.start) {
      ranges.push(fence);
    }

    at = fence.end;
  }

  return ranges;
};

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
