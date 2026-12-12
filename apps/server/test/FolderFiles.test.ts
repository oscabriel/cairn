import { execFileSync } from "node:child_process";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";

import { NodeServices } from "@effect/platform-node";
import { assert, describe, it } from "@effect/vitest";
import { Duration, Effect, Layer, Option } from "effect";

import {
  FolderFiles,
  TEXT_PREVIEW_BYTES,
  wholeCharacters,
} from "../src/workspace/FolderFiles.ts";
import type { FolderFileRefused } from "../src/workspace/FolderFiles.ts";
import { tempDir, testLimit } from "./TestKit.ts";

const FilesLayer = FolderFiles.layer.pipe(Layer.provide(NodeServices.layer));

interface Tree {
  readonly root: string;
  readonly outside: string;
}

const PNG_1X1 = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC",
  "base64"
);

const tree = Effect.gen(function* () {
  const dir = yield* tempDir("cairn-folder-files-");
  const root = path.join(dir, "project");
  const outside = path.join(dir, "outside");

  mkdirSync(path.join(root, "src", "deep"), { recursive: true });
  mkdirSync(path.join(root, ".git"));
  mkdirSync(outside);
  writeFileSync(path.join(root, "src", "app.ts"), "export const a = 1;\n");
  writeFileSync(path.join(root, "README.md"), "# Readme\n");
  writeFileSync(path.join(root, "table.csv"), "a,b\n1,2\n");
  writeFileSync(path.join(root, "page.html"), "<p>hi</p>");
  writeFileSync(path.join(root, "dot.png"), PNG_1X1);
  writeFileSync(path.join(root, "nul.bin"), Buffer.from([0x61, 0x00, 0x62]));
  writeFileSync(path.join(root, "latin1.txt"), Buffer.from([0x63, 0xe9, 0x21]));
  writeFileSync(path.join(outside, "secret.txt"), "secret\n");
  symlinkSync(path.join(outside, "secret.txt"), path.join(root, "escape.txt"));
  symlinkSync(outside, path.join(root, "escape-dir"));
  symlinkSync(path.join(root, "gone.txt"), path.join(root, "dangling.txt"));
  symlinkSync(path.join(root, "src", "app.ts"), path.join(root, "alias.ts"));

  return { root, outside } satisfies Tree;
});

const refusalOf = <A>(
  effect: Effect.Effect<A, FolderFileRefused>
): Effect.Effect<string> =>
  effect.pipe(
    Effect.as("accepted"),
    Effect.catchTag("FolderFileRefused", (refused) =>
      Effect.succeed(refused.reason)
    )
  );

