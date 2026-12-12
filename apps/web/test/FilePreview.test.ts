import { describe, expect, it } from "@effect/vitest";
import { Effect, Option } from "effect";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import { parseChatMarkdown } from "../src/features/thread/ChatMarkdown.ts";
import {
  FileChipMenuEvents,
  FileChipMenuNoDeps,
} from "../src/features/thread/FileChipMenu.ts";
import {
  inlineCodeCandidate,
  isLabelOf,
  linkDestinationCandidate,
  parentSuffixes,
  resolveInFolder,
  rewriteFileLinks,
} from "../src/features/thread/FileLinks.ts";
import type { FileTarget } from "../src/features/thread/FileLinks.ts";
import {
  ClearFileCopyLater,
  crumbsOf,
  FilePreviewEvents,
  FilePreviewMessage,
  FilePreviewPanelNoDeps,
  parseDelimited,
  RevealLine,
} from "../src/features/thread/FilePreviewPanel.ts";
import { BrainRequestFailed } from "../src/queries/BrainHttp.ts";
import { CopyText } from "../src/queries/ClientCommands.ts";
import { FilePreview } from "../src/queries/FileQueries.ts";
import { BRAIN_A, THREAD } from "./Fixtures.ts";

const ROOT = "/home/gardener/garden";

const FOLDER = { root: ROOT, baseDir: "" };

const at = (
  path: string,
  line: Option.Option<number> = Option.none(),
  column: Option.Option<number> = Option.none()
): FileTarget => ({ path, line, column });

const pathOf = (raw: string): Option.Option<string> =>
  Option.map(resolveInFolder(at(raw), FOLDER), ({ target }) => target.path);

const props = (target: FileTarget) => ({
  brainId: BRAIN_A,
  threadId: THREAD,
  root: ROOT,
  target,
});

const SOURCE = at("beds/south.ts", Option.some(2));

const text = (
  kind: "text" | "markdown" | "delimited" | "html",
  path: string,
  content: string
) =>
  FilePreview.Text({
    kind,
    path,
    sizeBytes: content.length,
    truncated: false,
    content,
    url: Option.none(),
  });

const refused = (code: string) =>
  new BrainRequestFailed({
    operation: "readFile",
    reason: "forbidden",
    status: Option.some(403),
    code: Option.some(code),
    detail: Option.none(),
  });

