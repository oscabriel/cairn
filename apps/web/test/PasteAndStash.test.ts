import { MAX_ATTACHMENTS_PER_MESSAGE } from "@cairn/domain/AttachmentLimits";
import { AttachmentId } from "@cairn/domain/Ids";
import type { AttachmentRef } from "@cairn/domain/Types";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Fiber, Layer, Option, Predicate, Queue, Stream } from "effect";
import { KeyValueStore } from "effect/persistence";
import { TestClock } from "effect/testing";
import { Component, Subscription } from "effect/ui";
import { HtmlCommand } from "effect/ui/html";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Menu as KitMenu, MenuEvents } from "effect/ui/kit";
import { Locator } from "effect/ui/testing";

import {
  applyClientSettings,
  DEFAULT_SETTINGS,
} from "../src/domain/ClientSettings.ts";
import {
  draftKeyOf,
  DraftStore,
  EMPTY_HELD,
  STASH_KEY,
  STASH_LIMIT,
  StoredChanges,
} from "../src/domain/DraftStore.ts";
import type {
  HeldDraft,
  StashEntry,
  StoredChange,
} from "../src/domain/DraftStore.ts";
import { PICKABLE_MODES } from "../src/features/Describe.ts";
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
  lengthNoticeOf,
  pastedFileName,
  pastesAsFile,
} from "../src/features/thread/LongPaste.ts";
import {
  StashDraft,
  UnstashDraft,
} from "../src/features/thread/PromptStash.ts";
import { VerifyDraftAttachments } from "../src/queries/BrainCommands.ts";
import {
  BRAIN_A,
  BRAIN_B,
  brainSettings,
  SONNET,
  THREAD,
  viewOf,
} from "./Fixtures.ts";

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
  modes: PICKABLE_MODES,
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
): StashEntry => ({
  id,
  scope: THREAD,
  brainId: BRAIN_A,
  text,
  attachments,
  stashedAt: 1000,
});

const heldText = (text: string): HeldDraft => ({
  draft: { text, attachments: [] },
  uploading: [],
});

