import { Option } from "effect";

import type { MarkdownDocument } from "./Ast.ts";
import { parseBlockList } from "./Block.ts";

export const MAX_FORMATTED_LENGTH = 200_000;

interface Parse {
  readonly source: string;
  readonly document: MarkdownDocument;
}

const CACHE_LIMIT = 400;

const previous = new Map<string, Parse>();

const remember = (key: string, parse: Parse): void => {
  previous.delete(key);
  previous.set(key, parse);

  if (previous.size > CACHE_LIMIT) {
    const oldest = previous.keys().next();

    if (oldest.done !== true) {
      previous.delete(oldest.value);
    }
  }
};

export const parseDocument = (source: string): MarkdownDocument => ({
  blocks: parseBlockList(source.split(/\r?\n/u)),
});

const extend = (before: Parse, source: string): MarkdownDocument => {
  const last = before.document.blocks.at(-1);

  if (last === undefined) {
    return parseDocument(source);
  }

  const lines = source.split(/\r?\n/u);
  const kept = before.document.blocks.slice(0, -1);

  return {
    blocks: [
      ...kept,
      ...parseBlockList(lines.slice(last.startLine), undefined, last.startLine),
    ],
  };
};

export const markdownFor = (
  key: string,
  source: string
): Option.Option<MarkdownDocument> => {
  if (source.length > MAX_FORMATTED_LENGTH) {
    return Option.none();
  }

  const before = previous.get(key);

  if (before?.source === source) {
    return Option.some(before.document);
  }

  const document =
    before !== undefined && source.startsWith(before.source)
      ? extend(before, source)
      : parseDocument(source);

  remember(key, { source, document });

  return Option.some(document);
};
