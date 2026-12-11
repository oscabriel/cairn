import { describe, expect, it } from "@effect/vitest";
import { Effect, Option } from "effect";
import { Html } from "effect/ui/html";
import { HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import { highlightedLines } from "../src/features/thread/ChatMarkdown.ts";
import { loadGrammar } from "../src/features/thread/GrammarLoader.ts";
import {
  HighlightedCode,
  HighlightedCodeMessage,
  LoadGrammar,
} from "../src/features/thread/HighlightedCode.ts";
import type { HighlightedCodeProps } from "../src/features/thread/HighlightedCode.ts";
import {
  grammarOf,
  highlight,
  highlightFence,
  languageOf,
} from "../src/features/thread/SyntaxHighlight.ts";
import type { HighlightLine } from "../src/features/thread/SyntaxHighlight.ts";

const C_SOURCE =
  '#include <stdio.h>\nint main(void) {\n  return printf("beds\\n");\n}';

const PYTHON_SOURCE = "@dataclass\nclass Bed:\n    rows: int = 4  # north side";

const kindOf = (lines: ReadonlyArray<HighlightLine>, text: string) =>
  lines.flat().find((token) => token.text === text)?.kind;

describe("grammar highlighting", () => {
  it("names the grammar a fence asks for", () => {
    expect(grammarOf("ts")).toStrictEqual(Option.some("typescript"));
    expect(grammarOf("C++")).toStrictEqual(Option.some("cpp"));
    expect(grammarOf("console")).toStrictEqual(Option.some("shellsession"));
    expect(grammarOf("kotlin")).toStrictEqual(Option.none());
    expect(grammarOf("diff")).toStrictEqual(Option.none());
  });

  it.effect("highlights a C block by its grammar once the grammar loads", () =>
    Effect.gen(function* () {
      const before = highlightFence(C_SOURCE, "c", true);

      expect(
        before.flat().filter((token) => token.kind !== "plain")
      ).toStrictEqual([]);

      yield* loadGrammar("c");

      const after = highlightFence(C_SOURCE, "c", true);

      expect(kindOf(after, "int")).toBe("keyword");
      expect(kindOf(after, "return")).toBe("keyword");
      expect(kindOf(after, "main")).toBe("function");
      expect(
        after.map((line) => line.map((token) => token.text).join(""))
      ).toStrictEqual(C_SOURCE.split("\n"));
    })
  );

  it.effect("keeps the built-in tokenizer while a grammar loads", () =>
    Effect.sync(() => {
      const source = "func main() { fmt.Println(42) }";

      expect(highlightFence(source, "go", true)).toBe(
        highlight(source, languageOf("go"))
      );
    })
  );

  it.effect("keeps the built-in tokenizer for streaming text", () =>
    Effect.gen(function* () {
      yield* loadGrammar("python");

      const builtIn = highlight(PYTHON_SOURCE, languageOf("python"));

      expect(highlightFence(PYTHON_SOURCE, "python", false)).toBe(builtIn);
      expect(kindOf(builtIn, "@dataclass")).toBe("meta");
      expect(
        kindOf(highlightFence(PYTHON_SOURCE, "python", true), "@dataclass")
      ).toBeUndefined();
    })
  );

  it.effect(
    "gives regular expressions and Markdown emphasis their own kinds",
    () =>
      Effect.gen(function* () {
        yield* loadGrammar("typescript");
        yield* loadGrammar("markdown");

        const script = highlightFence(
          "const beds = /north|south/u;",
          "ts",
          true
        );
        const note = highlightFence(
          "Water **daily** and _gently_.",
          "md",
          true
        );

        expect(kindOf(script, "/north|south/u")).toBe("regex");
        expect(kindOf(note, "**daily**")).toBe("strong");
        expect(kindOf(note, "_gently_")).toBe("emphasis");
      })
  );

  it("leaves a language no tokenizer knows plain", () => {
    const lines = highlightFence(
      'fun main() = println("beds")',
      "kotlin",
      true
    );

    expect(lines.flat().map((token) => token.kind)).toStrictEqual(["plain"]);
  });

  it("keeps a diff on the line tokenizer", () => {
    const patch = "@@ -1 +1 @@\n-old bed\n+new bed";

    expect(highlightFence(patch, "diff", true)).toBe(highlight(patch, "diff"));
  });
});

const codeScene = (props: HighlightedCodeProps) =>
  HtmlScene.make(HighlightedCode, props, {
    elements: Html,
    view: ({ lines }, h) => h.code.children(highlightedLines(h, lines)),
  });

describe("highlighted code", () => {
  it.effect("shows built-in colours until its grammar arrives", () =>
    Effect.gen(function* () {
      const s = yield* codeScene({
        text: "auto beds = std::size(rows);\nreturn beds;",
        fence: "cpp",
        streaming: false,
      });

      s.expectExact(LoadGrammar.make({ grammar: "cpp" }))
        .expect(Locator.className("code-line"))
        .toHaveCount(2)
        .expect(Locator.className("syn-keyword"))
        .toHaveCount(0);

      yield* loadGrammar("cpp");

      s.resolve(LoadGrammar, HighlightedCodeMessage.LoadedGrammar())
        .expect(Locator.className("syn-keyword"))
        .toHaveCount(2)
        .expect(Locator.className("code-line"))
        .toHaveCount(2);
    })
  );

  it.effect("keeps a streaming block on the built-in tokenizer", () =>
    Effect.gen(function* () {
      yield* loadGrammar("python");

      const s = yield* codeScene({
        text: PYTHON_SOURCE,
        fence: "python",
        streaming: true,
      });

      s.expect(Locator.className("syn-meta")).toHaveText("@dataclass");
    })
  );

  it.effect("asks for no grammar a language lacks", () =>
    Effect.gen(function* () {
      const s = yield* codeScene({
        text: "defmodule Beds do\nend",
        fence: "elixir",
        streaming: false,
      });

      s.expect(Locator.className("code-line")).toHaveCount(2);
    })
  );
});
