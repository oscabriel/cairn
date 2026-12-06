// Scene tests for the Phase 1 surfaces the views redraw (plan look track L7): the composer
// and hero, the transcript's fold line with its tally, and the words typed on a request card that
// closed carried into the composer's draft. The settings page's Views row is held beside the page's
// other tests (`settings/Settings.test.ts`). The look rules (`judges/look.ts capture --strict`)
// judge their sizes, rings and spills in a real browser; these hold the hooks, the words and the
// wiring.

import type { FoldTraceSegment } from "@cairn/client-logic/FoldTrace";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Option } from "effect";
import { HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import {
  composerOn,
  composerScene,
  mountsRunning,
  project,
  threadId,
} from "./composer/ComposerFixtures.ts";
import type { ComposerScene } from "./composer/ComposerFixtures.ts";
import { activeDraft } from "./composer/Drafts.ts";
import { ComposerInput } from "./composer/Editor.ts";
import {
  ComposerEvents,
  Message as ComposerMessage,
} from "./composer/Message.ts";
import { ComposerTarget } from "./composer/Model.ts";
import { carryIntoDraft } from "./composer/Update.ts";
import type { RowContext } from "./timeline/RowContext.ts";
import type { ListItem } from "./timeline/Rows.ts";
import { rowScene } from "./timeline/RowScene.ts";
import { rowView } from "./timeline/RowView.ts";

const editor = Locator.testId("composer-editor");

const send = Locator.testId("composer-send");

/** A class list holding `name` among its classes. */
const hasClass = (name: string): RegExp =>
  new RegExp(
    `(?:^|\\s)${name.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&")}(?:\\s|$)`,
    "u"
  );

/** Types `value` into the editor, as the browser reports it: the text, then the caret after it. */
const typeWithCaret = (scene: ComposerScene, value: string): ComposerScene =>
  scene
    .type(editor, value)
    .emitted(ComposerEvents.Typed())
    .mounted(
      ComposerInput,
      ComposerMessage.ChangedSelection({
        start: value.length,
        end: value.length,
      })
    );

describe("the composer", () => {
  it("opens the command menu above the box and sends with the accent fill, the main ink", () => {
    composerScene(composerOn(ComposerTarget.Thread({ threadId })), (scene) => {
      typeWithCaret(
        mountsRunning(scene)
          .expect(Locator.attr("data-chat-composer-docked"))
          .toExist()
          .expect(send)
          .toBeDisabled()
          .expect(send)
          .toHaveAttribute("class", hasClass("bg-accent-fill"))
          .expect(send)
          .toHaveAttribute(
            "class",
            hasClass("pointer-coarse:size-(--hit-target)")
          ),
        "/"
      )
        .expect(Locator.testId("composer-menu"))
        .toHaveAttribute("data-trigger", "slash-command")
        .expect(Locator.text("/model"))
        .toExist()
        .expect(send)
        .toBeDisabled(false)
        .check(({ pending }) => {
          // Nothing the composer started is still in flight.
          assert.lengthOf(pending, 0);
        });
    });
  });

  it("draws the hero's question and the project it starts in, with no header of its own", () => {
    composerScene(composerOn(ComposerTarget.Home()), (scene) => {
      mountsRunning(scene, true)
        .expect(Locator.testId("hero-headline"))
        .toHaveText(/What should we build\?/u)
        .expect(Locator.testId("hero-project-trigger"))
        .toHaveText(new RegExp(project.title, "u"))
        .expect(Locator.testId("hero-start-without-project"))
        .toExist()
        .expect(Locator.tag("header"))
        .toBeAbsent()
        .expect(Locator.testId("composer-context-strip"))
        .toExist()
        .check(({ pending }) => {
          assert.lengthOf(pending, 0);
        });
    });
  });

  it("puts words typed on a closed request below the thread's draft, never over it", () => {
    const empty = composerOn(ComposerTarget.Thread({ threadId }));

    const typed = carryIntoDraft(empty, threadId, "my own words");

    const carried = carryIntoDraft(typed, threadId, "MariaDB, please");

    assert.strictEqual(
      activeDraft(carried).text,
      "my own words\n\nMariaDB, please"
    );
    assert.strictEqual(carried.draftsVersion, typed.draftsVersion + 1);
    assert.strictEqual(carryIntoDraft(typed, threadId, "  "), typed);
    assert.strictEqual(
      activeDraft(carryIntoDraft(empty, threadId, "MariaDB, please")).text,
      "MariaDB, please"
    );
  });
});

const context: RowContext = {
  threadId,
  workspaceRoot: Option.none(),
  highlightedLanguages: [],
  highlightedCode: 0,
  copiedRowId: Option.none(),
  expanded: false,
  retryPrompt: Option.none(),
  history: "idle",
  historyCursor: Option.none(),
  subagents: Option.none(),
};

const fold = (
  tally: ReadonlyArray<{ count: number; word: string }>,
  trace: ReadonlyArray<FoldTraceSegment> = []
) =>
  ({
    kind: "turn-fold",
    id: "turn-fold:turn-1",
    createdAt: 0,
    turnId: "turn-1",
    label: "Worked for 3m 41s",
    tally,
    trace,
    expanded: false,
    continuesWorkLog: false,
  }) satisfies ListItem;

/** A scene of `item` drawn by the row view, as the transcript draws it. */
const sceneOf = (item: ListItem) =>
  HtmlScene.make(
    rowScene((h) => rowView(h, item, context)),
    {}
  );

const foldLine = Locator.testId("turn-fold");

/** The trace bar's segment of `kind`. */
const segment = (kind: string) =>
  Locator.inside(
    Locator.testId("fold-trace"),
    Locator.attr("data-trace-kind", kind)
  );

describe("the next fold line", () => {
  it.effect("says how long the turn worked and what its hidden work was", () =>
    Effect.gen(function* () {
      const scene = yield* sceneOf(
        fold([
          { count: 4, word: "edits" },
          { count: 9, word: "reads" },
          { count: 2, word: "commands" },
          { count: 2, word: "agents" },
        ])
      );

      scene
        .expect(foldLine)
        .toHaveAttribute("aria-expanded", "false")
        .expect(foldLine)
        .toHaveText(/Worked for 3m 41s/u)
        .expect(Locator.testId("fold-tally"))
        .toHaveText("· 4 edits · 9 reads · 2 commands · 2 agents")
        .expect(foldLine)
        .toHaveAttribute(
          "class",
          hasClass("pointer-coarse:min-h-(--hit-target)")
        )
        .expectNone();
    })
  );

  it.effect(
    "draws the trace bar under the line, a segment per call in its kind's ink",
    () =>
      Effect.gen(function* () {
        const scene = yield* sceneOf(
          fold(
            [
              { count: 1, word: "edit" },
              { count: 1, word: "read" },
              { count: 1, word: "command" },
            ],
            [
              { kind: "read", ms: 4000 },
              { kind: "edit", ms: 31_000 },
              { kind: "command", ms: 71_000 },
            ]
          )
        );

        scene
          .expect(Locator.testId("fold-trace"))
          .toHaveAttribute("aria-hidden", "true")
          .expect(segment("read"))
          .toHaveAttribute("class", hasClass("bg-ink-3/45"))
          .expect(segment("edit"))
          .toHaveAttribute("class", hasClass("bg-ink-1"))
          .expect(segment("command"))
          .toHaveAttribute("class", hasClass("bg-ink-2"))
          .expect(segment("tool"))
          .toBeAbsent()
          .expectNone();
      })
  );

  it.effect("draws no trace bar when the calls' lengths are not known", () =>
    Effect.gen(function* () {
      const scene = yield* sceneOf(fold([{ count: 2, word: "reads" }]));

      scene.expect(Locator.testId("fold-trace")).toBeAbsent().expectNone();
    })
  );

  it.effect("draws no tally when the hidden work held no tool call", () =>
    Effect.gen(function* () {
      const scene = yield* sceneOf(fold([]));

      scene
        .expect(foldLine)
        .toHaveText(/Worked for 3m 41s/u)
        .expect(Locator.testId("fold-tally"))
        .toBeAbsent()
        .expectNone();
    })
  );
});
