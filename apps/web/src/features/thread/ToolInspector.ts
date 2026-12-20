import type {
  HandLocation,
  SubagentHandSide,
  SubagentLocationsDetails,
  SubagentStatusDetails,
  SubagentStatusLine,
} from "@cairn/domain/SubagentTools";
import { HAND_COMMAND_TOOL, HAND_EDIT_TOOL } from "@cairn/domain/Types";
import { Option, Predicate, Schema } from "effect";
import type { Html } from "effect/ui/html";

import type { Status } from "../../kit/Badge.ts";
import { classNames, FOCUS_RING, TYPE } from "../../kit/Classes.ts";
import { Icon } from "../../kit/Icons.ts";
import { TONE_TEXT } from "../../kit/Tone.ts";
import { sideStandingOf, sideStatusOf } from "../HandStanding.ts";
import {
  folderTail,
  machineTitleOr,
  shownMachineTitle,
} from "../machines/MachinePlace.ts";
import { readinessStatus } from "../machines/MachineStatus.ts";
import { highlightedLines } from "./ChatMarkdown.ts";
import { highlight, languageOf, languageOfPath } from "./SyntaxHighlight.ts";
import type { HighlightLine } from "./SyntaxHighlight.ts";
import {
  diffLines,
  numberArg,
  PATH_ARGS,
  stringArg,
} from "./ToolPresentation.ts";
import type { WorkItem } from "./TranscriptModel.ts";
import { webSearchOf } from "./WebSearchResults.ts";
import type { WebResult, WebSearch } from "./WebSearchResults.ts";

export interface InspectorActions<Msg> {
  readonly copied: Option.Option<string>;
  readonly onCopy: (key: string, text: string) => Msg;
}

export const INSPECTOR_LINE_LIMIT = 400;

export interface AnsiSegment {
  readonly text: string;
  readonly classes: ReadonlyArray<string>;
}

interface AnsiStyle {
  readonly fg: Option.Option<string>;
  readonly bg: Option.Option<string>;
  readonly bold: boolean;
  readonly dim: boolean;
  readonly italic: boolean;
  readonly underline: boolean;
}

const PLAIN_STYLE: AnsiStyle = {
  fg: Option.none(),
  bg: Option.none(),
  bold: false,
  dim: false,
  italic: false,
  underline: false,
};

const ANSI_COLORS: ReadonlyArray<string> = [
  "black",
  "red",
  "green",
  "yellow",
  "blue",
  "magenta",
  "cyan",
  "white",
];

const ESCAPE = String.fromCodePoint(27);

const ANSI_SEQUENCE = new RegExp(
  `${ESCAPE}(?:\\[(?<params>[0-9;?]*)(?<final>[A-Za-z])|\\][^${String.fromCodePoint(7)}${ESCAPE}]*(?:${String.fromCodePoint(7)}|${ESCAPE}\\\\)|[()][A-Za-z0-9]|[=>78])`,
  "gu"
);

const colorAt = (code: number, base: number): Option.Option<string> => {
  const name = ANSI_COLORS[code - base];

  return name === undefined ? Option.none() : Option.some(name);
};

const SIMPLE_SGR: Readonly<Record<number, (style: AnsiStyle) => AnsiStyle>> = {
  0: () => PLAIN_STYLE,
  1: (style) => ({ ...style, bold: true }),
  2: (style) => ({ ...style, dim: true }),
  3: (style) => ({ ...style, italic: true }),
  4: (style) => ({ ...style, underline: true }),
  22: (style) => ({ ...style, bold: false, dim: false }),
  23: (style) => ({ ...style, italic: false }),
  24: (style) => ({ ...style, underline: false }),
  39: (style) => ({ ...style, fg: Option.none() }),
  49: (style) => ({ ...style, bg: Option.none() }),
};

const colorSgr = (style: AnsiStyle, code: number): AnsiStyle => {
  if (code >= 30 && code <= 37) {
    return { ...style, fg: colorAt(code, 30) };
  }

  if (code >= 40 && code <= 47) {
    return { ...style, bg: colorAt(code, 40) };
  }

  return code >= 90 && code <= 97
    ? {
        ...style,
        fg: Option.map(colorAt(code, 90), (name) => `bright-${name}`),
      }
    : style;
};

