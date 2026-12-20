import { assert, describe, expect, it } from "@effect/vitest";
import { Effect, Option, Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator, Scene } from "effect/ui/testing";

import {
  chatMarkdown,
  isFileReference,
  isInlineImage,
  PARSE_CACHE_LIMIT,
  parseCacheSize,
  parseChatMarkdown,
  remoteImageHost,
  tableCsv,
  tableMarkdown,
} from "../src/features/thread/ChatMarkdown.ts";
import { fileMentionOf } from "../src/features/thread/ComposerTrigger.ts";
import {
  FileChipMenuEvents,
  FileChipMenuNoDeps,
  FileChipMenuProps,
} from "../src/features/thread/FileChipMenu.ts";
import {
  FileTarget,
  formatPosition,
} from "../src/features/thread/FileLinks.ts";
import {
  highlight,
  HIGHLIGHT_CACHE_LIMIT,
  highlightCacheSize,
  languageOf,
} from "../src/features/thread/SyntaxHighlight.ts";

const decodeChip = Schema.decodeUnknownOption(FileChipMenuProps);

const chipsOf = (view: Parameters<typeof Scene.children>[0]) =>
  Scene.children(view, FileChipMenuNoDeps).flatMap((child) =>
    Option.toArray(
      Option.map(decodeChip(child.props), (props) => ({
        key: child.key ?? "",
        shown: props.shown,
        parent: props.parent,
        isFolder: props.isFolder,
        target: props.target,
      }))
    )
  );

const openChip = (
  view: Parameters<typeof Scene.children>[0],
  shown: string
) => {
  const chip = chipsOf(view).find((each) => each.shown === shown);

  assert.isDefined(chip);

  return {
    key: chip.key,
    event: FileChipMenuEvents.Opened({ target: chip.target }),
  };
};

const HostMessage = UiSchema.TaggedEnum({
  Copied: { key: Schema.String, text: Schema.String },
  Wrapped: { key: Schema.String },
  OpenedImage: { url: Schema.String, alt: Schema.String },
  OpenedFile: { target: FileTarget },
});

type HostMessage = typeof HostMessage.Type;

const MarkdownHost = Html.component({
  name: "MarkdownHost",
  props: Schema.Struct({
    text: Schema.String,
    root: Schema.Option(Schema.String),
  }),
  model: Schema.Struct({
    copied: Schema.Option(Schema.String),
    wrapped: Schema.Array(Schema.String),
    opened: Schema.Option(FileTarget),
  }),
  message: HostMessage,
}).make({
  init: () => ({ copied: Option.none(), wrapped: [], opened: Option.none() }),
  update: {
    Copied: ($, { key }) => $.evolve({ copied: Option.some(key) }),
    Wrapped: ($, { key }) => $.evolve({ wrapped: [...$.model.wrapped, key] }),
    OpenedImage: ($) => $.model,
    OpenedFile: ($, { target }) => $.evolve({ opened: Option.some(target) }),
  },
  view: (h, model) =>
    h.div.children(
      chatMarkdown<HostMessage>(
        h,
        h.props.text,
        {
          scope: "entry:7",
          copied: model.copied,
          wrapped: new Set(model.wrapped),
          onCopy: (key, text) => HostMessage.Copied({ key, text }),
          onToggleWrap: (key) => HostMessage.Wrapped({ key }),
          onOpenImage: (url, alt) => HostMessage.OpenedImage({ url, alt }),
          files: Option.map(h.props.root, (root) => ({
            folder: { root, baseDir: "" },
            onOpen: (target: FileTarget) => HostMessage.OpenedFile({ target }),
            onDownload: Option.none(),
          })),
          elsewhere: Option.none(),
          folderImage: Option.none(),
          threads: Option.none(),
          runInTerminal: Option.none(),
        },
        false
      ),
      Option.isSome(model.opened) &&
        h.output.children(formatPosition(model.opened.value))
    ),
});

const TABLE =
  "| Bed | Crop |\n| --- | --- |\n| North | Beans, peas |\n| South | Tomatoes |";

