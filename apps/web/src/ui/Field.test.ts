// Scene tests for the input and textarea shells: the label names the control, typing sends
// its message, a hint describes the control until an error replaces it, an invalid field says so on
// the control and the shell, and a disabled one is disabled.

import { assert, describe, it } from "@effect/vitest";
import { Option } from "effect";
import type { Html } from "effect/ui/html";
import { HtmlLocator } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import { fieldDefaults, inputField, textareaField } from "./Field.ts";
import { runScene, sent, sentLocator } from "./SceneFixture.ts";
import type { Message } from "./SceneFixture.ts";

const draw = (h: Html.H<Message>) => [
  inputField(
    h,
    {
      ...fieldDefaults<Message>("budget", "Budget"),
      hint: Option.some("In dollars."),
    },
    {
      value: "",
      placeholder: Option.some("$5.00"),
      onInput: Option.some((value: string) => sent(value)),
    }
  ),
  inputField(
    h,
    {
      ...fieldDefaults<Message>("bad", "Bad"),
      hint: Option.some("Never shown with an error."),
      error: Option.some("A budget is a dollar amount."),
    },
    { value: "five", placeholder: Option.none(), onInput: Option.none() }
  ),
  textareaField(
    h,
    { ...fieldDefaults<Message>("note", "Send back with"), isDisabled: true },
    { value: "", placeholder: Option.none(), onInput: Option.none() },
    3
  ),
];

const shell = Locator.attr("data-slot", "field-shell");

describe("the next field", () => {
  it("is named by its label, sends what is typed, and is described by its hint", () => {
    runScene(draw, (scene) => {
      scene
        .expect(HtmlLocator.label("Budget"))
        .toHaveAttributes({ id: "budget", "aria-describedby": "budget-hint" })
        .expect(Locator.attr("id", "budget-hint"))
        .toHaveText("In dollars.")
        .expect(HtmlLocator.placeholder("$5.00"))
        .toExist()
        .type(HtmlLocator.label("Budget"), "4")
        .expect(sentLocator)
        .toHaveText("4");

      assert.lengthOf(scene.pending, 0);
    });
  });

  it("says an error on the control and the shell, in place of the hint", () => {
    runScene(draw, (scene) => {
      scene
        .expect(HtmlLocator.label("Bad"))
        .toHaveAttributes({
          "aria-invalid": "true",
          "aria-describedby": "bad-error",
        })
        .expect(Locator.attr("id", "bad-error"))
        .toHaveText("A budget is a dollar amount.")
        .expect(Locator.attr("id", "bad-hint"))
        .toBeAbsent()
        .expect(
          Locator.and(
            shell,
            Locator.attr("data-invalid"),
            Locator.className("data-invalid:border-tone-failed")
          )
        )
        .toExist()
        .expect(Locator.and(shell, Locator.attr("aria-invalid")))
        .toBeAbsent();

      assert.lengthOf(scene.pending, 0);
    });
  });

  it("draws a multi-line field, disabled when asked, with the shell's focus ring", () => {
    runScene(draw, (scene) => {
      scene
        .expect(HtmlLocator.label("Send back with"))
        .toHaveAttribute("rows", "3")
        .expect(HtmlLocator.label("Send back with"))
        .toBeDisabled()
        .expect(Locator.and(shell, Locator.attr("data-disabled")))
        .toExist()
        .expect(Locator.and(shell, Locator.attr("aria-disabled")))
        .toBeAbsent()
        .expect(
          Locator.and(
            shell,
            Locator.className("has-[:focus-visible]:outline-stroke-focus")
          )
        )
        .toHaveCount(3);

      assert.lengthOf(scene.pending, 0);
    });
  });
});
