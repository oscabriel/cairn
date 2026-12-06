// Scene and story tests for the diff panel, driven as the user drives it: the panel opens at a
// turn's file (what a changed-files card's row sends while the panel is on), the patch arrives and
// shows as files and numbered lines, the scope switch asks again, a failure offers Retry, the
// whitespace switch asks again and tells the thread page, Close tells the page, and props naming
// another opening start it over. The thread page's own part (open, toggle, close) is plain state.

import { ThreadId } from "@cairn/protocol/Ids";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Layer, Option } from "effect";
import { HtmlCommand } from "effect/ui/html";
import { HtmlLocator, HtmlPlay, HtmlScene } from "effect/ui/html/testing";
import { Locator, Story, TestHost } from "effect/ui/testing";

import { CairnConnection } from "../connection/Connection.ts";
import { runScene, sent } from "../ui/SceneFixture.ts";
import { formatCompactCount } from "./Card.ts";
import { diffCommandLayers, FetchDiff } from "./Command.ts";
import { DiffPanelEvents, DiffPanelMessage } from "./Message.ts";
import {
  closedDiffPanel,
  DiffLoad,
  closeDiff,
  isOpen,
  openDiff,
  panelPropsOf,
  toggleDiff,
} from "./Model.ts";
import type { DiffPanelProps, DiffScope } from "./Model.ts";
import { diffToggle } from "./ToggleView.ts";
import {
  DiffPanelComponent,
  languageOfPath,
  openingSubscriptionKey,
} from "./View.ts";

const threadId = ThreadId.make("0199f0c2-6a4e-7d4c-8a6b-000000000001");

const patch = [
  "diff --git a/b.txt b/b.txt",
  "new file mode 100644",
  "index 0000000..a8de70b",
  "--- /dev/null",
  "+++ b/b.txt",
  "@@ -0,0 +1 @@",
  "+bee",
  "diff --git a/notes/a.txt b/notes/a.txt",
  "index 5626abf..1e1b65b 100644",
  "--- a/notes/a.txt",
  "+++ b/notes/a.txt",
  "@@ -1,2 +1,2 @@",
  " one",
  "-two",
  "+deux",
  "",
].join("\n");

/** What a changed-files card's row for `notes/a.txt` in turn 2 opens. */
const atFile: DiffPanelProps = {
  threadId,
  turn: 2,
  scope: "turn",
  path: Option.some("notes/a.txt"),
  ignoreWhitespace: false,
};

const fetchFor = (
  version: number,
  scope: DiffScope,
  ignoreWhitespace = false,
  turn = 2
) => FetchDiff.make({ version, threadId, turn, scope, ignoreWhitespace });

const status = Locator.testId("diff-status");

const inFile = (path: string, kind: string) =>
  Locator.inside(
    Locator.attr("data-diff-file", path),
    Locator.attr("data-kind", kind)
  );

const button = (name: string) => HtmlLocator.role("button", { name });

describe("the diff panel", () => {
  it.effect(
    "opens the diff at a file, shows it, switches scope, retries and closes",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(DiffPanelComponent, atFile);

        s.expect(status)
          .toHaveText("Loading the diff...")
          .resolve(
            fetchFor(1, "turn"),
            DiffPanelMessage.SucceededFetchDiff({ version: 1, patch })
          )
          .resolve(HtmlCommand.ScrollIntoView, { found: true })
          .expect(
            Locator.inside(Locator.testId("diff-panel"), Locator.tag("h2"))
          )
          .toHaveText("Turn 2")
          .expect(Locator.attr("data-diff-tree-file", "notes/a.txt"))
          .toExist();
        assert.include(
          Locator.textOf(s.get(inFile("notes/a.txt", "added"))),
          "deux"
        );
        assert.include(
          Locator.textOf(s.get(inFile("notes/a.txt", "removed"))),
          "two"
        );
        assert.include(
          Locator.textOf(s.get(Locator.attr("data-diff-file", "b.txt"))),
          "Added"
        );

        s.click(button("All turns")).resolve(
          fetchFor(2, "full"),
          DiffPanelMessage.FailedFetchDiff({
            version: 2,
            message: "diff.full: thread has no checkpoint for turn 0.",
          })
        );
        assert.include(
          Locator.textOf(s.get(status)),
          "no checkpoint for turn 0"
        );

        s.click(button("Retry"))
          .resolve(
            fetchFor(3, "full"),
            DiffPanelMessage.SucceededFetchDiff({ version: 3, patch: "" })
          )
          .resolve(HtmlCommand.ScrollIntoView, { found: true })
          .expect(status)
          .toHaveText("The thread changed no files.")
          .click(button("Close diff"))
          .emitted(DiffPanelEvents.Closed())
          .expectNone();
      }).pipe(Effect.scoped)
  );

  it.effect(
    "asks again without whitespace and tells the thread page to keep the switch",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(DiffPanelComponent, {
          ...atFile,
          path: Option.none(),
        });

        s.resolve(
          fetchFor(1, "turn"),
          DiffPanelMessage.SucceededFetchDiff({ version: 1, patch })
        )
          .click(button("Ignore whitespace"))
          .emitted(
            DiffPanelEvents.ChangedWhitespace({ ignoreWhitespace: true })
          )
          .expectExact(fetchFor(2, "turn", true))
          .expect(button("Ignore whitespace"))
          .toHaveAttribute("aria-pressed", "true")
          .resolve(
            FetchDiff,
            DiffPanelMessage.SucceededFetchDiff({ version: 2, patch })
          );
        assert.lengthOf(s.pending, 0);
      }).pipe(Effect.scoped)
  );

  it.effect("starts over when its props name another opening", () =>
    Effect.gen(function* () {
      const s = yield* Story.make(DiffPanelComponent, atFile);

      const later: DiffPanelProps = {
        ...atFile,
        turn: 3,
        path: Option.none(),
      };

      s.expectExact(fetchFor(1, "turn"))
        // The same opening, as the Subscription's start delivers it: nothing new.
        .subscription(
          openingSubscriptionKey(atFile),
          DiffPanelMessage.ChangedOpening()
        )
        .expectExact(fetchFor(1, "turn"))
        .props(later)
        .subscription(
          openingSubscriptionKey(later),
          DiffPanelMessage.ChangedOpening()
        )
        .expectExact(fetchFor(2, "turn", false, 3))
        // The first request is switched out; were its answer to arrive late, it is dropped.
        .send(DiffPanelMessage.SucceededFetchDiff({ version: 1, patch }))
        .check(({ interrupted }) => {
          assert.deepStrictEqual(
            interrupted.map((command) => command.name),
            [FetchDiff.key]
          );
        })
        .resolve(
          FetchDiff,
          DiffPanelMessage.SucceededFetchDiff({ version: 2, patch: "" })
        );

      assert.deepStrictEqual(s.model.selectedPath, Option.none());
      assert.deepStrictEqual(s.model.load, DiffLoad.Loaded({ patch: "" }));
    }).pipe(Effect.scoped)
  );
});

