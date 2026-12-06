import type {
  SearchEntriesResult,
  SearchEntry,
} from "@cairn/protocol/Projects";
import { NodeServices } from "@effect/platform-node";
import {
  Context,
  Duration,
  Effect,
  Layer,
  Option,
  Schema,
  Stream,
} from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { Git, GIT_DEFAULTS } from "../git/Git.ts";
import { Worktrees } from "./Worktrees.ts";

export const MAX_SEARCH_RESULTS = 80;

const MAX_LISTED_FILES = 50_000;

const LIST_TIMEOUT = Duration.seconds(10);

export class FileSearchError extends Schema.TaggedError<FileSearchError>()(
  "FileSearchError",
  {
    message: Schema.String,
    root: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  }
) {}

interface Ranked {
  readonly entry: SearchEntry;
  readonly rank: number;
}

const baseName = (entryPath: string) =>
  entryPath.slice(entryPath.lastIndexOf("/") + 1);

const isSubsequence = (needle: string, haystack: string) => {
  let index = 0;

  for (const char of haystack) {
    if (char === needle.charAt(index)) {
      index += 1;

      if (index === needle.length) {
        return true;
      }
    }
  }

  return needle.length === 0;
};

export const matchRank = (
  entryPath: string,
  query: string
): Option.Option<number> => {
  const lowerPath = entryPath.toLowerCase();
  const name = baseName(lowerPath);

  if (query === "") {
    return Option.some(0);
  }

  if (name === query) {
    return Option.some(0);
  }

  if (name.startsWith(query)) {
    return Option.some(1);
  }

  if (name.includes(query)) {
    return Option.some(2);
  }

  if (lowerPath.includes(query)) {
    return Option.some(3);
  }

  return isSubsequence(query, lowerPath) ? Option.some(4) : Option.none();
};

export const entriesOf = (
  files: ReadonlyArray<string>
): ReadonlyArray<SearchEntry> => {
  const directories = new Set<string>();

  for (const file of files) {
    let end = file.lastIndexOf("/");

    while (end > 0) {
      const directory = file.slice(0, end);

      if (directories.has(directory)) {
        break;
      }

      directories.add(directory);
      end = directory.lastIndexOf("/");
    }
  }

  return [
    ...[...directories].map((entryPath): SearchEntry => ({
      path: entryPath,
      kind: "directory",
    })),
    ...files.map((entryPath): SearchEntry => ({
      path: entryPath,
      kind: "file",
    })),
  ];
};

export const rankEntries = (
  entries: ReadonlyArray<SearchEntry>,
  query: string,
  limit: number
): SearchEntriesResult => {
  const needle = query.trim().toLowerCase();
  const ranked: Array<Ranked> = [];

  for (const entry of entries) {
    const rank = matchRank(entry.path, needle);

    if (Option.isSome(rank)) {
      ranked.push({ entry, rank: rank.value });
    }
  }

  ranked.sort(
    (left, right) =>
      left.rank - right.rank ||
      left.entry.path.length - right.entry.path.length ||
      left.entry.path.localeCompare(right.entry.path)
  );

  return {
    entries: ranked.slice(0, limit).map((item) => item.entry),
    truncated: ranked.length > limit,
  };
};

const failure = (root: string) => (cause: { readonly message: string }) =>
  new FileSearchError({
    message: `FileSearch could not list the files under ${root}: ${cause.message}. Check that the folder exists.`,
    root,
    cause,
  });

const split = (out: string) =>
  out
    .split("\0")
    .filter((entry) => entry !== "")
    .slice(0, MAX_LISTED_FILES);

export class FileSearch extends Context.Service<
  FileSearch,
  {
    search(
      root: string,
      query: string,
      limit: number
    ): Effect.Effect<SearchEntriesResult, FileSearchError>;
  }
>()("cairn/server/projects/FileSearch") {
  static readonly layerNoDeps = Layer.effect(
    FileSearch,
    Effect.gen(function* () {
      const git = yield* Git;
      const worktrees = yield* Worktrees;
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

      const gitFiles = (root: string) =>
        git
          .stdoutWith(
            "FileSearch.search",
            root,
            [
              "ls-files",
              "--cached",
              "--others",
              "--exclude-standard",
              "--deduplicate",
              "-z",
            ],
            { ...GIT_DEFAULTS, timeout: LIST_TIMEOUT }
          )
          .pipe(Effect.map(split), Effect.mapError(failure(root)));

      const fdFiles = (root: string) =>
        spawner
          .spawn(
            ChildProcess.make(
              "fd",
              [
                "--type",
                "f",
                "--print0",
                "--max-results",
                String(MAX_LISTED_FILES),
                "--base-directory",
                root,
              ],
              { stdin: "ignore" }
            )
          )
          .pipe(
            Effect.flatMap((handle) =>
              Stream.mkString(Stream.decodeText(handle.stdout))
            ),
            Effect.scoped,
            Effect.timeout(LIST_TIMEOUT),
            Effect.map((out) =>
              split(out).map((file) => file.replace(/^\.\//u, ""))
            ),
            Effect.mapError(failure(root))
          );

      const search = Effect.fn("FileSearch.search")(function* (
        root: string,
        query: string,
        limit: number
      ) {
        const files = (yield* worktrees.isRepository(root))
          ? yield* gitFiles(root)
          : yield* fdFiles(root);

        return rankEntries(
          entriesOf(files),
          query,
          Math.min(limit, MAX_SEARCH_RESULTS)
        );
      });

      return FileSearch.of({ search });
    })
  );

  static readonly layer = this.layerNoDeps.pipe(
    Layer.provide(NodeServices.layer)
  );
}
