import { literalSpans } from "@cairn/domain/SkillMentions";
import { Option, Schema } from "effect";

export const TextSelection = Schema.Struct({
  start: Schema.Finite,
  end: Schema.Finite,
});

export type TextSelection = typeof TextSelection.Type;

export const TextEdit = Schema.Struct({
  from: Schema.Finite,
  to: Schema.Finite,
  insert: Schema.String,
  selection: TextSelection,
});

export type TextEdit = typeof TextEdit.Type;

export const appliedEdit = (text: string, edit: TextEdit): string =>
  `${text.slice(0, edit.from)}${edit.insert}${text.slice(edit.to)}`;

const caretAt = (caret: number): TextSelection => ({
  start: caret,
  end: caret,
});

const isLowSurrogate = (code: number | undefined): boolean =>
  code !== undefined && code >= 0xdc_00 && code <= 0xdf_ff;

const sharedHead = (before: string, after: string): number => {
  const limit = Math.min(before.length, after.length);
  let head = 0;

  while (head < limit && before.codePointAt(head) === after.codePointAt(head)) {
    head += 1;
  }

  return head;
};

const sharedTail = (before: string, after: string, head: number): number => {
  const limit = Math.min(before.length, after.length) - head;
  let tail = 0;

  while (
    tail < limit &&
    before.codePointAt(before.length - 1 - tail) ===
      after.codePointAt(after.length - 1 - tail)
  ) {
    tail += 1;
  }

  return tail > 0 && isLowSurrogate(before.codePointAt(before.length - tail))
    ? tail - 1
    : tail;
};

export const replacementEdit = (
  before: string,
  after: string,
  selection: TextSelection
): TextEdit => {
  const head = sharedHead(before, after);
  const tail = sharedTail(before, after, head);

  return {
    from: head,
    to: before.length - tail,
    insert: after.slice(head, after.length - tail),
    selection,
  };
};

interface Line {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

const lineAt = (text: string, position: number): Line => {
  const start = position === 0 ? 0 : text.lastIndexOf("\n", position - 1) + 1;
  const next = text.indexOf("\n", position);
  const end = next === -1 ? text.length : next;

  return { start, end, text: text.slice(start, end) };
};

const INDENT = /^[ \t]*/u;

const leadingSpace = (text: string): string => INDENT.exec(text)?.[0] ?? "";

const TAB_STOP = 4;

const indentWidth = (text: string, fromColumn = 0): number => {
  let column = fromColumn;

  for (const char of text) {
    if (char === " ") {
      column += 1;
    } else if (char === "\t") {
      column += TAB_STOP - (column % TAB_STOP);
    } else {
      break;
    }
  }

  return column - fromColumn;
};

type ListMarker =
  | {
      readonly kind: "ordered";
      readonly indent: string;
      readonly number: string;
      readonly delimiter: string;
      readonly task: boolean;
    }
  | {
      readonly kind: "bullet";
      readonly indent: string;
      readonly bullet: string;
      readonly task: boolean;
    };

interface ParsedItem {
  readonly marker: ListMarker;
  readonly markerEnd: number;
  readonly padded: boolean;
  readonly contentColumn: number;
}

const ORDERED = /^(?<number>\d{1,9})(?<delimiter>[.)])(?<space>[ \t]+|$)/u;

const TASK_BOX = /^\[[ xX]\](?<space>[ \t]+|$)/u;

const BULLET_TASK =
  /^(?<bullet>[-*+])(?<gap>[ \t])\[[ xX]\](?<space>[ \t]+|$)/u;

const BULLET = /^(?<bullet>[-*+])(?<space>[ \t]+|$)/u;

const MAX_ORDERED_DIGITS = 9;

const MAX_PADDING = 4;

const contentColumnOf = (
  indent: string,
  markerWidth: number,
  padding: string
): number => {
  const markerEnd = indentWidth(indent) + markerWidth;
  const space = indentWidth(padding, markerEnd);

  return markerEnd + (space >= 1 && space <= MAX_PADDING ? space : 1);
};

const orderedItem = (
  indent: string,
  rest: string
): Option.Option<ParsedItem> => {
  const ordered = ORDERED.exec(rest);

  if (ordered === null) {
    return Option.none();
  }

  const [whole, number = "", delimiter = "", space = ""] = ordered;
  const box = space === "" ? null : TASK_BOX.exec(rest.slice(whole.length));

  return Option.some({
    marker: { kind: "ordered", indent, number, delimiter, task: box !== null },
    markerEnd: indent.length + whole.length + (box?.[0].length ?? 0),
    padded: (box === null ? space : (box[1] ?? "")) !== "",
    contentColumn: contentColumnOf(indent, number.length + 1, space),
  });
};

