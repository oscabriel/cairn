import { AttachmentId } from "@cairn/domain/Ids";
import type { AttachmentRef } from "@cairn/domain/Types";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Layer, Option, Predicate, Stream } from "effect";
import { KeyValueStore } from "effect/persistence";
import { TestClock } from "effect/testing";
import { Component, Subscription } from "effect/ui";
import { HtmlCommand } from "effect/ui/html";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Menu as KitMenu, MenuEvents } from "effect/ui/kit";
import { Locator } from "effect/ui/testing";

import {
  DraftStore,
  EMPTY_HELD,
  STASH_LIMIT,
  StoredChanges,
} from "../src/domain/DraftStore.ts";
import type { StashEntry } from "../src/domain/DraftStore.ts";
import {
  ReleaseAttachments,
  StageAttachment,
} from "../src/features/thread/AttachmentQueue.ts";
import {
  ComposerMessage,
  ComposerNoDeps,
  ComposerTarget,
} from "../src/features/thread/Composer.ts";
import { AttachmentRefused } from "../src/features/thread/ImageFit.ts";
import {
  LONG_PASTE_BYTES,
  pastedFileName,
} from "../src/features/thread/LongPaste.ts";
import {
  StashDraft,
  UnstashDraft,
} from "../src/features/thread/PromptStash.ts";
import { VerifyDraftAttachments } from "../src/queries/BrainCommands.ts";
import { BRAIN_A, brainSettings, SONNET, THREAD, viewOf } from "./Fixtures.ts";

const NOTES: AttachmentRef = {
  id: AttachmentId.make("att-notes"),
  name: "notes.txt",
  mimeType: "text/plain",
  sizeBytes: 42,
  kind: "text",
  sha256: "a".repeat(64),
};

const message = HtmlLocator.role("textbox", { name: "Message" });

const THREAD_TARGET = ComposerTarget.Thread({
  threadId: THREAD,
  model: Option.some(SONNET),
  permissions: { mode: "auto", allow: [] },
  modeCeiling: "full-access",
  working: false,
  stopRequested: false,
});

const composerProps = {
  brainId: BRAIN_A,
  target: THREAD_TARGET,
  sendShortcut: "enter",
  followUp: "queue",
  workspaceLabel: "Project checkout",
  placeholder: "Describe the work",
  history: [],
} as const;

const LOAD = Subscription.keyOf("draft-load", THREAD);

const STASH = Subscription.keyOf("prompt-stash");

const LOG = [
  "2026-12-10 ERROR db: timeout after 30s",
  ...Array.from(
    { length: 1200 },
    (_, line) => `2026-12-10 INFO worker ${String(line)} picked a job`
  ),
].join("\n");

const modKey = (key: string, shift: boolean) => ({
  key,
  code: `Key${key.toUpperCase()}`,
  ctrl: true,
  meta: false,
  alt: false,
  shift,
  composing: false,
  repeat: false,
  editable: true,
});

const entryOf = (
  id: string,
  text: string,
  attachments: ReadonlyArray<AttachmentRef>
): StashEntry => ({ id, scope: THREAD, text, attachments, stashedAt: 1000 });

const loadedScene = Effect.gen(function* () {
  const s = yield* HtmlScene.make(ComposerNoDeps, composerProps);
  s.loaded("settings", viewOf(brainSettings()));

  return s.subscription(
    LOAD,
    ComposerMessage.LoadedDraft({ held: EMPTY_HELD })
  );
});

const refused = new AttachmentRefused({
  fileName: "log.txt",
  message: "Stopped by the test.",
  retryable: false,
});

