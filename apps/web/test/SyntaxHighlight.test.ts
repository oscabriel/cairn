import { describe, expect, it } from "@effect/vitest";
import { Effect, Option, Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import {
  chatMarkdown,
  highlightedLines,
} from "../src/features/thread/ChatMarkdown.ts";
import {
  loadedGrammar,
  loadGrammar,
} from "../src/features/thread/GrammarLoader.ts";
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

const GO_SOURCE = 'func main() {\n\tbeds := []string{"north"}\n}';

const kindOf = (lines: ReadonlyArray<HighlightLine>, text: string) =>
  lines.flat().find((token) => token.text === text)?.kind;

const token = (kind: string, text: string): Locator.Locator =>
  Locator.and(Locator.className(`syn-${kind}`), Locator.text(text));

describe("grammar highlighting", () => {
  it("names the grammar a fence asks for", () => {
    expect(grammarOf("ts")).toStrictEqual(Option.some("typescript"));
    expect(grammarOf("C++")).toStrictEqual(Option.some("cpp"));
    expect(grammarOf("console")).toStrictEqual(Option.some("shellsession"));
    expect(["kotlin", "diff", "rest"].map(grammarOf)).toStrictEqual([
      Option.none(),
      Option.none(),
      Option.none(),
    ]);
  });

  it.effect("highlights a C block by its grammar once the grammar loads", () =>
    Effect.gen(function* () {
      yield* loadGrammar("c");

      const lines = highlightFence(C_SOURCE, "c", true);

      expect(kindOf(lines, "int")).toBe("keyword");
      expect(kindOf(lines, "return")).toBe("keyword");
      expect(kindOf(lines, "main")).toBe("function");
      expect(
        lines.map((line) => line.map((part) => part.text).join(""))
      ).toStrictEqual(C_SOURCE.split("\n"));
    })
  );

  it.effect("keeps the built-in tokenizer for streaming text", () =>
    Effect.gen(function* () {
      yield* loadGrammar("python");

      const builtIn = highlight(PYTHON_SOURCE, languageOf("python"));
      const settled = highlightFence(PYTHON_SOURCE, "python", true);

      expect(highlightFence(PYTHON_SOURCE, "python", false)).toBe(builtIn);
      expect(kindOf(builtIn, "@dataclass")).toBe("meta");
      expect(kindOf(settled, "@")).toBe("operator");
      expect(kindOf(settled, "int")).toBe("function");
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

    expect(lines.flat().map((part) => part.kind)).toStrictEqual(["plain"]);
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
      expect(loadedGrammar("go")).toStrictEqual(Option.none());

      const s = yield* codeScene({
        text: GO_SOURCE,
        fence: "go",
        streaming: false,
      });

      s.expectExact(LoadGrammar.make({ grammar: "go" }))
        .expect(token("keyword", "func"))
        .toHaveCount(1)
        .expect(token("keyword", "string"))
        .toHaveCount(0)
        .expect(Locator.className("code-line"))
        .toHaveCount(3);

      yield* loadGrammar("go");

      s.resolve(LoadGrammar, HighlightedCodeMessage.LoadedGrammar())
        .expect(token("keyword", "func"))
        .toHaveCount(1)
        .expect(token("keyword", "string"))
        .toHaveCount(1)
        .expect(Locator.className("code-line"))
        .toHaveCount(3);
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

const ReplyMessage = UiSchema.TaggedEnum({
  Copied: { key: Schema.String, text: Schema.String },
  Wrapped: { key: Schema.String },
  OpenedImage: { url: Schema.String, alt: Schema.String },
});

type ReplyMessage = typeof ReplyMessage.Type;

const ReplyHost = Html.component({
  name: "ReplyHost",
  props: Schema.Struct({ text: Schema.String, streaming: Schema.Boolean }),
  model: Schema.Struct({}),
  message: ReplyMessage,
}).make({
  init: () => ({}),
  update: {
    Copied: ($) => $.model,
    Wrapped: ($) => $.model,
    OpenedImage: ($) => $.model,
  },
  view: (h) =>
    h.div.children(
      chatMarkdown<ReplyMessage>(
        h,
        h.props.text,
        {
          scope: "entry:4",
          copied: Option.none(),
          wrapped: new Set(),
          onCopy: (key, text) => ReplyMessage.Copied({ key, text }),
          onToggleWrap: (key) => ReplyMessage.Wrapped({ key }),
          onOpenImage: (url, alt) => ReplyMessage.OpenedImage({ url, alt }),
          files: Option.none(),
          elsewhere: Option.none(),
          folderImage: Option.none(),
          threads: Option.none(),
          runInTerminal: Option.none(),
        },
        h.props.streaming
      )
    ),
});

const codeBlock = (at: "first" | "last"): Locator.Locator =>
  Locator.make(`${at} code block`, (root) =>
    Locator.attr("data-slot", "code-block")
      .all(root)
      .slice(at === "first" ? 0 : -1)
      .slice(0, 1)
  );

describe("code in a reply", () => {
  it.effect("highlights a settled reply's code by its grammar", () =>
    Effect.gen(function* () {
      yield* loadGrammar("c");

      const s = yield* HtmlScene.make(ReplyHost, {
        text: `Print the beds:\n\n\`\`\`c\n${C_SOURCE}\n\`\`\`\n\nDone.`,
        streaming: false,
      });

      s.expect(token("keyword", "return"))
        .toHaveCount(1)
        .expect(token("function", "main"))
        .toHaveCount(1);
    })
  );

  it.effect(
    "moves a closed block to its grammar while the open fence streams",
    () =>
      Effect.gen(function* () {
        yield* loadGrammar("python");

        const s = yield* HtmlScene.make(ReplyHost, {
          text: `\`\`\`python\n${PYTHON_SOURCE}\n\`\`\`\n\nAnd the next bed:\n\n\`\`\`python\n${PYTHON_SOURCE}`,
          streaming: true,
        });

        s.expect(Locator.inside(codeBlock("first"), token("operator", "@")))
          .toHaveCount(1)
          .expect(Locator.inside(codeBlock("first"), token("function", "int")))
          .toHaveCount(1)
          .expect(
            Locator.inside(codeBlock("first"), token("meta", "@dataclass"))
          )
          .toHaveCount(0)
          .expect(
            Locator.inside(codeBlock("last"), token("meta", "@dataclass"))
          )
          .toHaveCount(1)
          .expect(Locator.inside(codeBlock("last"), token("function", "int")))
          .toHaveCount(0);
      })
  );
});
