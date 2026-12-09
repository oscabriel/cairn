import path from "node:path";

import {
  Cache,
  Context,
  Duration,
  Effect,
  FileSystem,
  Layer,
  Option,
  Schema,
  Stream,
} from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { EntryKind } from "./FolderFiles.ts";

export const PATH_INDEX_LIMIT = 25_000;

export const PATH_INDEX_TTL = Duration.seconds(30);

export const PATH_INDEX_ROOTS = 16;

export const PATH_INDEX_TIMEOUT = Duration.seconds(10);

export const SEARCH_DEFAULT_LIMIT = 40;

export const SEARCH_MAX_LIMIT = 100;

export const WALK_SKIPPED: ReadonlySet<string> = new Set([
  ".git",
  "node_modules",
]);

export const WALK_DEPTH = 12;

export const PathEntry = Schema.Struct({
  path: Schema.String,
  kind: EntryKind,
});

export type PathEntry = typeof PathEntry.Type;

export const PathSearchResult = Schema.Struct({
  entries: Schema.Array(PathEntry),
  truncated: Schema.Boolean,
});

export type PathSearchResult = typeof PathSearchResult.Type;

export interface PathIndex {
  readonly entries: ReadonlyArray<PathEntry>;
  readonly capped: boolean;
}

const RG_ARGS: ReadonlyArray<string> = [
  "--files",
  "--no-config",
  "--no-follow",
  "--color=never",
  "--no-messages",
];

export const withParents = (
  files: ReadonlyArray<string>,
  capped: boolean
): PathIndex => {
  const folders = new Set<string>();

  for (const file of files) {
    let parent = path.posix.dirname(file);

    while (parent !== "." && parent !== "/" && !folders.has(parent)) {
      folders.add(parent);
      parent = path.posix.dirname(parent);
    }
  }

  const entries: Array<PathEntry> = [
    ...[...folders].map((folder): PathEntry => ({
      path: folder,
      kind: "directory",
    })),
    ...files.map((file): PathEntry => ({ path: file, kind: "file" })),
  ];

  return {
    entries: entries.slice(0, PATH_INDEX_LIMIT),
    capped: capped || entries.length > PATH_INDEX_LIMIT,
  };
};

const basenameOf = (entryPath: string): string =>
  entryPath.slice(entryPath.lastIndexOf("/") + 1);

const depthOf = (entryPath: string): number => entryPath.split("/").length - 1;

const isSubsequence = (query: string, haystack: string): boolean => {
  let at = 0;

  for (const character of haystack) {
    if (character === query[at]) {
      at += 1;

      if (at === query.length) {
        return true;
      }
    }
  }

  return query.length === 0;
};

export const tierOf = (
  entry: PathEntry,
  query: string
): Option.Option<number> => {
  const full = entry.path.toLowerCase();
  const name = basenameOf(full);

  if (name === query) {
    return Option.some(0);
  }

  if (name.startsWith(query)) {
    return Option.some(1);
  }

  if (full.startsWith(query)) {
    return Option.some(2);
  }

  if (name.includes(query)) {
    return Option.some(3);
  }

  if (full.includes(query)) {
    return Option.some(4);
  }

  return isSubsequence(query, full) ? Option.some(5) : Option.none();
};

const byPath = (left: PathEntry, right: PathEntry): number =>
  left.path.length - right.path.length ||
  (left.path < right.path ? -1 : Number(left.path > right.path));

export const clampLimit = (limit: Option.Option<number>): number =>
  Math.min(
    SEARCH_MAX_LIMIT,
    Math.max(1, Math.floor(Option.getOrElse(limit, () => SEARCH_DEFAULT_LIMIT)))
  );

export const rankPaths = (
  index: PathIndex,
  rawQuery: string,
  limit: number
): PathSearchResult => {
  const query = rawQuery.trim().toLowerCase().replace(/^\.\//u, "");

  if (query === "") {
    const shallow = index.entries.toSorted(
      (left, right) =>
        depthOf(left.path) - depthOf(right.path) ||
        Number(left.kind === "file") - Number(right.kind === "file") ||
        byPath(left, right)
    );

    return {
      entries: shallow.slice(0, limit),
      truncated: index.capped || shallow.length > limit,
    };
  }

  const ranked = index.entries
    .flatMap((entry) =>
      Option.match(tierOf(entry, query), {
        onNone: () => [],
        onSome: (tier) => [{ entry, tier }],
      })
    )
    .toSorted(
      (left, right) => left.tier - right.tier || byPath(left.entry, right.entry)
    );

  return {
    entries: ranked.slice(0, limit).map(({ entry }) => entry),
    truncated: index.capped || ranked.length > limit,
  };
};

export class PathSearch extends Context.Service<
  PathSearch,
  {
    search(
      root: string,
      query: string,
      limit: number
    ): Effect.Effect<PathSearchResult>;
    indexOf(root: string): Effect.Effect<PathIndex>;
  }
>()("cairn/server/workspace/PathSearch") {
  static readonly layer = Layer.effect(
    PathSearch,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

      const listed = Effect.fnUntraced(
        function* (root: string) {
          const handle = yield* spawner.spawn(
            ChildProcess.make("rg", [...RG_ARGS], {
              cwd: root,
              stdin: "ignore",
            })
          );
          const files = yield* handle.stdout.pipe(
            Stream.decodeText(),
            Stream.splitLines,
            Stream.filter((line) => line !== ""),
            Stream.take(PATH_INDEX_LIMIT + 1),
            Stream.runCollect
          );
          const capped = files.length > PATH_INDEX_LIMIT;
          const exitCode = capped ? 0 : Number(yield* handle.exitCode);

          return exitCode === 0 || (exitCode === 1 && files.length === 0)
            ? Option.some(
                withParents(
                  files
                    .slice(0, PATH_INDEX_LIMIT)
                    .map((file) => file.replace(/^\.\//u, "")),
                  capped
                )
              )
            : Option.none<PathIndex>();
        },
        Effect.scoped,
        Effect.timeoutOption(PATH_INDEX_TIMEOUT),
        Effect.map(Option.flatten),
        Effect.orElseSucceed(() => Option.none<PathIndex>())
      );

      const walked = Effect.fnUntraced(function* (root: string) {
        const entries: Array<PathEntry> = [];
        let frontier: ReadonlyArray<string> = [""];

        for (
          let depth = 0;
          depth < WALK_DEPTH &&
          frontier.length > 0 &&
          entries.length < PATH_INDEX_LIMIT;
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
                entries.push({ path: childPath, kind: "directory" });
                next.push(childPath);
              } else if (child.type === "File") {
                entries.push({ path: childPath, kind: "file" });
              }
            }
          }

          frontier = next;
        }

        return {
          entries: entries.slice(0, PATH_INDEX_LIMIT),
          capped: entries.length > PATH_INDEX_LIMIT || frontier.length > 0,
        } satisfies PathIndex;
      });

      const cache = yield* Cache.make({
        capacity: PATH_INDEX_ROOTS,
        timeToLive: PATH_INDEX_TTL,
        lookup: (root: string) =>
          Effect.flatMap(listed(root), (found) =>
            Option.match(found, {
              onSome: Effect.succeed,
              onNone: () => walked(root),
            })
          ),
      });

      const indexOf = (root: string) => Cache.get(cache, root);

      const search = Effect.fn("PathSearch.search")(function* (
        root: string,
        query: string,
        limit: number
      ) {
        return rankPaths(yield* indexOf(root), query, limit);
      });

      return PathSearch.of({ search, indexOf });
    })
  );
}
