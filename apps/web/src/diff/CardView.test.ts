import { assert, describe, it } from "@effect/vitest";
import { Locator } from "effect/ui/testing";

import { runScene } from "../ui/SceneFixture.ts";
import { diffStatLabel } from "./CardView.ts";

describe("the changed-files card's line counts", () => {
  it("draws added lines in the done tone and removed lines in the failed tone", () => {
    runScene(
      (h) => [diffStatLabel(h, { additions: 12, deletions: 3 })],
      (scene) => {
        scene
          .expect(Locator.className("text-tone-done"))
          .toHaveText("+12")
          .expect(Locator.className("text-tone-failed"))
          .toHaveText("−3")
          .expect(Locator.attr("role", "group"))
          .toHaveAttribute("aria-label", "12 additions, 3 deletions");
        assert.lengthOf(scene.pending, 0);
      }
    );
  });
});
