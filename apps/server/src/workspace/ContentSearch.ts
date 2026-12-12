import path from "node:path";

import {
  Context,
  Duration,
  Effect,
  FileSystem,
  Layer,
  Option,
  Ref,
  Schema,
  Stream,
} from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { WALK_DEPTH, WALK_SKIPPED } from "./PathSearch.ts";

export const CONTENT_QUERY_LIMIT = 256;

export const CONTENT_DEFAULT_LIMIT = 200;

export const CONTENT_MAX_LIMIT = 500;

export const CONTENT_MATCHES_PER_FILE = 100;

export const CONTENT_LINE_LIMIT = 512;

export const CONTENT_SEARCH_BUDGET = Duration.seconds(5);

export const SCAN_FILE_LIMIT = 25_000;

export const SCAN_FILE_BYTES = 1024 * 1024;

const BINARY_PROBE_BYTES = 8000;

const FILE_LIST_TIMEOUT = Duration.seconds(10);

export const ContentQuery = Schema.Struct({
  text: Schema.String,
  caseSensitive: Schema.Boolean,
  wholeWord: Schema.Boolean,
  regex: Schema.Boolean,
  limit: Schema.Int,
});

export type ContentQuery = typeof ContentQuery.Type;

export const ContentRange = Schema.Struct({
  start: Schema.Int,
  end: Schema.Int,
});

export type ContentRange = typeof ContentRange.Type;

export const ContentMatch = Schema.Struct({
  path: Schema.String,
  line: Schema.Int,
  text: Schema.String,
  ranges: Schema.Array(ContentRange),
});

export type ContentMatch = typeof ContentMatch.Type;

export const ContentSearchResult = Schema.Struct({
  matches: Schema.Array(ContentMatch),
  truncated: Schema.Boolean,
});

export type ContentSearchResult = typeof ContentSearchResult.Type;

const collected = Effect.fnUntraced(function* <E, R>(
  matches: Stream.Stream<ContentMatch, E, R>,
  limit: number
) {
  const cut = yield* Ref.make(false);
  const found = yield* matches.pipe(
    Stream.take(limit + 1),
    Stream.interruptWhen(
      Effect.andThen(Effect.sleep(CONTENT_SEARCH_BUDGET), Ref.set(cut, true))
    ),
    Stream.runCollect
  );

  return {
    found,
    result: {
      matches: found.slice(0, limit),
      truncated: found.length > limit || (yield* Ref.get(cut)),
    } satisfies ContentSearchResult,
  };
});

export class ContentSearchRefused extends Schema.TaggedError<ContentSearchRefused>()(
  "ContentSearchRefused",
  {
    reason: Schema.Literals(["empty_query", "long_query", "bad_pattern"]),
    message: Schema.String,
  }
) {}

export const SearchWithRipgrep = Context.Reference<boolean>(
  "cairn/server/workspace/SearchWithRipgrep",
  { defaultValue: () => true }
);

const RgMatch = Schema.Struct({
  type: Schema.Literal("match"),
  data: Schema.Struct({
    path: Schema.Struct({ text: Schema.String }),
    lines: Schema.Struct({ text: Schema.String }),
    line_number: Schema.Int,
    submatches: Schema.Array(
      Schema.Struct({ start: Schema.Int, end: Schema.Int })
    ),
  }),
});

const decodeRgLine = Schema.decodeOption(Schema.fromJsonString(RgMatch));

const SYNTAX_CHARACTERS = /[\^$\\.*+?()[\]{}|/]/gu;

const LINE_END = /\r?\n$/u;

const LINE_BREAK = /\r?\n/u;

export const clampContentLimit = (limit: Option.Option<number>): number =>
  Math.min(
    CONTENT_MAX_LIMIT,
    Math.max(
      1,
      Math.floor(Option.getOrElse(limit, () => CONTENT_DEFAULT_LIMIT))
    )
  );

const refusedQuery = (
  reason: ContentSearchRefused["reason"],
  message: string
) => new ContentSearchRefused({ reason, message });