describe("the thread page's diff panel state", () => {
  it("opens a turn at a file, toggles the whole diff and closes, keeping the whitespace switch", () => {
    const opened = openDiff(
      { ...closedDiffPanel, ignoreWhitespace: true },
      threadId,
      2,
      Option.some("notes/a.txt")
    );

    assert.isTrue(isOpen(opened));
    assert.deepStrictEqual(
      Option.map(opened.opening, (opening) => panelPropsOf(opened, opening)),
      Option.some({ ...atFile, ignoreWhitespace: true })
    );

    const closed = toggleDiff(opened, { threadId, turn: 5 });

    assert.isFalse(isOpen(closed));
    assert.isTrue(closed.ignoreWhitespace);

    const whole = toggleDiff(closed, { threadId, turn: 5 });

    assert.deepStrictEqual(
      whole.opening,
      Option.some({ threadId, turn: 5, scope: "full", path: Option.none() })
    );
    assert.isFalse(isOpen(closeDiff(whole)));
  });
});

describe("the header's diff toggle", () => {
  it("is pressed while the panel is open, and sends its toggle", () => {
    runScene(
      (h) => [diffToggle(h, false, Option.some(sent("toggle")))],
      (scene) => {
        scene
          .expect(button("Toggle diff panel"))
          .toHaveAttribute("aria-pressed", "false")
          .click(button("Toggle diff panel"))
          .expect(Locator.testId("sent"))
          .toHaveText("toggle");
        assert.lengthOf(scene.pending, 0);
      }
    );
  });

  it("is disabled while the thread has nothing to show", () => {
    runScene(
      (h) => [diffToggle(h, false, Option.none())],
      (scene) => {
        scene.expect(button("Toggle diff panel")).toHaveAttributes({
          "aria-disabled": "true",
          title: "No changes to show yet",
        });
        assert.lengthOf(scene.pending, 0);
      }
    );
  });
});

describe("helpers", () => {
  it("formats large counts compactly", () => {
    assert.deepStrictEqual(
      [999, 1234, 12_345, 2_500_000].map((value) => formatCompactCount(value)),
      ["999", "1.2k", "12k", "2.5m"]
    );
  });

  it("finds a grammar by path", () => {
    assert.deepStrictEqual(
      ["src/App.tsx", "ops/Dockerfile", "notes.txt"].map((path) =>
        languageOfPath(path)
      ),
      [Option.some("tsx"), Option.some("dockerfile"), Option.none()]
    );
  });

  it.effect("reports reconnecting when FetchDiff runs disconnected", () =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(DiffPanelComponent, atFile);

      const message = Locator.inside(status, Locator.tag("p"));

      yield* play
        .expect(message)
        .toHaveText("Cairn is reconnecting. Retry once it is back.");
      assert.strictEqual(
        Locator.textOf(play.root.get(message)),
        "Cairn is reconnecting. Retry once it is back."
      );
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.merge(
          TestHost.layer(),
          diffCommandLayers.pipe(
            Layer.provide(CairnConnection.layerDisconnected)
          )
        )
      )
    )
  );
});