describe("file references in replies", () => {
  it("takes inline code that names a path and leaves other code alone", () => {
    expect(inlineCodeCandidate("beds/south.ts:12:3")).toStrictEqual(
      Option.some(at("beds/south.ts", Option.some(12), Option.some(3)))
    );
    expect(inlineCodeCandidate("south.ts")).toStrictEqual(Option.none());
    expect(inlineCodeCandidate("v1.2.3")).toStrictEqual(Option.none());
    expect(inlineCodeCandidate("example.com/path")).toStrictEqual(
      Option.none()
    );
    expect(inlineCodeCandidate("https://plots.example/a")).toStrictEqual(
      Option.none()
    );
  });

  it("reads file URLs, line suffixes and line anchors from link destinations", () => {
    expect(
      linkDestinationCandidate(`file://${ROOT}/beds/south.ts#L10`)
    ).toStrictEqual(Option.some(at(`${ROOT}/beds/south.ts`, Option.some(10))));
    expect(linkDestinationCandidate("package.json:10")).toStrictEqual(
      Option.some(at("package.json", Option.some(10)))
    );
    expect(linkDestinationCandidate("./a.ts#L5C2")).toStrictEqual(
      Option.some(at("./a.ts", Option.some(5), Option.some(2)))
    );
    expect(
      linkDestinationCandidate("file://plots.example/etc/passwd")
    ).toStrictEqual(Option.none());
    expect(linkDestinationCandidate("src/")).toStrictEqual(
      Option.some(at("src/"))
    );
  });

  it("resolves inside the folder and drops what leaves it", () => {
    expect(pathOf("beds/south.ts")).toStrictEqual(Option.some("beds/south.ts"));
    expect(pathOf(`${ROOT}/notes.md`)).toStrictEqual(Option.some("notes.md"));
    expect(pathOf("~/garden/plan.md")).toStrictEqual(Option.some("plan.md"));
    expect(pathOf("../../../etc/passwd")).toStrictEqual(Option.none());
    expect(pathOf("/home/gardener/shed/tools.md")).toStrictEqual(Option.none());
  });

  it("rewrites file destinations outside code so the parser keeps them", () => {
    const rewritten = rewriteFileLinks(
      `See [pkg](package.json:10) and [f](file://${ROOT}/a.ts).\n\`\`\`\n[x](package.json:1)\n\`\`\`\n\`[y](a.ts:2)\``
    );
    const links = parseChatMarkdown("Open [pkg](package.json:10).")
      .blocks.flatMap((block) =>
        block._tag === "Paragraph" ? block.content : []
      )
      .filter((inline) => inline._tag === "Link");

    expect(rewritten).toBe(
      `See [pkg](<./package.json:10>) and [f](<${ROOT}/a.ts>).\n\`\`\`\n[x](package.json:1)\n\`\`\`\n\`[y](a.ts:2)\``
    );
    expect(links).toHaveLength(1);
  });

  it("names repeated file names by their nearest distinct parents", () => {
    expect([
      ...parentSuffixes([
        "north/index.ts",
        "south/index.ts",
        "notes.md",
        "a/beds/plan.md",
        "b/beds/plan.md",
      ]),
    ]).toStrictEqual([
      ["north/index.ts", "north"],
      ["south/index.ts", "south"],
      ["a/beds/plan.md", "a/beds"],
      ["b/beds/plan.md", "b/beds"],
    ]);
    expect(
      isLabelOf("package.json:10", at("package.json", Option.some(10)))
    ).toBeTruthy();
    expect(isLabelOf("the manifest", at("package.json"))).toBeFalsy();
  });
});

describe("delimited text and breadcrumbs", () => {
  it("reads quoted cells, doubled quotes and CRLF rows", () => {
    expect(
      parseDelimited('bed,crop\r\n"north, east","say ""hi"""\n1,2', ",")
    ).toStrictEqual({
      rows: [
        ["bed", "crop"],
        ["north, east", 'say "hi"'],
        ["1", "2"],
      ],
      truncated: false,
    });
    expect(parseDelimited("a\nb\nc\nd", ",", 2)).toStrictEqual({
      rows: [["a"], ["b"]],
      truncated: true,
    });
    expect(parseDelimited("a\tb", "\t").rows).toStrictEqual([["a", "b"]]);
  });

  it("walks from the folder's own name down to the file", () => {
    expect(crumbsOf(ROOT, "beds/south.ts")).toStrictEqual([
      { label: "garden", path: "" },
      { label: "beds", path: "beds" },
      { label: "south.ts", path: "beds/south.ts" },
    ]);
  });
});