const applySgr = (style: AnsiStyle, params: string): AnsiStyle => {
  const codes = params === "" ? [0] : params.split(";").map(Number);
  let next = style;

  for (let index = 0; index < codes.length; index += 1) {
    const code = codes[index] ?? 0;
    const simple = SIMPLE_SGR[code];

    if (simple !== undefined) {
      next = simple(next);
    } else if (code === 38 || code === 48) {
      index += codes[index + 1] === 5 ? 2 : 4;
    } else {
      next = colorSgr(next, code);
    }
  }

  return next;
};

const classesOf = (style: AnsiStyle): ReadonlyArray<string> => [
  ...Option.toArray(Option.map(style.fg, (name) => `ansi-fg-${name}`)),
  ...Option.toArray(Option.map(style.bg, (name) => `ansi-bg-${name}`)),
  ...(style.bold ? ["ansi-bold"] : []),
  ...(style.dim ? ["ansi-dim"] : []),
  ...(style.italic ? ["ansi-italic"] : []),
  ...(style.underline ? ["ansi-underline"] : []),
];

export const parseAnsi = (text: string): ReadonlyArray<AnsiSegment> => {
  const segments: Array<AnsiSegment> = [];
  let style = PLAIN_STYLE;
  let cursor = 0;

  const push = (chunk: string) => {
    const clean = chunk.replaceAll("\r\n", "\n").replaceAll(/\r(?!\n)/gu, "\n");

    if (clean !== "") {
      segments.push({ text: clean, classes: classesOf(style) });
    }
  };

  for (const found of text.matchAll(ANSI_SEQUENCE)) {
    push(text.slice(cursor, found.index));
    cursor = found.index + found[0].length;

    if (found.groups?.final === "m") {
      style = applySgr(style, found.groups.params ?? "");
    }
  }

  push(text.slice(cursor));

  return segments;
};

export const stripAnsi = (text: string): string =>
  parseAnsi(text)
    .map((segment) => segment.text)
    .join("");

const EXIT_CODE = /\n?\[exit code (?<code>-?\d+)\]\s*$/u;

export const exitCodeOf = (text: string): Option.Option<number> => {
  const found = EXIT_CODE.exec(text);

  return found?.groups?.code === undefined
    ? Option.none()
    : Option.some(Number(found.groups.code));
};

export const withoutExitCode = (text: string): string =>
  text.replace(EXIT_CODE, "");

export interface GrepFile {
  readonly path: string;
  readonly matches: ReadonlyArray<{
    readonly line: number;
    readonly text: string;
  }>;
}

const GREP_LINE = /^(?<path>[^:\n]+):(?<line>\d+):(?<text>.*)$/u;

export const groupGrep = (output: string): ReadonlyArray<GrepFile> => {
  const files: Array<{
    path: string;
    matches: Array<{ line: number; text: string }>;
  }> = [];

  for (const raw of output.split("\n")) {
    const found = GREP_LINE.exec(raw);
    const path = found?.groups?.path;
    const line = found?.groups?.line;

    if (path !== undefined && line !== undefined) {
      const last = files.at(-1);
      const match = { line: Number(line), text: found?.groups?.text ?? "" };

      if (last?.path === path) {
        last.matches.push(match);
      } else {
        files.push({ path, matches: [match] });
      }
    }
  }

  return files;
};

const decodeJson = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Json)
);

const prettyJson = (text: string): Option.Option<string> =>
  Option.flatMap(decodeJson(text.trim()), (value) =>
    Predicate.isObject(value)
      ? Option.some(JSON.stringify(value, null, 2))
      : Option.none()
  );

const DIFF_SIGN: Readonly<Record<"added" | "removed" | "context", string>> = {
  added: "+",
  removed: "-",
  context: " ",
};

const splitPath = (
  path: string
): { readonly dir: string; readonly name: string } => {
  const slash = path.lastIndexOf("/");

  return slash === -1
    ? { dir: "", name: path }
    : { dir: path.slice(0, slash + 1), name: path.slice(slash + 1) };
};

const copyButton = <Msg>(
  h: Html.H<Msg>,
  actions: InspectorActions<Msg>,
  key: string,
  text: string,
  label: string
) => {
  const copied = Option.contains(actions.copied, key);

  return h.button
    .attrs({
      type: "button",
      "aria-label": copied ? "Copied" : label,
      title: label,
    })
    .class(
      classNames(
        "inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-(--radius-small) text-ink-3 hover:bg-select-2 hover:text-ink-1",
        FOCUS_RING
      )
    )
    .on("click", actions.onCopy(key, text))
    .children(Icon(h, copied ? "Check" : "Copy", "small"));
};

