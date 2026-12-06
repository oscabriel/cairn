// Copy buttons light one check (T33): two list items holding code blocks share a position within
// their item, so the copy key is the block's path, and copying one marks only that one.

import { describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import { rowScene } from "../RowScene.ts";
import { markdownView } from "./View.ts";

const REPLY = [
  "- first",
  "  ```",
  "  echo one",
  "  ```",
  "- second",
  "  ```",
  "  echo two",
  "  ```",
].join("\n");

const Reply = rowScene((h, copied) =>
  markdownView(
    { h, rowId: "reply", highlightedLanguages: [], copiedRowId: copied },
    REPLY,
    false
  )
);

const copyCode = Locator.attr("aria-label", "Copy code");

/** The first copy button, in the first list item. */
const firstCopyCode = Locator.make(
  `the first ${copyCode.description}`,
  (root) => copyCode.all(root).slice(0, 1)
);

describe("code block copy buttons", () => {
  it.effect("mark only the block that was copied", () =>
    Effect.gen(function* () {
      const scene = yield* HtmlScene.make(Reply, {});

      scene
        .expect(copyCode)
        .toHaveCount(2)
        .click(firstCopyCode)
        .expect(Locator.attr("aria-label", "Copied"))
        .toHaveCount(1)
        .expect(copyCode)
        .toHaveCount(1)
        .expect(Locator.testId("sent"))
        .toHaveText("ClickedCopy")
        .expectNone();
    })
  );
});
