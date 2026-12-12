import { ThreadId } from "@cairn/domain/Ids";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Option } from "effect";
import { Component } from "effect/ui";
import { HtmlCommand } from "effect/ui/html";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Dialog, DialogEvents } from "effect/ui/kit";
import { Locator } from "effect/ui/testing";

import {
  CommandPaletteEvents,
  CommandPaletteNoDeps,
  contentSearchArgs,
  PALETTE_DIALOG_KEY,
} from "../src/features/palette/CommandPalette.ts";
import type { CommandPaletteModel } from "../src/features/palette/CommandPalette.ts";
import {
  contentSummaryOf,
  markedTextOf,
  NO_THREAD_TEXT,
} from "../src/features/palette/PaletteFiles.ts";
import { KEY_RECORDING_ATTRIBUTE } from "../src/features/shell/ThreadKeys.ts";
import {
  PanelRequest,
  PanelTab,
  RequestPanel,
} from "../src/features/thread/PanelRequests.ts";
import {
  BrainRequestFailed,
  contentSearchPath,
} from "../src/queries/BrainHttp.ts";
import type { ContentMatch } from "../src/queries/ContentSearchWire.ts";
import { BRAIN_A, THREAD } from "./Fixtures.ts";

const paletteProps = {
  brainId: BRAIN_A,
  brains: [],
  open: false,
  activeProject: Option.none(),
  openThread: Option.some(THREAD),
  theme: "dark",
  pageOrigin: "https://attic.example",
} as const;

const press = (
  key: string,
  code: string,
  fields: { readonly shift?: boolean; readonly modal?: boolean } = {}
) => ({
  key,
  code,
  ctrl: true,
  meta: false,
  shift: fields.shift ?? false,
  alt: false,
  composing: false,
  repeat: false,
  editable: true,
  defaultPrevented: false,
  modal: fields.modal ?? false,
});

const FILE_KEY = press("p", "KeyP");

const CONTENT_KEY = press("F", "KeyF", { shift: true });

const field = (name: string) => HtmlLocator.role("combobox", { name });

const filesField = field("Go to a file");

const contentsField = field("Search file contents");

const option = (name: string | RegExp) => HtmlLocator.role("option", { name });

const highlighted = Locator.attr("data-highlighted", "true");

const key = (name: string) =>
  ({
    key: name,
    shift: false,
    ctrl: false,
    meta: false,
    alt: false,
    composing: false,
  }) as const;

const fileTab = (path: string, line: Option.Option<number>) =>
  PanelRequest.Open({
    tab: PanelTab.File({
      target: { path, line, column: Option.none() },
      owner: Option.none(),
    }),
  });

const match = (
  path: string,
  line: number,
  text: string,
  start: number,
  end: number
): ContentMatch => ({ path, line, text, ranges: [{ start, end }] });

const MATCHES: ReadonlyArray<ContentMatch> = [
  match("notes.md", 3, "Water, then plantSeedlings at dusk.", 12, 26),
  match("src/beds.ts", 2, "const plantSeedlings = () => beds;", 6, 20),
  match("src/beds.ts", 9, "plantSeedlings();", 0, 14),
];

const openedWith = (pressed: ReturnType<typeof press>) =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(CommandPaletteNoDeps, paletteProps);

    s.fireDocument("keydown", pressed)
      .expectDefaultPrevented()
      .emitted(CommandPaletteEvents.Opened())
      .props({ ...paletteProps, open: true })
      .keepPending("sidebar");

    return s;
  });

