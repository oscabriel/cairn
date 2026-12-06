import { Option, Schema } from "effect";

export const ComposerTriggerKind = Schema.Literals([
  "path",
  "slash-command",
  "slash-model",
  "skill",
]);

export type ComposerTriggerKind = typeof ComposerTriggerKind.Type;

export const ComposerTrigger = Schema.Struct({
  kind: ComposerTriggerKind,
  query: Schema.String,
  rangeStart: Schema.Int,
  rangeEnd: Schema.Int,
});

export type ComposerTrigger = typeof ComposerTrigger.Type;

export const SKILL_TRIGGER = "$";

const basename = (path: string): string => {
  const separator = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));

  return separator >= 0 ? path.slice(separator + 1) : path;
};

const escapeLinkLabel = (label: string): string =>
  label.replaceAll("\\", "\\\\").replaceAll("[", "\\[").replaceAll("]", "\\]");

const encodeLinkDestination = (path: string): string =>
  encodeURI(path)
    .replaceAll("(", "%28")
    .replaceAll(")", "%29")
    .replaceAll("#", "%23")
    .replaceAll("?", "%3F")
    .replaceAll("\\", "%5C");

export const serializeComposerFileLink = (path: string): string =>
  `[${escapeLinkLabel(basename(path))}](${encodeLinkDestination(path)})`;

const clampCursor = (text: string, cursor: number): number =>
  Number.isFinite(cursor)
    ? Math.max(0, Math.min(text.length, Math.floor(cursor)))
    : text.length;

const isWhitespace = (character: string): boolean =>
  character === " " ||
  character === "\n" ||
  character === "\t" ||
  character === "\r";

export const isPathWord = (
  text: string,
  wordStart: number,
  cursor: number
): boolean => {
  let wordEnd = cursor;

  while (wordEnd < text.length && !isWhitespace(text.charAt(wordEnd))) {
    wordEnd += 1;
  }

  return text.slice(wordStart + 1, wordEnd).includes("/");
};

export const isCurrencyAmountQuery = (query: string): boolean =>
  /^\d/u.test(query);

const trigger = (
  kind: ComposerTriggerKind,
  query: string,
  rangeStart: number,
  rangeEnd: number
): Option.Option<ComposerTrigger> =>
  Option.some({ kind, query, rangeStart, rangeEnd });

const lineStartTrigger = (
  text: string,
  cursor: number,
  lineStart: number
): Option.Option<Option.Option<ComposerTrigger>> => {
  const linePrefix = text.slice(lineStart, cursor);

  if (!linePrefix.startsWith("/")) {
    return Option.none();
  }

  const command = /^\/(?<query>\S*)$/u.exec(linePrefix);

  if (command !== null) {
    if (isPathWord(text, lineStart, cursor)) {
      return Option.some(Option.none());
    }

    const query = command.groups?.query ?? "";

    return Option.some(
      query.toLowerCase() === "model"
        ? trigger("slash-model", "", lineStart, cursor)
        : trigger("slash-command", query, lineStart, cursor)
    );
  }

  const model = /^\/model(?:\s+(?<query>.*))?$/u.exec(linePrefix);

  return model === null
    ? Option.none()
    : Option.some(
        trigger(
          "slash-model",
          (model.groups?.query ?? "").trim(),
          lineStart,
          cursor
        )
      );
};

export const detectComposerTrigger = (
  text: string,
  cursorInput: number
): Option.Option<ComposerTrigger> => {
  const cursor = clampCursor(text, cursorInput);
  const lineStart = text.lastIndexOf("\n", Math.max(0, cursor - 1)) + 1;
  const atLineStart = lineStartTrigger(text, cursor, lineStart);

  if (Option.isSome(atLineStart)) {
    return atLineStart.value;
  }

  let index = cursor - 1;

  while (index >= 0 && !isWhitespace(text.charAt(index))) {
    index -= 1;
  }

  const tokenStart = index + 1;
  const token = text.slice(tokenStart, cursor);

  if (token.startsWith("/")) {
    return isPathWord(text, tokenStart, cursor)
      ? Option.none()
      : trigger("slash-command", token.slice(1), tokenStart, cursor);
  }

  if (token.startsWith(SKILL_TRIGGER)) {
    const query = token.slice(SKILL_TRIGGER.length);

    return isCurrencyAmountQuery(query)
      ? Option.none()
      : trigger("skill", query, tokenStart, cursor);
  }

  return token.startsWith("@")
    ? trigger("path", token.slice(1), tokenStart, cursor)
    : Option.none();
};

export interface TextReplacement {
  readonly text: string;
  readonly cursor: number;
}

export const replaceTextRange = (
  text: string,
  rangeStart: number,
  rangeEnd: number,
  replacement: string
): TextReplacement => {
  const start = Math.max(0, Math.min(text.length, rangeStart));
  const end = Math.max(start, Math.min(text.length, rangeEnd));

  return {
    text: `${text.slice(0, start)}${replacement}${text.slice(end)}`,
    cursor: start + replacement.length,
  };
};

export const applyTriggerReplacement = (
  text: string,
  read: ComposerTrigger,
  expectedRangeText: string,
  replacement: string
): Option.Option<TextReplacement> =>
  text.slice(read.rangeStart, read.rangeEnd) === expectedRangeText
    ? Option.some(
        replaceTextRange(text, read.rangeStart, read.rangeEnd, replacement)
      )
    : Option.none();
