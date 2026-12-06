// Scene tests for progress, meters and key hints: progress reads as a percent or as working; a
// meter takes the waiting tone past its warning share and the failed tone at its limit, and an
// unknown reading reads Unknown, never zero; a shortcut hides on a coarse pointer.

import { assert, describe, it } from "@effect/vitest";
import { Option } from "effect";
import type { Html } from "effect/ui/html";
import { HtmlLocator } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import { shortcut } from "./Kbd.ts";
import { meter, meterTone, progress, UNKNOWN_READING } from "./Meter.ts";
import type { MeterReading } from "./Meter.ts";
import { runScene } from "./SceneFixture.ts";
import type { Message } from "./SceneFixture.ts";

const reading = (value: Option.Option<number>): MeterReading => ({
  value,
  max: 5,
  warnAt: 0.8,
  text: "some of $5.00",
});

const draw = (h: Html.H<Message>) => [
  progress(h, "Nodes", Option.some(0.425), { "data-testid": "some" }),
  progress(h, "Nodes", Option.none(), { "data-testid": "unknown" }),
  meter(h, "Spend", reading(Option.some(4.5)), { "data-testid": "warn" }),
  meter(h, "Spend", reading(Option.none()), { "data-testid": "unread" }),
  shortcut(h, ["Ctrl", "K"]),
];

/** `locator`'s matches inside the element `testId` names. */
const within = (testId: string, locator: Locator.Locator) =>
  Locator.inside(Locator.testId(testId), locator);

const readingText = Locator.attr("data-reading");

describe("progress and meter", () => {
  it("reads progress as a whole percent, and as working while unknown", () => {
    runScene(draw, (scene) => {
      scene
        .expect(within("some", HtmlLocator.role("progressbar")))
        .toHaveAttribute("aria-valuenow", "43")
        .expect(within("some", readingText))
        .toHaveText("43%")
        .expect(within("unknown", HtmlLocator.role("progressbar")))
        .toHaveAttributes({ "aria-valuenow": false, "aria-busy": "true" })
        .expect(within("unknown", readingText))
        .toHaveText("Working");

      assert.lengthOf(scene.pending, 0);
    });
  });

  it("warns past its share, and reads an unknown value as Unknown, never zero", () => {
    runScene(draw, (scene) => {
      scene
        .expect(Locator.testId("warn"))
        .toHaveAttribute("data-tone", "waiting")
        .expect(within("warn", HtmlLocator.role("meter")))
        .toHaveAttribute("aria-valuetext", "some of $5.00")
        .expect(Locator.testId("unread"))
        .toHaveAttribute("data-tone", "unknown")
        .expect(within("unread", HtmlLocator.role("meter")))
        .toHaveAttributes({
          "aria-valuenow": false,
          "aria-valuetext": UNKNOWN_READING,
        })
        .expect(within("unread", readingText))
        .toHaveText(UNKNOWN_READING);

      assert.lengthOf(scene.pending, 0);
    });
  });

  it("takes its tone from its thresholds", () => {
    assert.deepStrictEqual(
      meterTone(reading(Option.some(1))),
      Option.some("accent")
    );
    assert.deepStrictEqual(
      meterTone(reading(Option.some(4))),
      Option.some("waiting")
    );
    assert.deepStrictEqual(
      meterTone(reading(Option.some(5))),
      Option.some("failed")
    );
    assert.deepStrictEqual(meterTone(reading(Option.none())), Option.none());
    assert.deepStrictEqual(
      meterTone({ ...reading(Option.some(0)), max: 0 }),
      Option.some("failed")
    );
  });
});

describe("key hints", () => {
  it("draws a shortcut hidden on a coarse pointer", () => {
    runScene(draw, (scene) => {
      scene
        .expect(
          Locator.and(
            Locator.attr("data-slot", "shortcut"),
            Locator.className("pointer-coarse:hidden")
          )
        )
        .toExist()
        .expect(Locator.attr("data-slot", "kbd"))
        .toHaveCount(2);

      assert.lengthOf(scene.pending, 0);
    });
  });
});
