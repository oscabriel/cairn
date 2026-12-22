import { RequestId } from "@cairn/domain/Ports";
import { SlashCommandList } from "@cairn/domain/wire/ThreadRequests";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Option, Schema } from "effect";
import { Component } from "effect/ui";
import { HtmlCommand } from "effect/ui/html";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import { PICKABLE_MODES } from "../src/features/Describe.ts";
import {
  ComposerEvents,
  ComposerNoDeps,
  ComposerTarget,
} from "../src/features/thread/Composer.ts";
import { asksCompaction } from "../src/features/thread/ComposerMenu.ts";
import { WriteField } from "../src/features/thread/FieldWrite.ts";
import { SubmitTurn } from "../src/queries/BrainCommands.ts";
import { ClearDraft, MintId } from "../src/queries/ClientCommands.ts";
import { BRAIN_A, brainSettings, SONNET, THREAD, viewOf } from "./Fixtures.ts";

const message = HtmlLocator.role("textbox", { name: "Message" });

const send = HtmlLocator.role("button", { name: "Send" });

const menu = HtmlLocator.role("listbox", { name: "Commands" });

const WIRE_COMMANDS = {
  commands: [
    {
      kind: "builtin",
      name: "compact",
      description: "Summarize the conversation so far to free its context",
      argumentHint: "[instructions]",
    },
    {
      kind: "template",
      name: "water",
      description: "Water the beds",
      argumentHint: null,
    },
  ],
};

const THREAD_TARGET = ComposerTarget.Thread({
  threadId: THREAD,
  model: Option.some(SONNET),
  permissions: { mode: "auto", allow: [] },
  modes: PICKABLE_MODES,
  working: false,
  stopRequested: false,
});

const enter = {
  key: "Enter",
  code: "Enter",
  shift: false,
  ctrl: false,
  meta: false,
  composing: false,
} as const;

describe("the composer's /compact", () => {
  it("reads only a bare /compact with its instructions and no files as a compaction", () => {
    assert.deepStrictEqual(
      [
        asksCompaction("/compact", 0),
        asksCompaction(" /compact keep the test names ", 0),
        asksCompaction("/compact", 1),
        asksCompaction("/compacted", 0),
        asksCompaction("please /compact", 0),
      ],
      [true, true, false, false, false]
    );
  });

  it.effect(
    "offers /compact after the app commands, sends it, and holds no message bubble for it",
    () =>
      Effect.gen(function* () {
        const listed =
          yield* Schema.decodeUnknownEffect(SlashCommandList)(WIRE_COMMANDS);
        const s = yield* HtmlScene.make(ComposerNoDeps, {
          brainId: BRAIN_A,
          target: THREAD_TARGET,
          sendShortcut: "enter",
          followUp: "queue",
          workspaceLabel: "Project checkout",
          placeholder: "Describe the work",
          history: [],
        });
        s.loaded("settings", viewOf(brainSettings()));

        s.type(message, "/")
          .loaded("commands", listed)
          .keepPending("sidebar")
          .expect(menu)
          .toExist()
          .expect(Locator.attr("aria-selected", "true"))
          .toHaveAttribute("data-command", "/model")
          .type(message, "/comp")
          .expect(Locator.attr("aria-selected", "true"))
          .toHaveAttribute("data-command", "/compact")
          .expect(Locator.attr("data-command", "/compact"))
          .toHaveAttribute("data-command-kind", "builtin")
          .expect(Locator.attr("data-command", "/compact"))
          .toHaveText(
            "/compact[instructions]Summarize the conversation so far to free its context"
          )
          .fire(message, "keydown", enter)
          .resolve(HtmlCommand.Focus, { found: true })
          .resolve(WriteField, false)
          .expect(message)
          .toHaveValue("/compact ")
          .type(message, "/compact keep the test names")
          .click(send)
          .expectExact(MintId)
          .resolve(MintId, "msg-compact")
          .expectExact(SubmitTurn);

        const submitted = s.pending[0]?.command.args;

        s.resolve(SubmitTurn, {
          accepted: true,
          requestId: RequestId.make("msg-compact"),
        })
          .emitted(ComposerEvents.Sent({ threadId: THREAD, launched: false }))
          .expectExact(ClearDraft)
          .resolve(ClearDraft, Component.noop)
          .expect(message)
          .toHaveValue("");

        assert.deepStrictEqual(submitted, {
          brainId: BRAIN_A,
          threadId: THREAD,
          text: "/compact keep the test names",
          requestId: "msg-compact",
        });
      })
  );
});