export const patternOf = Effect.fnUntraced(function* (query: ContentQuery) {
  if (query.text === "") {
    return yield* refusedQuery(
      "empty_query",
      "Type something to search the thread's folder for."
    );
  }

  if (query.text.length > CONTENT_QUERY_LIMIT) {
    return yield* refusedQuery(
      "long_query",
      `Search for at most ${String(CONTENT_QUERY_LIMIT)} characters.`
    );
  }

  const literal = query.regex
    ? query.text
    : query.text.replaceAll(SYNTAX_CHARACTERS, String.raw`\$&`);
  const source = query.wholeWord
    ? String.raw`(?<![\p{L}\p{N}_])(?:${literal})(?![\p{L}\p{N}_])`
    : literal;
  const flags = query.caseSensitive ? "gu" : "giu";

  return yield* Effect.try({
    try: () => new RegExp(source, flags),
    catch: () =>
      refusedQuery(
        "bad_pattern",
        "That is not a regular expression the brain can read. Fix it, or turn off Use regular expression."
      ),
  });
});

const clippedAt = (text: string): number => {
  const code = text.codePointAt(CONTENT_LINE_LIMIT - 1);
  const splitsPair = code !== undefined && code >= 0xd8_00 && code <= 0xdb_ff;

  return splitsPair ? CONTENT_LINE_LIMIT - 1 : CONTENT_LINE_LIMIT;
};

const shownOf = (text: string): string =>
  text.length > CONTENT_LINE_LIMIT ? text.slice(0, clippedAt(text)) : text;

export const contentMatchOf = (
  file: string,
  line: number,
  text: string,
  ranges: ReadonlyArray<ContentRange>
): ContentMatch => {
  const shown = shownOf(text);

  return {
    path: file,
    line,
    text: shown,
    ranges: ranges.filter(
      (range) => range.end > range.start && range.end <= shown.length
    ),
  };
};

export const matchesInText = (
  file: string,
  text: string,
  pattern: RegExp
): ReadonlyArray<ContentMatch> => {
  const found: Array<ContentMatch> = [];
  const lines = text.split(LINE_BREAK);

  for (const [index, line] of lines.entries()) {
    if (found.length >= CONTENT_MATCHES_PER_FILE) {
      break;
    }

    const hits = [...line.matchAll(pattern)];

    if (hits.length > 0 && !(index === lines.length - 1 && line === "")) {
      found.push(
        contentMatchOf(
          file,
          index + 1,
          line,
          hits.map((hit) => ({
            start: hit.index,
            end: hit.index + hit[0].length,
          }))
        )
      );
    }
  }

  return found;
};

export const rgArgsOf = (query: ContentQuery): ReadonlyArray<string> => [
  "--json",
  "--no-config",
  "--no-follow",
  "--no-messages",
  "--color=never",
  "--sort=path",
  `--max-count=${String(CONTENT_MATCHES_PER_FILE)}`,
  `--max-filesize=${String(SCAN_FILE_BYTES)}`,
  query.caseSensitive ? "--case-sensitive" : "--ignore-case",
  ...(query.wholeWord ? ["--word-regexp"] : []),
  ...(query.regex ? [] : ["--fixed-strings"]),
  "--regexp",
  query.text,
  "--",
  ".",
];

const encoder = new TextEncoder();

const decoder = new TextDecoder();

const unitsBefore = (bytes: Uint8Array, offset: number): number =>
  decoder.decode(bytes.subarray(0, offset)).length;

const shownRanges = (
  shown: string,
  submatches: ReadonlyArray<{ readonly start: number; readonly end: number }>
): ReadonlyArray<ContentRange> => {
  const bytes = encoder.encode(shown);
  const ranges: Array<ContentRange> = [];

  for (const hit of submatches) {
    if (hit.end > bytes.length) {
      break;
    }

    ranges.push({
      start: unitsBefore(bytes, hit.start),
      end: unitsBefore(bytes, hit.end),
    });
  }

  return ranges;
};

