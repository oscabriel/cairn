import { execFileSync } from "node:child_process";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";

import { NodeServices } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Layer } from "effect";

import {
  PathSearch,
  rankPaths,
  withParents,
} from "../src/workspace/PathSearch.ts";
import { tempDir } from "./TestKit.ts";

const SearchLayer = PathSearch.layer.pipe(Layer.provide(NodeServices.layer));

const indexOfFiles = (files: ReadonlyArray<string>) =>
  withParents(files, false);

describe("path search", () => {
  it("derives every parent folder from the file list", () => {
    const index = indexOfFiles(["src/a/b.ts", "src/c.ts", "top.md"]);

    assert.deepStrictEqual(
      index.entries.map((entry) => `${entry.kind}:${entry.path}`),
      [
        "directory:src/a",
        "directory:src",
        "file:src/a/b.ts",
        "file:src/c.ts",
        "file:top.md",
      ]
    );
  });

  it("ranks an exact name, then a name prefix, a path prefix, a name part, a path part and a subsequence", () => {
    const index = indexOfFiles([
      "docs/guide/composer.md",
      "apps/web/src/features/thread/Composer.ts",
      "apps/web/src/features/thread/ComposerMenu.ts",
      "composer/notes.txt",
      "apps/web/src/kit/SlashComposerHint.ts",
      "apps/server/src/composer-rules/a.ts",
      "c/o/m/p/o/s/e/r.txt",
    ]);

    const found = rankPaths(index, "composer", 100).entries.map(
      (entry) => entry.path
    );

    assert.deepStrictEqual(found, [
      "composer",
      "docs/guide/composer.md",
      "apps/server/src/composer-rules",
      "apps/web/src/features/thread/Composer.ts",
      "apps/web/src/features/thread/ComposerMenu.ts",
      "composer/notes.txt",
      "apps/web/src/kit/SlashComposerHint.ts",
      "apps/server/src/composer-rules/a.ts",
      "c/o/m/p/o/s/e/r.txt",
    ]);
  });

  it("breaks ties by the shorter path, and lists the shallowest entries for an empty query", () => {
    const index = indexOfFiles(["b/app.ts", "a/app.ts", "z/y/app.ts", "x.md"]);

    assert.deepStrictEqual(
      rankPaths(index, "app.ts", 2).entries.map((entry) => entry.path),
      ["a/app.ts", "b/app.ts"]
    );
    assert.isTrue(rankPaths(index, "app.ts", 2).truncated);
    assert.deepStrictEqual(
      rankPaths(index, "", 4).entries.map((entry) => entry.path),
      ["a", "b", "z", "x.md"]
    );
  });

  it.live(
    "indexes with rg, keeps out ignored files and does not follow links",
    () =>
      Effect.gen(function* () {
        const dir = yield* tempDir("cairn-path-search-");
        const root = path.join(dir, "project");
        const outside = path.join(dir, "outside");

        mkdirSync(path.join(root, "src"), { recursive: true });
        mkdirSync(outside);
        execFileSync("git", ["init", "--quiet", root]);
        writeFileSync(path.join(root, ".gitignore"), "build/\n");
        writeFileSync(path.join(root, "src", "main.ts"), "");
        mkdirSync(path.join(root, "build"));
        writeFileSync(path.join(root, "build", "main.js"), "");
        writeFileSync(path.join(outside, "far.ts"), "");
        symlinkSync(outside, path.join(root, "linked"));

        const search = yield* PathSearch;
        const index = yield* search.indexOf(root);
        const paths = index.entries.map((entry) => entry.path);
        const found = yield* search.search(root, "main", 10);

        assert.include(paths, "src/main.ts");
        assert.include(paths, "src");
        assert.notInclude(paths, "build/main.js");
        assert.notInclude(paths, "linked/far.ts");
        assert.deepStrictEqual(
          found.entries.map((entry) => entry.path),
          ["src/main.ts"]
        );
      }).pipe(Effect.provide(SearchLayer))
  );
});
