// What the open diff panel spends on a render, with a highlighter stub that counts what it
// tokenizes: a 300-hunk patch is parsed once and its files tokenized once, by their mounts, so a
// second render of the same Model reuses every file's view, parses nothing and tokenizes nothing;
// and the panel draws at most `MAX_TOTAL_LINES` lines across its files.

import { ThreadId } from "@cairn/protocol/Ids";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Option, Stream } from "effect";
import { HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import { beforeEach } from "vitest";

import { setHighlighter, sliceTokens } from "../timeline/markdown/Highlight.ts";
import type { Highlighter } from "../timeline/markdown/Highlight.ts";
import { LoadDiffHighlighting } from "./Command.ts";
import { DiffLoad } from "./Model.ts";
import type { DiffPanelModel, DiffPanelProps } from "./Model.ts";
import { DiffPanelComponent, MAX_TOTAL_LINES, parsedPatch } from "./View.ts";

const tokenized: Array<string> = [];

const countingHighlighter: Highlighter = {
  getLoadedLanguages: () => ["typescript"],
  codeToTokens: (code) => {
    tokenized.push(code);

    return {
      tokens: code.split("\n").map((line) => [
        {
          content: line,
          offset: 0,
          htmlStyle: { "--shiki-light": "#0550ae", "--shiki-dark": "#79c0ff" },
        },
      ]),
    };
  },
};

/** About a second when idle; a full gate on a busy machine can stretch that many times over. */
const SLOW_TEST_TIMEOUT = 60_000;

const FILES = 60;

const HUNKS_PER_FILE = 5;

/** One file's diff: `hunks` hunks of a context line, a change and a closing context line. */
const fileDiff = (path: string, hunks: number, linesPerHunk: number) => [
  `diff --git a/${path} b/${path}`,
  "index 5626abf..1e1b65b 100644",
  `--- a/${path}`,
  `+++ b/${path}`,
  ...Array.from({ length: hunks }, (_, hunk) => {
    const start = 1 + hunk * (linesPerHunk + 10);

    return [
      `@@ -${String(start)},${String(linesPerHunk)} +${String(start)},${String(linesPerHunk)} @@`,
      ...Array.from({ length: linesPerHunk }, (_empty, line) =>
        line === 1
          ? `-export const ${path.replaceAll(/\W/gu, "_")}_${String(hunk)} = 1;`
          : `+export const ${path.replaceAll(/\W/gu, "_")}_${String(hunk)}_${String(line)} = 2;`
      ),
    ];
  }).flat(),
];

const patchOf = (files: ReadonlyArray<ReadonlyArray<string>>): string =>
  [...files.flat(), ""].join("\n");

const threadId = ThreadId.make("0199f0c2-6a4e-7d4c-8a6b-000000000001");

const props: DiffPanelProps = {
  threadId,
  turn: 2,
  scope: "turn",
  path: Option.none(),
  ignoreWhitespace: false,
};

const loaded = (patch: string): DiffPanelModel => ({
  opened: { threadId, turn: 2, scope: "turn", path: Option.none() },
  scope: "turn",
  ignoreWhitespace: false,
  selectedPath: Option.none(),
  load: DiffLoad.Loaded({ patch }),
  version: 1,
  highlightedLanguages: ["typescript"],
  highlightedCode: 0,
});

const fileLines = (path: string) =>
  Locator.inside(
    Locator.attr("data-diff-file", path),
    Locator.attr("data-kind")
  );

describe("the diff panel's cost", () => {
  beforeEach(() => {
    tokenized.length = 0;
    setHighlighter(countingHighlighter);
  });

  it.live(
    "renders a 300-hunk patch a second time with no parse and no tokenization",
    () =>
      Effect.gen(function* () {
        const patch = patchOf(
          Array.from({ length: FILES }, (_, file) =>
            fileDiff(`src/cost${String(file)}.ts`, HUNKS_PER_FILE, 4)
          )
        );

        const model = loaded(patch);
        const { files } = parsedPatch(patch);
        const s = yield* HtmlScene.make(DiffPanelComponent, props);

        s.given(model);

        // Each file's mount loads its grammar; what it does next is tokenize the file's shown lines
        // into the cache, which the loop below does in its place.
        for (const shown of files) {
          s.expectMount(
            Locator.attr("data-diff-file", shown.file.path),
            LoadDiffHighlighting({
              language: "typescript",
              code: Option.some(shown.code),
            })
          ).mounted(
            Locator.attr("data-diff-file", shown.file.path),
            LoadDiffHighlighting,
            "loaded"
          );
        }

        for (const shown of files) {
          yield* Stream.runDrain(sliceTokens(shown.code, "typescript"));
        }

        assert.strictEqual(files.length, FILES);
        assert.strictEqual(tokenized.length, FILES);

        tokenized.length = 0;

        // Renders the same Model twice, the first drawing the tokens the cache now holds; throws
        // unless the second reuses every file's view, which a new parse (new file objects) or new
        // tokens would not allow.
        s.expectLazyReused();

        assert.strictEqual(tokenized.length, 0);
        assert.strictEqual(parsedPatch(patch), parsedPatch(patch));
      }).pipe(Effect.scoped),
    SLOW_TEST_TIMEOUT
  );

  it.effect(
    "draws at most MAX_TOTAL_LINES lines across its files",
    () =>
      Effect.gen(function* () {
        const patch = patchOf(
          ["a", "b", "c", "d"].map((name) => fileDiff(`${name}.txt`, 1, 1500))
        );

        const s = yield* HtmlScene.make(DiffPanelComponent, props);

        s.given(loaded(patch))
          .expect(fileLines("a.txt"))
          .toHaveCount(1500)
          .expect(fileLines("c.txt"))
          .toHaveCount(MAX_TOTAL_LINES - 3000)
          .expect(fileLines("d.txt"))
          .toHaveCount(0);
        assert.include(
          Locator.textOf(s.get(Locator.attr("data-diff-file", "c.txt"))),
          `${String(4500 - MAX_TOTAL_LINES)} more lines not shown`
        );
        assert.include(
          Locator.textOf(s.get(Locator.attr("data-diff-file", "d.txt"))),
          "1500 more lines not shown"
        );
        assert.lengthOf(s.pending, 0);
      }).pipe(Effect.scoped),
    SLOW_TEST_TIMEOUT
  );
});
