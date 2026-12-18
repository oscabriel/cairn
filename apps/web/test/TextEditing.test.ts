import { assert, describe, it } from "@effect/vitest";
import { Effect, Option } from "effect";
import { HtmlCommand } from "effect/ui/html";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import { PICKABLE_MODES } from "../src/features/Describe.ts";
import {
  ComposerNoDeps,
  ComposerTarget,
} from "../src/features/thread/Composer.ts";
import { WriteField, writeInto } from "../src/features/thread/FieldWrite.ts";
import {
  appliedEdit,
  continueBlock,
  fenceNewline,
  indentLines,
  newlineEdit,
  outdentLines,
  replacementEdit,
} from "../src/features/thread/TextEditing.ts";
import type {
  TextEdit,
  TextSelection,
} from "../src/features/thread/TextEditing.ts";
import { BRAIN_A, brainSettings, SONNET, THREAD, viewOf } from "./Fixtures.ts";

const CARET = "|";

const FROM = "«";

const TO = "»";

const marked = (
  shown: string
): { readonly text: string; readonly selection: TextSelection } => {
  const caret = shown.indexOf(CARET);

  if (caret !== -1) {
    return {
      text: shown.replace(CARET, ""),
      selection: { start: caret, end: caret },
    };
  }

  const start = shown.indexOf(FROM);
  const end = shown.indexOf(TO) - 1;

  return {
    text: shown.replace(FROM, "").replace(TO, ""),
    selection: { start, end },
  };
};

const shownOf = (text: string, selection: TextSelection): string =>
  selection.start === selection.end
    ? `${text.slice(0, selection.start)}${CARET}${text.slice(selection.start)}`
    : `${text.slice(0, selection.start)}${FROM}${text.slice(selection.start, selection.end)}${TO}${text.slice(selection.end)}`;

const edited = (
  edit: (text: string, selection: TextSelection) => Option.Option<TextEdit>,
  shown: string
): string => {
  const { text, selection } = marked(shown);

  return Option.match(edit(text, selection), {
    onNone: () => "unchanged",
    onSome: (made) => shownOf(appliedEdit(text, made), made.selection),
  });
};

describe("list, task and quote continuation", () => {
  it("continues a bullet, a number and a task with the next marker", () => {
    assert.deepStrictEqual(
      [
        edited(continueBlock, "- a|"),
        edited(continueBlock, "1. a|"),
        edited(continueBlock, "9) a|"),
        edited(continueBlock, "- [x] done|"),
        edited(continueBlock, "  * nested|"),
      ],
      [
        "- a\n- |",
        "1. a\n2. |",
        "9) a\n10) |",
        "- [x] done\n- [ ] |",
        "  * nested\n  * |",
      ]
    );
  });

  it("ends the list on an empty item, or lifts it to its parent's level", () => {
    assert.deepStrictEqual(
      [
        edited(continueBlock, "- a\n- |"),
        edited(continueBlock, "1. a\n   - |"),
        edited(continueBlock, "- a\n  - |"),
      ],
      ["- a\n|", "1. a\n2. |", "- a\n- |"]
    );
  });

  it("renumbers the items after a new numbered item", () => {
    assert.strictEqual(
      edited(continueBlock, "1. a|\n2. b\n3. c"),
      "1. a\n2. |\n3. b\n4. c"
    );
  });

  it("carries the rest of the line into the new item", () => {
    assert.strictEqual(edited(continueBlock, "- ab|cd"), "- ab\n- |cd");
  });

  it("continues a quote and ends it on an empty quoted line", () => {
    assert.deepStrictEqual(
      [
        edited(continueBlock, "> quoted|"),
        edited(continueBlock, "> quoted\n> |"),
        edited(continueBlock, "> > deep\n> > |"),
      ],
      ["> quoted\n> |", "> quoted\n|", "> > deep\n> |"]
    );
  });

  it("leaves prose, a bare marker and a selection alone", () => {
    assert.deepStrictEqual(
      [
        edited(continueBlock, "plain|"),
        edited(continueBlock, "-|"),
        edited(continueBlock, "---|"),
        edited(continueBlock, "1.5 apples|"),
        edited(continueBlock, "- «a»"),
        edited(continueBlock, "|- a"),
      ],
      [
        "unchanged",
        "unchanged",
        "unchanged",
        "unchanged",
        "unchanged",
        "unchanged",
      ]
    );
  });
});

