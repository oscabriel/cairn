import { describe, expect, it } from "@effect/vitest";
import { Effect, Option, Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import {
  chatMarkdown,
  sentMessageMarkdown,
} from "../src/features/thread/ChatMarkdown.ts";
import type { MarkdownActions } from "../src/features/thread/ChatMarkdown.ts";
import { FileTarget } from "../src/features/thread/FileLinks.ts";
import { loadGrammar } from "../src/features/thread/GrammarLoader.ts";
import { TypesetMath } from "../src/features/thread/MathView.ts";

const HostMessage = UiSchema.TaggedEnum({
  Copied: { key: Schema.String, text: Schema.String },
  Wrapped: { key: Schema.String },
  OpenedImage: { url: Schema.String, alt: Schema.String },
  OpenedFile: { target: FileTarget },
});

type HostMessage = typeof HostMessage.Type;

const actions: MarkdownActions<HostMessage> = {
  scope: "entry:12",
  copied: Option.none(),
  wrapped: new Set(),
  onCopy: (key, text) => HostMessage.Copied({ key, text }),
  onToggleWrap: (key) => HostMessage.Wrapped({ key }),
  onOpenImage: (url, alt) => HostMessage.OpenedImage({ url, alt }),
  files: Option.some({
    folder: { root: "/home/gardener/garden", baseDir: "" },
    onOpen: (target: FileTarget) => HostMessage.OpenedFile({ target }),
    onDownload: Option.none(),
  }),
  elsewhere: Option.none(),
  folderImage: Option.some((h, image) =>
    h.output.attr("data-slot", "folder-image").children(image.path)
  ),
  threads: Option.none(),
  runInTerminal: Option.none(),
};

const MarkdownHost = Html.component({
  name: "MarkdownHtmlHost",
  props: Schema.Struct({
    text: Schema.String,
    streaming: Schema.Boolean,
    sent: Schema.Boolean,
  }),
  model: Schema.Struct({}),
  message: HostMessage,
}).make({
  init: () => ({}),
  update: {
    Copied: ($) => $.model,
    Wrapped: ($) => $.model,
    OpenedImage: ($) => $.model,
    OpenedFile: ($) => $.model,
  },
  view: (h) =>
    h.div.children(
      h.props.sent
        ? sentMessageMarkdown<HostMessage>(
            h,
            h.props.text,
            actions,
            h.props.streaming
          )
        : chatMarkdown<HostMessage>(h, h.props.text, actions, h.props.streaming)
    ),
});

const reply = (text: string) =>
  HtmlScene.make(MarkdownHost, { text, streaming: false, sent: false });

const details = Locator.tag("details");

const inDetails = (locator: Locator.Locator) =>
  Locator.inside(details, locator);

const token = (kind: string, text: string): Locator.Locator =>
  Locator.and(Locator.className(`syn-${kind}`), Locator.text(text));

const lastCodeBlock = Locator.make("last code block", (root) =>
  Locator.attr("data-slot", "code-block").all(root).slice(-1)
);

const FROST =
  "<details>\n<summary>Frost **plan**</summary>\n\nCover the *beds* tonight.\n\n- north\n- south\n\n</details>\n\nDone.";

const PYTHON_SOURCE = "@dataclass\nclass Bed:\n    rows: int = 4  # north side";

describe("raw HTML in a reply", () => {
  it.effect(
    "renders a details block with Markdown inside as a disclosure with a formatted body",
    () =>
      Effect.gen(function* () {
        const s = yield* reply(FROST);

        s.expect(details)
          .toHaveCount(1)
          .expect(Locator.inside(Locator.tag("summary"), Locator.tag("strong")))
          .toHaveText("plan")
          .expect(Locator.tag("summary"))
          .toHaveText("Frost plan")
          .expect(inDetails(Locator.tag("em")))
          .toHaveText("beds")
          .expect(inDetails(Locator.tag("li")))
          .toHaveCount(2)
          .expect(inDetails(Locator.text("Done.")))
          .toBeAbsent()
          .expect(Locator.text("Done."))
          .toExist()
          .expect(Locator.attr("data-slot", "markdown-block"))
          .toHaveCount(2);

        expect(Locator.textOf(s.root)).not.toContain("<details>");
        expect(Locator.textOf(s.root)).not.toContain("</summary>");
      })
  );

  it.effect("starts closed unless the tag asks for open", () =>
    Effect.gen(function* () {
      const closed = yield* reply(FROST);

      closed.expect(Locator.and(details, Locator.attr("open"))).toBeAbsent();

      const shown = yield* reply(
        "<details open>\n<summary>Beds</summary>\n\nNorth and south.\n</details>"
      );

      shown.expect(Locator.and(details, Locator.attr("open"))).toHaveCount(1);
    })
  );

  it.effect("titles a details block that has no summary", () =>
    Effect.gen(function* () {
      const s = yield* reply("<details>\n\nThe long list.\n\n</details>");

      s.expect(Locator.tag("summary"))
        .toHaveText("Details")
        .expect(inDetails(Locator.text("The long list.")))
        .toExist();
    })
  );

  it.effect("nests a details block inside another", () =>
    Effect.gen(function* () {
      const s = yield* reply(
        "<details>\n<summary>Garden</summary>\n\n<details>\n<summary>North bed</summary>\n\nBeans.\n\n</details>\n\nSouth bed.\n\n</details>"
      );

      s.expect(details)
        .toHaveCount(2)
        .expect(Locator.inside(inDetails(details), Locator.text("Beans.")))
        .toExist()
        .expect(Locator.inside(inDetails(details), Locator.text("South bed.")))
        .toBeAbsent();
    })
  );

  it.effect("renders a one-line details block", () =>
    Effect.gen(function* () {
      const s = yield* reply(
        "<details><summary>Short</summary>Just this.</details>"
      );

      s.expect(Locator.tag("summary"))
        .toHaveText("Short")
        .expect(inDetails(Locator.text("Just this.")))
        .toExist();
    })
  );

  it.effect("renders kbd, sub, sup, mark and br as their elements", () =>
    Effect.gen(function* () {
      const s = yield* reply(
        "Press <kbd>Ctrl</kbd>+<kbd>K</kbd> for H<sub>2</sub>O at 10<sup>3</sup>, <mark>frost</mark> tonight,<br>then rest."
      );

      s.expect(Locator.tag("kbd"))
        .toHaveCount(2)
        .expect(Locator.tag("sub"))
        .toHaveText("2")
        .expect(Locator.tag("sup"))
        .toHaveText("3")
        .expect(Locator.tag("mark"))
        .toHaveText("frost")
        .expect(Locator.tag("br"))
        .toHaveCount(1);

      expect(Locator.textOf(s.root)).toContain("Press Ctrl+K for H2O");
    })
  );

  it.effect("keeps a script tag and any attribute literal", () =>
    Effect.gen(function* () {
      const s = yield* reply(
        'Run <script>alert(1)</script> or <b onclick="steal()">this</b> and <kbd onclick="steal()">K</kbd>.\n\n<details onclick="steal()">\n<summary>S</summary>\n</details>'
      );

      s.expect(Locator.tag("script"))
        .toBeAbsent()
        .expect(Locator.tag("b"))
        .toBeAbsent()
        .expect(Locator.tag("kbd"))
        .toBeAbsent()
        .expect(details)
        .toBeAbsent()
        .expect(Locator.attr("onclick"))
        .toBeAbsent();

      expect(Locator.textOf(s.root)).toContain(
        '<script>alert(1)</script> or <b onclick="steal()">this</b>'
      );
      expect(Locator.textOf(s.root)).toContain('<details onclick="steal()">');
    })
  );

  it.effect("keeps tags in code, escaped or written as entities literal", () =>
    Effect.gen(function* () {
      const s = yield* reply(
        "Use `<kbd>K</kbd>`, \\<kbd>K\\</kbd> or &lt;kbd&gt;K&lt;/kbd&gt;.\n\n```html\n<details>\n<summary>S</summary>\n</details>\n```"
      );

      s.expect(Locator.tag("kbd"))
        .toBeAbsent()
        .expect(details)
        .toBeAbsent()
        .expect(Locator.attr("data-slot", "code-block"))
        .toHaveText(/<details>\s*<summary>S<\/summary>\s*<\/details>/u);

      expect(Locator.textOf(s.root)).toContain(
        "Use <kbd>K</kbd>, <kbd>K</kbd> or <kbd>K</kbd>."
      );
    })
  );

  it.effect(
    "keeps tags inside math and a fenced block from shaping the reply",
    () =>
      Effect.gen(function* () {
        const s = yield* reply(
          "Water is $a<sub>b</sub>$ here.\n\n```html\n<details>\n```\n\nNorth bed.\n\nSouth bed."
        );

        s.expectMount(TypesetMath({ tex: "a<sub>b</sub>", display: false }))
          .expect(Locator.tag("sub"))
          .toBeAbsent()
          .expect(details)
          .toBeAbsent()
          .expect(Locator.attr("data-slot", "markdown-block"))
          .toHaveCount(4);

        expect(Locator.textOf(s.root)).toContain("$a<sub>b</sub>$");
      })
  );

  it.effect("keeps underscore emphasis next to a tag", () =>
    Effect.gen(function* () {
      const s = yield* reply(
        "<details>\n<summary>_Click to expand_</summary>\n\nBody.\n</details>\n\nFirst line<br>_note_ and <kbd>K</kbd>_x_ end"
      );

      s.expect(Locator.inside(Locator.tag("summary"), Locator.tag("em")))
        .toHaveText("Click to expand")
        .expect(Locator.tag("em"))
        .toHaveCount(3)
        .expect(Locator.tag("br"))
        .toHaveCount(1)
        .expect(Locator.tag("kbd"))
        .toHaveText("K");

      expect(Locator.textOf(s.root)).not.toContain("_");
    })
  );

  it.effect("closes a details block right after a list or a quote", () =>
    Effect.gen(function* () {
      const s = yield* reply(
        "<details>\n<summary>Files changed</summary>\n\n- a.ts\n- b.ts\n</details>\n\n<details>\n<summary>Quote</summary>\n\n> quoted\n</details>\n\nAfter."
      );

      s.expect(details)
        .toHaveCount(2)
        .expect(inDetails(Locator.tag("li")))
        .toHaveCount(2)
        .expect(inDetails(Locator.text("b.ts", { exact: true })))
        .toHaveCount(1)
        .expect(inDetails(Locator.tag("blockquote")))
        .toHaveText("quoted")
        .expect(inDetails(Locator.text("After.")))
        .toBeAbsent()
        .expect(Locator.text("After."))
        .toExist();

      expect(Locator.textOf(s.root)).not.toContain("</details>");
    })
  );

  it.effect("keeps a tag written with a zero-width entity literal", () =>
    Effect.gen(function* () {
      const s = yield* reply(
        "Press &lt;kbd&#xFEFF;&gt;K&lt;/kbd&#xFEFF;&gt; or <kbd>J</kbd>."
      );

      s.expect(Locator.tag("kbd")).toHaveText("J");

      expect(Locator.textOf(s.root)).toContain("Press <kbd>K</kbd> or J.");
    })
  );

  it.effect("reads a block's direction past an opening tag", () =>
    Effect.gen(function* () {
      const s = yield* reply("<mark>مهم</mark> نص عربي");

      s.expect(Locator.tag("mark"))
        .toHaveText("مهم")
        .expect(
          Locator.and(
            Locator.attr("data-slot", "markdown-block"),
            Locator.attr("dir", "rtl")
          )
        )
        .toHaveCount(1);
    })
  );

  it.effect("drops the reserved marker characters a reply carries", () =>
    Effect.gen(function* () {
      const s = yield* reply("\uFDD1**Beds** stay open.");

      s.expect(Locator.tag("summary"))
        .toBeAbsent()
        .expect(Locator.tag("strong"))
        .toHaveText("Beds");
    })
  );

  it.effect("keeps the same HTML in a sent message literal", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(MarkdownHost, {
        text: `${FROST}\n\nPress <kbd>K</kbd>.`,
        streaming: false,
        sent: true,
      });

      s.expect(details)
        .toBeAbsent()
        .expect(Locator.tag("summary"))
        .toBeAbsent()
        .expect(Locator.tag("kbd"))
        .toBeAbsent();

      expect(Locator.textOf(s.root)).toContain("<summary>Frost plan</summary>");
      expect(Locator.textOf(s.root)).toContain("Press <kbd>K</kbd>.");
    })
  );

  it.effect(
    "keeps code, tables and images inside a details block working as outside one",
    () =>
      Effect.gen(function* () {
        yield* loadGrammar("c");

        const s = yield* reply(
          '<details>\n<summary>Workings</summary>\n\n```c\nint main(void) {\n  return printf("beds\\n");\n}\n```\n\n| Bed | Crop |\n| --- | --- |\n| North | Beans<br>peas |\n\n![Yields](out/chart.png)\n\n</details>'
        );

        s.expect(inDetails(token("keyword", "return")))
          .toHaveCount(1)
          .expect(inDetails(HtmlLocator.role("button", { name: "Copy code" })))
          .toHaveCount(1)
          .expect(
            inDetails(
              HtmlLocator.role("button", { name: "Copy table as Markdown" })
            )
          )
          .toHaveCount(1)
          .expect(inDetails(Locator.tag("td")))
          .toHaveCount(2)
          .expect(
            inDetails(Locator.inside(Locator.tag("td"), Locator.tag("br")))
          )
          .toHaveCount(1)
          .expect(inDetails(Locator.attr("data-slot", "folder-image")))
          .toHaveText("out/chart.png");
      })
  );

  it.effect(
    "keeps a streaming details block's open fence on the built-in tokenizer",
    () =>
      Effect.gen(function* () {
        yield* loadGrammar("python");

        const s = yield* HtmlScene.make(MarkdownHost, {
          text: `<details>\n<summary>Beds</summary>\n\n\`\`\`python\n${PYTHON_SOURCE}\n\`\`\`\n\nAnd the next bed:\n\n\`\`\`python\n${PYTHON_SOURCE}`,
          streaming: true,
          sent: false,
        });

        s.expect(details)
          .toHaveCount(1)
          .expect(inDetails(Locator.attr("data-slot", "code-block")))
          .toHaveCount(2)
          .expect(Locator.inside(lastCodeBlock, token("meta", "@dataclass")))
          .toHaveCount(1)
          .expect(Locator.inside(lastCodeBlock, token("function", "int")))
          .toHaveCount(0)
          .expect(Locator.attr("data-slot", "markdown-block"))
          .toHaveCount(1);
      })
  );
});
