import { ThreadId } from "@cairn/domain/Ids";
import { describe, expect, it } from "@effect/vitest";
import { Effect, Option, Predicate, Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import type { Markdown } from "effect/ui/html";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import {
  chatMarkdown,
  headingAnchor,
  parseChatMarkdown,
  ScrollToFragment,
} from "../src/features/thread/ChatMarkdown.ts";
import { mathParts } from "../src/features/thread/MathParse.ts";
import type { MathPart } from "../src/features/thread/MathParse.ts";
import { typesetMath } from "../src/features/thread/MathTypeset.ts";
import { TypesetMath } from "../src/features/thread/MathView.ts";
import { threadLinkOf } from "../src/features/thread/ThreadLinks.ts";
import { BRAIN_A, BRAIN_B } from "./Fixtures.ts";

const KNOWN = ThreadId.make("thread-north-bed");

const UNKNOWN = ThreadId.make("thread-0123456789abcdef");

const HostMessage = UiSchema.TaggedEnum({
  Ignored: {},
  OpenedThread: { threadId: ThreadId },
});

type HostMessage = typeof HostMessage.Type;

const MarkdownHost = Html.component({
  name: "LinksAndMathHost",
  props: Schema.Struct({ text: Schema.String, streaming: Schema.Boolean }),
  model: Schema.Struct({ opened: Schema.Option(ThreadId) }),
  message: HostMessage,
}).make({
  init: () => ({ opened: Option.none() }),
  update: {
    Ignored: ($) => $.model,
    OpenedThread: ($, { threadId }) =>
      $.evolve({ opened: Option.some(threadId) }),
  },
  view: (h, model) =>
    h.div.children(
      chatMarkdown<HostMessage>(
        h,
        h.props.text,
        {
          scope: "entry:1",
          copied: Option.none(),
          wrapped: new Set(),
          onCopy: () => HostMessage.Ignored(),
          onToggleWrap: () => HostMessage.Ignored(),
          onOpenImage: () => HostMessage.Ignored(),
          files: Option.none(),
          elsewhere: Option.none(),
          folderImage: Option.none(),
          threads: Option.some({
            brainId: BRAIN_A,
            resolve: (threadId) =>
              threadId === KNOWN
                ? Option.some({
                    title: Option.some("Water the north bed"),
                    projectTitle: Option.some("Garden"),
                  })
                : Option.none(),
            onOpen: (threadId) => HostMessage.OpenedThread({ threadId }),
          }),
          runInTerminal: Option.none(),
        },
        h.props.streaming
      ),
      Option.isSome(model.opened) && h.output.children(model.opened.value)
    ),
});

const settled = (text: string) => ({ text, streaming: false });

const inlinesOf = (text: string): ReadonlyArray<Markdown.Inline> =>
  parseChatMarkdown(text).blocks.flatMap((block) =>
    block._tag === "Paragraph" ? block.content : []
  );

const partsOf = (text: string): ReadonlyArray<MathPart> =>
  inlinesOf(text).flatMap((inline) =>
    inline._tag === "Text" ? mathParts(inline.value) : []
  );

const formulasOf = (text: string) =>
  partsOf(text).flatMap((part) =>
    Predicate.isString(part) ? [] : [{ tex: part.tex, display: part.display }]
  );

describe("thread links", () => {
  it("names a thread by its link, this brain's own URL, or nothing else", () => {
    expect({
      scheme: threadLinkOf(`cairn-thread://v1/${KNOWN}`, BRAIN_A),
      relative: threadLinkOf(`/b/${BRAIN_A}/t/${KNOWN}`, BRAIN_A),
      absolute: threadLinkOf(
        `https://cairn.example/b/${BRAIN_A}/t/${KNOWN}`,
        BRAIN_A
      ),
      otherBrain: threadLinkOf(`/b/${BRAIN_B}/t/${KNOWN}`, BRAIN_A),
      usage: threadLinkOf(`/b/${BRAIN_A}/usage`, BRAIN_A),
      invalid: threadLinkOf("cairn-thread://v1/not a thread", BRAIN_A),
    }).toStrictEqual({
      scheme: Option.some(KNOWN),
      relative: Option.some(KNOWN),
      absolute: Option.some(KNOWN),
      otherBrain: Option.none(),
      usage: Option.none(),
      invalid: Option.none(),
    });
  });

  it.effect("shows a thread link as a chip that opens the thread", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(
        MarkdownHost,
        settled(`See [the bed](cairn-thread://v1/${KNOWN}) for the plan.`)
      );

      s.expect(Locator.attr("data-slot", "thread-link"))
        .toHaveText("Water the north bed")
        .expect(Locator.attr("data-slot", "thread-link"))
        .toHaveAttribute("title", "Garden")
        .expect(Locator.tag("a"))
        .toBeAbsent()
        .click(
          HtmlLocator.role("button", {
            name: "Open thread Water the north bed",
          })
        )
        .expect(Locator.tag("output"))
        .toHaveText(KNOWN);
    })
  );

  it.effect("falls back to a short id for a thread it does not know", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(
        MarkdownHost,
        settled(`Earlier: [old work](/b/${BRAIN_A}/t/${UNKNOWN}).`)
      );

      s.expect(Locator.attr("data-slot", "thread-link"))
        .toHaveText("thread-01234567")
        .expect(Locator.attr("data-slot", "thread-link"))
        .toHaveAttribute("title", "Thread not found");
    })
  );

  it.effect("keeps another brain's thread as an external link", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(
        MarkdownHost,
        settled(
          `On the cellar: [its bed](https://cellar.example/b/${BRAIN_B}/t/${KNOWN}).`
        )
      );

      s.expect(Locator.attr("data-slot", "thread-link"))
        .toBeAbsent()
        .expect(Locator.tag("a"))
        .toHaveAttributes({ target: "_blank", rel: "noopener noreferrer" });
    })
  );

  it.effect("leaves a thread link in code as code", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(
        MarkdownHost,
        settled(
          `Write \`[bed](cairn-thread://v1/${KNOWN})\` and\n\n\`\`\`md\n[bed](cairn-thread://v1/${KNOWN})\n\`\`\``
        )
      );

      s.expect(Locator.attr("data-slot", "thread-link"))
        .toBeAbsent()
        .expect(Locator.tag("code"))
        .toHaveCount(2);
    })
  );
});

