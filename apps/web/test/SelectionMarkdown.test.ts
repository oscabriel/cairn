import { assert, describe, it } from "@effect/vitest";
import { Effect, Option, Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html, HtmlServer } from "effect/ui/html";

import { chatMarkdown } from "../src/features/thread/ChatMarkdown.ts";
import {
  markdownOf,
  selectionMarkdown,
} from "../src/features/thread/SelectionMarkdown.ts";

const SOURCE = [
  "Read the [guide](https://example.test/guide) first, then **check** the `config.ts` file.",
  "1. Install it\n2. Run *it*\n   - twice",
  "- [x] Shipped",
  "```ts\nconst a = 1;\nconst b = `a`;\n```",
  "| Name | Size |\n| --- | --- |\n| a\\|b | 2 |",
  "> Quoted line",
  "Last `src/main.ts:4` line.",
].join("\n\n");

const Ignored = UiSchema.TaggedEnum({ Ignored: {} });

const ReplyMarkdown = Html.component({
  name: "ReplyMarkdown",
  props: Schema.Struct({ text: Schema.String }),
  model: Schema.Struct({}),
  message: Ignored,
}).make({
  init: () => ({}),
  update: { Ignored: ($) => $.model },
  view: (h) =>
    h.div.children(
      chatMarkdown(
        h,
        h.props.text,
        {
          scope: "entry:1",
          copied: Option.none(),
          wrapped: new Set(),
          onCopy: () => Ignored.Ignored(),
          onToggleWrap: () => Ignored.Ignored(),
          onOpenImage: () => Ignored.Ignored(),
          files: Option.some({
            folder: { root: "/srv/garden", baseDir: "" },
            onOpen: () => Ignored.Ignored(),
            onDownload: Option.none(),
          }),
          elsewhere: Option.none(),
          folderImage: Option.none(),
          threads: Option.none(),
          runInTerminal: Option.none(),
        },
        false
      )
    ),
});

const renderedReply = (text: string) =>
  HtmlServer.renderToHtml(ReplyMarkdown, { text }).pipe(
    Effect.map(({ html }) => html)
  );

const mountedReply = (text: string) =>
  Effect.gen(function* () {
    const reply = yield* renderedReply(text);

    document.body.innerHTML = [
      '<div id="transcript" role="list">',
      '<article data-slot="transcript-row" data-role="assistant">',
      '<h3 class="sr-only" data-copy-skip="">Assistant</h3>',
      reply,
      '<div data-slot="assistant-meta" data-copy-skip=""><span>10:42</span><button type="button" aria-label="Copy response">Copy</button></div>',
      "</article>",
      "</div>",
    ].join("");

    const root = document.querySelector("#transcript");

    assert.isNotNull(root);

    return root;
  });

const mounted = mountedReply(SOURCE);

const blockHolding = (root: Element, text: string): Element => {
  const found = [...root.querySelectorAll("p")].find((paragraph) =>
    (paragraph.textContent ?? "").startsWith(text)
  );

  assert.isDefined(found);

  return found;
};

const textIn = (element: Element): Text => {
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  const node = walker.nextNode();

  assert.isNotNull(node);
  assert.instanceOf(node, Text);

  return node;
};

const lastTextIn = (element: Element): Text => {
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  let last: Node | null = null;

  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    last = node;
  }

  assert.isNotNull(last);
  assert.instanceOf(last, Text);

  return last;
};

describe("copying a selection keeps its Markdown", () => {
  it.effect(
    "serialises a selection over a reply's paragraph, lists, code and table back to its source and skips the buttons in it",
    () =>
      Effect.gen(function* () {
        const root = yield* mounted;
        const range = document.createRange();

        range.setStart(textIn(blockHolding(root, "Read the")), 0);
        range.setEnd(lastTextIn(blockHolding(root, "Last")), " line.".length);

        const copied = selectionMarkdown(range, root);

        assert.isTrue(Option.isSome(copied));
        assert.strictEqual(Option.getOrThrow(copied).markdown, SOURCE);
        assert.notInclude(Option.getOrThrow(copied).html, "Copy code");
        assert.include(Option.getOrThrow(copied).html, "guide</a>");
      })
  );

  it.effect(
    "keeps a list's numbering when the selection starts inside it",
    () =>
      Effect.gen(function* () {
        const root = yield* mounted;
        const list = root.querySelector("ol");

        assert.isNotNull(list);

        const range = document.createRange();
        const items = list.querySelectorAll(":scope > li");
        const [, second] = items;

        assert.isDefined(second);
        range.setStart(textIn(list), 0);
        range.setEnd(lastTextIn(second), "twice".length);

        assert.deepStrictEqual(
          Option.map(
            selectionMarkdown(range, root),
            ({ markdown }) => markdown
          ),
          Option.some("1. Install it\n2. Run *it*\n   - twice")
        );
      })
  );

  it.effect(
    "leaves a selection inside one text node or one code block to the browser",
    () =>
      Effect.gen(function* () {
        const root = yield* mounted;
        const inText = document.createRange();
        const word = textIn(blockHolding(root, "Read the"));

        inText.setStart(word, 0);
        inText.setEnd(word, 4);

        const [firstLine, secondLine] = root.querySelectorAll("pre .code-line");

        assert.isDefined(firstLine);
        assert.isDefined(secondLine);

        const inCode = document.createRange();

        inCode.setStart(textIn(firstLine), 0);
        inCode.setEnd(textIn(secondLine), 3);

        assert.isTrue(Option.isNone(selectionMarkdown(inText, root)));
        assert.isTrue(Option.isNone(selectionMarkdown(inCode, root)));
      })
  );

  it.effect("leaves a selection outside the transcript alone", () =>
    Effect.gen(function* () {
      const root = yield* mounted;
      const outside = document.createElement("p");

      outside.innerHTML = "Composer <strong>text</strong>";
      document.body.append(outside);

      const range = document.createRange();

      range.selectNodeContents(outside);

      assert.isTrue(Option.isNone(selectionMarkdown(range, root)));
    })
  );

  it.effect("reads a display formula and an alert as Markdown", () =>
    Effect.gen(function* () {
      const holder = document.createElement("div");

      holder.innerHTML = yield* renderedReply(
        "$$\nx^2\n$$\n\n> [!WARNING]\n> Careful"
      );

      assert.strictEqual(
        markdownOf(holder),
        "$$\nx^2\n$$\n\n> [!WARNING]\n>\n> Careful"
      );
    })
  );
});
