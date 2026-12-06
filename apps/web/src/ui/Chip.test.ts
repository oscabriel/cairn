// Scene tests for the chips: a plain chip shows its tone, label and count; a toggle chip says
// whether it is pressed, sends its message and is a touch target; a status chip always carries its
// mark and its word, and thread labels map onto the token tones.

import { THREAD_LABELS } from "@cairn/client-logic/ThreadState";
import { assert, describe, it } from "@effect/vitest";
import { Option } from "effect";
import type { Html } from "effect/ui/html";
import { Locator } from "effect/ui/testing";

import { chip, toggleChip } from "./Chip.ts";
import { markOfTone } from "./Glyph.ts";
import { runScene, sent, sentLocator } from "./SceneFixture.ts";
import type { Message } from "./SceneFixture.ts";
import { statusChip, statusOfLabel } from "./StatusChip.ts";
import { TONES, toneOfThreadTone } from "./Tone.ts";
import type { Tone } from "./Tone.ts";

const draw = (h: Html.H<Message>) => [
  chip(
    h,
    "waiting",
    { glyph: Option.none(), label: "Subagents", count: Option.some(3) },
    { "data-testid": "plain" }
  ),
  toggleChip(
    h,
    {
      isPressed: true,
      onClick: Option.some(sent("open")),
      attributes: { "data-testid": "pressed" },
    },
    { glyph: Option.none(), label: "Open", count: Option.none() }
  ),
  toggleChip(
    h,
    {
      isPressed: false,
      onClick: Option.some(sent("done")),
      attributes: { "data-testid": "unpressed" },
    },
    { glyph: Option.none(), label: "Done", count: Option.none() }
  ),
  ...TONES.map((tone) =>
    statusChip(
      h,
      { tone, mark: markOfTone(tone), word: tone },
      { "data-testid": `status-${tone}` }
    )
  ),
  statusChip(h, statusOfLabel(THREAD_LABELS.approval), {
    "data-testid": "approval",
  }),
  statusChip(h, statusOfLabel(THREAD_LABELS.failed), {
    "data-testid": "failed",
  }),
];

/** The element `testId` names, when it also carries the class token `name`. */
const withClass = (testId: string, name: string) =>
  Locator.and(Locator.testId(testId), Locator.className(name));

/** `locator`'s matches inside the element `testId` names. */
const within = (testId: string, locator: Locator.Locator) =>
  Locator.inside(Locator.testId(testId), locator);

describe("the next chip", () => {
  it("shows its label and count on its tone's wash", () => {
    runScene(draw, (scene) => {
      scene
        .expect(Locator.testId("plain"))
        .toHaveAttribute("data-tone", "waiting")
        .expect(withClass("plain", "bg-tone-waiting-wash"))
        .toExist()
        .expect(Locator.testId("plain"))
        .toHaveText("Subagents3")
        .expect(
          within(
            "plain",
            Locator.and(
              Locator.attr("data-chip-count"),
              Locator.className("tabular-nums")
            )
          )
        )
        .toExist();

      assert.lengthOf(scene.pending, 0);
    });
  });

  it("toggles: says whether it is pressed and sends its message", () => {
    runScene(draw, (scene) => {
      scene
        .expect(Locator.testId("pressed"))
        .toHaveAttribute("aria-pressed", "true")
        .expect(Locator.testId("unpressed"))
        .toHaveAttribute("aria-pressed", "false")
        .expect(withClass("unpressed", "pointer-coarse:min-h-(--hit-target)"))
        .toExist()
        .click(Locator.testId("unpressed"))
        .click(Locator.testId("pressed"))
        .expect(sentLocator)
        .toHaveText("done,open");

      assert.lengthOf(scene.pending, 0);
    });
  });
});

describe("the status chip", () => {
  it("never shows a status by colour alone: every chip has a mark and a word", () => {
    runScene(draw, (scene) => {
      scene
        .expect(within("approval", Locator.attr("data-glyph", "needs")))
        .toExist()
        .expect(Locator.testId("approval"))
        .toHaveText("Approval")
        .expect(Locator.testId("approval"))
        .toHaveAttribute("data-tone", "waiting")
        .expect(within("failed", Locator.attr("data-glyph", "failed")))
        .toExist()
        .expect(withClass("failed", "text-tone-failed"))
        .toExist();

      assert.lengthOf(scene.pending, 0);
    });
  });

  it("draws each tone on its own wash with its own mark", () => {
    const expected = {
      neutral: ["idle", "bg-select-2"],
      accent: ["info", "bg-accent-wash"],
      working: ["busy", "bg-tone-working-wash"],
      waiting: ["needs", "bg-tone-waiting-wash"],
      failed: ["failed", "bg-tone-failed-wash"],
      done: ["done", "bg-tone-done-wash"],
    } as const satisfies Record<Tone, readonly [string, string]>;

    runScene(draw, (scene) => {
      for (const tone of TONES) {
        const [mark, wash] = expected[tone];

        scene
          .expect(Locator.testId(`status-${tone}`))
          .toHaveAttribute("data-tone", tone)
          .expect(withClass(`status-${tone}`, wash))
          .toExist()
          .expect(within(`status-${tone}`, Locator.attr("data-glyph", mark)))
          .toExist()
          .expect(Locator.testId(`status-${tone}`))
          .toHaveText(tone);
      }

      assert.lengthOf(scene.pending, 0);
    });
  });

  it("maps every thread tone onto a token tone that has a wash", () => {
    for (const label of Object.values(THREAD_LABELS)) {
      assert.include(TONES, toneOfThreadTone(label.tone));
    }

    assert.strictEqual(toneOfThreadTone("info"), "working");
    assert.strictEqual(toneOfThreadTone("question"), "waiting");
    assert.strictEqual(toneOfThreadTone("error"), "failed");
    assert.strictEqual(toneOfThreadTone("success"), "done");
    assert.strictEqual(toneOfThreadTone("muted"), "neutral");
  });
});