const storeWith = (changes: Stream.Stream<StoredChange>) =>
  DraftStore.layerNoDeps.pipe(
    Layer.provide(KeyValueStore.layerMemory),
    Layer.provide(Layer.succeed(StoredChanges, changes))
  );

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

  it("is a file from 32 KiB, and never while sending or with the tray full", () => {
    const facts = {
      text: "x".repeat(32 * 1024),
      draftLength: 0,
      attachmentCount: 0,
      inFlight: false,
    };

    assert.deepStrictEqual(
      [
        pastesAsFile(facts),
        pastesAsFile({ ...facts, text: "x".repeat(32 * 1024 - 1) }),
        pastesAsFile({
          ...facts,
          attachmentCount: MAX_ATTACHMENTS_PER_MESSAGE - 1,
        }),
        pastesAsFile({
          ...facts,
          attachmentCount: MAX_ATTACHMENTS_PER_MESSAGE,
        }),
        pastesAsFile({ ...facts, inFlight: true }),
      ],
      [true, false, true, false, false]
    );
  });

  it("starts counting what is left 5,000 characters from the limit", () => {
    assert.deepStrictEqual(
      [lengthNoticeOf(60_536), lengthNoticeOf(60_535)],
      [
        Option.some({ text: "5,000 characters left", over: false }),
        Option.none(),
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
        yield* drafts.stash(THREAD, BRAIN_A, {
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
      const taken = yield* drafts.unstash(id, THREAD, EMPTY_HELD);
      const again = yield* drafts.unstash(id, THREAD, EMPTY_HELD);

      assert.deepStrictEqual(
        Option.map(taken, (entry) => entry.text),
        Option.some(`Prompt ${String(STASH_LIMIT)}`)
      );
      assert.isTrue(Option.isNone(again));
      assert.strictEqual((yield* drafts.stashes).length, STASH_LIMIT - 1);
    }).pipe(Effect.provide(storeWith(Stream.never)))
  );

  it.effect(
    "saves the draft a pick makes before the prompt leaves the stash",
    () =>
      Effect.gen(function* () {
        const drafts = yield* DraftStore;
        const entry = yield* drafts.stash(THREAD, BRAIN_A, {
          text: "Plan the beds",
          attachments: [NOTES],
        });

        yield* drafts.unstash(entry.id, THREAD, heldText("Earlier note"));

        assert.deepStrictEqual(
          yield* drafts.restore(THREAD),
          Option.some({
            draft: {
              text: "Earlier note\n\nPlan the beds",
              attachments: [NOTES],
            },
            uploading: [],
          })
        );
        assert.deepStrictEqual(yield* drafts.stashes, []);
      }).pipe(Effect.provide(storeWith(Stream.never)))
  );

  it.effect(
    "tells every composer when the stash changes, in this tab or another",
    () =>
      Effect.gen(function* () {
        const changes = yield* Queue.unbounded<StoredChange>();
        const elsewhere = entryOf("stash-other", "From another tab", []);

        const seen = yield* Effect.gen(function* () {
          const drafts = yield* DraftStore;
          const watching = yield* drafts.stashChanges.pipe(
            Stream.take(2),
            Stream.runCollect,
            Effect.forkChild
          );

          yield* Effect.repeat(Effect.yieldNow, { times: 10 });
          const here = yield* drafts.stash(THREAD, BRAIN_A, {
            text: "Plan the beds",
            attachments: [],
          });
          yield* Queue.offerAll(changes, [
            {
              key: draftKeyOf(THREAD),
              value: Option.some("Not the stash"),
            },
            {
              key: STASH_KEY,
              value: Option.some(
                JSON.stringify({ v: 1, entries: [elsewhere] })
              ),
            },
          ]);

          return [here, yield* Fiber.join(watching)] as const;
        }).pipe(Effect.provide(storeWith(Stream.fromQueue(changes))));

        assert.deepStrictEqual(seen[1], [[seen[0]], [elsewhere]]);
      })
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
        brainId: BRAIN_A,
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

        assert.deepStrictEqual(s.pending[0]?.command.args, {
          id: "stash-2",
          scope: THREAD,
          held: EMPTY_HELD,
        });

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

  it.effect(
    "says so when Cmd or Ctrl+S finds nothing stashed, until the user types",
    () =>
      Effect.gen(function* () {
        const s = yield* loadedScene;

        s.keydown(message, "s", { ctrl: true })
          .expectDefaultPrevented()
          .expect(Locator.attr("data-slot", "stash-note"))
          .toHaveText(
            "Nothing is stashed. Ctrl+S stashes the draft you are writing."
          )
          .expect(Locator.attr("data-slot", "stash"))
          .toBeAbsent()
          .type(message, "Plan the beds")
          .expect(Locator.attr("data-slot", "stash-note"))
          .toBeAbsent();
      })
  );

  it.effect(
    "names the stash key as the user bound it, and leaves it out once it is unassigned",
    () =>
      Effect.gen(function* () {
        const s = yield* loadedScene;
        const root = globalThis.document.documentElement;

        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            applyClientSettings(root, DEFAULT_SETTINGS);
          })
        );
        applyClientSettings(root, {
          ...DEFAULT_SETTINGS,
          keyBindings: {
            "stash-prompt": {
              mod: true,
              alt: true,
              shift: false,
              code: "KeyS",
            },
          },
        });
        s.keydown(message, "s", { ctrl: true, alt: true })
          .expectDefaultPrevented()
          .expect(Locator.attr("data-slot", "stash-note"))
          .toHaveText(
            "Nothing is stashed. Ctrl+Alt+S stashes the draft you are writing."
          )
          .subscription(
            STASH,
            ComposerMessage.ListedStash({
              entries: [entryOf("stash-1", "Plan the beds", [])],
            })
          )
          .expect(Locator.attr("data-slot", "stash"))
          .toHaveAttribute(
            "title",
            "Stashed prompts (Ctrl+Alt+S on an empty composer)"
          );
        applyClientSettings(root, {
          ...DEFAULT_SETTINGS,
          keyBindings: { "stash-prompt": "unassigned" },
        });
        s.type(message, "Plan")
          .expect(Locator.attr("data-slot", "stash"))
          .toHaveAttribute("title", "Stashed prompts");
      }).pipe(Effect.scoped)
  );

  it.effect(
    "keeps a prompt whose files are on another brain in the stash, and says where to pick it",
    () =>
      Effect.gen(function* () {
        const s = yield* loadedScene;
        const away = {
          ...entryOf("stash-3", "Look at the notes", [NOTES]),
          brainId: BRAIN_B,
        };
        const textOnly = {
          ...entryOf("stash-4", "Plan the beds", []),
          brainId: BRAIN_B,
        };

        s.subscription(
          STASH,
          ComposerMessage.ListedStash({ entries: [away, textOnly] })
        )
          .keydown(message, "s", { meta: true })
          .expect(Locator.attr("data-slot", "stash-menu"))
          .toHaveText("Look at the notesFiles on another brainPlan the beds")
          .childEmit(
            KitMenu,
            `stash:${THREAD}`,
            MenuEvents.Picked({ value: "stash-3" })
          )
          .childEmit(
            KitMenu,
            `stash:${THREAD}`,
            MenuEvents.RequestedClose({ reason: "item-press" })
          )
          .expectNone()
          .expect(Locator.attr("data-slot", "stash-note"))
          .toHaveText(
            "That prompt's files are on another brain, so it stays in the stash. Pick it from a thread on that brain."
          )
          .expect(message)
          .toHaveValue("")
          .keydown(message, "s", { meta: true })
          .childEmit(
            KitMenu,
            `stash:${THREAD}`,
            MenuEvents.Picked({ value: "stash-4" })
          )
          .expectExact(UnstashDraft)
          .resolve(UnstashDraft, Option.some(textOnly))
          .expectExact(HtmlCommand.Focus)
          .resolve(HtmlCommand.Focus, { found: true })
          .expect(message)
          .toHaveValue("Plan the beds");
      })
  );

  it.effect(
    "refuses to stash while an upload runs or a file did not upload, and says which",
    () =>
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
          .keydown(message, "s", { ctrl: true })
          .expectNone()
          .expect(Locator.attr("data-slot", "stash-note"))
          .toHaveText(
            "A file in the draft did not upload. Remove it, then stash the draft."
          )
          .click(HtmlLocator.role("button", { name: "Remove notes.txt" }))
          .expectExact(ReleaseAttachments)
          .resolve(ReleaseAttachments, Component.noop);
      })
  );
});