const fileHeader = <Msg>(
  h: Html.H<Msg>,
  path: string,
  extra: ReadonlyArray<unknown>
) => {
  const { dir, name } = splitPath(path);

  return h.div
    .class("tool-card-header")
    .children(
      Icon(h, "File", "small"),
      h.span
        .class("min-w-0 truncate font-(family-name:--font-code)")
        .attr("title", path)
        .children(
          h.span.class("text-ink-3").children(dir),
          h.span.class("text-ink-1").children(name)
        ),
      h.span
        .class("ms-auto flex shrink-0 items-center gap-1.5")
        .children(extra.filter(Predicate.isNotUndefined).map(String))
    );
};

const limitLines = <A>(
  lines: ReadonlyArray<A>
): { readonly shown: ReadonlyArray<A>; readonly hidden: number } =>
  lines.length > INSPECTOR_LINE_LIMIT
    ? {
        shown: lines.slice(0, INSPECTOR_LINE_LIMIT),
        hidden: lines.length - INSPECTOR_LINE_LIMIT,
      }
    : { shown: lines, hidden: 0 };

const moreNote = <Msg>(h: Html.H<Msg>, hidden: number) =>
  hidden > 0 &&
  h.p
    .class("px-3 py-1.5 text-ink-3", TYPE.micro)
    .children(
      `${String(hidden)} more ${hidden === 1 ? "line" : "lines"} not shown`
    );

const numberedCode = <Msg>(
  h: Html.H<Msg>,
  lines: ReadonlyArray<HighlightLine>,
  firstLine: number
) => {
  const { hidden, shown } = limitLines(lines);

  return [
    h.div.class("tool-code").children(
      shown.map((line, index) =>
        h.div
          .key(String(index))
          .class("tool-code-row")
          .children(
            h.span.class("tool-gutter").children(String(firstLine + index)),
            h.span.class("tool-code-text").children(highlightedLines(h, [line]))
          )
      )
    ),
    moreNote(h, hidden),
  ];
};

const ansiView = <Msg>(h: Html.H<Msg>, text: string) =>
  parseAnsi(text).map((segment) =>
    segment.classes.length === 0
      ? segment.text
      : h.span.class(segment.classes.join(" ")).children(segment.text)
  );

const errorBlock = <Msg>(h: Html.H<Msg>, text: string) =>
  h.pre
    .attr("data-slot", "tool-error")
    .class("tool-output text-tone-failed")
    .children(stripAnsi(text));

const resultText = (item: WorkItem): string =>
  Option.match(item.result, {
    onNone: () => "",
    onSome: (result) => result.text,
  });

const isError = (item: WorkItem): boolean =>
  Option.exists(item.result, (result) => result.isError);

const bashInspector = <Msg>(
  h: Html.H<Msg>,
  item: WorkItem,
  args: Schema.Json,
  actions: InspectorActions<Msg>
) => {
  const command = Option.getOrElse(stringArg(args, "command"), () => "");
  const output = Option.match(item.result, {
    onNone: () => Option.getOrElse(item.liveOutput, () => ""),
    onSome: (result) => result.text,
  });
  const exit = exitCodeOf(output);
  const body = withoutExitCode(output);

  return h.div
    .attr("data-slot", "tool-inspector")
    .attr("data-tool", "bash")
    .class("tool-card")
    .children(
      h.div
        .class("tool-card-header")
        .children(
          Icon(h, "Terminal", "small"),
          h.code
            .class("min-w-0 flex-1 whitespace-pre-wrap break-all")
            .children(
              h.span.class("text-ink-3").children("$ "),
              highlightedLines(h, highlight(command, languageOf("bash")))
            ),
          copyButton(h, actions, `${item.key}:command`, command, "Copy command")
        ),
      body.trim() !== "" &&
        h.pre
          .attr("data-slot", "terminal-output")
          .class("tool-output max-h-80")
          .children(ansiView(h, body)),
      item.status === "running" &&
        body.trim() === "" &&
        h.p
          .class("shimmer px-3 py-2 text-ink-3", TYPE.small)
          .children("Running"),
      Option.match(
        Option.filter(exit, (code) => code !== 0 || item.status === "failed"),
        {
          onNone: () => null,
          onSome: (code) =>
            h.p
              .attr("data-slot", "exit-code")
              .class(
                "px-3 pb-2 font-(family-name:--font-code) text-tone-failed",
                TYPE.micro
              )
              .children(`exit ${String(code)}`),
        }
      )
    );
};

