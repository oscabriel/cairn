import { BrainId, ThreadId } from "@cairn/domain/Ids";
import { Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { TYPE } from "../../../kit/Classes.ts";
import { FilePatchQuery } from "../../../queries/ChangesQueries.ts";
import { ChangesRange } from "../../../queries/ChangesWire.ts";
import { callFailureText } from "../../Describe.ts";
import type { CallFailure } from "../../Describe.ts";
import { highlightedLines } from "../ChatMarkdown.ts";
import { HighlightedCode } from "../HighlightedCode.ts";
import type { HighlightLine } from "../SyntaxHighlight.ts";

export type PatchLineKind = "added" | "removed" | "context" | "note";

export interface PatchLine {
  readonly kind: PatchLineKind;
  readonly oldLine: Option.Option<number>;
  readonly newLine: Option.Option<number>;
  readonly text: string;
}

export interface PatchHunk {
  readonly header: string;
  readonly lines: ReadonlyArray<PatchLine>;
}

export const changesFailureText = (failure: CallFailure): string =>
  Option.match(failure.detail ?? Option.none(), {
    onNone: () => callFailureText(failure),
    onSome: (message) => message,
  });

const HUNK_HEADER = /^@@ -(?<old>\d+)(?:,\d+)? \+(?<new>\d+)(?:,\d+)? @@/u;

interface Counting {
  readonly hunks: Array<{ header: string; lines: Array<PatchLine> }>;
  oldLine: number;
  newLine: number;
}

const lineOf = (counting: Counting, line: string): Option.Option<PatchLine> => {
  const sign = line.charAt(0);
  const text = line.slice(1);

  if (sign === "+") {
    counting.newLine += 1;

    return Option.some({
      kind: "added",
      oldLine: Option.none(),
      newLine: Option.some(counting.newLine - 1),
      text,
    });
  }

  if (sign === "-") {
    counting.oldLine += 1;

    return Option.some({
      kind: "removed",
      oldLine: Option.some(counting.oldLine - 1),
      newLine: Option.none(),
      text,
    });
  }

  if (sign === "\\") {
    return Option.some({
      kind: "note",
      oldLine: Option.none(),
      newLine: Option.none(),
      text: line.slice(2),
    });
  }

  counting.oldLine += 1;
  counting.newLine += 1;

  return Option.some({
    kind: "context",
    oldLine: Option.some(counting.oldLine - 1),
    newLine: Option.some(counting.newLine - 1),
    text,
  });
};

export const parseFilePatch = (patch: string): ReadonlyArray<PatchHunk> => {
  const counting: Counting = { hunks: [], oldLine: 0, newLine: 0 };
  const rows = patch.endsWith("\n") ? patch.slice(0, -1) : patch;

  for (const line of rows === "" ? [] : rows.split("\n")) {
    const header = HUNK_HEADER.exec(line);
    const current = counting.hunks.at(-1);

    if (header !== null) {
      counting.oldLine = Number(header.groups?.old);
      counting.newLine = Number(header.groups?.new);
      counting.hunks.push({ header: line, lines: [] });
    } else if (current !== undefined) {
      Option.map(lineOf(counting, line), (parsed) => {
        current.lines.push(parsed);
      });
    }
  }

  return counting.hunks;
};

export const fenceOfPath = (path: string): string => {
  const base = path.split("/").at(-1) ?? path;
  const dot = base.lastIndexOf(".");

  return (dot <= 0 ? base : base.slice(dot + 1)).toLowerCase();
};

interface Sides {
  readonly old: string;
  readonly new: string;
}

const sidesOf = (hunks: ReadonlyArray<PatchHunk>): Sides => {
  const lines = hunks.flatMap((hunk) => hunk.lines);
  const join = (kinds: ReadonlyArray<PatchLineKind>) =>
    lines
      .filter((line) => kinds.includes(line.kind))
      .map((line) => line.text)
      .join("\n");

  return { old: join(["context", "removed"]), new: join(["context", "added"]) };
};

const SIGN: Readonly<Record<PatchLineKind, string>> = {
  added: "+",
  removed: "-",
  context: " ",
  note: "\\",
};

export const DiffViewProps = Schema.Struct({
  brainId: BrainId,
  threadId: ThreadId,
  range: ChangesRange,
  path: Schema.String,
});

export type DiffViewProps = typeof DiffViewProps.Type;

const DiffViewDef = Html.component({
  name: "DiffView",
  props: DiffViewProps,
  model: Schema.Struct({}),
  message: UiSchema.TaggedEnum({}),
  queries: {
    patch: {
      query: FilePatchQuery,
      args: ({ props }) => ({
        brainId: props.brainId,
        threadId: props.threadId,
        range: props.range,
        path: props.path,
      }),
    },
  },
});

type H = Html.H<never>;

const notice = (h: H, text: string, role: "status" | "alert") =>
  h.p
    .attrs({ role, "data-slot": "diff-notice" })
    .class(
      "px-(--space-3) py-(--space-2)",
      role === "alert" ? "text-tone-failed" : "text-ink-3",
      TYPE.small
    )
    .children(text);

const rowsOf = (
  h: H,
  hunks: ReadonlyArray<PatchHunk>,
  oldLines: ReadonlyArray<HighlightLine>,
  newLines: ReadonlyArray<HighlightLine>
) => {
  let oldAt = 0;
  let newAt = 0;
  const lineFor = (line: PatchLine): HighlightLine => {
    if (line.kind === "note") {
      return [{ kind: "comment", text: line.text }];
    }

    const shown = line.kind === "removed" ? oldLines[oldAt] : newLines[newAt];

    oldAt += line.kind === "added" ? 0 : 1;
    newAt += line.kind === "removed" ? 0 : 1;

    return shown ?? [{ kind: "plain", text: line.text }];
  };

  return hunks.flatMap((hunk, hunkIndex) => [
    h.div
      .key(`h${String(hunkIndex)}`)
      .attr("data-diff", "hunk")
      .class("diff-row bg-select-1 text-ink-3")
      .children(
        h.span.class("tool-gutter").children(""),
        h.span.class("tool-code-text").children(hunk.header)
      ),
    ...hunk.lines.map((line, index) =>
      h.div
        .key(`${String(hunkIndex)}:${String(index)}`)
        .attr("data-diff", line.kind)
        .class("diff-row")
        .children(
          h.span
            .class("tool-gutter")
            .children(
              Option.match(
                line.kind === "removed" ? line.oldLine : line.newLine,
                { onNone: () => "", onSome: String }
              )
            ),
          h.span.class("diff-sign").children(SIGN[line.kind]),
          h.span
            .class("tool-code-text")
            .children(highlightedLines(h, [lineFor(line)]))
        )
    ),
  ]);
};

const patchView = (h: H, path: string, patch: string, truncated: boolean) => {
  const hunks = parseFilePatch(patch);
  const sides = sidesOf(hunks);
  const fence = fenceOfPath(path);

  if (hunks.length === 0) {
    return notice(h, "No line changed in this file.", "status");
  }

  return h.div.children(
    h.div
      .attrs({ "data-slot": "diff", "data-path": path })
      .class(
        "overflow-x-auto py-1.5 font-(family-name:--font-code) leading-normal",
        TYPE.small
      )
      .children(
        HighlightedCode(h, {
          key: `${path}:old`,
          props: { text: sides.old, fence, streaming: false },
          view: ({ lines: oldLines }) =>
            HighlightedCode(h, {
              key: `${path}:new`,
              props: { text: sides.new, fence, streaming: false },
              view: ({ lines: newLines }) =>
                h.div.children(rowsOf(h, hunks, oldLines, newLines)),
            }),
        })
      ),
    truncated &&
      notice(
        h,
        "This file's diff is longer than 256 KiB, so only its start is shown.",
        "status"
      )
  );
};

export const DiffView = DiffViewDef.make({
  init: () => ({}),
  update: {},
  view: (h) =>
    AsyncResult.matchWithError(h.queries.patch, {
      onInitial: () => notice(h, "Loading the diff", "status"),
      onError: (failure) => notice(h, changesFailureText(failure), "alert"),
      onDefect: () => notice(h, "The diff could not be loaded.", "alert"),
      onSuccess: ({ value }) =>
        value.kind === "binary"
          ? notice(
              h,
              "This is a binary file, so its diff is not shown.",
              "status"
            )
          : patchView(h, value.path, value.patch, value.truncated),
    }),
});
