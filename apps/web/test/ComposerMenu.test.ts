import type { SlashCommand } from "@cairn/domain/wire/ThreadRequests";
import { assert, describe, it } from "@effect/vitest";
import { Option } from "effect";

import {
  appliedPick,
  commandLabelFor,
  matchingCommands,
  wrappedIndex,
} from "../src/features/thread/ComposerMenu.ts";
import type { ComposerMenu } from "../src/features/thread/ComposerMenu.ts";
import { composerTriggerOf } from "../src/features/thread/ComposerTrigger.ts";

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
  Option.match(composerTriggerOf(text, caret), {
    onNone: () => "closed",
    onSome: (trigger) =>
      matchingCommands(COMMANDS, trigger)
        .map((command) => commandLabelFor(trigger.kind, command))
        .join(" "),
  });

const picked = (text: string, command: SlashCommand, caret = text.length) =>
  Option.flatMap(composerTriggerOf(text, caret), (trigger) =>
    appliedPick(
      text,
      {
        _tag: "Commands",
        trigger,
        items: [{ _tag: "Listed", command }],
      } satisfies ComposerMenu,
      0
    )
  );

describe("the composer's command menus", () => {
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

  it("lists skills alone for /skill later in the prompt and for $", () => {
    assert.deepStrictEqual(
      [
        labelsFor("tidy the bed /skill"),
        labelsFor("tidy the bed /skill:pr"),
        labelsFor("tidy the bed /skillsow"),
        labelsFor("tidy the bed /wat"),
        labelsFor("tidy the bed /"),
        labelsFor("see docs/skill"),
        labelsFor("$"),
        labelsFor("tidy the bed $pr"),
        labelsFor("tidy the bed $wat"),
      ],
      [
        "/skill:prune-roses /skill:sow-peas",
        "/skill:prune-roses",
        "/skill:sow-peas",
        "closed",
        "closed",
        "closed",
        "$prune-roses $sow-peas",
        "$prune-roses",
        "$sow-peas",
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
    assert.deepStrictEqual(
      [
        picked(
          "tidy the bed /skill:pr and water",
          PRUNE,
          "tidy the bed /skill:pr".length
        ),
        picked("/wa", WATER),
        picked("first $so then water", SOW, "first $so".length),
      ],
      [
        Option.some({
          text: "tidy the bed /skill:prune-roses and water",
          caret: "tidy the bed /skill:prune-roses ".length,
        }),
        Option.some({ text: "/water ", caret: "/water ".length }),
        Option.some({
          text: "first $sow-peas then water",
          caret: "first $sow-peas ".length,
        }),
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