const readInspector = <Msg>(
  h: Html.H<Msg>,
  item: WorkItem,
  args: Schema.Json
) => {
  const path = Option.getOrElse(stringArg(args, ...PATH_ARGS), () => "file");
  const offset = Option.getOrElse(numberArg(args, "offset"), () => 1);
  const text = resultText(item);
  const lines = highlight(text, languageOfPath(path));
  const range =
    Option.isSome(numberArg(args, "offset")) ||
    Option.isSome(numberArg(args, "limit"))
      ? `L${String(offset)}-${String(offset + lines.length - 1)}`
      : undefined;

  return h.div
    .attr("data-slot", "tool-inspector")
    .attr("data-tool", "read_file")
    .class("tool-card")
    .children(
      fileHeader(h, path, [range]),
      isError(item)
        ? errorBlock(h, text)
        : h.div
            .class("max-h-64 overflow-auto")
            .children(numberedCode(h, lines, offset))
    );
};

const diffInspector = <Msg>(
  h: Html.H<Msg>,
  item: WorkItem,
  args: Schema.Json
) => {
  const path = Option.getOrElse(stringArg(args, ...PATH_ARGS), () => "file");
  const oldText = Option.getOrElse(
    stringArg(args, "oldText", "old_string"),
    () => ""
  );
  const newText = Option.getOrElse(
    stringArg(args, "newText", "new_string"),
    () => ""
  );
  const lines = diffLines(oldText, newText);
  const { hidden, shown } = limitLines(lines);
  const language = languageOfPath(path);

  return h.div
    .attr("data-slot", "tool-inspector")
    .attr("data-tool", "edit_file")
    .class("tool-card")
    .children(
      h.div.class("tool-card-header").children(
        Icon(h, "FileDiff", "small"),
        h.span
          .class("min-w-0 truncate font-(family-name:--font-code)")
          .attr("title", path)
          .children(
            h.span.class("text-ink-3").children(splitPath(path).dir),
            h.span.class("text-ink-1").children(splitPath(path).name)
          ),
        Option.match(item.diffStat, {
          onNone: () => null,
          onSome: (stat) =>
            h.span
              .attr("data-slot", "diff-stat")
              .class(
                "ms-auto flex shrink-0 gap-1.5 font-(family-name:--font-code) tabular-nums",
                TYPE.micro
              )
              .children(
                h.span
                  .class("text-diff-added")
                  .children(`+${String(stat.additions)}`),
                h.span
                  .class("text-diff-removed")
                  .children(`−${String(stat.deletions)}`)
              ),
        })
      ),
      isError(item) && errorBlock(h, resultText(item)),
      h.div.class("max-h-80 overflow-auto").children(
        h.div
          .attr("data-slot", "diff")
          .class("tool-code")
          .children(
            shown.map((line, index) =>
              h.div
                .key(String(index))
                .attr("data-diff", line.kind)
                .class("tool-code-row diff-row")
                .children(
                  h.span.class("tool-gutter").children(
                    Option.match(
                      line.kind === "removed" ? line.oldLine : line.newLine,
                      {
                        onNone: () => "",
                        onSome: String,
                      }
                    )
                  ),
                  h.span.class("diff-sign").children(DIFF_SIGN[line.kind]),
                  h.span
                    .class("tool-code-text")
                    .children(
                      highlightedLines(h, highlight(line.text, language))
                    )
                )
            )
          ),
        moreNote(h, hidden)
      )
    );
};

const handEditInspector = <Msg>(
  h: Html.H<Msg>,
  item: WorkItem,
  args: Schema.Json
) =>
  h.div
    .attr("data-slot", "tool-inspector")
    .attr("data-tool", HAND_EDIT_TOOL)
    .class("tool-card")
    .children(
      fileHeader(
        h,
        Option.getOrElse(stringArg(args, ...PATH_ARGS), () => "file"),
        []
      ),
      isError(item) &&
        (item.status === "failed"
          ? errorBlock(h, resultText(item))
          : h.p
              .attr("data-slot", "declined-result")
              .class("px-3 py-2 text-ink-2", TYPE.small)
              .children(resultText(item))),
      h.pre
        .attr("data-slot", "diff")
        .class("tool-output max-h-80")
        .children(Option.getOrElse(stringArg(args, "diff"), () => ""))
    );

