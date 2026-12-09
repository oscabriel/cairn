import { ProjectId, ThreadId } from "@cairn/domain/Ids";
import { RequestId } from "@cairn/domain/Ports";
import { ModelSpec } from "@cairn/domain/Types";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Option } from "effect";
import { Component } from "effect/ui";
import { HtmlCommand } from "effect/ui/html";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import {
  ModelPickerEvents,
  ModelPickerNoDeps,
} from "../src/features/models/ModelPicker.ts";
import { scratchShortcutHint } from "../src/features/shell/ShellFrame.ts";
import {
  ComposerEvents,
  ComposerNoDeps,
  ComposerTarget,
  sendKey,
} from "../src/features/thread/Composer.ts";
import { SubmitTurn } from "../src/queries/BrainCommands.ts";
import { BrainRequestFailed } from "../src/queries/BrainHttp.ts";
import { CairnUi } from "../src/queries/CairnUi.ts";
import { ClearDraft, MintId } from "../src/queries/ClientCommands.ts";
import { BRAIN_A, RECEIPT, THREAD } from "./Fixtures.ts";

const PROJECT = ProjectId.make("project-garden");

const LAUNCHED = ThreadId.make("thread-first");

const OPUS_HIGH = ModelSpec.make("claude-bridge/claude-opus-4-6:high");

const FIRST_MESSAGE = "Plan the raised beds";

const message = HtmlLocator.role("textbox", { name: "Message" });

const send = HtmlLocator.role("button", { name: "Send" });

const composerProps = (target: ComposerTarget) =>
  ({
    brainId: BRAIN_A,
    target,
    sendShortcut: "enter",
    workspaceLabel: "Project checkout",
    placeholder: "Describe the work",
    history: [],
  }) as const;

const THREAD_TARGET = ComposerTarget.Thread({
  threadId: THREAD,
  model: Option.none(),
  permissions: { mode: "auto", allow: [] },
  modeCeiling: "full-access",
  working: false,
  stopRequested: false,
});

const WORKING_TARGET = ComposerTarget.Thread({
  threadId: THREAD,
  model: Option.none(),
  permissions: { mode: "auto", allow: [] },
  modeCeiling: "full-access",
  working: true,
  stopRequested: false,
});

const COMMANDS = [
  {
    kind: "template",
    name: "water",
    description: "Water the beds",
    argumentHint: Option.some("<bed>"),
  },
  {
    kind: "skill",
    name: "prune-roses",
    description: "Cut roses back in late winter",
    argumentHint: Option.none(),
  },
  {
    kind: "skill",
    name: "sow-peas",
    description: "Sow sweet peas",
    argumentHint: Option.none(),
  },
] as const;

const key = (name: string) =>
  ({
    key: name,
    shift: false,
    ctrl: false,
    meta: false,
    composing: false,
  }) as const;

const caughtUp = new BrainRequestFailed({
  operation: "submitTurn",
  reason: "refused",
  status: Option.some(409),
  code: Option.some("thread_not_open"),
  detail: Option.some("This thread has not started yet."),
});

const retryOutbox = (state: "sending" | "failed", steer: boolean) =>
  ComposerEvents.Outbox({
    requestId: "msg-retry",
    text: "Water the north bed",
    attachments: [],
    steer,
    state,
  });

