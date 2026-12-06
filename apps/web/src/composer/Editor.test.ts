import { assert, describe, it } from "@effect/vitest";
import { Effect, Fiber, Stream } from "effect";

import { editorInput } from "./Editor.ts";

const settle = Effect.sleep("10 millis");

const mounted = Effect.gen(function* () {
  const editor = document.createElement("textarea");
  const send = document.createElement("button");

  document.body.replaceChildren(editor, send);

  const reports: Array<string> = [];

  const fiber = yield* Effect.forkChild(
    Stream.runForEach(editorInput(editor), (message) =>
      Effect.sync(() => {
        reports.push(message._tag);
      })
    )
  );

  yield* settle;

  return { editor, send, reports, fiber };
});

describe("the editor's focus report", () => {
  it.live("reports leaving at once when no press is under way", () =>
    Effect.gen(function* () {
      const { editor, reports, fiber } = yield* mounted;

      editor.focus();
      editor.blur();
      yield* settle;

      assert.deepStrictEqual(reports, ["FocusedEditor", "BlurredEditor"]);
      yield* Fiber.interrupt(fiber);
    })
  );

  it.live("reports leaving only once a mouse press that blurred it ends", () =>
    Effect.gen(function* () {
      const { editor, send, reports, fiber } = yield* mounted;

      editor.focus();
      send.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          pointerType: "mouse",
        })
      );
      editor.blur();
      yield* settle;

      assert.deepStrictEqual(
        reports,
        ["FocusedEditor"],
        "the editor reported leaving while the press was under way"
      );

      send.dispatchEvent(
        new PointerEvent("pointerup", { bubbles: true, pointerType: "mouse" })
      );
      yield* settle;

      assert.deepStrictEqual(reports, ["FocusedEditor", "BlurredEditor"]);
      yield* Fiber.interrupt(fiber);
    })
  );

  it.live("reports no leave when the press gave focus back to the editor", () =>
    Effect.gen(function* () {
      const { editor, send, reports, fiber } = yield* mounted;

      editor.focus();
      send.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          pointerType: "mouse",
        })
      );
      editor.blur();
      editor.focus();
      send.dispatchEvent(
        new PointerEvent("pointerup", { bubbles: true, pointerType: "mouse" })
      );
      yield* settle;

      assert.deepStrictEqual(reports, ["FocusedEditor", "FocusedEditor"]);
      yield* Fiber.interrupt(fiber);
    })
  );
});