describe("the palette's file picker", () => {
  it.effect(
    "opens on Mod+P, lists the thread's files and opens the picked one in the side panel",
    () =>
      Effect.gen(function* () {
        const s = yield* openedWith(FILE_KEY);

        s.loaded("paths", {
          query: "",
          entries: [
            { path: "src", kind: "directory" },
            { path: "README.md", kind: "file" },
          ],
          truncated: false,
        })
          .expect(filesField)
          .toExist()
          .expect(option(/README\.md/u))
          .toExist()
          .expect(option(/^src$/u))
          .toHaveCount(0)
          .type(filesField, "beds")
          .loaded("paths", {
            query: "beds",
            entries: [
              { path: "src/beds.ts", kind: "file" },
              { path: "build/beds.js", kind: "file" },
            ],
            truncated: false,
          })
          .expect(highlighted)
          .toHaveText(/beds\.ts.*src/u)
          .fire(filesField, "keydown", key("ArrowDown"))
          .expectExact(HtmlCommand.ScrollIntoView)
          .resolve(HtmlCommand.ScrollIntoView, { found: true })
          .fire(filesField, "keydown", key("Enter"))
          .expectDefaultPrevented()
          .expectExact(RequestPanel);

        assert.deepStrictEqual(s.pending[0]?.command.args, {
          threadId: THREAD,
          request: fileTab("build/beds.js", Option.none()),
        });

        s.emitted(CommandPaletteEvents.Closed())
          .resolve(RequestPanel, Component.noop)
          .expectNone();
      })
  );

  it.effect("says so where no thread with a folder is open", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(CommandPaletteNoDeps, {
        ...paletteProps,
        openThread: Option.none(),
      });

      s.fireDocument("keydown", FILE_KEY)
        .emitted(CommandPaletteEvents.Opened())
        .props({ ...paletteProps, openThread: Option.none(), open: true })
        .keepPending("sidebar")
        .expect(Locator.text(NO_THREAD_TEXT))
        .toExist();
    })
  );

  it.effect(
    "does not open while Settings records a shortcut, and opens once it stops",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(CommandPaletteNoDeps, paletteProps);
        const recorder = yield* Effect.acquireRelease(
          Effect.sync(() => {
            const marked = globalThis.document.createElement("div");

            marked.setAttribute(KEY_RECORDING_ATTRIBUTE, "true");
            globalThis.document.body.append(marked);

            return marked;
          }),
          (marked) =>
            Effect.sync(() => {
              marked.remove();
            })
        );

        s.fireDocument("keydown", FILE_KEY)
          .expectIgnored()
          .fireDocument("keydown", CONTENT_KEY)
          .expectIgnored();
        recorder.remove();
        s.fireDocument("keydown", FILE_KEY).emitted(
          CommandPaletteEvents.Opened()
        );
      }).pipe(Effect.scoped)
  );

  it.effect("does not open over another dialog", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(CommandPaletteNoDeps, paletteProps);

      s.fireDocument("keydown", press("p", "KeyP", { modal: true }))
        .expectNone()
        .expect(filesField)
        .toHaveCount(0);
    })
  );

  it.effect(
    "switches between its searches on their keys, closes on the shown one's key and goes back on Escape",
    () =>
      Effect.gen(function* () {
        const s = yield* openedWith(FILE_KEY);

        s.keepPending("paths")
          .fireDocument("keydown", { ...CONTENT_KEY, modal: true })
          .expectExact(HtmlCommand.Focus)
          .resolve(HtmlCommand.Focus, { found: true })
          .expect(contentsField)
          .toExist()
          .expect(Locator.text("Type to search the thread's folder."))
          .toExist()
          .childEmit(
            Dialog,
            PALETTE_DIALOG_KEY,
            DialogEvents.RequestedClose({ reason: "escape-key" })
          )
          .expect(field("Search threads and actions"))
          .toExist()
          .fireDocument("keydown", { ...FILE_KEY, modal: true })
          .expectExact(HtmlCommand.Focus)
          .resolve(HtmlCommand.Focus, { found: true })
          .keepPending("paths")
          .fireDocument("keydown", { ...FILE_KEY, modal: true })
          .emitted(CommandPaletteEvents.Closed());
      })
  );

  it.effect("offers both searches as actions with their keys", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(CommandPaletteNoDeps, {
        ...paletteProps,
        open: true,
      });

      s.keepPending("sidebar")
        .expect(option(/Go to file.*Ctrl\+P/u))
        .toExist()
        .type(field("Search threads and actions"), "grep")
        .keepPending("messages")
        .expect(highlighted)
        .toHaveText(/Search file contents.*Ctrl\+Shift\+F/u)
        .fire(field("Search threads and actions"), "keydown", key("Enter"))
        .expectExact(HtmlCommand.Focus)
        .resolve(HtmlCommand.Focus, { found: true })
        .expect(contentsField)
        .toHaveValue("");
    })
  );
});

