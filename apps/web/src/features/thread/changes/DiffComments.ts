import { Option, Schema } from "effect";

import { quoteInsert } from "../../../domain/ComposerInbox.ts";
import type { ComposerInsert } from "../../../domain/ComposerInbox.ts";

export type CommentLineKind = "added" | "removed" | "context" | "note";

export interface LineSpot {
  readonly kind: CommentLineKind;
  readonly oldLine: Option.Option<number>;
  readonly newLine: Option.Option<number>;
}

export interface CommentLine extends LineSpot {
  readonly text: string;
}

export interface CommentHunk {
  readonly header: string;
  readonly lines: ReadonlyArray<CommentLine>;
}

export interface NumberedLine extends CommentLine {
  readonly index: number;
  readonly hunk: number;
}

export const LineSelection = Schema.Struct({
  anchor: Schema.Int,
  head: Schema.Int,
});

export type LineSelection = typeof LineSelection.Type;

export const CommentDraft = Schema.Struct({
  start: Schema.Int,
  end: Schema.Int,
  range: Schema.String,
  excerpt: Schema.String,
  text: Schema.String,
});

export type CommentDraft = typeof CommentDraft.Type;

export const DiffComment = Schema.Struct({
  id: Schema.String,
  path: Schema.String,
  listing: Schema.String,
  start: Schema.Int,
  end: Schema.Int,
  range: Schema.String,
  excerpt: Schema.String,
  text: Schema.String,
});

export type DiffComment = typeof DiffComment.Type;

export const numberedLines = (
  hunks: ReadonlyArray<CommentHunk>
): ReadonlyArray<NumberedLine> =>
  hunks
    .flatMap((hunk, hunkIndex) =>
      hunk.lines.map((line) => ({ line, hunk: hunkIndex }))
    )
    .map(({ hunk, line }, index) => ({
      kind: line.kind,
      oldLine: line.oldLine,
      newLine: line.newLine,
      text: line.text,
      index,
      hunk,
    }));

export const isCommentable = (line: LineSpot): boolean => line.kind !== "note";

export const selectionBounds = (
  selection: LineSelection
): { readonly start: number; readonly end: number } => ({
  start: Math.min(selection.anchor, selection.head),
  end: Math.max(selection.anchor, selection.head),
});

export const isSelected = (
  selection: Option.Option<LineSelection>,
  index: number
): boolean =>
  Option.exists(selection, (held) => {
    const { end, start } = selectionBounds(held);

    return index >= start && index <= end;
  });

export const steppedLine = (
  lines: ReadonlyArray<NumberedLine>,
  from: number,
  step: 1 | -1
): Option.Option<number> => {
  for (
    let index = from + step;
    index >= 0 && index < lines.length;
    index += step
  ) {
    const line = lines[index];

    if (line !== undefined && isCommentable(line)) {
      return Option.some(index);
    }
  }

  return Option.none();
};

const unifiedNumber = (line: LineSpot): Option.Option<number> =>
  Option.orElse(line.newLine, () => line.oldLine);

const MARKER: Readonly<Record<CommentLineKind, string>> = {
  added: "+",
  removed: "-",
  context: "",
  note: "",
};

export const rangeLabel = (lines: ReadonlyArray<LineSpot>): string => {
  const [first] = lines;
  const last = lines.at(-1);

  if (first === undefined || last === undefined) {
    return "no line";
  }

  const marker = lines.every((line) => line.kind === first.kind)
    ? MARKER[first.kind]
    : "";
  const from = unifiedNumber(first);
  const to = unifiedNumber(last);

  if (Option.isNone(from) || Option.isNone(to) || from.value > to.value) {
    return lines.length === 1 ? "one line" : `${String(lines.length)} lines`;
  }

  return from.value === to.value
    ? `line ${marker}${String(from.value)}`
    : `lines ${marker}${String(from.value)} to ${marker}${String(to.value)}`;
};

const SIGN: Readonly<Record<CommentLineKind, string>> = {
  added: "+",
  removed: "-",
  context: " ",
  note: "\\ ",
};

export const excerptOf = (
  hunks: ReadonlyArray<CommentHunk>,
  lines: ReadonlyArray<NumberedLine>
): string =>
  lines
    .flatMap((line, at) => {
      const previous = lines[at - 1];
      const crossed =
        previous !== undefined && previous.hunk !== line.hunk
          ? [hunks[line.hunk]?.header ?? "@@"]
          : [];

      return [...crossed, `${SIGN[line.kind]}${line.text}`];
    })
    .join("\n");

export const commentDraftOf = (
  hunks: ReadonlyArray<CommentHunk>,
  selection: LineSelection,
  text: string
): Option.Option<CommentDraft> => {
  const { end, start } = selectionBounds(selection);
  const chosen = numberedLines(hunks).slice(start, end + 1);
  const said = text.trim();

  if (said === "" || !chosen.some(isCommentable)) {
    return Option.none();
  }

  return Option.some({
    start,
    end,
    range: rangeLabel(chosen.filter(isCommentable)),
    excerpt: excerptOf(hunks, chosen),
    text: said,
  });
};

export const commentId = (
  listing: string,
  path: string,
  draft: Pick<CommentDraft, "start" | "end">
): string => `${listing}|${path}|${String(draft.start)}-${String(draft.end)}`;

export const withComment = (
  comments: ReadonlyArray<DiffComment>,
  comment: DiffComment
): ReadonlyArray<DiffComment> =>
  comments.some((held) => held.id === comment.id)
    ? comments.map((held) => (held.id === comment.id ? comment : held))
    : [...comments, comment];

export const withoutComment = (
  comments: ReadonlyArray<DiffComment>,
  id: string
): ReadonlyArray<DiffComment> => comments.filter((held) => held.id !== id);

const BACKTICK_RUNS = /`+/gu;

const fenceFor = (excerpt: string): string =>
  "`".repeat(
    Math.max(
      3,
      ...Array.from(excerpt.matchAll(BACKTICK_RUNS), ([run]) => run.length + 1)
    )
  );

const commentSection = (comment: DiffComment): string => {
  const fence = fenceFor(comment.excerpt);

  return [
    `\`${comment.path}\`, ${comment.range}:`,
    "",
    `${fence}diff`,
    comment.excerpt,
    fence,
    "",
    comment.text,
  ].join("\n");
};

export const REVIEW_HEADING = "**Review comments**";

export const reviewBlock = (comments: ReadonlyArray<DiffComment>): string =>
  [REVIEW_HEADING, ...comments.map(commentSection)].join("\n\n");

export const reviewInsert = (
  comments: ReadonlyArray<DiffComment>
): ComposerInsert => quoteInsert(reviewBlock(comments));