describe("a long paste", () => {
  it.effect(
    "becomes one text attachment named from its first line and leaves the draft as it was",
    () =>
      Effect.gen(function* () {
        const s = yield* loadedScene;

        assert.isAbove(new TextEncoder().encode(LOG).length, LONG_PASTE_BYTES);

        s.type(message, "Why does this fail?")
          .fire(message, "paste", { text: LOG, files: [] })
          .expectDefaultPrevented()
          .expectExact(StageAttachment)
          .check((current) => {
            const args = current.pending[0]?.command.args;
            const file = Predicate.hasProperty(args, "file")
              ? args.file
              : undefined;

            assert.instanceOf(file, File);
            assert.strictEqual(
              file?.name,
              "2026-12-10-error-db-timeout-after-30s.txt"
            );
            assert.strictEqual(file?.type, "text/plain");
            assert.strictEqual(
              file?.size,
              new TextEncoder().encode(LOG).length
            );
          })
          .expect(
            HtmlLocator.role("listitem", {
              name: "2026-12-10-error-db-timeout-after-30s.txt, Preparing",
            })
          )
          .toExist()
          .expect(message)
          .toHaveValue("Why does this fail?")
          .fail(StageAttachment, refused);
      })
  );

  it.effect("goes into the box as text when it is short", () =>
    Effect.gen(function* () {
      const s = yield* loadedScene;

      s.fire(message, "paste", {
        text: "2026-12-10 ERROR db: timeout after 30s",
        files: [],
      })
        .expectIgnored()
        .expectDefaultPrevented(false)
        .expectNone();
    })
  );

  it.effect(
    "becomes a file when it would take the message past its limit",
    () =>
      Effect.gen(function* () {
        const s = yield* loadedScene;
        const notes = "Bed notes. ".repeat(5600).trim();
        const pasted = "Seed list. ".repeat(1000);

        assert.isBelow(
          new TextEncoder().encode(pasted).length,
          LONG_PASTE_BYTES
        );

        s.type(message, notes)
          .expect(Locator.attr("data-slot", "length-left"))
          .toHaveText("3,937 characters left")
          .fire(message, "paste", { text: pasted, files: [] })
          .expectDefaultPrevented()
          .expectExact(StageAttachment)
          .fail(StageAttachment, refused)
          .expect(message)
          .toHaveValue(notes);
      })
  );

  it.effect(
    "goes into the box as text after Cmd or Ctrl+Shift+V, at the selection",
    () =>
      Effect.gen(function* () {
        const s = yield* loadedScene;

        s.type(message, "Log: end")
          .fireDocument("keydown", {
            ...modKey("V", true),
            selectionStart: 5,
            selectionEnd: 5,
          })
          .fire(message, "paste", { text: LOG, files: [] })
          .expectDefaultPrevented()
          .expectExact(HtmlCommand.Select)
          .resolve(HtmlCommand.Select, { found: true })
          .expect(message)
          .toHaveValue(`Log: ${LOG}end`)
          .expect(Locator.attr("data-slot", "length-left"))
          .toBeAbsent()
          .fireDocument("keydown", {
            ...modKey("V", true),
            selectionStart: 0,
            selectionEnd: 0,
          })
          .fireDocument("keyup", modKey("V", true))
          .fire(message, "paste", { text: LOG, files: [] })
          .expectExact(StageAttachment)
          .fail(StageAttachment, refused);
      })
  );

  it("names a pasted file apart from the files already attached", () => {
    assert.deepStrictEqual(
      [
        pastedFileName("Build failed\nat step 3", []),
        pastedFileName("Build failed", ["build-failed.txt"]),
        pastedFileName("Build failed", [
          "build-failed.txt",
          "Build-Failed-2.txt",
        ]),
        pastedFileName("\n\n  ¿Qué?  \n", []),
        pastedFileName("$$$\nrest", []),
      ],
      [
        "build-failed.txt",
        "build-failed-2.txt",
        "build-failed-3.txt",
        "qué.txt",
        "pasted-text.txt",
      ]
    );
  });

  it.effect(
    "says how many characters are left near the limit and how far over it is",
    () =>
      Effect.gen(function* () {
        const s = yield* loadedScene;

        s.type(message, "x".repeat(65_535))
          .expect(Locator.attr("data-slot", "length-left"))
          .toHaveText("1 character left")
          .type(message, "x".repeat(66_000))
          .expect(Locator.attr("data-slot", "length-left"))
          .toHaveText(
            "464 characters over the 65,536 a message may hold. Shorten it, or attach the long text as a file."
          )
          .type(message, "x".repeat(60_000))
          .expect(Locator.attr("data-slot", "length-left"))
          .toBeAbsent();
      })
  );
});