const bulletItem = (
  indent: string,
  rest: string
): Option.Option<ParsedItem> => {
  const task = BULLET_TASK.exec(rest);

  if (task !== null) {
    const [whole, bullet = "", space = "", after = ""] = task;

    return Option.some({
      marker: { kind: "bullet", indent, bullet, task: true },
      markerEnd: indent.length + whole.length,
      padded: after !== "",
      contentColumn: contentColumnOf(indent, 1, space),
    });
  }

  const plain = BULLET.exec(rest);

  if (plain === null) {
    return Option.none();
  }

  const [whole, bullet = "", space = ""] = plain;

  return Option.some({
    marker: { kind: "bullet", indent, bullet, task: false },
    markerEnd: indent.length + whole.length,
    padded: space !== "",
    contentColumn: contentColumnOf(indent, 1, space),
  });
};

const listItemOf = (line: string): Option.Option<ParsedItem> => {
  const indent = leadingSpace(line);
  const rest = line.slice(indent.length);

  return Option.orElse(orderedItem(indent, rest), () =>
    bulletItem(indent, rest)
  );
};

const nextNumber = (number: string): string => {
  const next = String(Math.trunc(Number(number)) + 1).padStart(
    number.length,
    "0"
  );

  return next.length <= MAX_ORDERED_DIGITS ? next : number;
};

const nextMarkerText = (marker: ListMarker): string => {
  const box = marker.task ? "[ ] " : "";

  return marker.kind === "ordered"
    ? `${marker.indent}${nextNumber(marker.number)}${marker.delimiter} ${box}`
    : `${marker.indent}${marker.bullet} ${box}`;
};

interface Renumbered {
  readonly end: number;
  readonly text: string;
}

const renumberedAfter = (
  text: string,
  lineEnd: number,
  marker: Extract<ListMarker, { readonly kind: "ordered" }>,
  firstExpected: number
): Option.Option<Renumbered> => {
  const baseWidth = indentWidth(marker.indent);
  const parts: Array<string> = [];
  let expected = firstExpected;
  let position = lineEnd;
  let copied = lineEnd;

  while (
    position < text.length &&
    String(expected).length <= MAX_ORDERED_DIGITS
  ) {
    const line = lineAt(text, position + 1);
    position = line.end;
    const width = indentWidth(line.text);

    if (line.text.trim() === "" || width < baseWidth) {
      break;
    }

    if (width > baseWidth) {
      continue;
    }

    const item = Option.getOrUndefined(listItemOf(line.text));

    if (
      item === undefined ||
      item.marker.kind !== "ordered" ||
      item.marker.delimiter !== marker.delimiter
    ) {
      break;
    }

    const numberStart = line.start + item.marker.indent.length;
    const numberEnd = numberStart + item.marker.number.length;
    const replacement = item.marker.number.startsWith("0")
      ? String(expected).padStart(item.marker.number.length, "0")
      : String(expected);

    if (replacement !== item.marker.number) {
      parts.push(text.slice(copied, numberStart), replacement);
      copied = numberEnd;
    }

    expected += 1;
  }

  return parts.length === 0
    ? Option.none()
    : Option.some({ end: copied, text: parts.join("") });
};

const itemsAbove = (text: string, lineStart: number): Array<ParsedItem> => {
  const items: Array<ParsedItem> = [];
  let start = lineStart;

  while (start > 0) {
    const line = lineAt(text, start - 1);
    const item = Option.getOrUndefined(listItemOf(line.text));

    if (item === undefined) {
      break;
    }

    items.push(item);
    ({ start } = line);
  }

  return items;
};

const parentOf = (
  text: string,
  lineStart: number,
  marker: ListMarker
): Option.Option<ListMarker> => {
  const width = indentWidth(marker.indent);

  return Option.map(
    Option.fromUndefinedOr(
      itemsAbove(text, lineStart).find(
        (above) => indentWidth(above.marker.indent) < width
      )
    ),
    (above) => above.marker
  );
};

const nestedNumber = (
  marker: ListMarker,
  previous: Option.Option<ListMarker>
): { readonly replaced: number; readonly text: string } => {
  if (marker.kind !== "ordered") {
    return { replaced: 0, text: "" };
  }

  const continued = Option.flatMap(previous, (before) =>
    before.kind === "ordered" && before.delimiter === marker.delimiter
      ? Option.some(nextNumber(before.number))
      : Option.none()
  );

  return {
    replaced: marker.number.length,
    text: Option.getOrElse(continued, () => "1"),
  };
};