describe("chat markdown", () => {
  it("turns a GitHub alert into an alert island", () => {
    const [block] = parseChatMarkdown(
      "> [!WARNING]\n> Frost tonight, cover the beds."
    ).blocks;

    assert.strictEqual(block?._tag, "Island");
    assert.deepStrictEqual(block?._tag === "Island" ? block.attributes : {}, {
      kind: "warning",
    });
  });

  it("copies a table as Markdown and as CSV", () => {
    const tables = parseChatMarkdown(TABLE).blocks.flatMap((block) =>
      block._tag === "Table" ? [block] : []
    );

    expect(tables.map(tableMarkdown)).toStrictEqual([TABLE]);
    expect(tables.map(tableCsv)).toStrictEqual([
      'Bed,Crop\nNorth,"Beans, peas"\nSouth,Tomatoes',
    ]);
  });

  it("keeps a bounded parse cache", () => {
    for (let index = 0; index < PARSE_CACHE_LIMIT + 20; index += 1) {
      parseChatMarkdown(`line ${String(index)}`);
    }

    expect(parseCacheSize()).toBe(PARSE_CACHE_LIMIT);
  });

  it("tells a file path from other inline code", () => {
    expect(
      isFileReference("src/features/thread/ThreadView.ts:42")
    ).toBeTruthy();
    expect(isFileReference("README.md")).toBeTruthy();
    expect(isFileReference("pnpm check")).toBeFalsy();
  });

  it("highlights a block once and keeps a bounded cache", () => {
    const lines = highlight("let beds = 4;", languageOf("ts"));

    expect(highlight("let beds = 4;", languageOf("ts"))).toBe(lines);
    expect(highlight("let beds = 4;", languageOf("text"))).not.toBe(lines);

    for (let index = 0; index < HIGHLIGHT_CACHE_LIMIT + 10; index += 1) {
      highlight(`const n = ${String(index)};`, languageOf("ts"));
    }

    expect(highlightCacheSize()).toBe(HIGHLIGHT_CACHE_LIMIT);
  });

  it("highlights a TypeScript line by token", () => {
    const [line] = highlight("const beds = 3;", languageOf("ts"));
    const kinds = (line ?? []).map((token) => token.kind);

    expect(kinds).toContain("keyword");
    expect(kinds).toContain("number");
  });

  it.effect("frames a code block with wrap and copy controls", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(MarkdownHost, {
        text: "Run this:\n\n```bash\npnpm check\n```",
        root: Option.none(),
      });

      s.expect(Locator.attr("data-slot", "code-block"))
        .toExist()
        .click(HtmlLocator.role("button", { name: "Wrap lines" }))
        .expect(HtmlLocator.role("button", { name: "Stop wrapping lines" }))
        .toExist()
        .click(HtmlLocator.role("button", { name: "Copy code" }))
        .expect(HtmlLocator.role("button", { name: "Copied" }))
        .toExist();
    })
  );

  it.effect("renders an alert with its title", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(MarkdownHost, {
        text: "> [!TIP]\n> Mulch keeps the soil damp.",
        root: Option.none(),
      });

      s.expect(Locator.attr("data-slot", "markdown-alert"))
        .toHaveText("TipMulch keeps the soil damp.")
        .expect(HtmlLocator.role("note"))
        .toExist();
    })
  );

  it("names a remote image's host without loading it", () => {
    expect(remoteImageHost("https://plots.example/beds.png?x=1")).toStrictEqual(
      Option.some("plots.example")
    );
    expect(isInlineImage("data:image/png;base64,AAAA")).toBeTruthy();
    expect(isInlineImage("https://plots.example/beds.png")).toBeFalsy();
    expect(isInlineImage("data:image/svg+xml;base64,AAAA")).toBeFalsy();
  });

  it.effect("links a remote image instead of loading it", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(MarkdownHost, {
        text: "![South bed](https://plots.example/beds.png)",
        root: Option.none(),
      });

      s.expect(HtmlLocator.role("img", { name: "South bed" }))
        .toBeAbsent()
        .expect(Locator.attr("data-slot", "remote-image"))
        .toHaveText("South bedplots.example")
        .expect(Locator.attr("href", "https://plots.example/beds.png"))
        .toExist();
    })
  );

  it.effect("shows file references inside the folder as chips", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(MarkdownHost, {
        text: "Edit `beds/south.ts:12`, read [the plan](docs/plan.md), skip `../shed/saw.ts` and [this](/etc/passwd).",
        root: Option.some("/home/gardener/garden"),
      });

      assert.deepStrictEqual(
        chipsOf(s.view).map((chip) => chip.shown),
        ["beds/south.ts:12", "docs/plan.md"]
      );

      const south = openChip(s.view, "beds/south.ts:12");

      s.expect(Locator.attr("data-file-reference", "true"))
        .toHaveText("../shed/saw.ts")
        .expect(Locator.tag("a"))
        .toBeAbsent()
        .childEmit(FileChipMenuNoDeps, south.key, south.event)
        .expect(Locator.tag("output"))
        .toHaveText("beds/south.ts:12");
    })
  );

  it.effect("names repeated files by their parent folders", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(MarkdownHost, {
        text: "Compare `north/index.ts` with `south/index.ts`.",
        root: Option.some("/home/gardener/garden"),
      });

      assert.deepStrictEqual(
        chipsOf(s.view).map((chip) => [chip.shown, chip.parent]),
        [
          ["north/index.ts", Option.some("north")],
          ["south/index.ts", Option.some("south")],
        ]
      );
    })
  );

  it.effect("shows every kind of picked file mention as a chip", () =>
    Effect.gen(function* () {
      const mentions = [
        fileMentionOf({ path: "beds/south bed.md", kind: "file" }),
        fileMentionOf({ path: "beds", kind: "directory" }),
        fileMentionOf({ path: ".gitignore", kind: "file" }),
        fileMentionOf({ path: "notes/[draft] (v2).md", kind: "file" }),
      ];
      const s = yield* HtmlScene.make(MarkdownHost, {
        text: `Read ${mentions.join(" and ")} first.`,
        root: Option.some("/home/gardener/garden"),
      });

      assert.deepStrictEqual(
        chipsOf(s.view).map((chip) => [chip.shown, chip.isFolder]),
        [
          ["beds/south bed.md", false],
          ["beds", true],
          [".gitignore", false],
          ["notes/[draft] (v2).md", false],
        ]
      );

      const draft = openChip(s.view, "notes/[draft] (v2).md");

      s.expect(Locator.tag("a"))
        .toBeAbsent()
        .childEmit(FileChipMenuNoDeps, draft.key, draft.event)
        .expect(Locator.tag("output"))
        .toHaveText("notes/[draft] (v2).md");
    })
  );
});