describe("web links", () => {
  it.effect("opens an external link in a new tab and shows its address", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(
        MarkdownHost,
        settled("Read [the guide](https://soil.example/guide).")
      );

      s.expect(Locator.tag("a")).toHaveAttributes({
        target: "_blank",
        rel: "noopener noreferrer",
        title: "https://soil.example/guide",
      });
    })
  );

  it.effect("keeps a fragment link in the page and anchors its heading", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(
        MarkdownHost,
        settled(
          "Jump to [watering](#watering-schedule).\n\n## Watering schedule"
        )
      );

      s.expectMount(ScrollToFragment({ fragment: "watering-schedule" }))
        .expect(Locator.attr("data-slot", "fragment-link"))
        .toHaveAttribute("target", false)
        .expect(Locator.tag("h2"))
        .toHaveAttribute("data-anchor", "watering-schedule");
    })
  );

  it("anchors a heading by its words", () => {
    expect(headingAnchor("  Step 2: Water, then mulch! ")).toBe(
      "step-2-water-then-mulch"
    );
  });
});

describe("math", () => {
  it("reads every delimiter and keeps TeX away from emphasis", () => {
    expect({
      inline: formulasOf("Area $x^2 + y_1 * z_2$ here"),
      parens: formulasOf("Then \\(a_1 + b_2\\) holds"),
      dollars: formulasOf("$$\\sum_{i=1}^n i$$"),
      brackets: formulasOf("\\[\\int_0^1 f\\]"),
      emphasis: inlinesOf("Area $x^2 + y_1 * z_2$ here").map(
        (inline) => inline._tag
      ),
    }).toStrictEqual({
      inline: [{ tex: "x^2 + y_1 * z_2", display: false }],
      parens: [{ tex: "a_1 + b_2", display: false }],
      dollars: [{ tex: "\\sum_{i=1}^n i", display: true }],
      brackets: [{ tex: "\\int_0^1 f", display: true }],
      emphasis: ["Text"],
    });
  });

  it("leaves prices, skill mentions, code and unclosed formulas alone", () => {
    expect({
      prices: formulasOf("Seeds cost $5 and compost $10."),
      range: formulasOf("Between $5-$10 a bag."),
      mixed: formulasOf("Pay $5 for $x$ plants."),
      skills: formulasOf("Use $prune-roses then $sow."),
      brackets: formulasOf("Open [notes/\\[draft\\] (v2).md](notes.md)"),
      code: formulasOf("Type `$x$` here"),
      unclosed: formulasOf("Streaming $x + y and \\(a + b"),
      blank: formulasOf("$$x\n\ny$$"),
    }).toStrictEqual({
      prices: [],
      range: [],
      mixed: [{ tex: "x", display: false }],
      skills: [],
      brackets: [],
      code: [],
      unclosed: [],
      blank: [],
    });
  });

  it.effect("shows a reply's own private-use characters as written", () =>
    Effect.gen(function* () {
      const glyphs = "branch  main  is clean";
      const s = yield* HtmlScene.make(MarkdownHost, settled(glyphs));

      s.expect(Locator.text(glyphs))
        .toExist()
        .expect(Locator.attr("data-markdown-math"))
        .toBeAbsent();
    })
  );

  it("typesets TeX with KaTeX and refuses what it cannot parse", () => {
    const valid = typesetMath("\\frac{a}{b}", false);
    const href = Option.getOrElse(
      typesetMath("\\href{javascript:alert(1)}{x}", false),
      () => ""
    );

    expect(Option.isSome(valid)).toBeTruthy();
    expect(Option.getOrElse(valid, () => "")).toContain("<math");
    expect(typesetMath("\\frac{1", true)).toStrictEqual(Option.none());
    expect(href).not.toContain("href=");
  });

  it.effect("renders inline and display formulas in their own groups", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(
        MarkdownHost,
        settled(
          "Inline $e^{i\\pi}$ and\n\n$$\n\\frac{1}{2}\n$$\n\n```math\na^2 + b^2\n```\n\nBroken $\\frac{1$ stays."
        )
      );

      s.expectMount(TypesetMath({ tex: "e^{i\\pi}", display: false }))
        .expectMount(TypesetMath({ tex: "\\frac{1}{2}", display: true }))
        .expectMount(TypesetMath({ tex: "a^2 + b^2", display: true }))
        .expectMount(TypesetMath({ tex: "\\frac{1", display: false }))
        .expect(Locator.attr("data-markdown-math", "inline"))
        .toHaveCount(2)
        .expect(Locator.attr("data-markdown-math", "display"))
        .toHaveCount(2)
        .expect(HtmlLocator.role("group", { name: "Display equation" }))
        .toHaveCount(2)
        .expect(Locator.tag("p"))
        .toHaveCount(2)
        .expect(Locator.text("$\\frac{1$"))
        .toExist();
    })
  );

  it.effect("keeps an unclosed math fence as code while it streams", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(MarkdownHost, {
        text: "Working:\n\n```math\n\\frac{1}{",
        streaming: true,
      });

      s.expect(Locator.attr("data-markdown-math"))
        .toBeAbsent()
        .expect(Locator.attr("data-slot", "code-block"))
        .toExist();
    })
  );
});