const writeInspector = <Msg>(
  h: Html.H<Msg>,
  item: WorkItem,
  args: Schema.Json
) => {
  const path = Option.getOrElse(stringArg(args, ...PATH_ARGS), () => "file");
  const content = Option.getOrElse(stringArg(args, "content"), () => "");
  const lines = highlight(content, languageOfPath(path));

  return h.div
    .attr("data-slot", "tool-inspector")
    .attr("data-tool", "write_file")
    .class("tool-card")
    .children(
      fileHeader(h, path, [
        `${String(lines.length)} ${lines.length === 1 ? "line" : "lines"}`,
      ]),
      isError(item) && errorBlock(h, resultText(item)),
      h.div.class("max-h-64 overflow-auto").children(numberedCode(h, lines, 1))
    );
};

const globInspector = <Msg>(h: Html.H<Msg>, item: WorkItem) => {
  const text = resultText(item);
  const paths = text
    .split("\n")
    .filter(
      (line) => line.trim() !== "" && !/^No (?:matches|files)/u.test(line)
    );

  return h.div
    .attr("data-slot", "tool-inspector")
    .attr("data-tool", "glob")
    .class("tool-card")
    .children(
      h.div
        .class("tool-card-header")
        .children(
          Icon(h, "Search", "small"),
          h.span.children(
            `${String(paths.length)} ${paths.length === 1 ? "file" : "files"}`
          )
        ),
      isError(item)
        ? errorBlock(h, text)
        : h.ul
            .class("tool-output max-h-64")
            .children(
              paths.map((path, index) => h.li.key(String(index)).children(path))
            )
    );
};

const grepInspector = <Msg>(
  h: Html.H<Msg>,
  item: WorkItem,
  args: Schema.Json
) => {
  const text = resultText(item);
  const pattern = Option.getOrElse(stringArg(args, "pattern"), () => "");
  const files = groupGrep(text);
  const total = files.reduce((sum, file) => sum + file.matches.length, 0);
  const needle = pattern.toLowerCase();

  const marked = (line: string) => {
    const at = needle === "" ? -1 : line.toLowerCase().indexOf(needle);

    return at === -1
      ? [line]
      : [
          line.slice(0, at),
          h.mark
            .class("grep-match")
            .children(line.slice(at, at + needle.length)),
          line.slice(at + needle.length),
        ];
  };

  return h.div
    .attr("data-slot", "tool-inspector")
    .attr("data-tool", "grep")
    .class("tool-card")
    .children(
      h.div
        .class("tool-card-header")
        .children(
          Icon(h, "Search", "small"),
          h.span.children(
            `${String(total)} ${total === 1 ? "match" : "matches"} in ${String(files.length)} ${files.length === 1 ? "file" : "files"}`
          )
        ),
      isError(item)
        ? errorBlock(h, text)
        : h.div.class("max-h-80 overflow-auto").children(
            files.map((file) =>
              h.section
                .key(file.path)
                .attr("data-slot", "grep-file")
                .class("border-t border-stroke-1 first:border-t-0")
                .children(
                  h.div
                    .class(
                      "flex items-center gap-2 px-3 py-1 font-(family-name:--font-code) text-ink-2",
                      TYPE.micro
                    )
                    .children(
                      h.span.class("min-w-0 truncate").children(file.path),
                      h.span
                        .class("tool-pill")
                        .children(String(file.matches.length))
                    ),
                  h.div.class("tool-code").children(
                    file.matches.map((match, index) =>
                      h.div
                        .key(String(index))
                        .class("tool-code-row")
                        .children(
                          h.span
                            .class("tool-gutter")
                            .children(String(match.line)),
                          h.span
                            .class("tool-code-text")
                            .children(marked(match.text))
                        )
                    )
                  )
                )
            )
          )
    );
};

const argValue = <Msg>(h: Html.H<Msg>, value: Schema.Json) => {
  if (Predicate.isString(value)) {
    return value.includes("\n")
      ? h.pre.class("tool-output max-h-40").children(value)
      : h.code.class("break-all text-ink-1").children(value);
  }

  if (Predicate.isObject(value)) {
    return h.pre
      .class("tool-output max-h-40")
      .children(
        highlightedLines(h, highlight(JSON.stringify(value, null, 2), "json"))
      );
  }

  return h.code.class("syn-constant").children(JSON.stringify(value));
};

interface ArgRecord {
  readonly [key: string]: Schema.Json;
}

const isArgRecord = (value: Schema.Json): value is ArgRecord =>
  Predicate.isObject(value) && !Array.isArray(value);