export const rgMatchOf = (line: string): Option.Option<ContentMatch> =>
  Option.map(decodeRgLine(line), ({ data }) => {
    const text = data.lines.text.replace(LINE_END, "");

    return contentMatchOf(
      data.path.text.replace(/^\.\//u, ""),
      data.line_number,
      text,
      shownRanges(shownOf(text), data.submatches)
    );
  });

const isBinary = (bytes: Uint8Array): boolean =>
  bytes.subarray(0, BINARY_PROBE_BYTES).includes(0);

export class ContentSearch extends Context.Service<
  ContentSearch,
  {
    search(
      root: string,
      query: ContentQuery
    ): Effect.Effect<ContentSearchResult, ContentSearchRefused>;
  }
>()("cairn/server/workspace/ContentSearch") {
  static readonly layer = Layer.effect(
    ContentSearch,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

      const ripgrepped = Effect.fnUntraced(
        function* (root: string, query: ContentQuery) {
          const handle = yield* spawner.spawn(
            ChildProcess.make("rg", [...rgArgsOf(query)], {
              cwd: root,
              stdin: "ignore",
            })
          );
          const { found, result } = yield* collected(
            handle.stdout.pipe(
              Stream.decodeText(),
              Stream.splitLines,
              Stream.map(rgMatchOf),
              Stream.filter(Option.isSome),
              Stream.map((match) => match.value)
            ),
            query.limit
          );

          if (result.truncated || found.length > 0) {
            return Option.some(result);
          }

          const exitCode = Number(yield* handle.exitCode);

          return exitCode === 0 || exitCode === 1
            ? Option.some(result)
            : Option.none<ContentSearchResult>();
        },
        Effect.scoped,
        Effect.orElseSucceed(() => Option.none<ContentSearchResult>())
      );

      const gitListed = Effect.fnUntraced(
        function* (root: string) {
          const handle = yield* spawner.spawn(
            ChildProcess.make(
              "git",
              ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
              { cwd: root, stdin: "ignore" }
            )
          );
          const listed = yield* handle.stdout.pipe(
            Stream.decodeText(),
            Stream.mkString
          );
          const exitCode = Number(yield* handle.exitCode);

          return exitCode === 0
            ? Option.some(
                [...new Set(listed.split("\0"))]
                  .filter((file) => file !== "")
                  .toSorted()
              )
            : Option.none<ReadonlyArray<string>>();
        },
        Effect.scoped,
        Effect.timeoutOption(FILE_LIST_TIMEOUT),
        Effect.map(Option.flatten),
        Effect.orElseSucceed(() => Option.none<ReadonlyArray<string>>())
      );

      const walked = Effect.fnUntraced(function* (root: string) {
        const files: Array<string> = [];
        let frontier: ReadonlyArray<string> = [""];

        for (
          let depth = 0;
          depth < WALK_DEPTH &&
          frontier.length > 0 &&
          files.length < SCAN_FILE_LIMIT;
          depth += 1
        ) {
          const next: Array<string> = [];

          for (const folder of frontier) {
            const children = yield* fs
              .readDirectoryEntries(path.join(root, folder))
              .pipe(Effect.orElseSucceed(() => []));

            for (const child of children) {
              const childPath =
                folder === "" ? child.name : `${folder}/${child.name}`;

              if (child.type === "Directory" && !WALK_SKIPPED.has(child.name)) {
                next.push(childPath);
              } else if (child.type === "File") {
                files.push(childPath);
              }
            }
          }

          frontier = next;
        }

        return files.toSorted();
      });

      const scannedFile = (root: string, file: string, pattern: RegExp) =>
        Effect.gen(function* () {
          const full = path.join(root, file);
          const info = yield* fs.lstat(full);

          if (info.type !== "File" || Number(info.size) > SCAN_FILE_BYTES) {
            return [];
          }

          const bytes = yield* fs.readFile(full);

          return isBinary(bytes)
            ? []
            : matchesInText(file, decoder.decode(bytes), pattern);
        }).pipe(Effect.orElseSucceed((): ReadonlyArray<ContentMatch> => []));

      const scanned = Effect.fnUntraced(function* (
        root: string,
        query: ContentQuery,
        pattern: RegExp
      ) {
        const listed = yield* gitListed(root);
        const files = Option.isSome(listed)
          ? listed.value
          : yield* walked(root);
        const { result } = yield* collected(
          Stream.fromIterable(files.slice(0, SCAN_FILE_LIMIT)).pipe(
            Stream.mapEffect((file) => scannedFile(root, file, pattern)),
            Stream.flattenIterable
          ),
          query.limit
        );

        return result;
      });

      const search = Effect.fn("ContentSearch.search")(function* (
        root: string,
        query: ContentQuery
      ) {
        yield* patternOf(query);

        const literally = { ...query, regex: false };
        const literal = yield* patternOf(literally);

        if (!(yield* SearchWithRipgrep)) {
          return yield* scanned(root, literally, literal);
        }

        const fromRipgrep = yield* ripgrepped(root, query);

        if (Option.isSome(fromRipgrep)) {
          return fromRipgrep.value;
        }

        const asText = query.regex
          ? yield* ripgrepped(root, literally)
          : Option.none<ContentSearchResult>();

        return Option.isSome(asText)
          ? asText.value
          : yield* scanned(root, literally, literal);
      });

      return ContentSearch.of({ search });
    })
  );
}