describe("indenting and outdenting lines", () => {
  it("indents every line of a selection over two lines", () => {
    assert.deepStrictEqual(
      [
        edited(indentLines, "«first\nsecond»"),
        edited(indentLines, "fi«rst\nsec»ond\nthird"),
        edited(indentLines, "«one\n\ntwo»"),
      ],
      ["  «first\n  second»", "  fi«rst\n  sec»ond\nthird", "  «one\n\n  two»"]
    );
  });

  it("outdents every line of a selection, by two spaces or a tab", () => {
    assert.deepStrictEqual(
      [
        edited(outdentLines, "«  first\n\tsecond\n third»"),
        edited(outdentLines, "«first\nsecond»"),
      ],
      ["«first\nsecond\nthird»", "unchanged"]
    );
  });

  it("nests a list item under the one above it, and lifts it back", () => {
    assert.deepStrictEqual(
      [
        edited(indentLines, "- a\n- b|"),
        edited(indentLines, "1. a\n2. b|\n3. c"),
        edited(indentLines, "- a|"),
        edited(outdentLines, "- a\n  - b|"),
        edited(outdentLines, "1. a\n   1. b|\n2. c"),
        edited(outdentLines, "- a|"),
      ],
      [
        "- a\n  - b|",
        "1. a\n   1. b|\n2. c",
        "  - a|",
        "- a\n- b|",
        "1. a\n2. b|\n3. c",
        "unchanged",
      ]
    );
  });

  it("leaves Tab to the page in prose with no selection over lines", () => {
    assert.deepStrictEqual(
      [
        edited(indentLines, "a word|"),
        edited(indentLines, "a «word»"),
        edited(outdentLines, "a word|"),
      ],
      ["unchanged", "unchanged", "unchanged"]
    );
  });

  it("indents inside a code fence at the caret, and its lines when selected", () => {
    assert.deepStrictEqual(
      [
        edited(indentLines, "```\nx = 1|"),
        edited(indentLines, "```\n«a\nb»\n```"),
        edited(outdentLines, "```\n    x|"),
      ],
      ["```\nx = 1  |", "```\n  «a\n  b»\n```", "```\n  x|"]
    );
  });
});

describe("code fences", () => {
  it("keeps the line's indentation on a new line inside the fence", () => {
    assert.deepStrictEqual(
      [
        edited(fenceNewline, "```ts\nif (a) {\n  call();|\n}\n```"),
        edited(fenceNewline, "```\n\tcode|"),
        edited(fenceNewline, "```\ncode|"),
      ],
      [
        "```ts\nif (a) {\n  call();\n  |\n}\n```",
        "```\n\tcode\n\t|",
        "unchanged",
      ]
    );
  });

  it("stops at a closing fence", () => {
    assert.deepStrictEqual(
      [
        edited(fenceNewline, "```\n  code\n```|"),
        edited(newlineEdit, "```\n  code\n```|"),
        edited(newlineEdit, "```\n- item\n```\n- after|"),
      ],
      ["unchanged", "unchanged", "```\n- item\n```\n- after\n- |"]
    );
  });

  it("opens a block under a new fence and closes it after two blank lines", () => {
    assert.deepStrictEqual(
      [
        edited(newlineEdit, "Run this:\n```sh|"),
        edited(newlineEdit, "```\ncode\n\n|"),
        edited(newlineEdit, "```\ncode\n```\n```sh|"),
      ],
      [
        "Run this:\n```sh\n|\n```",
        "```\ncode\n```\n|",
        "```\ncode\n```\n```sh\n|\n```",
      ]
    );
  });

  it("never continues a list written inside a fence", () => {
    assert.strictEqual(edited(newlineEdit, "```\n- item|"), "unchanged");
  });
});