const argEntries = (
  args: Schema.Json
): ReadonlyArray<readonly [string, Schema.Json]> =>
  isArgRecord(args) ? Object.entries(args) : [];

const genericInspector = <Msg>(
  h: Html.H<Msg>,
  item: WorkItem,
  args: Schema.Json,
  actions: InspectorActions<Msg>
) => {
  const entries = argEntries(args);
  const text = resultText(item);
  const json = prettyJson(text);
  const nested = Option.match(item.result, {
    onNone: () => 0,
    onSome: (result) => result.nestedCalls,
  });

  return h.div
    .attr("data-slot", "tool-inspector")
    .attr("data-tool", "generic")
    .class("tool-card")
    .children(
      entries.length > 0 &&
        h.dl
          .class("tool-args")
          .children(
            entries.flatMap(([name, value]) => [
              h.dt.key(`k:${name}`).children(name),
              h.dd.key(`v:${name}`).children(argValue(h, value)),
            ])
          ),
      nested > 0 &&
        h.p
          .class("px-3 py-1.5 text-ink-3", TYPE.micro)
          .children(
            `${String(nested)} nested ${nested === 1 ? "call" : "calls"}`
          ),
      Option.isSome(item.result) &&
        (isError(item)
          ? errorBlock(h, text)
          : h.div.class("relative").children(
              h.div
                .class("absolute end-1 top-1")
                .children(
                  copyButton(
                    h,
                    actions,
                    `${item.key}:output`,
                    text,
                    "Copy output"
                  )
                ),
              h.pre
                .attr("data-slot", "tool-output")
                .class("tool-output max-h-80")
                .children(
                  Option.match(json, {
                    onNone: () =>
                      ansiView(h, text === "" ? "(no output)" : text),
                    onSome: (pretty) =>
                      highlightedLines(h, highlight(pretty, "json")),
                  })
                )
            ))
    );
};

const webResultRow = <Msg>(h: Html.H<Msg>, result: WebResult) =>
  h.li
    .key(result.url)
    .class("border-t border-stroke-1 px-3 py-2 first:border-t-0")
    .children(
      h.a
        .attrs({
          href: result.url,
          target: "_blank",
          rel: "noopener noreferrer",
          title: result.url,
        })
        .class(
          classNames(
            "group flex min-w-0 flex-col rounded-(--radius-small)",
            FOCUS_RING
          )
        )
        .children(
          h.span
            .class("break-words font-medium text-ink-1 group-hover:underline")
            .children(Option.getOrElse(result.title, () => result.host)),
          h.span
            .attr("data-slot", "web-result-host")
            .class(
              "truncate font-(family-name:--font-code) text-ink-3",
              TYPE.micro
            )
            .children(result.host)
        ),
      Option.match(result.snippet, {
        onNone: () => null,
        onSome: (snippet) =>
          h.p
            .attr("data-slot", "web-result-snippet")
            .class("mt-0.5 line-clamp-3 break-words text-ink-2")
            .children(snippet),
      })
    );

const webSearchInspector = <Msg>(h: Html.H<Msg>, search: WebSearch) => {
  const count = search.results.length;

  return h.div
    .attr("data-slot", "tool-inspector")
    .attr("data-tool", "web_search")
    .class("tool-card")
    .children(
      h.div.class("tool-card-header").children(
        Icon(h, "Globe", "small"),
        h.span
          .attr("data-slot", "web-queries")
          .class(
            "min-w-0 flex-1 truncate font-(family-name:--font-code) text-ink-1"
          )
          .attr("title", search.queries.join("\n"))
          .children(
            search.queries.length === 0
              ? "Web search"
              : search.queries.join(" · ")
          ),
        h.span
          .class("tool-pill shrink-0")
          .children(`${String(count)} ${count === 1 ? "result" : "results"}`)
      ),
      count === 0
        ? h.p.class("px-3 py-2 text-ink-3", TYPE.small).children("No results")
        : h.ol
            .attr("data-slot", "web-results")
            .class("max-h-80 overflow-auto")
            .children(search.results.map((result) => webResultRow(h, result)))
    );
};

interface PlacedLine {
  readonly key: string;
  readonly title: string;
  readonly folder: Option.Option<string>;
  readonly note: Option.Option<string>;
  readonly status: Option.Option<Status>;
}

const HERE_STATUS: Status = { tone: "done", mark: "done", word: "Ready" };