describe("the file preview panel", () => {
  it.effect("shows source with line numbers and marks the asked line", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(FilePreviewPanelNoDeps, props(SOURCE));

      s.expect(HtmlLocator.role("status"))
        .toHaveText("Opening the file")
        .loaded(
          "preview",
          text("text", "beds/south.ts", "const a = 1\nconst b = 2\n")
        )
        .expectMount(RevealLine({ path: "beds/south.ts", line: 2 }))
        .expect(
          Locator.and(
            Locator.attr("data-line", "2"),
            Locator.attr("data-target", "true")
          )
        )
        .toExist()
        .expect(HtmlLocator.role("navigation", { name: "Path" }))
        .toHaveText("garden/beds/south.ts");
    })
  );

  it.effect("copies the path with its line and says so for a moment", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(FilePreviewPanelNoDeps, props(SOURCE));

      s.loaded("preview", text("text", "beds/south.ts", "a\nb\n"))
        .expectMount(RevealLine({ path: "beds/south.ts", line: 2 }))
        .click(HtmlLocator.role("button", { name: "Copy line" }))
        .expectExact(CopyText);

      expect(s.pending[0]?.command.args).toStrictEqual({
        text: "beds/south.ts:2",
      });

      s.resolve(CopyText, true)
        .expect(HtmlLocator.role("button", { name: "Copied line" }))
        .toExist()
        .expectExact(ClearFileCopyLater.make({ key: "position" }))
        .resolve(
          ClearFileCopyLater,
          FilePreviewMessage.ClearedCopy({ key: "position" })
        )
        .expect(HtmlLocator.role("button", { name: "Copied line" }))
        .toBeAbsent();
    })
  );

  it.effect("renders markdown, opens its relative links and shows source", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(
        FilePreviewPanelNoDeps,
        props(at("beds/plan.md"))
      );

      s.loaded(
        "preview",
        text("markdown", "beds/plan.md", "# Beds\n\nSee [north.md](north.md).")
      )
        .expect(HtmlLocator.role("heading", { name: "Beds" }))
        .toExist()
        .childEmit(
          FileChipMenuNoDeps,
          "file:beds/plan.md:file:0",
          FileChipMenuEvents.Opened({ target: at("beds/north.md") })
        )
        .emitted(FilePreviewEvents.Opened({ target: at("beds/north.md") }))
        .click(HtmlLocator.role("button", { name: "Show source" }))
        .expect(Locator.attr("data-slot", "file-source"))
        .toExist()
        .expect(HtmlLocator.role("heading", { name: "Beds" }))
        .toBeAbsent();
    })
  );

  it.effect("walks a folder and its parent", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(
        FilePreviewPanelNoDeps,
        props(at("beds"))
      );

      s.loaded(
        "preview",
        FilePreview.Directory({
          listing: {
            path: "beds",
            parent: Option.some(""),
            entries: [
              {
                name: "north",
                path: "beds/north",
                kind: "directory",
                sizeBytes: Option.none(),
              },
              {
                name: "plan.md",
                path: "beds/plan.md",
                kind: "file",
                sizeBytes: Option.some(2048),
              },
            ],
            truncated: false,
          },
        })
      )
        .expect(HtmlLocator.role("list", { name: "Folder contents" }))
        .toHaveText("..northplan.md2 KB")
        .click(HtmlLocator.role("button", { name: "Open the parent folder" }))
        .emitted(FilePreviewEvents.Opened({ target: at("") }))
        .click(HtmlLocator.role("button", { name: "Open beds/plan.md" }))
        .emitted(FilePreviewEvents.Opened({ target: at("beds/plan.md") }));
    })
  );

  it.effect("says why a path is not shown", () =>
    Effect.gen(function* () {
      const outside = yield* HtmlScene.make(
        FilePreviewPanelNoDeps,
        props(at("../shed"))
      );
      const binary = yield* HtmlScene.make(
        FilePreviewPanelNoDeps,
        props(at("seed.bin"))
      );

      outside
        .loadFailed("preview", refused("outside_folder"))
        .expect(HtmlLocator.role("alert"))
        .toHaveText(
          "This path is outside the thread's folder, so it is not shown."
        );
      binary
        .loaded(
          "preview",
          FilePreview.Binary({ path: "seed.bin", sizeBytes: 3 })
        )
        .expect(HtmlLocator.role("status"))
        .toHaveText("This is a binary file (3 B), so it is not shown.");
    })
  );

  it.effect("shows a table as a table and leaves closing to its tab", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(
        FilePreviewPanelNoDeps,
        props(at("yield.tsv"))
      );

      s.loaded("preview", text("delimited", "yield.tsv", "bed\tkg\nnorth\t4"))
        .expect(Locator.tag("thead"))
        .toHaveText("bedkg")
        .expect(HtmlLocator.role("button", { name: "Close file preview" }))
        .toBeAbsent();
    })
  );
});