describe("the edit that joins the browser's undo", () => {
  it("replaces only what changed", () => {
    const caret = { start: 4, end: 4 };

    assert.deepStrictEqual(
      [
        replacementEdit("read @be", "read [beds](beds/) ", caret),
        replacementEdit("abc", "abc", caret),
        replacementEdit("aaa", "aa", caret),
        replacementEdit("x😀", "x😃", caret),
      ],
      [
        { from: 5, to: 8, insert: "[beds](beds/) ", selection: caret },
        { from: 3, to: 3, insert: "", selection: caret },
        { from: 2, to: 3, insert: "", selection: caret },
        { from: 1, to: 3, insert: "😃", selection: caret },
      ]
    );
  });
});

const message = HtmlLocator.role("textbox", { name: "Message" });

const THREAD_TARGET = ComposerTarget.Thread({
  threadId: THREAD,
  model: Option.some(SONNET),
  permissions: { mode: "auto", allow: [] },
  modes: PICKABLE_MODES,
  working: false,
  stopRequested: false,
});

const composerScene = (history: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(ComposerNoDeps, {
      brainId: BRAIN_A,
      target: THREAD_TARGET,
      sendShortcut: "enter",
      followUp: "queue",
      workspaceLabel: "Project checkout",
      placeholder: "Describe the work",
      history,
    });
    s.loaded("settings", viewOf(brainSettings()));

    return s;
  });

const press = (
  key: string,
  at: number,
  modifiers: { readonly shift?: boolean } = {}
) => ({
  key,
  code: key,
  shift: modifiers.shift ?? false,
  ctrl: false,
  meta: false,
  alt: false,
  composing: false,
  selectionStart: at,
  selectionEnd: at,
});

describe("the composer's own edits", () => {
  it.effect(
    "indents a list item on Tab through the field, and leaves Tab alone in prose",
    () =>
      Effect.gen(function* () {
        const s = yield* composerScene([]);
        const draft = "- beds\n- peas";

        s.type(message, draft)
          .fire(message, "keydown", press("Tab", draft.length))
          .expectExact(WriteField)
          .check((current) => {
            assert.deepInclude(current.pending[0]?.command.args, {
              before: draft,
              after: "- beds\n  - peas",
              selection: { start: 15, end: 15 },
            });
          })
          .expect(message)
          .toHaveValue(draft)
          .resolve(WriteField, false)
          .expect(message)
          .toHaveValue("- beds\n  - peas")
          .type(message, "water the beds")
          .fire(message, "keydown", press("Tab", 14))
          .expectIgnored();

        assert.deepStrictEqual(s.pending, []);
      })
  );

  it.effect(
    "continues a numbered list on Shift+Enter and ends it on an empty item",
    () =>
      Effect.gen(function* () {
        const s = yield* composerScene([]);

        s.type(message, "1. beds")
          .fire(message, "keydown", press("Enter", 7, { shift: true }))
          .expectExact(WriteField)
          .resolve(WriteField, true)
          .type(message, "1. beds\n2. ")
          .expect(message)
          .toHaveValue("1. beds\n2. ")
          .fire(message, "keydown", press("Enter", 11, { shift: true }))
          .resolve(WriteField, true)
          .type(message, "1. beds\n")
          .expect(message)
          .toHaveValue("1. beds\n");

        assert.deepStrictEqual(s.pending, []);
      })
  );

  it.effect(
    "writes a recalled prompt through the field, so undo brings the draft back",
    () =>
      Effect.gen(function* () {
        const s = yield* composerScene(["Plan the raised beds"]);

        s.type(message, "half a tho")
          .fire(message, "keydown", press("ArrowUp", 0))
          .expectExact(WriteField)
          .check((current) => {
            assert.deepInclude(current.pending[0]?.command.args, {
              before: "half a tho",
              after: "Plan the raised beds",
            });
          })
          .resolve(WriteField, true)
          .type(message, "Plan the raised beds")
          .fire(message, "keydown", {
            ...press("ArrowDown", 20),
          })
          .expectExact(WriteField)
          .resolve(WriteField, false)
          .expect(message)
          .toHaveValue("half a tho");
      })
  );

  it.effect("puts a picked file in through the field rather than over it", () =>
    Effect.gen(function* () {
      const s = yield* composerScene([]);

      s.type(message, "read @be")
        .keepPending("sidebar")
        .loaded("paths", {
          query: "be",
          entries: [{ path: "beds", kind: "directory" }],
          truncated: false,
        })
        .fire(message, "keydown", press("Enter", 8))
        .expectExact(HtmlCommand.Focus, WriteField)
        .check((current) => {
          assert.deepInclude(current.pending[1]?.command.args, {
            before: "read @be",
            after: "read [beds](beds/) ",
          });
        })
        .expect(message)
        .toHaveValue("read @be")
        .resolve(HtmlCommand.Focus, { found: true })
        .resolve(WriteField, false)
        .expect(message)
        .toHaveValue("read [beds](beds/) ")
        .expect(Locator.attr("data-path"))
        .toHaveCount(0);
    })
  );

  it.effect(
    "keeps a recall's place in the history when the field's input arrives before the write's result",
    () =>
      Effect.gen(function* () {
        const s = yield* composerScene(["Plan the raised beds"]);

        s.type(message, "half a tho")
          .fire(message, "keydown", press("ArrowUp", 0))
          .expectExact(WriteField)
          .keepPending(WriteField)
          .type(message, "Plan the raised beds")
          .resolve(WriteField, true)
          .fire(message, "keydown", press("ArrowDown", 20))
          .expectExact(WriteField)
          .check((current) => {
            assert.deepInclude(current.pending[0]?.command.args, {
              before: "Plan the raised beds",
              after: "half a tho",
            });
          })
          .resolve(WriteField, true)
          .type(message, "half a tho");
      })
  );
});

