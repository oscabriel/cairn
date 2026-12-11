import { assert, describe, it } from "@effect/vitest";
import { Effect, Option } from "effect";
import { Query } from "effect/ui";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import {
  ComposerNoDeps,
  ComposerTarget,
} from "../src/features/thread/Composer.ts";
import {
  PlanToggleEvents,
  PlanToggleNoDeps,
} from "../src/features/thread/PlanToggle.ts";
import { CairnUi } from "../src/queries/CairnUi.ts";
import {
  BRAIN_A,
  brainSettings,
  detailOf,
  NOT_ANSWERED,
  RECEIPT,
  SONNET,
  THREAD,
  threadRecord,
  viewOf,
} from "./Fixtures.ts";

const toggle = HtmlLocator.role("button", { name: "Plan" });

const wide = { threadId: THREAD, compact: false };

describe("the composer's plan toggle", () => {
  it.effect("turns plan mode on for a launched thread", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(PlanToggleNoDeps, wide);

      s.loaded("detail", detailOf(threadRecord({})))
        .expect(toggle)
        .toHaveAttribute("aria-pressed", "false")
        .click(toggle)
        .expectExact(CairnUi.SetInteractionMode);

      assert.deepStrictEqual(s.pending[0]?.command.args, {
        input: { threadId: THREAD, interaction: "plan" },
      });

      s.resolve(CairnUi.SetInteractionMode, RECEIPT);
    })
  );

  it.effect("turns plan mode off for a thread that plans", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(PlanToggleNoDeps, wide);

      s.loaded("detail", detailOf(threadRecord({ interaction: "plan" })))
        .expect(toggle)
        .toHaveAttribute("aria-pressed", "true")
        .click(toggle)
        .expectExact(CairnUi.SetInteractionMode);

      assert.deepStrictEqual(s.pending[0]?.command.args, {
        input: { threadId: THREAD, interaction: "default" },
      });

      s.resolve(CairnUi.SetInteractionMode, RECEIPT);
    })
  );

  it.effect("offers no toggle before launch or on an archived thread", () =>
    Effect.gen(function* () {
      const preparing = yield* HtmlScene.make(PlanToggleNoDeps, wide);
      const archived = yield* HtmlScene.make(PlanToggleNoDeps, wide);

      preparing
        .loaded("detail", detailOf(threadRecord({ launched: false })))
        .expect(toggle)
        .toBeAbsent();
      archived
        .loaded("detail", detailOf(threadRecord({ archived: true })))
        .expect(toggle)
        .toBeAbsent();
    })
  );

  it.effect("keeps only the icon in sight on a narrow composer", () =>
    Effect.gen(function* () {
      const narrow = yield* HtmlScene.make(PlanToggleNoDeps, {
        threadId: THREAD,
        compact: true,
      });
      const roomy = yield* HtmlScene.make(PlanToggleNoDeps, wide);
      const label = Locator.inside(toggle, Locator.className("sr-only"));

      narrow
        .loaded("detail", detailOf(threadRecord({})))
        .expect(label)
        .toHaveText("Plan")
        .expect(toggle)
        .toHaveAccessibleName("Plan");
      roomy
        .loaded("detail", detailOf(threadRecord({})))
        .expect(label)
        .toBeAbsent()
        .expect(toggle)
        .toHaveText("Plan");
    })
  );

  it.effect("passes a refusal to the composer to show", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(PlanToggleNoDeps, wide);

      s.loaded("detail", detailOf(threadRecord({})))
        .click(toggle)
        .fail(CairnUi.SetInteractionMode, NOT_ANSWERED)
        .emitted(
          PlanToggleEvents.FailedChange({
            reason: "The brain did not answer. Try again.",
          })
        );
    })
  );

  it.effect("sits in a thread composer's footer, which shows its refusal", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ComposerNoDeps, {
        brainId: BRAIN_A,
        target: ComposerTarget.Thread({
          threadId: THREAD,
          model: Option.some(SONNET),
          permissions: { mode: "full-access", allow: [] },
          modeCeiling: "full-access",
          working: false,
          stopRequested: false,
        }),
        sendShortcut: "enter",
        followUp: "queue",
        workspaceLabel: "Project checkout",
        placeholder: "Write to this thread",
        history: [],
      });

      s.loaded("settings", viewOf(brainSettings()))
        .childEmit(
          PlanToggleNoDeps,
          `plan:${THREAD}`,
          PlanToggleEvents.FailedChange({ reason: "The brain refused this." })
        )
        .expect(HtmlLocator.role("alert"))
        .toHaveText("The brain refused this.");
    })
  );

  it("shows the picked mode on the thread record before the brain answers", () => {
    const patches = CairnUi.SetInteractionMode.make({
      input: { threadId: THREAD, interaction: "plan" },
    }).optimistic;
    const patched = Option.getOrThrow(
      Query.applyPatches(
        patches,
        CairnUi.ThreadDetailView,
        { key: THREAD },
        detailOf(threadRecord({}))
      ).state
    );

    assert.strictEqual(
      patched.thread._tag === "Thread" ? patched.thread.interaction : "absent",
      "plan"
    );
  });
});
