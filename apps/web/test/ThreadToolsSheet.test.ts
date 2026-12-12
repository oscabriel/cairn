import { assert, describe, it } from "@effect/vitest";
import { Effect, Option } from "effect";
import { Query } from "effect/ui";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Dialog, DialogEvents } from "effect/ui/kit";
import { Locator } from "effect/ui/testing";

import {
  canSwitchThreadTools,
  HeaderAction,
  headerActions,
} from "../src/features/thread/ThreadHeader.ts";
import {
  NO_SKILLS_TEXT,
  ThreadToolsEvents,
  ThreadToolsSheetNoDeps,
} from "../src/features/thread/ThreadToolsSheet.ts";
import { sheetClass } from "../src/kit/Sheet.ts";
import { CairnUi } from "../src/queries/CairnUi.ts";
import {
  BRAIN_A,
  detailOf,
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
        .loaded("tools", { skills: [] })
        .expect(HtmlLocator.role("status"))
        .toHaveText(NO_SKILLS_TEXT);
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
