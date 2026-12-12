import { assert, describe, it } from "@effect/vitest";
import { Option } from "effect";

import {
  markdownOf,
  selectionMarkdown,
} from "../src/features/thread/SelectionMarkdown.ts";

const REPLY = [
  '<div id="transcript" role="list">',
  '<article data-slot="transcript-row" data-role="assistant">',
  '<h3 class="sr-only" data-copy-skip="">Assistant</h3>',
  '<div class="chat-markdown">',
  '<p id="first">Read the <a href="https://example.test/guide">guide</a> first, then <strong>check</strong> the <code>config.ts</code> file.</p>',
  "<ol><li>Install it</li><li>Run <em>it</em><ul><li>twice</li></ul></li></ol>",
  '<ul><li data-task="done"><input type="checkbox" aria-label="Done">Shipped</li></ul>',
  '<div data-slot="code-block" data-language="ts" class="chat-markdown-codeblock">',
  '<div class="chat-markdown-codeblock-header"><span>ts</span><span><button type="button" aria-label="Copy code">Copy</button></span></div>',
  '<pre><code><span class="code-line">const a = 1;\n</span><span class="code-line">const b = `a`;\n</span></code></pre>',
  "</div>",
  '<div data-slot="markdown-table" class="chat-markdown-table"><div class="chat-markdown-table-scroll"><table><thead><tr><th>Name</th><th>Size</th></tr></thead><tbody><tr><td>a|b</td><td>2</td></tr></tbody></table></div>',
  '<div class="chat-markdown-table-actions"><button type="button">Markdown</button></div></div>',
  '<blockquote><p>Quoted line<button type="button" aria-label="Open image">Open</button></p></blockquote>',
  '<p id="last">Last <button type="button" data-slot="file-link" title="src/main.ts:4">main.ts</button> line.</p>',
  "</div>",
  '<div data-slot="assistant-meta" data-copy-skip=""><span>10:42</span><button type="button" aria-label="Copy response">Copy</button></div>',
  "</article>",
  "</div>",
].join("");

const SOURCE = [
  "Read the [guide](https://example.test/guide) first, then **check** the `config.ts` file.",
  "1. Install it\n2. Run *it*\n   - twice",
  "- [x] Shipped",
  "```ts\nconst a = 1;\nconst b = `a`;\n```",
  "| Name | Size |\n| --- | --- |\n| a\\|b | 2 |",
  "> Quoted line",
  "Last `src/main.ts:4` line.",
].join("\n\n");

const mounted = (): Element => {
  document.body.innerHTML = REPLY;

  const root = document.querySelector("#transcript");

  assert.isNotNull(root);

  return root;
};

const byId = (id: string): Element => {
  const found = document.querySelector(`#${id}`);

  assert.isNotNull(found);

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
  it("serialises a selection over a reply's paragraph, lists, code and table back to its source and skips the buttons in it", () => {
    const root = mounted();
    const range = document.createRange();

    range.setStart(textIn(byId("first")), 0);
    range.setEnd(lastTextIn(byId("last")), " line.".length);

    const copied = selectionMarkdown(range, root);

    assert.isTrue(Option.isSome(copied));
    assert.strictEqual(Option.getOrThrow(copied).markdown, SOURCE);
    assert.notInclude(Option.getOrThrow(copied).html, "Copy code");
    assert.include(Option.getOrThrow(copied).html, "guide</a>");
  });

  it("keeps a list's numbering when the selection starts inside it", () => {
    const root = mounted();
    const list = root.querySelector("ol");

    assert.isNotNull(list);

    const range = document.createRange();
    const items = list.querySelectorAll("li");
    const [, second] = items;

    assert.isDefined(second);
    range.setStart(textIn(list), 0);
    range.setEnd(lastTextIn(second), "twice".length);

    assert.deepStrictEqual(
      Option.map(selectionMarkdown(range, root), ({ markdown }) => markdown),
      Option.some("1. Install it\n2. Run *it*\n   - twice")
    );
  });

  it("leaves a selection inside one text node or one code block to the browser", () => {
    const root = mounted();
    const inText = document.createRange();
    const word = textIn(byId("first"));

    inText.setStart(word, 0);
    inText.setEnd(word, 4);

    const code = root.querySelector("pre");

    assert.isNotNull(code);

    const inCode = document.createRange();

    inCode.setStart(textIn(code), 0);
    inCode.setEnd(lastTextIn(code), 3);

    assert.isTrue(Option.isNone(selectionMarkdown(inText, root)));
    assert.isTrue(Option.isNone(selectionMarkdown(inCode, root)));
  });

  it("leaves a selection outside the transcript alone", () => {
    const root = mounted();
    const outside = document.createElement("p");

    outside.innerHTML = "Composer <strong>text</strong>";
    document.body.append(outside);

    const range = document.createRange();

    range.selectNodeContents(outside);

    assert.isTrue(Option.isNone(selectionMarkdown(range, root)));
  });

  it("reads a display formula and an alert as Markdown", () => {
    const holder = document.createElement("div");

    holder.innerHTML = [
      '<div data-slot="markdown-math" data-markdown-math="display"><span class="chat-markdown-math-typeset" aria-hidden="true">x²</span><span class="chat-markdown-math-source">x^2</span></div>',
      '<div data-slot="markdown-alert" data-alert="warning"><p class="chat-markdown-alert-title">Warning</p><p>Careful</p></div>',
    ].join("");

    assert.strictEqual(
      markdownOf(holder),
      "$$\nx^2\n$$\n\n> [!WARNING]\n>\n> Careful"
    );
  });
});