const handLocationLine = ({
  folder,
  name,
  readiness,
  title,
}: HandLocation): PlacedLine => ({
  key: `hand:${name}`,
  title: shownMachineTitle(name, title),
  folder: Option.map(folder, (known) => known.folder),
  note: Option.flatMap(folder, ({ branch }) => branch),
  status: Option.some(readinessStatus(readiness)),
});

const locationLines = ({
  hands,
  here,
}: SubagentLocationsDetails): ReadonlyArray<PlacedLine> => [
  {
    key: "here",
    title: "This brain",
    folder: here.root,
    note: here.name,
    status: Option.some(HERE_STATUS),
  },
  ...hands.map(handLocationLine),
];

const statusWord = <Msg>(h: Html.H<Msg>, { tone, word }: Status) =>
  h.span.class("shrink-0", TONE_TEXT[tone], TYPE.micro).children(word);

const placedRow = <Msg>(
  h: Html.H<Msg>,
  slot: string,
  line: PlacedLine,
  folderText: {
    readonly none: string;
    readonly shown: (folder: string) => string;
  }
) =>
  h.li
    .key(line.key)
    .attr("data-slot", slot)
    .class("border-t border-stroke-1 px-3 py-2 first:border-t-0", TYPE.small)
    .children(
      h.div
        .class("flex min-w-0 items-baseline gap-(--space-2)")
        .children(
          h.span.class("min-w-0 truncate text-ink-1").children(line.title),
          Option.isSome(line.note) &&
            h.span
              .class("min-w-0 truncate text-ink-3", TYPE.micro)
              .children(line.note.value),
          Option.isSome(line.status) &&
            h.span
              .class("ms-auto shrink-0")
              .children(statusWord(h, line.status.value))
        ),
      Option.match(line.folder, {
        onNone: () =>
          h.p.class("text-ink-3", TYPE.micro).children(folderText.none),
        onSome: (folder) =>
          h.p
            .attr("title", folder)
            .class(
              "break-words font-(family-name:--font-code) text-ink-3",
              TYPE.micro
            )
            .children(folderText.shown(folder)),
      })
    );

const locationsInspector = <Msg>(
  h: Html.H<Msg>,
  details: SubagentLocationsDetails
) =>
  h.div
    .attr("data-slot", "tool-inspector")
    .attr("data-tool", "subagent_locations")
    .class("tool-card")
    .children(
      h.ul.class("max-h-80 overflow-auto").children(
        locationLines(details).map((line) =>
          placedRow(h, "location", line, {
            none: "No folder for this project",
            shown: (folder) => folder,
          })
        )
      )
    );

const statusOutput = <Msg>(h: Html.H<Msg>, output: string) =>
  output.trim() !== "" &&
  h.pre
    .attr("data-slot", "tool-output")
    .class("tool-output max-h-80 border-t border-stroke-1")
    .children(ansiView(h, output));

const sideName = ({ hand, title }: SubagentHandSide): string =>
  machineTitleOr(hand, title);

const modelOnSide = (side: SubagentHandSide): Option.Option<string> =>
  Option.map(
    Option.fromUndefinedOr(side.model),
    (model) => `Codex on ${sideName(side)} chose ${model}`
  );

const sideRows = (
  side: SubagentHandSide
): ReadonlyArray<readonly [string, string]> => [
  ["Machine", sideName(side)],
  ["Folder", folderTail(side.folder)],
  ...Option.toArray(
    Option.map(modelOnSide(side), (model): readonly [string, string] => [
      "Model",
      model,
    ])
  ),
  ...Option.toArray(
    Option.map(sideStandingOf(side), ({ word }): readonly [string, string] => [
      "State then",
      word,
    ])
  ),
];

const argRow = (
  args: Schema.Json,
  arg: string,
  label: string
): ReadonlyArray<readonly [string, string]> =>
  Option.toArray(
    Option.map(stringArg(args, arg), (text): readonly [string, string] => [
      label,
      text,
    ])
  );

const onHandInspector = <Msg>(
  h: Html.H<Msg>,
  rows: ReadonlyArray<readonly [string, string]>,
  output: string
) =>
  h.div
    .attr("data-slot", "tool-inspector")
    .attr("data-tool", "subagent_on_hand")
    .class("tool-card")
    .children(
      h.dl
        .class("tool-args")
        .children(
          rows.flatMap(([name, value]) => [
            h.dt.key(`k:${name}`).children(name),
            h.dd.key(`v:${name}`).children(value),
          ])
        ),
      statusOutput(h, output)
    );

