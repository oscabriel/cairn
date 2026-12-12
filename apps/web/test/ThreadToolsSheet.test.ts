import { assert, describe, it } from "@effect/vitest";
import { Effect, Option, Predicate } from "effect";
import { Query } from "effect/ui";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import {
  Dialog,
  DialogEvents,
  Menu as KitMenu,
  MenuEvents,
} from "effect/ui/kit";
import { Locator } from "effect/ui/testing";

import {
  canSwitchThreadTools,
  HeaderAction,
  headerActions,
} from "../src/features/thread/ThreadHeader.ts";
import {
  NO_SKILLS_TEXT,
  PEER_TOOLS_TEXT,
  ThreadToolsEvents,
  ThreadToolsSheetNoDeps,
} from "../src/features/thread/ThreadToolsSheet.ts";
import { ThreadViewNoDeps } from "../src/features/thread/ThreadView.ts";
import { sheetClass } from "../src/kit/Sheet.ts";
import { CairnUi } from "../src/queries/CairnUi.ts";
import { emptyTranscript } from "../src/queries/TranscriptState.ts";
import {
  BRAIN_A,
  detailOf,
  NO_GOAL,
  NOT_ANSWERED,
  RECEIPT,
  THREAD,
  threadRecord,
} from "./Fixtures.ts";

const props = { brainId: BRAIN_A, threadId: THREAD };

const LISTED = {
  skills: [
    { name: "prune-roses", description: "Prunes the roses." },
    { name: "water-beds", description: "Waters the beds." },
  ],
  runsOnPeer: false,
};

const offered = (thread: ReturnType<typeof threadRecord>) =>
  headerActions(
    "showAll",
    false,
    false,
    false,
    false,
    canSwitchThreadTools(Option.some(thread))
  ).some((action) => action.value === HeaderAction.tools);

const TOOLS_KEY = `tools-${THREAD}`;

interface PlacedChild {
  readonly key: string;
  readonly props: Locator.Node["props"];
}

const placedChildren = (node: Locator.Node): ReadonlyArray<PlacedChild> => [
  ...(node.tag === undefined &&
  Predicate.hasProperty(node, "key") &&
  Predicate.isString(node.key)
    ? [{ key: node.key, props: node.props }]
    : []),
  ...(node.children ?? []).flatMap(placedChildren),
];

const toolsSheetOf = (node: Locator.Node) =>
  placedChildren(node).find((child) => child.key === TOOLS_KEY);

const openThreadView = Effect.gen(function* () {
  const s = yield* HtmlScene.make(ThreadViewNoDeps, {
    brainId: BRAIN_A,
    threadId: THREAD,
    sendShortcut: "enter",
    followUp: "queue",
    timestampFormat: "relative",
    toolVisibility: "showAll",
    panel: "none",
    keyboardScope: "page",
    overlayActive: false,
    isProjectThread: true,
    projectRoot: Option.none(),
  });

  return s
    .loaded("detail", detailOf(threadRecord({})))
    .loaded("goal", NO_GOAL)
    .keepPending("sidebar")
    .loaded(
      "transcript",
      emptyTranscript({ brainId: BRAIN_A, threadId: THREAD })
    );
});

const skillSwitch = (name: string) => HtmlLocator.role("switch", { name });

const switchedOff = (...disabledSkills: ReadonlyArray<string>) =>
  detailOf(threadRecord({ toolSwitches: { disabledSkills } }));