describe("the composer", () => {
  it.effect(
    "keeps a hero's first message through a failed submit and sends it once on retry",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(
          ComposerNoDeps,
          composerProps(ComposerTarget.Hero({ projectId: PROJECT }))
        );

        s.type(message, FIRST_MESSAGE)
          .click(send)
          .expectExact(MintId)
          .keepPending(MintId)
          .click(send)
          .expectIgnored()
          .fire(message, "keydown", {
            key: "Enter",
            shift: false,
            ctrl: false,
            meta: false,
            composing: false,
          });

        assert.deepStrictEqual(
          s.pending.map((pending) => pending.command.args),
          [{ prefix: "msg" }]
        );

        s.resolve(MintId, "msg-first")
          .expectExact(MintId)
          .resolve(MintId, LAUNCHED)
          .emitted(ComposerEvents.Launching({ threadId: LAUNCHED }))
          .expectExact(CairnUi.LaunchProjectThread)
          .resolve(CairnUi.LaunchProjectThread, RECEIPT)
          .expectExact(SubmitTurn);

        const firstAttempt = s.pending[0]?.command.args;

        s.fail(SubmitTurn, caughtUp)
          .expect(HtmlLocator.role("alert"))
          .toHaveText(
            "The brain refused the request (refused: thread_not_open). This thread has not started yet."
          )
          .expect(message)
          .toHaveValue(FIRST_MESSAGE)
          .click(send)
          .expectExact(SubmitTurn);

        const retried = s.pending[0]?.command.args;

        s.resolve(SubmitTurn, {
          accepted: true,
          requestId: RequestId.make("msg-first"),
        })
          .emitted(ComposerEvents.Sent({ threadId: LAUNCHED, launched: true }))
          .expectExact(ClearDraft)
          .expect(message)
          .toHaveValue("");

        assert.deepStrictEqual(s.pending[0]?.command.args, {
          scope: `hero-${PROJECT}`,
        });
        s.resolve(ClearDraft, Component.noop);

        assert.deepStrictEqual(
          [firstAttempt, retried],
          [
            {
              brainId: BRAIN_A,
              threadId: LAUNCHED,
              text: FIRST_MESSAGE,
              requestId: "msg-first",
            },
            {
              brainId: BRAIN_A,
              threadId: LAUNCHED,
              text: FIRST_MESSAGE,
              requestId: "msg-first",
            },
          ]
        );
      })
  );

  it.effect("offers the thread's commands and puts the picked one in", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(
        ComposerNoDeps,
        composerProps(THREAD_TARGET)
      );
      const menu = HtmlLocator.role("listbox", { name: "Commands" });
      s.expect(menu)
        .toBeAbsent()
        .type(message, "/")
        .loaded("commands", { commands: COMMANDS })
        .expect(Locator.attr("data-command"))
        .toHaveCount(3)
        .expect(Locator.attr("aria-selected", "true"))
        .toHaveAttribute("data-command", "/water")
        .fire(message, "keydown", key("ArrowUp"))
        .resolve(HtmlCommand.ScrollIntoView, { found: true })
        .expect(Locator.attr("aria-selected", "true"))
        .toHaveAttribute("data-command", "/skill:sow-peas")
        .fire(message, "keydown", key("Escape"))
        .expect(menu)
        .toBeAbsent()
        .type(message, "tidy the bed /skill:pr")
        .expect(Locator.attr("data-command"))
        .toHaveCount(1)
        .fire(message, "keydown", key("Enter"))
        .resolve(HtmlCommand.Focus, { found: true })
        .resolve(HtmlCommand.Select, { found: true })
        .expect(message)
        .toHaveValue("tidy the bed /skill:prune-roses ")
        .expect(menu)
        .toBeAbsent()
        .type(message, "tidy the bed /skill:prune-roses /skill")
        .click(Locator.attr("data-command", "/skill:sow-peas"))
        .resolve(HtmlCommand.Focus, { found: true })
        .resolve(HtmlCommand.Select, { found: true })
        .expect(message)
        .toHaveValue("tidy the bed /skill:prune-roses /skill:sow-peas ");

      assert.deepStrictEqual(
        s.pending.map((pending) => pending.command.args),
        []
      );
    })
  );

  it.effect("offers skills for $ and leaves money alone", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(
        ComposerNoDeps,
        composerProps(THREAD_TARGET)
      );
      const skills = HtmlLocator.role("listbox", { name: "Skills" });

      s.type(message, "it costs $")
        .loaded("commands", { commands: COMMANDS })
        .expect(Locator.attr("data-command"))
        .toHaveCount(2)
        .type(message, "it costs $100 so")
        .expect(skills)
        .toBeAbsent()
        .type(message, "it costs $100 so $so")
        .expect(Locator.attr("data-command"))
        .toHaveCount(1)
        .fire(message, "keydown", key("Tab"))
        .resolve(HtmlCommand.Focus, { found: true })
        .resolve(HtmlCommand.Select, { found: true })
        .expect(message)
        .toHaveValue("it costs $100 so $sow-peas ")
        .expect(skills)
        .toBeAbsent();
    })
  );

  it.effect(
    "searches the thread's folder for @ and never inserts a stale result",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(
          ComposerNoDeps,
          composerProps(THREAD_TARGET)
        );
        const files = HtmlLocator.role("listbox", {
          name: "Files and folders",
        });
        const notice = Locator.attr("data-slot", "composer-menu-notice");

        s.type(message, "read @be")
          .expect(notice)
          .toHaveText("Searching files…")
          .loaded("paths", {
            query: "be",
            entries: [
              { path: "beans.md", kind: "file" },
              { path: "beds", kind: "directory" },
            ],
            truncated: false,
          })
          .expect(notice)
          .toBeAbsent()
          .expect(Locator.attr("data-path"))
          .toHaveCount(2)
          .fire(message, "keydown", key("ArrowDown"))
          .resolve(HtmlCommand.ScrollIntoView, { found: true })
          .expect(Locator.attr("aria-selected", "true"))
          .toHaveAttribute("data-path", "beds")
          .type(message, "read @bed")
          .expect(notice)
          .toHaveText("Searching files…")
          .expect(files)
          .toHaveAttribute("aria-busy", "true")
          .keepPending("paths")
          .fire(message, "keydown", key("Enter"))
          .expect(message)
          .toHaveValue("read @bed")
          .loaded("paths", {
            query: "bed",
            entries: [{ path: "beds/north bed.md", kind: "file" }],
            truncated: false,
          })
          .fire(message, "keydown", key("Enter"))
          .resolve(HtmlCommand.Focus, { found: true })
          .resolve(HtmlCommand.Select, { found: true })
          .expect(message)
          .toHaveValue("read [north bed.md](beds/north%20bed.md) ")
          .expect(files)
          .toBeAbsent()
          .type(message, "read @zz")
          .loaded("paths", { query: "zz", entries: [], truncated: false })
          .expect(notice)
          .toHaveText("No matching files or folders.")
          .fire(message, "keydown", key("Escape"))
          .expect(notice)
          .toBeAbsent()
          .type(message, "read @zzz")
          .loaded("paths", { query: "zzz", entries: [], truncated: false })
          .expect(notice)
          .toHaveText("No matching files or folders.");

        assert.deepStrictEqual(
          s.pending.map((pending) => pending.command.args),
          []
        );
      })
  );

  it.effect("gives each composer its own shortcut hint", () =>
    Effect.gen(function* () {
      const thread = yield* HtmlScene.make(
        ComposerNoDeps,
        composerProps(
          ComposerTarget.Thread({
            threadId: THREAD,
            model: Option.none(),
            permissions: { mode: "auto", allow: [] },
            modeCeiling: "full-access",
            working: false,
            stopRequested: false,
          })
        )
      );
      const hero = yield* HtmlScene.make(
        ComposerNoDeps,
        composerProps(ComposerTarget.Hero({ projectId: PROJECT }))
      );

      thread
        .expect(message)
        .toHaveAttribute("aria-describedby", `composer-hint-${THREAD}`);
      hero
        .expect(message)
        .toHaveAttribute("aria-describedby", `composer-hint-hero-${PROJECT}`);
    })
  );

  it("names the scratch shortcut for the platform", () => {
    assert.deepStrictEqual(
      [
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)",
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)",
        "Mozilla/5.0 (X11; Linux x86_64)",
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
      ].map(scratchShortcutHint),
      ["Cmd+J", "Cmd+J", "Ctrl+J", "Ctrl+J"]
    );
  });

  it.effect(
    "changes a started thread's model, and clears it back to the default",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(
          ComposerNoDeps,
          composerProps(THREAD_TARGET)
        );

        s.childEmit(
          ModelPickerNoDeps,
          `model:${THREAD}`,
          ModelPickerEvents.Selected({ spec: Option.some(OPUS_HIGH) })
        ).expectExact(CairnUi.SetModel);

        assert.deepStrictEqual(s.pending[0]?.command.args, {
          input: { threadId: THREAD, model: Option.some(OPUS_HIGH) },
        });

        s.resolve(CairnUi.SetModel, RECEIPT)
          .childEmit(
            ModelPickerNoDeps,
            `model:${THREAD}`,
            ModelPickerEvents.Selected({ spec: Option.none() })
          )
          .expectExact(CairnUi.SetModel);

        assert.deepStrictEqual(s.pending[0]?.command.args, {
          input: { threadId: THREAD, model: Option.none() },
        });

        s.resolve(CairnUi.SetModel, RECEIPT);
      })
  );

  it.effect("steers a working thread between the model's steps", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ComposerNoDeps, {
        ...composerProps(
          ComposerTarget.Thread({
            threadId: THREAD,
            model: Option.none(),
            permissions: { mode: "auto", allow: [] },
            modeCeiling: "full-access",
            working: true,
            stopRequested: false,
          })
        ),
      });

      s.type(message, "Use the north bed instead")
        .expect(HtmlLocator.role("button", { name: /^Queue/u }))
        .toExist()
        .click(HtmlLocator.role("button", { name: /^Steer/u }))
        .expectExact(MintId)
        .resolve(MintId, "msg-steer")
        .emitted(
          ComposerEvents.Outbox({
            requestId: "msg-steer",
            text: "Use the north bed instead",
            attachments: [],
            steer: true,
            state: "sending",
          })
        )
        .expectExact(SubmitTurn);

      assert.deepStrictEqual(s.pending[0]?.command.args, {
        brainId: BRAIN_A,
        threadId: THREAD,
        text: "Use the north bed instead",
        requestId: "msg-steer",
        mode: "steer",
      });

      s.resolve(SubmitTurn, {
        accepted: true,
        requestId: RequestId.make("msg-steer"),
      })
        .emitted(
          ComposerEvents.Outbox({
            requestId: "msg-steer",
            text: "Use the north bed instead",
            attachments: [],
            steer: true,
            state: "accepted",
          }),
          ComposerEvents.Sent({ threadId: THREAD, launched: false })
        )
        .expectExact(ClearDraft)
        .resolve(ClearDraft, Component.noop)
        .expect(message)
        .toHaveValue("");
    })
  );

  it.effect("steers on a retry that switches from queue to steer", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(
        ComposerNoDeps,
        composerProps(WORKING_TARGET)
      );
      s.type(message, "Water the north bed")
        .click(HtmlLocator.role("button", { name: /^Queue/u }))
        .expectExact(MintId)
        .resolve(MintId, "msg-retry")
        .emitted(retryOutbox("sending", false))
        .expectExact(SubmitTurn);

      const queued = s.pending[0]?.command.args;

      s.fail(SubmitTurn, caughtUp)
        .emitted(retryOutbox("failed", false))
        .click(HtmlLocator.role("button", { name: /^Steer/u }))
        .emitted(retryOutbox("sending", true))
        .expectExact(SubmitTurn);

      assert.deepStrictEqual(
        [queued, s.pending[0]?.command.args],
        [
          {
            brainId: BRAIN_A,
            threadId: THREAD,
            text: "Water the north bed",
            requestId: "msg-retry",
          },
          {
            brainId: BRAIN_A,
            threadId: THREAD,
            text: "Water the north bed",
            requestId: "msg-retry",
            mode: "steer",
          },
        ]
      );
      s.fail(SubmitTurn, caughtUp).emitted(retryOutbox("failed", true));
    })
  );

  it.effect("shows only Stop while a working thread has no draft", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(
        ComposerNoDeps,
        composerProps(WORKING_TARGET)
      );
      const steer = HtmlLocator.role("button", { name: /^Steer/u });
      const queue = HtmlLocator.role("button", { name: /^Queue/u });
      const stop = HtmlLocator.role("button", { name: "Stop" });

      s.expect(stop)
        .toExist()
        .expect(steer)
        .toBeAbsent()
        .expect(queue)
        .toBeAbsent()
        .type(message, "Mulch the beds")
        .expect(steer)
        .toExist()
        .expect(queue)
        .toExist()
        .expect(stop)
        .toExist()
        .type(message, "   ")
        .expect(queue)
        .toBeAbsent();
    })
  );

  it("queues with the send shortcut and steers with the other one while working", () => {
    const enter = { ...key("Enter") };
    const modEnter = { ...key("Enter"), ctrl: true };
    const modShiftEnter = { ...key("Enter"), meta: true, shift: true };

    assert.deepStrictEqual(
      [
        sendKey("enter", true)(enter)?._tag,
        sendKey("enter", true)(modEnter)?._tag,
        sendKey("enter", false)(modEnter)?._tag,
        sendKey("mod-enter", true)(modEnter)?._tag,
        sendKey("mod-enter", true)(modShiftEnter)?._tag,
        sendKey("mod-enter", true)(enter)?._tag,
      ],
      [
        "PressedSend",
        "PressedSteer",
        "PressedSend",
        "PressedSend",
        "PressedSteer",
        undefined,
      ]
    );
  });

  it.effect("recalls earlier prompts with the up arrow", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ComposerNoDeps, {
        ...composerProps(THREAD_TARGET),
        history: ["Plan the raised beds", "Water the beds"],
      });
      const up = {
        key: "ArrowUp",
        shift: false,
        ctrl: false,
        meta: false,
        alt: false,
        composing: false,
        selectionStart: 0,
        selectionEnd: 0,
      };

      s.fire(message, "keydown", up)
        .resolve(HtmlCommand.Select, { found: true })
        .expect(message)
        .toHaveValue("Water the beds")
        .fire(message, "keydown", up)
        .resolve(HtmlCommand.Select, { found: true })
        .expect(message)
        .toHaveValue("Plan the raised beds")
        .fire(message, "keydown", {
          ...up,
          key: "ArrowDown",
          selectionStart: 20,
          selectionEnd: 20,
        })
        .resolve(HtmlCommand.Select, { found: true })
        .expect(message)
        .toHaveValue("Water the beds");
    })
  );
});