const fieldHolding = (text: string) => {
  const field = document.createElement("textarea");
  const inputs: Array<string> = [];

  field.value = text;
  field.addEventListener("input", () => {
    inputs.push(field.value);
  });
  document.body.append(field);

  return { field, inputs };
};

const landed = (field: HTMLTextAreaElement) => ({
  value: field.value,
  selection: [field.selectionStart, field.selectionEnd],
});

describe("writing into the message field", () => {
  it("writes the new text, tells the composer with an input event, and places the selection", () => {
    const { field, inputs } = fieldHolding("1. beds");

    writeInto(field, "1. beds", "1. beds\n2. ", { start: 11, end: 11 });

    assert.deepStrictEqual(
      { ...landed(field), inputs },
      {
        value: "1. beds\n2. ",
        selection: [11, 11],
        inputs: ["1. beds\n2. "],
      }
    );
    field.remove();
  });

  it("refuses a field that no longer holds the text the edit was made on", () => {
    const { field, inputs } = fieldHolding("Something else entirely");
    const wrote = writeInto(field, "1. beds", "1. beds\n2. ", {
      start: 11,
      end: 11,
    });

    assert.deepStrictEqual(
      { wrote, value: field.value, inputs },
      { wrote: false, value: "Something else entirely", inputs: [] }
    );
    field.remove();
  });

  it("keeps what was typed between an edit key and its write, after the edit", () => {
    const continued = fieldHolding("1. bedsx");
    const ended = fieldHolding("peas\n- x");

    writeInto(continued.field, "1. beds", "1. beds\n2. ", {
      start: 11,
      end: 11,
    });
    writeInto(ended.field, "peas\n- ", "peas\n", { start: 5, end: 5 });

    assert.deepStrictEqual(
      {
        continued: { ...landed(continued.field), inputs: continued.inputs },
        ended: landed(ended.field),
      },
      {
        continued: {
          value: "1. beds\n2. x",
          selection: [12, 12],
          inputs: ["1. beds\n2. x"],
        },
        ended: { value: "peas\nx", selection: [6, 6] },
      }
    );
    continued.field.remove();
    ended.field.remove();
  });
});
