import { ModelRequired } from "@cairn/domain/aggregates/Thread";
import { ProjectId, ThreadId } from "@cairn/domain/Ids";
import { RequestId } from "@cairn/domain/Ports";
import { ModelSpec } from "@cairn/domain/Types";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Option } from "effect";
import { Component } from "effect/ui";
import { HtmlCommand } from "effect/ui/html";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import { PICKABLE_MODES } from "../src/features/Describe.ts";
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
import { WriteField } from "../src/features/thread/FieldWrite.ts";
import { SubmitTurn } from "../src/queries/BrainCommands.ts";
import { BrainRequestFailed } from "../src/queries/BrainHttp.ts";
import { CairnUi } from "../src/queries/CairnUi.ts";
import { ClearDraft, MintId } from "../src/queries/ClientCommands.ts";
import {
  BRAIN_A,
  brainSettings,
  KIMI,
  launchModelOf,
  providerLine,
  RECEIPT,
  SONNET,
  THREAD,
  viewOf,
} from "./Fixtures.ts";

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
    followUp: "queue",
    workspaceLabel: "Project checkout",
    placeholder: "Describe the work",
    history: [],
  }) as const;

const THREAD_TARGET = ComposerTarget.Thread({
  threadId: THREAD,
  model: Option.some(SONNET),
  permissions: { mode: "auto", allow: [] },
  modes: PICKABLE_MODES,
  working: false,
  stopRequested: false,
});

const WORKING_TARGET = ComposerTarget.Thread({
  threadId: THREAD,
  model: Option.some(SONNET),
  permissions: { mode: "auto", allow: [] },
  modes: PICKABLE_MODES,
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
    code: name,
    shift: false,
    ctrl: false,
    meta: false,
    composing: false,
  }) as const;

const keysFor = (shortcut: "enter" | "mod-enter", working: boolean) =>
  sendKey({
    shortcut,
    followUp: "queue",
    working,
    keyboardOpen: false,
    draft: "Water the beds",
    empty: false,
  });

const caughtUp = new BrainRequestFailed({
  operation: "submitTurn",
  reason: "refused",
  status: Option.some(409),
  code: Option.some("thread_not_open"),
  detail: Option.some("This thread has not started yet."),
});

const retryOutboxOf = (requestId: string, state: "sending" | "failed") =>
  ComposerEvents.Outbox({
    requestId,
    text: "Water the north bed",
    attachments: [],
    steer: false,
    state,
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
        s.loaded("settings", viewOf(brainSettings()));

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
      s.loaded("settings", viewOf(brainSettings()));
      const menu = HtmlLocator.role("listbox", { name: "Commands" });
      s.expect(menu)
        .toBeAbsent()
        .type(message, "/")
        .loaded("commands", { commands: COMMANDS })
        .keepPending("sidebar")
        .expect(Locator.attr("data-command"))
        .toHaveCount(5)
        .expect(Locator.attr("aria-selected", "true"))
        .toHaveAttribute("data-command", "/model")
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
        .resolve(WriteField, false)
        .expect(message)
        .toHaveValue("tidy the bed /skill:prune-roses ")
        .expect(menu)
        .toBeAbsent()
        .type(message, "tidy the bed /skill:prune-roses /skill")
        .click(Locator.attr("data-command", "/skill:sow-peas"))
        .resolve(HtmlCommand.Focus, { found: true })
        .resolve(WriteField, false)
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
      s.loaded("settings", viewOf(brainSettings()));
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
        .resolve(WriteField, false)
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
        s.loaded("settings", viewOf(brainSettings()));
        const files = HtmlLocator.role("listbox", {
          name: "Files and folders",
        });
        const notice = Locator.attr("data-slot", "composer-menu-notice");

        s.type(message, "read @be")
          .keepPending("sidebar")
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
          .resolve(WriteField, false)
          .expect(message)
          .toHaveValue("read [north bed.md](beds/north%20bed.md) ")
          .expect(files)
          .toBeAbsent()
          .type(message, "read @zz")
          .keepPending("sidebar")
          .loaded("paths", { query: "zz", entries: [], truncated: false })
          .expect(notice)
          .toHaveText("No matching files or folders.")
          .fire(message, "keydown", key("Escape"))
          .expect(notice)
          .toBeAbsent()
          .type(message, "read @zzz")
          .keepPending("sidebar")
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
            model: Option.some(SONNET),
            permissions: { mode: "auto", allow: [] },
            modes: PICKABLE_MODES,
            working: false,
            stopRequested: false,
          })
        )
      );
      thread.loaded("settings", viewOf(brainSettings()));
      const hero = yield* HtmlScene.make(
        ComposerNoDeps,
        composerProps(ComposerTarget.Hero({ projectId: PROJECT }))
      );
      hero.loaded("settings", viewOf(brainSettings()));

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
      ["Cmd+J", "Cmd+J", "Ctrl+J", "Ctrl+J"].map(Option.some)
    );
  });

  it.effect(
    "changes a started thread's model, and sends nothing when the pick is cleared",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(
          ComposerNoDeps,
          composerProps(THREAD_TARGET)
        );
        s.loaded("settings", viewOf(brainSettings()));

        s.childEmit(
          ModelPickerNoDeps,
          `model:${THREAD}`,
          ModelPickerEvents.Selected({ spec: Option.some(OPUS_HIGH) })
        ).expectExact(CairnUi.SetModel);

        assert.deepStrictEqual(s.pending[0]?.command.args, {
          input: { threadId: THREAD, model: OPUS_HIGH },
        });

        s.resolve(CairnUi.SetModel, RECEIPT)
          .childEmit(
            ModelPickerNoDeps,
            `model:${THREAD}`,
            ModelPickerEvents.Selected({ spec: Option.none() })
          )
          .expectNone();
      })
  );

  it.effect("steers a working thread between the model's steps", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ComposerNoDeps, {
        ...composerProps(
          ComposerTarget.Thread({
            threadId: THREAD,
            model: Option.some(SONNET),
            permissions: { mode: "auto", allow: [] },
            modes: PICKABLE_MODES,
            working: true,
            stopRequested: false,
          })
        ),
      });
      s.loaded("settings", viewOf(brainSettings()));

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
      s.loaded("settings", viewOf(brainSettings()));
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
      s.loaded("settings", viewOf(brainSettings()));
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
        keysFor("enter", true)(enter)?._tag,
        keysFor("enter", true)(modEnter)?._tag,
        keysFor("enter", false)(modEnter)?._tag,
        keysFor("mod-enter", true)(modEnter)?._tag,
        keysFor("mod-enter", true)(modShiftEnter)?._tag,
        keysFor("mod-enter", true)(enter)?._tag,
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
      s.loaded("settings", viewOf(brainSettings()));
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
        .resolve(WriteField, false)
        .expect(message)
        .toHaveValue("Water the beds")
        .fire(message, "keydown", up)
        .resolve(WriteField, false)
        .expect(message)
        .toHaveValue("Plan the raised beds")
        .fire(message, "keydown", {
          ...up,
          key: "ArrowDown",
          selectionStart: 20,
          selectionEnd: 20,
        })
        .resolve(WriteField, false)
        .expect(message)
        .toHaveValue("Water the beds");
    })
  );
});