const childLine = ({
  childThreadId,
  onHand,
  title,
}: SubagentStatusLine): PlacedLine => ({
  key: childThreadId,
  title: Option.getOrElse(title, () => "Subagent"),
  folder: Option.map(onHand, ({ folder }) => folder),
  note: Option.map(onHand, sideName),
  status: Option.map(onHand, sideStatusOf),
});

const statusInspector = <Msg>(
  h: Html.H<Msg>,
  { childThreadId, children }: SubagentStatusDetails,
  output: string
) => {
  const [only] = children;
  const side = Option.flatMap(
    Option.fromUndefinedOr(only),
    ({ onHand }) => onHand
  );

  if (Option.isSome(childThreadId) && Option.isSome(side)) {
    return Option.some(
      onHandInspector(
        h,
        [
          ...sideRows({ ...side.value, standing: Option.none() }),
          ["State then", sideStatusOf(side.value).word],
        ],
        output
      )
    );
  }

  return children.some(({ onHand }) => Option.isSome(onHand))
    ? Option.some(
        h.div
          .attr("data-slot", "tool-inspector")
          .attr("data-tool", "subagent_status")
          .class("tool-card")
          .children(
            h.ul.class("max-h-80 overflow-auto").children(
              children.map((child) =>
                placedRow(h, "child-line", childLine(child), {
                  none: "On this brain",
                  shown: folderTail,
                })
              )
            ),
            statusOutput(h, output)
          )
      )
    : Option.none();
};

const delegationInspector = <Msg>(
  h: Html.H<Msg>,
  item: WorkItem,
  args: Schema.Json
) => {
  const delegation = Option.flatMap(item.result, (result) =>
    result.isError ? Option.none() : result.delegation
  );

  if (Option.isNone(delegation)) {
    return Option.none();
  }

  const known = delegation.value;

  if (known._tag === "Locations") {
    return Option.some(locationsInspector(h, known.details));
  }

  if (known._tag === "Status") {
    return statusInspector(h, known.details, resultText(item));
  }

  return known._tag === "Send" || known._tag === "Stop"
    ? Option.map(known.details.onHand, (side) =>
        onHandInspector(
          h,
          [
            ...sideRows(side),
            ...argRow(args, "message", "Message"),
            ...argRow(args, "reason", "Reason"),
          ],
          ""
        )
      )
    : Option.none();
};

const INSPECTORS = [
  HAND_COMMAND_TOOL,
  HAND_EDIT_TOOL,
  "bash",
  "shell",
  "read_file",
  "read",
  "edit_file",
  "edit",
  "write_file",
  "write",
  "glob",
  "grep",
] as const;

type InspectorName = (typeof INSPECTORS)[number];

const isInspectorName = (name: string): name is InspectorName =>
  INSPECTORS.some((known) => known === name);

export const toolInspector = <Msg>(
  h: Html.H<Msg>,
  item: WorkItem,
  actions: InspectorActions<Msg>
) =>
  Option.match(item.tool, {
    onNone: () => null,
    onSome: (tool) => {
      const name = tool.name.toLowerCase();
      const search = Option.flatMap(item.result, (result) =>
        result.isError
          ? Option.none()
          : webSearchOf(name, tool.args, result.text)
      );

      if (Option.isSome(search)) {
        return webSearchInspector(h, search.value);
      }

      const delegated = delegationInspector(h, item, tool.args);

      if (Option.isSome(delegated)) {
        return delegated.value;
      }

      if (!isInspectorName(name)) {
        return genericInspector(h, item, tool.args, actions);
      }

      if (name === HAND_EDIT_TOOL) {
        return handEditInspector(h, item, tool.args);
      }

      if (name === "bash" || name === "shell" || name === HAND_COMMAND_TOOL) {
        return bashInspector(h, item, tool.args, actions);
      }

      if (name === "read_file" || name === "read") {
        return readInspector(h, item, tool.args);
      }

      if (name === "edit_file" || name === "edit") {
        return Option.isSome(stringArg(tool.args, "oldText", "old_string"))
          ? diffInspector(h, item, tool.args)
          : genericInspector(h, item, tool.args, actions);
      }

      if (name === "write_file" || name === "write") {
        return writeInspector(h, item, tool.args);
      }

      return name === "glob"
        ? globInspector(h, item)
        : grepInspector(h, item, tool.args);
    },
  });