describe("the prompt stash", () => {
  it.effect("keeps the newest hundred prompts and gives one back once", () =>
    Effect.gen(function* () {
      const drafts = yield* DraftStore;

      for (let index = 0; index <= STASH_LIMIT; index += 1) {
        yield* TestClock.adjust("1 second");
        yield* drafts.stash(THREAD, {
          text: `Prompt ${String(index)}`,
          attachments: index === STASH_LIMIT ? [NOTES] : [],
        });
      }

      const kept = yield* drafts.stashes;
      const [newest] = kept;

      assert.strictEqual(kept.length, STASH_LIMIT);
      assert.deepStrictEqual(
        [newest?.text, newest?.attachments, kept.at(-1)?.text],
        [`Prompt ${String(STASH_LIMIT)}`, [NOTES], "Prompt 1"]
      );

      const id = newest?.id ?? "";
      const taken = yield* drafts.unstash(id);
      const again = yield* drafts.unstash(id);

      assert.deepStrictEqual(
        Option.map(taken, (entry) => entry.text),
        Option.some(`Prompt ${String(STASH_LIMIT)}`)
      );
      assert.isTrue(Option.isNone(again));
      assert.strictEqual((yield* drafts.stashes).length, STASH_LIMIT - 1);
    }).pipe(
      Effect.provide(
        DraftStore.layerNoDeps.pipe(
          Layer.provide(KeyValueStore.layerMemory),
          Layer.provide(Layer.succeed(StoredChanges, Stream.never))
        )
      )
    )
  );

  it.effect("parks a draft on Cmd or Ctrl+S and empties the composer", () =>
    Effect.gen(function* () {
      const s = yield* loadedScene;
      const entry = entryOf("stash-1", "Plan the beds", []);

      s.type(message, "Plan the beds")
        .keydown(message, "s", { ctrl: true })
        .expectDefaultPrevented()
        .expectExact(StashDraft);

      assert.deepStrictEqual(s.pending[0]?.command.args, {
        scope: THREAD,
        draft: { text: "Plan the beds", attachments: [] },
      });

      s.resolve(StashDraft, entry)
        .expect(message)
        .toHaveValue("")
        .expect(HtmlLocator.role("button", { name: "Stashed prompts: 1" }))
        .toExist();
    })
  );

  it.effect(
    "lists the stash on Cmd or Ctrl+S in an empty composer, and a pick brings back its text and attachments",
    () =>
      Effect.gen(function* () {
        const s = yield* loadedScene;
        const entry = entryOf("stash-2", "Look at the notes", [NOTES]);

        s.subscription(
          STASH,
          ComposerMessage.ListedStash({
            entries: [entry, entryOf("stash-1", "Plan the beds", [])],
          })
        )
          .keydown(message, "s", { meta: true })
          .expectDefaultPrevented()
          .expect(Locator.attr("data-slot", "stash-menu"))
          .toHaveText("Look at the notes1 attachmentPlan the beds")
          .childEmit(
            KitMenu,
            `stash:${THREAD}`,
            MenuEvents.Picked({ value: "stash-2" })
          )
          .expectExact(UnstashDraft);

        assert.deepStrictEqual(s.pending[0]?.command.args, { id: "stash-2" });

        s.resolve(UnstashDraft, Option.some(entry))
          .expectExact(HtmlCommand.Focus, VerifyDraftAttachments)
          .resolve(HtmlCommand.Focus, { found: true })
          .resolve(VerifyDraftAttachments, [
            { attachmentId: NOTES.id, kept: true },
          ])
          .expect(message)
          .toHaveValue("Look at the notes")
          .expect(HtmlLocator.role("listitem", { name: "notes.txt, Ready" }))
          .toExist()
          .expect(HtmlLocator.role("button", { name: "Stashed prompts: 1" }))
          .toExist();
      })
  );

  it.effect("says so when Cmd or Ctrl+S finds nothing stashed", () =>
    Effect.gen(function* () {
      const s = yield* loadedScene;

      s.keydown(message, "s", { ctrl: true })
        .expectDefaultPrevented()
        .expect(Locator.attr("data-slot", "stash-note"))
        .toHaveText(
          "Nothing is stashed. Cmd+S or Ctrl+S stashes the draft you are writing."
        )
        .expect(Locator.attr("data-slot", "stash"))
        .toBeAbsent();
    })
  );

  it.effect("waits for uploads to finish before it stashes", () =>
    Effect.gen(function* () {
      const s = yield* loadedScene;

      s.type(message, "With notes")
        .fire(Locator.attr("type", "file"), "change", {
          value: "",
          checked: false,
          files: [new File(["Notes"], "notes.txt", { type: "text/plain" })],
        })
        .keepPending(StageAttachment)
        .keydown(message, "s", { ctrl: true })
        .expectExact(StageAttachment)
        .expect(Locator.attr("data-slot", "stash-note"))
        .toHaveText(
          "The draft has uploads in flight. Stash it once they finish."
        )
        .fail(StageAttachment, refused)
        .click(HtmlLocator.role("button", { name: "Remove notes.txt" }))
        .expectExact(ReleaseAttachments)
        .resolve(ReleaseAttachments, Component.noop);
    })
  );
});