describe("the composer's model", () => {
  it.effect(
    "starts the hero on the last used model and launches on it, never showing a default",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(
          ComposerNoDeps,
          composerProps(ComposerTarget.Hero({ projectId: PROJECT }))
        );

        s.loaded(
          "settings",
          viewOf(brainSettings({ lastUsedModel: Option.some(OPUS_HIGH) }))
        )
          .expect(Locator.text("Default model"))
          .toBeAbsent()
          .type(message, FIRST_MESSAGE)
          .click(send)
          .resolve(MintId, "msg-first")
          .resolve(MintId, LAUNCHED)
          .emitted(ComposerEvents.Launching({ threadId: LAUNCHED }))
          .expectExact(CairnUi.LaunchProjectThread);

        assert.deepStrictEqual(
          launchModelOf(s.pending[0]?.command.args),
          Option.some(OPUS_HIGH)
        );

        s.resolve(CairnUi.LaunchProjectThread, RECEIPT)
          .resolve(SubmitTurn, {
            accepted: true,
            requestId: RequestId.make("msg-first"),
          })
          .emitted(ComposerEvents.Sent({ threadId: LAUNCHED, launched: true }))
          .resolve(ClearDraft, Component.noop);
      })
  );

  it.effect("launches the hero on the model picked in its pill", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(
        ComposerNoDeps,
        composerProps(ComposerTarget.Hero({ projectId: PROJECT }))
      );

      s.loaded("settings", viewOf(brainSettings()))
        .childEmit(
          ModelPickerNoDeps,
          `model:hero-${PROJECT}`,
          ModelPickerEvents.Selected({ spec: Option.some(KIMI) })
        )
        .type(message, FIRST_MESSAGE)
        .click(send)
        .resolve(MintId, "msg-first")
        .resolve(MintId, LAUNCHED)
        .emitted(ComposerEvents.Launching({ threadId: LAUNCHED }))
        .expectExact(CairnUi.LaunchProjectThread);

      assert.deepStrictEqual(
        launchModelOf(s.pending[0]?.command.args),
        Option.some(KIMI)
      );

      s.fail(CairnUi.LaunchProjectThread, {
        _tag: "Rejected" as const,
        commandId: "cmd-launch",
        rejection: new ModelRequired({ threadId: LAUNCHED }),
      });
    })
  );

  it.effect("asks for a model and holds Send when no provider offers one", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(
        ComposerNoDeps,
        composerProps(ComposerTarget.Hero({ projectId: PROJECT }))
      );

      s.loaded("settings", viewOf(brainSettings({}, [])))
        .expect(Locator.attr("data-slot", "model-needed"))
        .toHaveText(
          "No provider is connected. Connect one in Settings to choose a model."
        )
        .type(message, FIRST_MESSAGE)
        .expect(send)
        .toHaveAttribute("aria-disabled", "true")
        .fire(message, "keydown", key("Enter"))
        .expect(HtmlLocator.role("alert"))
        .toHaveText(
          "No provider is connected. Connect one in Settings to choose a model."
        )
        .expectNone();
    })
  );

  it.effect(
    "asks to pick a model when every connected provider is failing",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(
          ComposerNoDeps,
          composerProps(ComposerTarget.Hero({ projectId: PROJECT }))
        );

        s.loaded(
          "settings",
          viewOf(
            brainSettings({}, [
              providerLine("claude-bridge", "Claude Bridge", [SONNET], {
                health: "failing",
              }),
            ])
          )
        )
          .expect(Locator.attr("data-slot", "model-needed"))
          .toHaveText("Choose a model from the model menu before sending.");
      })
  );

  it.effect(
    "shows a model on a thread that names none, and sets it before the first message",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(
          ComposerNoDeps,
          composerProps(
            ComposerTarget.Thread({
              threadId: THREAD,
              model: Option.none(),
              permissions: { mode: "auto", allow: [] },
              modes: PICKABLE_MODES,
              working: false,
              stopRequested: false,
            })
          )
        );

        s.loaded("settings", viewOf(brainSettings()))
          .type(message, "Water the north bed")
          .click(send)
          .resolve(MintId, "msg-legacy")
          .emitted(
            ComposerEvents.Outbox({
              requestId: "msg-legacy",
              text: "Water the north bed",
              attachments: [],
              steer: false,
              state: "sending",
            })
          )
          .expectExact(CairnUi.SetModel);

        assert.deepStrictEqual(s.pending[0]?.command.args, {
          input: { threadId: THREAD, model: SONNET },
        });

        s.resolve(CairnUi.SetModel, RECEIPT).expectExact(SubmitTurn);

        assert.deepStrictEqual(s.pending[0]?.command.args, {
          brainId: BRAIN_A,
          threadId: THREAD,
          text: "Water the north bed",
          requestId: "msg-legacy",
        });

        s.resolve(SubmitTurn, {
          accepted: true,
          requestId: RequestId.make("msg-legacy"),
        })
          .emitted(
            ComposerEvents.Outbox({
              requestId: "msg-legacy",
              text: "Water the north bed",
              attachments: [],
              steer: false,
              state: "accepted",
            }),
            ComposerEvents.Sent({ threadId: THREAD, launched: false })
          )
          .resolve(ClearDraft, Component.noop);
      })
  );

  it.effect(
    "explains the brain's no-model answers where the user is looking",
    () =>
      Effect.gen(function* () {
        const thread = yield* HtmlScene.make(
          ComposerNoDeps,
          composerProps(THREAD_TARGET)
        );

        thread
          .loaded("settings", viewOf(brainSettings()))
          .type(message, "Water the north bed")
          .click(send)
          .resolve(MintId, "msg-refused")
          .emitted(retryOutboxOf("msg-refused", "sending"))
          .fail(
            SubmitTurn,
            new BrainRequestFailed({
              operation: "submitTurn",
              reason: "refused",
              status: Option.some(409),
              code: Option.some("no_model_configured"),
              detail: Option.some("This thread has no model to run on."),
            })
          )
          .emitted(retryOutboxOf("msg-refused", "failed"))
          .expect(HtmlLocator.role("alert"))
          .toHaveText(
            "This thread has no model yet. Choose one from the model menu, then send again."
          );

        const hero = yield* HtmlScene.make(
          ComposerNoDeps,
          composerProps(ComposerTarget.Hero({ projectId: PROJECT }))
        );

        hero
          .loaded("settings", viewOf(brainSettings()))
          .type(message, FIRST_MESSAGE)
          .click(send)
          .resolve(MintId, "msg-first")
          .resolve(MintId, LAUNCHED)
          .emitted(ComposerEvents.Launching({ threadId: LAUNCHED }))
          .fail(CairnUi.LaunchProjectThread, {
            _tag: "Rejected" as const,
            commandId: "cmd-launch",
            rejection: new ModelRequired({ threadId: LAUNCHED }),
          })
          .expect(HtmlLocator.role("alert"))
          .toHaveText(
            "The brain needs a model to start this thread. Choose one from the model menu, or connect a provider in Settings."
          );
      })
  );
});