describe("folder files", () => {
  it.live("reads a text file by a relative path and by an absolute one", () =>
    Effect.gen(function* () {
      const { root } = yield* tree;
      const files = yield* FolderFiles;
      const relative = yield* files.read(root, "src/app.ts");
      const absolute = yield* files.read(root, path.join(root, "src/app.ts"));

      assert.deepStrictEqual(relative, {
        kind: "text",
        path: "src/app.ts",
        sizeBytes: 20,
        truncated: false,
        content: "export const a = 1;\n",
      });
      assert.deepStrictEqual(absolute, relative);
    }).pipe(Effect.provide(FilesLayer))
  );

  it.live("classifies markdown, delimited, HTML, image and folder paths", () =>
    Effect.gen(function* () {
      const { root } = yield* tree;
      const files = yield* FolderFiles;
      const kinds = yield* Effect.forEach(
        ["README.md", "table.csv", "page.html", "dot.png", "src", ""],
        (name) => Effect.map(files.read(root, name), (found) => found.kind)
      );
      const image = yield* files.read(root, "dot.png");

      assert.deepStrictEqual(kinds, [
        "markdown",
        "delimited",
        "html",
        "image",
        "directory",
        "directory",
      ]);
      assert.deepStrictEqual(image, {
        kind: "image",
        path: "dot.png",
        sizeBytes: PNG_1X1.length,
        mimeType: "image/png",
      });
    }).pipe(Effect.provide(FilesLayer))
  );

  it.live("calls a NUL byte or invalid UTF-8 binary", () =>
    Effect.gen(function* () {
      const { root } = yield* tree;
      const files = yield* FolderFiles;
      const nul = yield* files.read(root, "nul.bin");
      const latin = yield* files.read(root, "latin1.txt");

      assert.strictEqual(nul.kind, "binary");
      assert.strictEqual(latin.kind, "binary");
    }).pipe(Effect.provide(FilesLayer))
  );

  it.live(
    "cuts text at 1 MiB on a whole character and says it was cut",
    () =>
      Effect.gen(function* () {
        const { root } = yield* tree;
        const files = yield* FolderFiles;
        const body = `${"a".repeat(TEXT_PREVIEW_BYTES - 1)}é and more`;

        writeFileSync(path.join(root, "big.txt"), body);

        const found = yield* files.read(root, "big.txt");

        assert.strictEqual(found.kind, "text");
        assert.isTrue("truncated" in found && found.truncated);
        assert.strictEqual(
          "content" in found ? found.content.length : -1,
          TEXT_PREVIEW_BYTES - 1
        );
      }).pipe(Effect.provide(FilesLayer)),
    testLimit(15_000)
  );

  it("keeps whole characters when a cut splits one", () => {
    const encoded = new TextEncoder().encode("aé");

    assert.deepStrictEqual(
      [...wholeCharacters(encoded.subarray(0, 2))],
      [0x61]
    );
    assert.deepStrictEqual([...wholeCharacters(encoded)], [...encoded]);
  });

  it.live("refuses traversal and absolute paths outside the folder", () =>
    Effect.gen(function* () {
      const { root, outside } = yield* tree;
      const files = yield* FolderFiles;
      const reasons = yield* Effect.forEach(
        [
          "../outside/secret.txt",
          "src/../../outside/secret.txt",
          path.join(outside, "secret.txt"),
          "/etc/passwd",
          "a\0b",
        ],
        (requested) => refusalOf(files.read(root, requested))
      );

      assert.deepStrictEqual(reasons, [
        "outside_folder",
        "outside_folder",
        "outside_folder",
        "outside_folder",
        "bad_path",
      ]);
    }).pipe(Effect.provide(FilesLayer))
  );

  it.live("refuses links that leave the folder and links to nothing", () =>
    Effect.gen(function* () {
      const { root } = yield* tree;
      const files = yield* FolderFiles;
      const reasons = yield* Effect.forEach(
        ["escape.txt", "escape-dir/secret.txt", "dangling.txt", "missing.txt"],
        (requested) => refusalOf(files.read(root, requested))
      );
      const alias = yield* files.read(root, "alias.ts");

      assert.deepStrictEqual(reasons, [
        "outside_folder",
        "outside_folder",
        "not_found",
        "not_found",
      ]);
      assert.strictEqual(alias.path, "src/app.ts");
    }).pipe(Effect.provide(FilesLayer))
  );

  it.live("refuses a FIFO without waiting for a writer", () =>
    Effect.gen(function* () {
      const { root } = yield* tree;
      const files = yield* FolderFiles;

      execFileSync("mkfifo", [path.join(root, "pipe")]);

      const reason = yield* refusalOf(files.read(root, "pipe")).pipe(
        Effect.timeoutOption(Duration.millis(testLimit(2000)))
      );
      const served = yield* refusalOf(files.serve(root, "pipe", false));
      const handed = yield* refusalOf(files.serve(root, "pipe", true));

      assert.deepStrictEqual(reason, Option.some("not_a_file"));
      assert.strictEqual(served, "not_servable");
      assert.strictEqual(handed, "not_a_file");
    }).pipe(Effect.provide(FilesLayer))
  );

  it.live(
    "lists a folder with folders first, without .git or escaping links",
    () =>
      Effect.gen(function* () {
        const { root } = yield* tree;
        const files = yield* FolderFiles;
        const top = yield* files.list(root, "");
        const src = yield* files.list(root, "src");
        const notFolder = yield* refusalOf(files.list(root, "README.md"));

        assert.deepStrictEqual(
          top.entries.map((entry) => `${entry.kind}:${entry.name}`),
          [
            "directory:src",
            "file:alias.ts",
            "file:dot.png",
            "file:latin1.txt",
            "file:nul.bin",
            "file:page.html",
            "file:README.md",
            "file:table.csv",
          ]
        );
        assert.deepStrictEqual(top.parent, Option.none());
        assert.deepStrictEqual(src.parent, Option.some(""));
        assert.deepStrictEqual(
          src.entries.map((entry) => entry.path),
          ["src/deep", "src/app.ts"]
        );
        assert.strictEqual(notFolder, "not_a_directory");
      }).pipe(Effect.provide(FilesLayer))
  );

  it.live("serves images, PDFs and HTML pages and nothing else", () =>
    Effect.gen(function* () {
      const { root } = yield* tree;
      const files = yield* FolderFiles;
      const image = yield* files.serve(root, "dot.png", false);
      const text = yield* refusalOf(files.serve(root, "src/app.ts", false));
      const escaped = yield* refusalOf(files.serve(root, "escape.txt", false));

      assert.strictEqual(image.mimeType, "image/png");
      assert.deepStrictEqual([...image.bytes], [...PNG_1X1]);
      assert.strictEqual(text, "not_servable");
      assert.strictEqual(escaped, "outside_folder");
    }).pipe(Effect.provide(FilesLayer))
  );

  it.live(
    "hands any regular file inside the folder over for download, and no folder",
    () =>
      Effect.gen(function* () {
        const { root } = yield* tree;
        const files = yield* FolderFiles;
        const binary = yield* files.serve(root, "nul.bin", true);
        const text = yield* files.servable(root, "src/app.ts", true);
        const folder = yield* refusalOf(files.servable(root, "src", true));
        const shown = yield* refusalOf(
          files.servable(root, "src/app.ts", false)
        );
        const escaped = yield* refusalOf(
          files.servable(root, "escape.txt", true)
        );

        assert.deepStrictEqual(
          {
            kind: binary.kind,
            type: binary.mimeType,
            name: binary.name,
            bytes: [...binary.bytes],
          },
          {
            kind: "download",
            type: "application/octet-stream",
            name: "nul.bin",
            bytes: [0x61, 0x00, 0x62],
          }
        );
        assert.strictEqual(text.relative, "src/app.ts");
        assert.deepStrictEqual(
          [folder, shown, escaped],
          ["not_a_file", "not_servable", "outside_folder"]
        );
      }).pipe(Effect.provide(FilesLayer))
  );
});