describe("the thread's tools sheet", () => {
  it.effect("shows each skill switched on unless the thread has it off", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ThreadToolsSheetNoDeps, props);

      s.loaded("detail", switchedOff("water-beds"))
        .loaded("tools", LISTED)
        .expect(HtmlLocator.role("dialog", { name: "Tools" }))
        .toExist()
        .expect(skillSwitch("prune-roses"))
        .toHaveAttribute("aria-checked", "true")
        .expect(skillSwitch("water-beds"))
        .toHaveAttribute("aria-checked", "false");
    })
  );

  it.effect("switches a skill off for the thread by sending its switches", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ThreadToolsSheetNoDeps, props);

      s.loaded("detail", switchedOff("water-beds"))
        .loaded("tools", LISTED)
        .click(skillSwitch("prune-roses"))
        .expectExact(CairnUi.SetToolSwitches);

      assert.deepStrictEqual(s.pending[0]?.command.args, {
        input: {
          threadId: THREAD,
          toolSwitches: { disabledSkills: ["water-beds", "prune-roses"] },
        },
      });

      s.resolve(CairnUi.SetToolSwitches, RECEIPT);
    })
  );

  it.effect("switches a skill back on by sending the switches without it", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ThreadToolsSheetNoDeps, props);

      s.loaded("detail", switchedOff("water-beds"))
        .loaded("tools", LISTED)
        .click(skillSwitch("water-beds"))
        .expectExact(CairnUi.SetToolSwitches);

      assert.deepStrictEqual(s.pending[0]?.command.args, {
        input: { threadId: THREAD, toolSwitches: { disabledSkills: [] } },
      });

      s.resolve(CairnUi.SetToolSwitches, RECEIPT);
    })
  );

  it.effect("shows a refusal and says when the folder offers no skills", () =>
    Effect.gen(function* () {
      const refused = yield* HtmlScene.make(ThreadToolsSheetNoDeps, props);
      const empty = yield* HtmlScene.make(ThreadToolsSheetNoDeps, props);

      refused
        .loaded("detail", switchedOff())
        .loaded("tools", LISTED)
        .click(skillSwitch("prune-roses"))
        .fail(CairnUi.SetToolSwitches, NOT_ANSWERED)
        .expect(HtmlLocator.role("alert"))
        .toHaveText("The brain did not answer. Try again.");
      empty
        .loaded("detail", switchedOff())
        .loaded("tools", { skills: [], runsOnPeer: false })
        .expect(HtmlLocator.role("status"))
        .toHaveText(NO_SKILLS_TEXT);
    })
  );

  it.effect(
    "says a thread another brain runs cannot have its skills switched here, and offers no switch",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(ThreadToolsSheetNoDeps, props);

        s.loaded("detail", switchedOff())
          .loaded("tools", { skills: [], runsOnPeer: true })
          .expect(HtmlLocator.role("status"))
          .toHaveText(PEER_TOOLS_TEXT)
          .expect(HtmlLocator.role("switch"))
          .toHaveCount(0)
          .expect(Locator.attr("data-slot", "tools-notice"))
          .toHaveCount(1);
      })
  );

  it.effect("tells its header when it is closed", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ThreadToolsSheetNoDeps, props);

      s.loaded("detail", switchedOff())
        .loaded("tools", LISTED)
        .childEmit(
          Dialog,
          `thread-tools-${THREAD}`,
          DialogEvents.RequestedClose({ reason: "escape-key" })
        )
        .emitted(ThreadToolsEvents.Closed());
    })
  );

  it.effect("rises from the bottom on a phone and sits at the side wider", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ThreadToolsSheetNoDeps, props);
      const panel = sheetClass("panel");

      assert.include(panel, "bottom-0");
      assert.include(panel, "inset-x-0");
      assert.include(panel, "sm:right-(--space-2)");
      s.loaded("detail", switchedOff())
        .loaded("tools", LISTED)
        .expect(
          Locator.and(
            HtmlLocator.role("dialog", { name: "Tools" }),
            Locator.className("bottom-0"),
            Locator.className("sm:w-[min(28rem,calc(100%-1rem))]")
          )
        )
        .toExist();
    })
  );

  it.effect(
    "opens from Tools in the thread's menu and drops away once it closes",
    () =>
      Effect.gen(function* () {
        const s = yield* openThreadView;

        assert.isUndefined(toolsSheetOf(s.root));

        s.expect(Locator.attr("data-menu-item", HeaderAction.tools))
          .toExist()
          .childEmit(
            KitMenu,
            "thread-menu",
            MenuEvents.Picked({ value: HeaderAction.tools })
          );

        assert.deepStrictEqual(toolsSheetOf(s.root)?.props, props);

        s.childEmit(
          ThreadToolsSheetNoDeps,
          TOOLS_KEY,
          ThreadToolsEvents.Closed()
        );

        assert.isUndefined(toolsSheetOf(s.root));
      })
  );

  it("is offered in the thread menu of a launched thread only", () => {
    assert.deepStrictEqual(
      [
        offered(threadRecord({})),
        offered(threadRecord({ launched: false })),
        offered(threadRecord({ archived: true })),
      ],
      [true, false, false]
    );
  });

  it("shows the new switches on the thread record before the brain answers", () => {
    const patched = Option.getOrThrow(
      Query.applyPatches(
        CairnUi.SetToolSwitches.make({
          input: {
            threadId: THREAD,
            toolSwitches: { disabledSkills: ["prune-roses"] },
          },
        }).optimistic,
        CairnUi.ThreadDetailView,
        { key: THREAD },
        detailOf(threadRecord({}))
      ).state
    );

    assert.deepStrictEqual(
      patched.thread._tag === "Thread"
        ? patched.thread.toolSwitches.disabledSkills
        : [],
      ["prune-roses"]
    );
  });
});