describe("the palette's content search", () => {
  it.effect(
    "opens on Mod+Shift+F, groups the matches by file and opens a match at its line",
    () =>
      Effect.gen(function* () {
        const s = yield* openedWith(CONTENT_KEY);

        s.type(contentsField, "plantSeedlings")
          .loaded("contents", { matches: MATCHES, truncated: false })
          .expect(HtmlLocator.role("status"))
          .toHaveText("3 results in 2 files")
          .expect(HtmlLocator.role("group", { name: /beds\.ts/u }))
          .toHaveText(/beds\.ts.*src.*2/u)
          .expect(Locator.tag("mark"))
          .toHaveCount(3)
          .expect(highlighted)
          .toHaveText(/3.*Water, then plantSeedlings at dusk\./u)
          .fire(contentsField, "keydown", key("ArrowDown"))
          .expectExact(HtmlCommand.ScrollIntoView)
          .resolve(HtmlCommand.ScrollIntoView, { found: true })
          .fire(contentsField, "keydown", key("Enter"))
          .expectExact(RequestPanel);

        assert.deepStrictEqual(s.pending[0]?.command.args, {
          threadId: THREAD,
          request: fileTab("src/beds.ts", Option.some(2)),
        });

        s.emitted(CommandPaletteEvents.Closed())
          .resolve(RequestPanel, Component.noop)
          .expectNone();
      })
  );

  it.effect("shows the brain's refusal of a pattern it cannot read", () =>
    Effect.gen(function* () {
      const s = yield* openedWith(CONTENT_KEY);

      s.type(contentsField, "beds(")
        .loadFailed(
          "contents",
          new BrainRequestFailed({
            operation: "searchContents",
            reason: "refused",
            status: Option.some(400),
            code: Option.some("bad_pattern"),
            detail: Option.some("That is not a regular expression."),
          })
        )
        .expect(HtmlLocator.role("alert"))
        .toHaveText("That is not a regular expression.");
    })
  );

  it.effect("presses its options and keeps the field focused", () =>
    Effect.gen(function* () {
      const s = yield* openedWith(CONTENT_KEY);
      const regex = HtmlLocator.role("button", {
        name: "Use regular expression",
      });

      s.expect(regex)
        .toHaveAttribute("aria-pressed", "false")
        .click(regex)
        .expectExact(HtmlCommand.Focus)
        .resolve(HtmlCommand.Focus, { found: true })
        .expect(regex)
        .toHaveAttribute("aria-pressed", "true");
    })
  );

  it("asks the brain with the pressed options, and nothing for an empty field", () => {
    const model: CommandPaletteModel = {
      mode: "contents",
      query: "beds",
      highlighted: 0,
      findAfterClose: false,
      problem: Option.none(),
      options: { caseSensitive: true, wholeWord: false, regex: true },
    };
    const open = { ...paletteProps, open: true };
    const args = contentSearchArgs(open, model);

    assert.deepStrictEqual(
      Option.map(args, (asked) => [asked.threadId, asked.options]),
      Option.some([
        THREAD,
        { caseSensitive: true, wholeWord: false, regex: true },
      ])
    );
    assert.isTrue(
      Option.isNone(contentSearchArgs(open, { ...model, query: "" }))
    );
    assert.isTrue(
      Option.isNone(contentSearchArgs(open, { ...model, mode: "files" }))
    );
    assert.strictEqual(
      contentSearchPath(ThreadId.make("thread:garden"), {
        text: "a&b",
        options: { caseSensitive: true, wholeWord: false, regex: true },
        limit: 200,
      }),
      "/api/threads/thread%3Agarden/files/contents?q=a%26b&case=1&word=0&regex=1&limit=200"
    );
  });

  it("marks each match once, merging overlapping ranges", () => {
    assert.deepStrictEqual(
      markedTextOf("plant seedlings", [
        { start: 6, end: 10 },
        { start: 0, end: 5 },
        { start: 8, end: 15 },
        { start: 3, end: 3 },
      ]),
      [
        { text: "plant", marked: true },
        { text: " ", marked: false },
        { text: "seedlings", marked: true },
      ]
    );
    assert.strictEqual(
      contentSummaryOf(MATCHES, true),
      "3+ results in 2 files"
    );
    assert.strictEqual(
      contentSummaryOf(MATCHES.slice(0, 1), false),
      "1 result in 1 file"
    );
  });
});
