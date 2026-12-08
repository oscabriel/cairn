import { assert, describe, it } from "@effect/vitest";
import { Option } from "effect";

import {
  commandLabel,
  matchingCommands,
  slashTriggerOf,
  withCommand,
  wrappedIndex,
} from "../src/features/thread/SlashMenu.ts";
import type { SlashCommand } from "../src/queries/BrainWire.ts";

const WATER: SlashCommand = {
  kind: "template",
  name: "water",
  description: "Water the beds",
  argumentHint: Option.some("<bed>"),
};

const PRUNE: SlashCommand = {
  kind: "skill",
  name: "prune-roses",
  description: "Cut roses back in late winter",
  argumentHint: Option.none(),
};

const SOW: SlashCommand = {
  kind: "skill",
  name: "sow-peas",
  description: "Sow sweet peas after watering",
  argumentHint: Option.none(),
};

const COMMANDS = [WATER, PRUNE, SOW];

const labelsFor = (text: string, caret = text.length) =>
  Option.match(slashTriggerOf(text, caret), {
    onNone: () => "closed",
    onSome: (trigger) =>
      matchingCommands(COMMANDS, trigger).map(commandLabel).join(" "),
  });

describe("the slash menu", () => {
  it("lists every command for a slash that starts the prompt", () => {
    assert.deepStrictEqual(
      [labelsFor("/"), labelsFor("  /"), labelsFor("/wat"), labelsFor("/pea")],
      [
        "/water /skill:prune-roses /skill:sow-peas",
        "/water /skill:prune-roses /skill:sow-peas",
        "/water /skill:sow-peas",
        "/skill:sow-peas",
      ]
    );
  });

  it("lists skills alone for /skill later in the prompt", () => {
    assert.deepStrictEqual(
      [
        labelsFor("tidy the bed /skill"),
        labelsFor("tidy the bed /skill:pr"),
        labelsFor("tidy the bed /skillsow"),
        labelsFor("tidy the bed /wat"),
        labelsFor("tidy the bed /"),
        labelsFor("see docs/skill"),
      ],
      [
        "/skill:prune-roses /skill:sow-peas",
        "/skill:prune-roses",
        "/skill:sow-peas",
        "closed",
        "closed",
        "closed",
      ]
    );
  });

  it("reads the token the caret is in", () => {
    assert.deepStrictEqual(
      [
        labelsFor("/skill:prune then water", "/skill:pr".length),
        labelsFor("/water the beds", "/water the".length),
        labelsFor("/water ", "/water ".length),
      ],
      ["/skill:prune-roses", "closed", "closed"]
    );
  });

  it("puts a picked command where its trigger was", () => {
    const text = "tidy the bed /skill:pr and water";
    const caret = "tidy the bed /skill:pr".length;
    const leading = "/wa";

    assert.deepStrictEqual(
      [
        Option.map(slashTriggerOf(text, caret), (trigger) =>
          withCommand(text, trigger, PRUNE)
        ),
        Option.map(slashTriggerOf(leading, leading.length), (trigger) =>
          withCommand(leading, trigger, WATER)
        ),
      ],
      [
        Option.some({
          text: "tidy the bed /skill:prune-roses and water",
          caret: "tidy the bed /skill:prune-roses ".length,
        }),
        Option.some({ text: "/water ", caret: "/water ".length }),
      ]
    );
  });

  it("wraps the highlight at both ends", () => {
    assert.deepStrictEqual(
      [wrappedIndex(3, 3), wrappedIndex(-1, 3), wrappedIndex(4, 0)],
      [0, 2, 0]
    );
  });
});
