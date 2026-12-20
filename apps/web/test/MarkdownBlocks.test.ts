import { describe, expect, it } from "@effect/vitest";
import { Effect, Option, Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import type { Markdown } from "effect/ui/html";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import {
  chatMarkdown,
  parseCacheSize,
  parseChatBlocks,
  parseChatMarkdown,
  tableHtml,
  tableTsv,
} from "../src/features/thread/ChatMarkdown.ts";
import {
  documentDirection,
  markdownBlocks,
  textDirection,
} from "../src/features/thread/MarkdownBlocks.ts";

const StreamMessage = UiSchema.TaggedEnum({
  Arrived: { delta: Schema.String },
  Settled: {},
  Copied: { key: Schema.String, text: Schema.String },
  Wrapped: { key: Schema.String },
  OpenedImage: { url: Schema.String, alt: Schema.String },
});

type StreamMessage = typeof StreamMessage.Type;

const StreamHost = Html.component({
  name: "StreamHost",
  props: Schema.Struct({
    text: Schema.String,
    delta: Schema.String,
  }),
  model: Schema.Struct({
    arrived: Schema.String,
    streaming: Schema.Boolean,
    copied: Schema.Option(Schema.String),
    clipboard: Schema.String,
    wrapped: Schema.Array(Schema.String),
  }),
  message: StreamMessage,
}).make({
  init: () => ({
    arrived: "",
    streaming: true,
    copied: Option.none(),
    clipboard: "",
    wrapped: [],
  }),
  update: {
    Arrived: ($, { delta }) => $.evolve({ arrived: $.model.arrived + delta }),
    Settled: ($) => $.evolve({ streaming: false }),
    Copied: ($, { key, text }) =>
      $.evolve({ copied: Option.some(key), clipboard: text }),
    Wrapped: ($, { key }) => $.evolve({ wrapped: [...$.model.wrapped, key] }),
    OpenedImage: ($) => $.model,
  },
  view: (h, model) =>
    h.div.children(
      h.button
        .attr("type", "button")
        .on("click", StreamMessage.Arrived({ delta: h.props.delta }))
        .children("More"),
      h.button
        .attr("type", "button")
        .on("click", StreamMessage.Settled())
        .children("Settle"),
      chatMarkdown<StreamMessage>(
        h,
        h.props.text + model.arrived,
        {
          scope: "entry:9",
          copied: model.copied,
          wrapped: new Set(model.wrapped),
          onCopy: (key, text) => StreamMessage.Copied({ key, text }),
          onToggleWrap: (key) => StreamMessage.Wrapped({ key }),
          onOpenImage: (url, alt) => StreamMessage.OpenedImage({ url, alt }),
          files: Option.none(),
          elsewhere: Option.none(),
          folderImage: Option.none(),
          threads: Option.none(),
          runInTerminal: Option.none(),
        },
        model.streaming
      ),
      Option.isSome(model.copied) && h.output.children(model.copied.value),
      h.div.attr("data-clipboard", model.clipboard)
    ),
});

const block = Locator.attr("data-slot", "markdown-block");

const clipboardHolds = (text: string): Locator.Locator =>
  Locator.attr("data-clipboard", text);

const LIST_FENCE_THEN_FENCE =
  "1. ```bash\n   pnpm install\n   ```\n\nThen run:\n\n```\npnpm check\n\npnpm ship\n```\n\nDone.";

const paragraphs = (count: number): string =>
  Array.from(
    { length: count },
    (_, index) => `Bed ${String(index)} gets beans.`
  ).join("\n\n");

const FENCED =
  "Run the seed script:\n\n```ts\nconst beds = 4;\n\n\nconst rows = 12;\n```\n\nThen water the beds.";

const tablesOf = (text: string): ReadonlyArray<Markdown.Table> =>
  parseChatMarkdown(text).blocks.flatMap((node) =>
    node._tag === "Table" ? [node] : []
  );

const lastOf = (locator: Locator.Locator): Locator.Locator =>
  Locator.make(`last ${locator.description}`, (root) =>
    locator.all(root).slice(-1)
  );

const SAME_AS_WHOLE: ReadonlyArray<string> = [
  FENCED,
  "~~~\nfirst\n\nsecond\n~~~\n\nafter",
  "````md\n```ts\ninner\n\n```\n````\n\nafter",
  "- sow beans\n\n- sow peas\n\n  water them\n\nDone.",
  "1. dig\n\n2. sow\n\n3. water",
  "> [!WARNING]\n> Frost tonight.\n\nCover the beds.",
  "Intro\n\n    indented code\n\n    more code\n\nOutro",
  "| Bed | Crop |\n| --- | --- |\n| North | Beans |\n\nThat is all.",
  "Area $a = w h$ here.\n\n$$\nx^2\n$$\n\nDone.",
  "```math\nx^2\n\ny^2\n```\n\nafter",
  "# Plan\nFirst line\n\n## Beds\n\n---\n\nEnd",
  "\n\nleading blank lines\n\n\n\ntrailing\n\n",
  "- a\n\n  ```\n  code\n\n  more\n  ```\n\nnext",
  " - a\n\n- b\n\n * c",
  "Para\n\n- a\n\n- b\n\nText\n\n2. c\n\n3. d",
  "- a\nlazy line\n\n- b\n\n  1. nested\n\n  2. nested",
  ":::Note\none\n\ntwo\n:::",
  LIST_FENCE_THEN_FENCE,
  "- ```sh\n  pnpm install\n  ```\n\n```\npnpm check\n\npnpm ship\n```\n\nDone.",
  "- a\n\n  ```\n  code\n\nAfter\n\n```\nx\n\ny\n```\n\nEnd",
  "1. a\n  ```\ncode\n\nmore\n```\n\nEnd",
  "- a\nlazy\n  ```\n  x\n\n```\n\ny\n\n```",
  "```\r\nfirst\r\n\r\nsecond\r\n```\r\n\r\nafter",
];

describe("markdown blocks", () => {
  it("keeps a fenced block with blank lines whole", () => {
    expect(markdownBlocks(FENCED)).toStrictEqual([
      "Run the seed script:\n\n",
      "```ts\nconst beds = 4;\n\n\nconst rows = 12;\n```\n\n",
      "Then water the beds.",
    ]);
    expect(markdownBlocks("```\nopen fence\n\nstill open")).toStrictEqual([
      "```\nopen fence\n\nstill open",
    ]);
  });

  it("cuts text with Windows line endings, even while one is half arrived", () => {
    expect(
      markdownBlocks("```\r\na\r\n\r\nb\r\n```\r\n\r\nafter")
    ).toStrictEqual(["```\r\na\r\n\r\nb\r\n```\r\n\r\n", "after"]);
    expect(markdownBlocks("Beans.\r\n\r\nPeas.\r")).toStrictEqual([
      "Beans.\r\n\r\n",
      "Peas.\r",
    ]);
  });

  it("keeps a fence that follows a list item's marker apart from the fences after it", () => {
    expect(markdownBlocks(LIST_FENCE_THEN_FENCE)).toStrictEqual([
      "1. ```bash\n   pnpm install\n   ```\n\n",
      "Then run:\n\n",
      "```\npnpm check\n\npnpm ship\n```\n\n",
      "Done.",
    ]);
  });

  it("keeps a list parted by blank lines in one block", () => {
    expect(
      markdownBlocks("- beans\n\n- peas\n\n  water them\n\nDone.")
    ).toStrictEqual(["- beans\n\n- peas\n\n  water them\n\n", "Done."]);
  });

  it("starts a new block for a list after a paragraph", () => {
    expect(
      markdownBlocks("שלום, הערוגות מוכנות.\n\n- beans\n\n- peas")
    ).toStrictEqual(["שלום, הערוגות מוכנות.\n\n", "- beans\n\n- peas"]);
  });

  it("parses the blocks into the same document as the whole text", () => {
    expect(
      SAME_AS_WHOLE.map((text) =>
        parseChatBlocks(text).flatMap((document) => document.blocks)
      )
    ).toStrictEqual(
      SAME_AS_WHOLE.map((text) => parseChatMarkdown(text).blocks)
    );
  });

  it("re-parses only the last block when a delta arrives", () => {
    const reply =
      "The north bed gets beans.\n\n## South bed\n\nThe south bed gets tom";
    const before = parseCacheSize();
    const first = parseChatBlocks(reply);

    expect(parseCacheSize() - before).toBe(2);

    const next = parseChatBlocks(`${reply}atoes`);

    expect(parseCacheSize() - before).toBe(2);
    expect(next[0]).toBe(first[0]);
    expect(next[1]).toBe(first[1]);
    expect(next[2]).not.toBe(first[2]);
  });

  it("caches a block once a later block starts", () => {
    const reply = "The east bed gets beans.\n\nThe west bed gets tom";
    const before = parseCacheSize();

    parseChatBlocks(reply);
    parseChatBlocks(`${reply}atoes.\n\nWater at dawn`);

    expect(parseCacheSize() - before).toBe(2);
  });

  it("keeps the parsed blocks of a text with more blocks than a reply usually holds", () => {
    const reply = paragraphs(300);
    const first = parseChatBlocks(reply);
    const next = parseChatBlocks(`${reply} And peas.`);

    expect(parseChatBlocks(reply)).toBe(first);
    expect(first).toHaveLength(300);
    expect(
      next.slice(0, -1).every((document, index) => document === first[index])
    ).toBeTruthy();
  });

  it("takes a text's direction from its first letter", () => {
    expect(textDirection("שלום, the beds are ready")).toStrictEqual(
      Option.some("rtl")
    );
    expect(textDirection("42 — مرحبا")).toStrictEqual(Option.some("rtl"));
    expect(textDirection("The beds, שלום")).toStrictEqual(Option.some("ltr"));
    expect(textDirection("42 + 7 = 49")).toStrictEqual(Option.none());
  });

  it("reads a block's direction from its prose, not its code", () => {
    const [hebrew, english] = parseChatBlocks(
      "`npm test` עובר בהצלחה.\n\nThe tests pass."
    );

    expect(
      Option.flatMap(Option.fromUndefinedOr(hebrew), documentDirection)
    ).toStrictEqual(Option.some("rtl"));
    expect(
      Option.flatMap(Option.fromUndefinedOr(english), documentDirection)
    ).toStrictEqual(Option.some("ltr"));
  });

  it("escapes cells when it copies a table as HTML", () => {
    const tables = tablesOf(
      '| Tag | Note |\n| :--- | ---: |\n| <b> & "x" | a\\|b |'
    );

    expect(tables.map(tableHtml)).toStrictEqual([
      [
        "<table>",
        "  <thead>",
        '    <tr><th style="text-align:left">Tag</th><th style="text-align:right">Note</th></tr>',
        "  </thead>",
        "  <tbody>",
        '    <tr><td style="text-align:left">&lt;b&gt; &amp; &quot;x&quot;</td><td style="text-align:right">a|b</td></tr>',
        "  </tbody>",
        "</table>",
      ].join("\n"),
    ]);
  });

  it("copies a table for chat apps as tab-separated rows", () => {
    const tables = tablesOf(
      "| Bed | Crop |\n| --- | --- |\n| North | Beans, peas |\n| South | Tomatoes |"
    );

    expect(tables.map(tableTsv)).toStrictEqual([
      "Bed\tCrop\nNorth\tBeans, peas\nSouth\tTomatoes",
    ]);
    expect(
      tablesOf("| Bed | Crop |\n| --- | --- |\n| North\tside | Beans |").map(
        tableTsv
      )
    ).toStrictEqual(["Bed\tCrop\nNorth side\tBeans"]);
  });

  it.effect(
    "renders each block with its own direction and fades in streamed ones",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(StreamHost, {
          text: "שלום, הערוגות מוכנות.\n\nThe beds are ready.",
          delta: "\n\nWater them at dawn.",
        });

        s.expect(block)
          .toHaveCount(2)
          .expect(Locator.and(block, Locator.attr("dir", "rtl")))
          .toHaveText("שלום, הערוגות מוכנות.")
          .expect(Locator.and(block, Locator.attr("dir", "ltr")))
          .toHaveText("The beds are ready.")
          .expect(Locator.attr("data-entering", "true"))
          .toHaveCount(2)
          .click("More")
          .expect(block)
          .toHaveCount(3)
          .expect(Locator.attr("data-entering", "true"))
          .toHaveCount(3)
          .click("Settle")
          .expect(block)
          .toHaveCount(3)
          .expect(Locator.attr("data-entering"))
          .toBeAbsent();
      })
  );

  it.effect("keeps code blocks in different blocks apart", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(StreamHost, {
        text: "```bash\npnpm check\n```\n\nThen:\n\n```bash\npnpm ship\n```",
        delta: "",
      });

      s.click("Settle")
        .expect(Locator.attr("data-slot", "code-block"))
        .toHaveCount(2)
        .expect(Locator.attr("data-wrapped", "true"))
        .toBeAbsent()
        .click(lastOf(HtmlLocator.role("button", { name: "Wrap lines" })))
        .expect(Locator.attr("data-wrapped", "true"))
        .toHaveText(/pnpm ship/u);
    })
  );

  it.effect("offers HTML and chat copies of a table", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(StreamHost, {
        text: "| Bed | Crop |\n| --- | --- |\n| North | Beans |",
        delta: "",
      });

      s.click("Settle")
        .click(HtmlLocator.role("button", { name: "Copy table as HTML" }))
        .expect(Locator.tag("output"))
        .toHaveText("entry:9:table:0:html")
        .expect(
          clipboardHolds(
            [
              "<table>",
              "  <thead>",
              "    <tr><th>Bed</th><th>Crop</th></tr>",
              "  </thead>",
              "  <tbody>",
              "    <tr><td>North</td><td>Beans</td></tr>",
              "  </tbody>",
              "</table>",
            ].join("\n")
          )
        )
        .toExist()
        .click(
          HtmlLocator.role("button", {
            name: "Copy table for chat apps, tab-separated",
          })
        )
        .expect(Locator.tag("output"))
        .toHaveText("entry:9:table:0:chat")
        .expect(clipboardHolds("Bed\tCrop\nNorth\tBeans"))
        .toExist();
    })
  );

  it.effect(
    "keeps an open math fence as code when a code block came before it",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(StreamHost, {
          text: "```bash\npnpm check\n```\n\nWorking:\n\n```math\n\\frac{1}{",
          delta: "",
        });

        s.expect(Locator.attr("data-markdown-math"))
          .toBeAbsent()
          .expect(Locator.attr("data-slot", "code-block"))
          .toHaveCount(2);
      })
  );

  it.effect("keeps code left to right inside a right-to-left block", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(StreamHost, {
        text: "- הריצו `pnpm check` לפני:\n\n  ```bash\n  pnpm ship\n  ```",
        delta: "",
      });

      s.click("Settle")
        .expect(Locator.and(block, Locator.attr("dir", "rtl")))
        .toHaveCount(1)
        .expect(
          Locator.and(
            Locator.attr("data-slot", "code-block"),
            Locator.attr("dir", "ltr")
          )
        )
        .toHaveText(/pnpm ship/u)
        .expect(Locator.and(Locator.tag("code"), Locator.attr("dir", "ltr")))
        .toHaveText("pnpm check");
    })
  );
});