const withRenumbered = (
  text: string,
  line: Line,
  edit: TextEdit,
  renumbered: Option.Option<Renumbered>
): TextEdit =>
  Option.match(renumbered, {
    onNone: () => edit,
    onSome: (after) => ({
      ...edit,
      to: after.end,
      insert: `${edit.insert}${text.slice(edit.to, line.end)}${after.text}`,
    }),
  });

const QUOTE = /^[ \t]*(?:>[ \t]?)+/u;

const quoteLevels = (prefix: string): number => prefix.split(">").length - 1;

const continuedQuote = (
  text: string,
  line: Line,
  caret: number
): Option.Option<TextEdit> => {
  const prefix = QUOTE.exec(line.text)?.[0] ?? "";

  if (!/[ \t]$/u.test(prefix) || caret < line.start + prefix.length) {
    return Option.none();
  }

  if (text.slice(line.start + prefix.length, line.end).trim() === "") {
    const outer = "> ".repeat(Math.max(0, quoteLevels(prefix) - 1));

    return Option.some({
      from: line.start,
      to: Math.max(caret, line.start + prefix.length),
      insert: `${leadingSpace(prefix)}${outer}`,
      selection: caretAt(
        line.start + leadingSpace(prefix).length + outer.length
      ),
    });
  }

  const insert = `\n${prefix}`;

  return Option.some({
    from: caret,
    to: caret,
    insert,
    selection: caretAt(caret + insert.length),
  });
};

const continuedItem = (
  text: string,
  line: Line,
  caret: number,
  item: ParsedItem
): Option.Option<TextEdit> => {
  const markerEnd = line.start + item.markerEnd;

  if (!item.padded || caret < markerEnd) {
    return Option.none();
  }

  if (text.slice(markerEnd, line.end).trim() === "") {
    const parent = parentOf(text, line.start, item.marker);
    const replacement = Option.match(parent, {
      onNone: () => "",
      onSome: nextMarkerText,
    });
    const renumbered = Option.flatMap(parent, (above) =>
      above.kind === "ordered"
        ? renumberedAfter(
            text,
            line.end,
            above,
            Math.trunc(Number(above.number)) + 2
          )
        : Option.none()
    );

    return Option.some(
      withRenumbered(
        text,
        line,
        {
          from: line.start,
          to: Math.max(caret, markerEnd),
          insert: replacement,
          selection: caretAt(line.start + replacement.length),
        },
        renumbered
      )
    );
  }

  const insert = `\n${nextMarkerText(item.marker)}`;
  const { marker } = item;
  const renumbered =
    marker.kind === "ordered"
      ? renumberedAfter(
          text,
          line.end,
          marker,
          Math.trunc(Number(marker.number)) + 2
        )
      : Option.none();

  return Option.some(
    withRenumbered(
      text,
      line,
      {
        from: caret,
        to: caret,
        insert,
        selection: caretAt(caret + insert.length),
      },
      renumbered
    )
  );
};

export const continueBlock = (
  text: string,
  selection: TextSelection
): Option.Option<TextEdit> => {
  if (selection.start !== selection.end) {
    return Option.none();
  }

  const caret = selection.start;
  const line = lineAt(text, caret);

  return Option.match(listItemOf(line.text), {
    onNone: () => continuedQuote(text, line, caret),
    onSome: (item) => continuedItem(text, line, caret, item),
  });
};

interface Fence {
  readonly open: Line;
  readonly indent: string;
  readonly marker: string;
  readonly close: Option.Option<Line>;
}

const FENCE_LINE = /^(?<indent> {0,3})(?<marker>`{3,}|~{3,})/u;

const closesFence = (line: string, marker: string): boolean => {
  const found = FENCE_LINE.exec(line)?.[2];

  return (
    found !== undefined &&
    found.startsWith(marker.charAt(0)) &&
    found.length >= marker.length
  );
};

const fenceAround = (text: string, position: number): Option.Option<Fence> =>
  Option.flatMap(
    Option.fromUndefinedOr(
      literalSpans(text).find(
        (span) =>
          span.kind === "fence" &&
          span.start <= position &&
          position <= span.end
      )
    ),
    (span) => {
      const open = lineAt(text, span.start);
      const opening = FENCE_LINE.exec(open.text);

      if (opening === null) {
        return Option.none();
      }

      const [, indent = "", marker = ""] = opening;
      const last = lineAt(text, span.end);

      return Option.some({
        open,
        indent,
        marker,
        close:
          last.start > open.start && closesFence(last.text, marker)
            ? Option.some(last)
            : Option.none(),
      });
    }
  );

const isFenceContent = (fence: Fence, lineStart: number): boolean =>
  lineStart > fence.open.start &&
  Option.match(fence.close, {
    onNone: () => true,
    onSome: (close) => lineStart < close.start,
  });

const inFenceContent = (text: string, position: number): boolean =>
  Option.exists(fenceAround(text, position), (fence) =>
    isFenceContent(fence, lineAt(text, position).start)
  );

const TRAILING_BLANK_LINES = /\n[ \t]*\n[ \t]*$/u;

const openedFence = (
  fence: Fence,
  selection: TextSelection
): Option.Option<TextEdit> => {
  if (
    Option.isSome(fence.close) ||
    selection.start !== selection.end ||
    selection.start !== fence.open.end
  ) {
    return Option.none();
  }

  const insert = `\n${fence.indent}\n${fence.indent}${fence.marker}`;

  return Option.some({
    from: selection.start,
    to: selection.start,
    insert,
    selection: caretAt(selection.start + 1 + fence.indent.length),
  });
};

const closedFence = (
  text: string,
  fence: Fence,
  selection: TextSelection
): Option.Option<TextEdit> => {
  if (
    Option.isSome(fence.close) ||
    selection.start !== selection.end ||
    selection.start !== text.length
  ) {
    return Option.none();
  }

  const trailing = TRAILING_BLANK_LINES.exec(
    text.slice(fence.open.end, selection.start)
  );

  if (trailing === null) {
    return Option.none();
  }

  const from = selection.start - trailing[0].length;
  const insert = `\n${fence.indent}${fence.marker}\n`;

  return Option.some({
    from,
    to: selection.start,
    insert,
    selection: caretAt(from + insert.length),
  });
};

export const fenceNewline = (
  text: string,
  selection: TextSelection
): Option.Option<TextEdit> =>
  Option.flatMap(fenceAround(text, selection.start), (fence) => {
    const line = lineAt(text, selection.start);

    if (line.start === fence.open.start) {
      return openedFence(fence, selection);
    }

    if (!isFenceContent(fence, line.start)) {
      return Option.none();
    }

    return Option.orElse(closedFence(text, fence, selection), () => {
      const indent = leadingSpace(text.slice(line.start, selection.start));

      if (indent === "") {
        return Option.none();
      }

      const insert = `\n${indent}`;

      return Option.some({
        from: selection.start,
        to: selection.end,
        insert,
        selection: caretAt(selection.start + insert.length),
      });
    });
  });

export const newlineEdit = (
  text: string,
  selection: TextSelection
): Option.Option<TextEdit> =>
  Option.isSome(fenceAround(text, selection.start))
    ? fenceNewline(text, selection)
    : continueBlock(text, selection);

const LINE_INDENT = "  ";

const shiftedPosition = (
  lines: ReadonlyArray<string>,
  shifted: ReadonlyArray<string>,
  first: number,
  position: number
): number => {
  let before = first;
  let after = first;

  for (const [index, line] of lines.entries()) {
    const next = shifted[index] ?? line;

    if (position <= before + line.length) {
      return after + Math.max(0, position - before + next.length - line.length);
    }

    before += line.length + 1;
    after += next.length + 1;
  }

  return after;
};

const shiftedLines = (
  text: string,
  selection: TextSelection,
  shift: (line: string) => string
): Option.Option<TextEdit> => {
  const first = lineAt(text, selection.start).start;
  const lastPosition =
    selection.end > selection.start && text.charAt(selection.end - 1) === "\n"
      ? selection.end - 1
      : selection.end;
  const last = lineAt(text, lastPosition).end;
  const lines = text.slice(first, last).split("\n");
  const shifted = lines.map(shift);
  const insert = shifted.join("\n");

  if (insert === text.slice(first, last)) {
    return Option.none();
  }

  return Option.some({
    from: first,
    to: last,
    insert,
    selection: {
      start: shiftedPosition(lines, shifted, first, selection.start),
      end: shiftedPosition(lines, shifted, first, selection.end),
    },
  });
};

const indentedLine = (line: string): string =>
  line.trim() === "" ? line : `${LINE_INDENT}${line}`;

const outdentedLine = (line: string): string => {
  if (line.startsWith(LINE_INDENT)) {
    return line.slice(LINE_INDENT.length);
  }

  return line.startsWith("\t") || line.startsWith(" ") ? line.slice(1) : line;
};

const spansLines = (text: string, selection: TextSelection): boolean =>
  text.slice(selection.start, selection.end).replace(/\n$/u, "").includes("\n");

const shiftsLines = (text: string, selection: TextSelection): boolean =>
  spansLines(text, selection) || inFenceContent(text, selection.start);

const nestedItem = (
  text: string,
  line: Line,
  caret: number,
  item: ParsedItem
): TextEdit => {
  const { marker } = item;
  const width = indentWidth(marker.indent);
  let previous: Option.Option<ListMarker> = Option.none();

  for (const above of itemsAbove(text, line.start)) {
    const aboveWidth = indentWidth(above.marker.indent);

    if (aboveWidth < width) {
      break;
    }

    if (aboveWidth > width) {
      if (
        Option.isNone(previous) ||
        aboveWidth < indentWidth(previous.value.indent)
      ) {
        previous = Option.some(above.marker);
      }

      continue;
    }

    const indent = Option.match(previous, {
      onNone: () =>
        `${above.marker.indent}${" ".repeat(above.contentColumn - aboveWidth)}`,
      onSome: (child) => child.indent,
    });
    const number = nestedNumber(marker, previous);
    const replacedEnd = line.start + marker.indent.length + number.replaced;
    const insert = `${indent}${number.text}`;
    const after =
      caret < replacedEnd
        ? line.start + indent.length
        : caret - replacedEnd + line.start + insert.length;

    return withRenumbered(
      text,
      line,
      { from: line.start, to: replacedEnd, insert, selection: caretAt(after) },
      marker.kind === "ordered"
        ? renumberedAfter(
            text,
            line.end,
            marker,
            Math.trunc(Number(marker.number))
          )
        : Option.none()
    );
  }

  return {
    from: line.start,
    to: line.start,
    insert: LINE_INDENT,
    selection: caretAt(caret + LINE_INDENT.length),
  };
};

const liftedItem = (
  text: string,
  line: Line,
  caret: number,
  item: ParsedItem
): Option.Option<TextEdit> => {
  const { marker } = item;

  if (marker.indent === "") {
    return Option.none();
  }

  const parent = parentOf(text, line.start, marker);
  const indent = Option.match(parent, {
    onNone: () => marker.indent.replace(/^(?:\t| {1,2})/u, ""),
    onSome: (above) => above.indent,
  });
  const continued = Option.flatMap(parent, (above) =>
    above.kind === "ordered" &&
    marker.kind === "ordered" &&
    above.delimiter === marker.delimiter
      ? Option.some(above)
      : Option.none()
  );
  const number = Option.isSome(continued)
    ? nestedNumber(marker, continued)
    : { replaced: 0, text: "" };
  const replacedEnd = line.start + marker.indent.length + number.replaced;
  const insert = `${indent}${number.text}`;
  const after =
    caret < replacedEnd
      ? line.start + indent.length
      : caret - replacedEnd + line.start + insert.length;

  return Option.some(
    withRenumbered(
      text,
      line,
      { from: line.start, to: replacedEnd, insert, selection: caretAt(after) },
      Option.flatMap(continued, (above) =>
        renumberedAfter(
          text,
          line.end,
          above,
          Math.trunc(Number(above.number)) + 2
        )
      )
    )
  );
};

export const indentLines = (
  text: string,
  selection: TextSelection
): Option.Option<TextEdit> => {
  if (selection.start !== selection.end) {
    return shiftsLines(text, selection)
      ? shiftedLines(text, selection, indentedLine)
      : Option.none();
  }

  const caret = selection.start;

  if (inFenceContent(text, caret)) {
    return Option.some({
      from: caret,
      to: caret,
      insert: LINE_INDENT,
      selection: caretAt(caret + LINE_INDENT.length),
    });
  }

  const line = lineAt(text, caret);

  return Option.map(listItemOf(line.text), (item) =>
    nestedItem(text, line, caret, item)
  );
};

export const outdentLines = (
  text: string,
  selection: TextSelection
): Option.Option<TextEdit> => {
  if (
    selection.start !== selection.end ||
    inFenceContent(text, selection.start)
  ) {
    return shiftsLines(text, selection)
      ? shiftedLines(text, selection, outdentedLine)
      : Option.none();
  }

  const caret = selection.start;
  const line = lineAt(text, caret);

  return Option.flatMap(listItemOf(line.text), (item) =>
    liftedItem(text, line, caret, item)
  );
};
