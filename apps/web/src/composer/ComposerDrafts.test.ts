// The composer's drafts: each target keeps its own, the saver writes them once typing pauses, two
// tabs keep and show each other's drafts through storage, and a reload drops the attachment ids
// whose tray holds no ready item, whichever store answers first.

import { AttachmentId } from "@cairn/protocol/Ids";
import { assert, describe, it } from "@effect/vitest";
import { Array, Duration, Effect, Layer, Option, Predicate } from "effect";
import { KeyValueStore } from "effect/persistence";
import { TestClock } from "effect/testing";
import { Component, Router } from "effect/ui";
import type { Command } from "effect/ui";
import { Locator } from "effect/ui/testing";

import { attachmentsCommandLayers, SaveReady } from "../attachments/Command.ts";
import { Message as AttachmentsMessage } from "../attachments/Message.ts";
import * as Attachments from "../attachments/Model.ts";
import {
  loadSaved,
  RESTORE_WINDOW_MS,
  saveSaved,
} from "../attachments/Saved.ts";
import {
  readyIds,
  update as attachmentsUpdate,
} from "../attachments/Update.ts";
import { CairnConnection } from "../connection/Connection.ts";
import { AppRoute } from "../Route.ts";
import { REMOVAL_MEMORY_MS } from "../storage/TabChanges.ts";
import {
  composerCommandLayers,
  PrepareLaunch,
  PrepareSend,
  SaveDrafts,
} from "./Command.ts";
import {
  composerOn,
  composerScene,
  composerStory,
  contextFor,
  loadedAttachments,
  mountsRunning,
  otherThreadId,
  stepOn,
  threadId,
} from "./ComposerFixtures.ts";
import {
  activeDraft,
  DRAFTS_STORAGE_KEY,
  readDrafts,
  saveDrafts,
} from "./Drafts.ts";
import { ComposerEvents, Message } from "./Message.ts";
import { ComposerTarget, emptyDraft, initial } from "./Model.ts";
import type { Model } from "./Model.ts";
import { inform } from "./Update.ts";
import type { ComposerStep } from "./Update.ts";

/** The saved drafts this build can decode. */
const storedDrafts = Effect.map(readDrafts, ({ value }) => value);

const editor = Locator.testId("composer-editor");

const onThread = composerOn(ComposerTarget.Thread({ threadId }));

/**
 * The composer's Command Layers with no connection and a Router in memory, over the store the test
 * provides.
 */
const offlineCommands = composerCommandLayers.pipe(
  Layer.provide(
    Layer.mergeAll(
      CairnConnection.layerDisconnected,
      Router.memory({ routes: AppRoute })
    )
  )
);

/** Runs the Commands named `names` among `commands`, as the runtime would, and takes their answers. */
const runNamed = <Msg, R>(
  commands: ReadonlyArray<Command.Command<Msg | Component.Noop, R>>,
  names: ReadonlyArray<string>
): Effect.Effect<ReadonlyArray<Msg>, never, R> =>
  Effect.map(
    Effect.forEach(
      Array.filter(commands, (command) => names.includes(command.name)),
      (command): Effect.Effect<Msg | Component.Noop, never, R> =>
        Predicate.isTagged(command, "Effect")
          ? command.effect
          : Effect.succeed(Component.noop)
    ),
    Array.filter((answer): answer is Msg => !Component.isNoop(answer))
  );

/** Runs the Commands named `names` the composer's update issued, with no connection. */
const runCommands = (step: ComposerStep, names: ReadonlyArray<string>) =>
  runNamed(step.commands, names).pipe(Effect.provide(offlineCommands));

/** Runs the draft saves an update issued, and returns their answers. */
const runSaves = (step: ComposerStep) => runCommands(step, [SaveDrafts.key]);

/** A tab on `target` whose drafts were read from an empty store. */
const freshTab = (target: ComposerTarget): Model =>
  stepOn(
    composerOn(target),
    Message.LoadedDrafts({ drafts: {}, tell: false, read: Option.none() })
  ).model;

/** Types `value` into `tab`'s open draft, lets the saver's pause run out, and takes its answer. */
const typeAndSave = (tab: Model, value: string) =>
  Effect.gen(function* () {
    const typed = stepOn(tab, Message.ChangedDraft({ value })).model;

    const [answer] = yield* runSaves(
      stepOn(
        typed,
        Message.ElapsedDraftDebounce({ version: typed.draftsVersion })
      )
    );

    return answer === undefined ? typed : stepOn(typed, answer).model;
  });

/** `tab` told another tab wrote, after its save (which reads storage) answered. */
const hear = (tab: Model) =>
  Effect.gen(function* () {
    const told = stepOn(tab, Message.ChangedStoredDrafts());
    const [answer] = yield* runSaves(told);

    return answer === undefined ? told.model : stepOn(told.model, answer).model;
  });

describe("composer drafts", () => {
  it("keeps each thread's draft apart and restores it after a reload", async () => {
    const typed = stepOn(
      onThread,
      Message.ChangedDraft({ value: "half a thought" })
    ).model;

    const elsewhere = inform(
      typed,
      contextFor(ComposerTarget.Thread({ threadId: otherThreadId }))
    ).model;

    const typedElsewhere = stepOn(
      elsewhere,
      Message.ChangedDraft({ value: "another" })
    ).model;

    const back = inform(
      typedElsewhere,
      contextFor(ComposerTarget.Thread({ threadId }))
    ).model;

    assert.strictEqual(activeDraft(elsewhere).text, "");
    assert.strictEqual(activeDraft(back).text, "half a thought");

    // The saver writes after the pause; a new page reads it back.
    const saved = await Effect.runPromise(
      Effect.gen(function* () {
        yield* saveDrafts({}, Option.none(), back.drafts);

        return yield* storedDrafts;
      }).pipe(Effect.provide(KeyValueStore.layerMemory))
    );

    const reloaded = stepOn(
      inform(initial, contextFor(ComposerTarget.Thread({ threadId }))).model,
      Message.LoadedDrafts({ drafts: saved, tell: false, read: Option.none() })
    ).model;

    assert.strictEqual(activeDraft(reloaded).text, "half a thought");
    assert.strictEqual(
      activeDraft(
        inform(
          reloaded,
          contextFor(ComposerTarget.Thread({ threadId: otherThreadId }))
        ).model
      ).text,
      "another"
    );
  });

  it("saves drafts once typing pauses", () => {
    composerStory(onThread, (story) => {
      story
        .send(Message.ChangedDraft({ value: "a" }))
        .emitted(ComposerEvents.Typed())
        .send(Message.ChangedDraft({ value: "ab" }))
        .emitted(ComposerEvents.Typed())
        .send(Message.ElapsedDraftDebounce({ version: 1 }))
        .expectNone()
        .send(Message.ElapsedDraftDebounce({ version: 2 }))
        .expectHas(SaveDrafts)
        .resolve(
          SaveDrafts,
          Message.CompletedSaveDrafts({
            version: 2,
            written: { [`thread:${threadId}`]: { ...emptyDraft, text: "ab" } },
            stored: Option.some({
              [`thread:${threadId}`]: { ...emptyDraft, text: "ab" },
            }),
            read: Option.none(),
          })
        );

      assert.strictEqual(story.model.savedVersion, 2);
    });
  });

  it("shows the restored draft in the editor", () => {
    const withDraft = stepOn(
      onThread,
      Message.ChangedDraft({ value: "restored text" })
    ).model;

    composerScene(withDraft, (scene) => {
      const running = mountsRunning(scene);

      running.expect(editor).toHaveValue("restored text");
      assert.lengthOf(running.pending, 0);
    });
  });
});

describe("drafts in two tabs", () => {
  it.effect("keep each other's saved drafts", () =>
    Effect.gen(function* () {
      const tabB = freshTab(ComposerTarget.Thread({ threadId: otherThreadId }));
      const tabA = freshTab(ComposerTarget.Thread({ threadId }));

      yield* typeAndSave(tabA, "half a thought");
      yield* typeAndSave(tabB, "another");

      const stored = yield* storedDrafts;

      assert.deepStrictEqual(
        {
          a: stored[`thread:${threadId}`]?.text,
          b: stored[`thread:${otherThreadId}`]?.text,
        },
        { a: "half a thought", b: "another" }
      );
    }).pipe(Effect.provide(KeyValueStore.layerMemory))
  );

  it.effect("show each other's writes, and keep their own unsaved typing", () =>
    Effect.gen(function* () {
      const xKey = `thread:${threadId}`;
      const yKey = `thread:${otherThreadId}`;

      const tabA = freshTab(ComposerTarget.Thread({ threadId }));
      const tabB = freshTab(ComposerTarget.Thread({ threadId: otherThreadId }));
      const wrote = yield* typeAndSave(tabA, "half a thought");

      // Tab B types without pausing, so its draft is not saved yet.
      const typing = stepOn(
        tabB,
        Message.ChangedDraft({ value: "mine" })
      ).model;

      const heard = yield* hear(typing);

      // Tab A empties its draft, and the saver writes it.
      yield* typeAndSave(wrote, "");

      const heardAgain = yield* hear(heard);

      assert.deepStrictEqual(
        {
          heard: [heard.drafts[xKey]?.text, heard.drafts[yKey]?.text],
          heardAgain: [
            heardAgain.drafts[xKey]?.text,
            heardAgain.drafts[yKey]?.text,
          ],
          stored: Object.keys(yield* storedDrafts),
        },
        {
          heard: ["half a thought", "mine"],
          heardAgain: [undefined, "mine"],
          stored: [yKey],
        }
      );
    }).pipe(Effect.provide(KeyValueStore.layerMemory))
  );

  it.effect(
    "keep a draft another tab's write dropped because it read storage before the draft was saved",
    () =>
      Effect.gen(function* () {
        const xKey = `thread:${threadId}`;
        const yKey = `thread:${otherThreadId}`;
        const store = yield* KeyValueStore.KeyValueStore;

        const tabA = yield* typeAndSave(
          freshTab(ComposerTarget.Thread({ threadId })),
          "hello"
        );

        // Tab B read storage before tab A's write landed, so its own write leaves A's draft out.
        yield* store.remove(DRAFTS_STORAGE_KEY);
        yield* typeAndSave(
          freshTab(ComposerTarget.Thread({ threadId: otherThreadId })),
          "another"
        );

        const heard = yield* hear(tabA);

        assert.deepStrictEqual(
          {
            open: activeDraft(heard).text,
            stored: Object.keys(yield* storedDrafts).toSorted(),
          },
          { open: "hello", stored: [xKey, yKey].toSorted() }
        );
      }).pipe(Effect.provide(KeyValueStore.layerMemory))
  );

  it.effect(
    "drop what they held once site data was cleared under them, instead of writing it back",
    () =>
      Effect.gen(function* () {
        const store = yield* KeyValueStore.KeyValueStore;

        const tab = yield* typeAndSave(
          freshTab(ComposerTarget.Thread({ threadId })),
          "hello"
        );

        // Another tab clears the site's data; the browser tells this one with a `storage` event.
        yield* store.clear;

        const heard = yield* hear(tab);

        assert.deepStrictEqual(
          {
            open: activeDraft(heard).text,
            stored: Object.keys(yield* storedDrafts),
          },
          { open: "", stored: [] }
        );
      }).pipe(Effect.provide(KeyValueStore.layerMemory))
  );

  it.effect(
    "never write back a draft another tab removed while they slept longer than removals are kept",
    () =>
      Effect.gen(function* () {
        const xKey = `thread:${threadId}`;
        const yKey = `thread:${otherThreadId}`;

        const tabA = yield* typeAndSave(
          freshTab(ComposerTarget.Thread({ threadId })),
          "hello"
        );

        // Tab B reads tab A's draft, then sleeps.
        const tabB = yield* hear(
          freshTab(ComposerTarget.Thread({ threadId: otherThreadId }))
        );

        // Tab A empties its draft (sent, say), and the saver writes it.
        yield* typeAndSave(tabA, "");

        // Tab B wakes a day and an hour later, and the user types in its own draft.
        yield* TestClock.adjust(
          Duration.sum(Duration.millis(REMOVAL_MEMORY_MS), Duration.hours(1))
        );

        const woke = yield* typeAndSave(tabB, "another");

        assert.deepStrictEqual(
          {
            held: tabB.drafts[xKey]?.text,
            woke: woke.drafts[xKey]?.text,
            stored: Object.keys(yield* storedDrafts),
          },
          { held: "hello", woke: undefined, stored: [yKey] }
        );
      }).pipe(Effect.provide(KeyValueStore.layerMemory))
  );
});

const key = `thread:${threadId}`;

/** The attachments component's context with the thread's draft open. */
const trayContext: Attachments.AttachmentsContext = {
  draftKey: Option.some(key),
};

/**
 * `model` and the attachments component after both stores answered with what they hold now, the
 * drafts first or the tray first: the composer hears the tray's change as `ChangedAttachments`.
 */
const reload = (model: Model, traysFirst: boolean) =>
  Effect.gen(function* () {
    const read = yield* readDrafts;

    const drafts = Message.LoadedDrafts({
      drafts: read.value,
      tell: false,
      read: read.read,
    });

    const saved = yield* loadSaved;

    const tray = attachmentsUpdate(
      Attachments.initial,
      trayContext,
      AttachmentsMessage.LoadedSaved({ drafts: saved.value, read: saved.read })
    ).model;

    const reloaded = traysFirst
      ? stepOn(
          stepOn(model, Message.ChangedAttachments(), tray).model,
          drafts,
          tray
        ).model
      : stepOn(
          stepOn(model, drafts, Attachments.initial).model,
          Message.ChangedAttachments(),
          tray
        ).model;

    return { model: reloaded, tray };
  });

describe("drafts after a reload", () => {
  const pdfRef = {
    id: AttachmentId.make("att_1"),
    name: "notes.pdf",
    mimeType: "application/pdf",
    sizeBytes: 12,
    kind: "pdf" as const,
    sha256: "0".repeat(64),
  };

  /** A page opened on the thread, before either store answered. */
  const opened: Model = { ...onThread, draftsLoaded: false, reconciled: false };

  it.effect(
    "drop an attachment the brain has swept, so an empty composer cannot send",
    () =>
      Effect.gen(function* () {
        yield* saveSaved({}, Option.none(), { [key]: [pdfRef] });
        yield* saveDrafts({}, Option.none(), {
          [key]: { ...emptyDraft, attachments: [pdfRef.id] },
        });
        yield* TestClock.adjust(Duration.millis(RESTORE_WINDOW_MS));

        for (const traysFirst of [false, true]) {
          const reloaded = yield* reload(opened, traysFirst);

          const sent = stepOn(
            reloaded.model,
            Message.ClickedSend({ alternate: false }),
            reloaded.tray
          );

          assert.deepStrictEqual(
            {
              attachments: activeDraft(reloaded.model).attachments,
              tray: readyIds(reloaded.tray, key),
              sends: sent.commands.map(({ name }) => name),
              toAttachments: sent.toAttachments,
            },
            { attachments: [], tray: [], sends: [], toAttachments: [] }
          );
        }
      }).pipe(Effect.provide(KeyValueStore.layerMemory))
  );

  it.effect(
    "drop a swept attachment without overwriting another tab's newer words for the draft",
    () =>
      Effect.gen(function* () {
        const old = { ...emptyDraft, text: "old", attachments: [pdfRef.id] };

        yield* saveSaved({}, Option.none(), { [key]: [pdfRef] });
        yield* saveDrafts({}, Option.none(), { [key]: old });
        yield* TestClock.adjust(Duration.millis(RESTORE_WINDOW_MS));

        const reloaded = yield* reload(opened, false);

        // Another tab rewrites the draft after this page read it.
        yield* saveDrafts({ [key]: old }, Option.none(), {
          [key]: { ...old, text: "newer" },
        });
        yield* runSaves(
          stepOn(reloaded.model, Message.HidPage(), reloaded.tray)
        );

        assert.strictEqual((yield* storedDrafts)[key]?.text, "newer");
      }).pipe(Effect.provide(KeyValueStore.layerMemory))
  );

  it.effect(
    "keep a sent turn's words out of the drafts when the page dies before the saver's pause",
    () =>
      Effect.gen(function* () {
        const drafts = {
          [key]: { ...emptyDraft, text: "ship it", attachments: [pdfRef.id] },
        };

        const saved = { [key]: [pdfRef] };

        yield* saveDrafts({}, Option.none(), drafts);
        yield* saveSaved({}, Option.none(), saved);

        const typed: Model = { ...onThread, drafts, storedDrafts: drafts };

        const tray: Attachments.Model = {
          ...loadedAttachments,
          stored: saved,
          nextLocalId: 2,
          items: [
            {
              localId: "attachment-1",
              draftKey: key,
              name: pdfRef.name,
              mimeType: pdfRef.mimeType,
              sizeBytes: pdfRef.sizeBytes,
              isImage: false,
              file: Option.none(),
              previewUrl: Option.none(),
              pastedAt: Option.none(),
              pasteToRequestMs: Option.none(),
              attempts: 1,
              status: Attachments.AttachmentStatus.Ready({ ref: pdfRef }),
            },
          ],
        };

        // Send: the composer tells the tray its draft was sent, and the tray saves at once; the
        // turn's id is minted. Every save issued runs, but the saver's pause never runs out,
        // because the page dies here.
        const sent = stepOn(
          typed,
          Message.ClickedSend({ alternate: false }),
          tray
        );

        const cleared = Array.reduce(
          sent.toAttachments,
          { model: tray, commands: [] },
          (
            done: {
              model: Attachments.Model;
              commands: ReadonlyArray<
                ReturnType<typeof attachmentsUpdate>["commands"][number]
              >;
            },
            message
          ) => {
            const next = attachmentsUpdate(done.model, trayContext, message);

            return {
              model: next.model,
              commands: [...done.commands, ...next.commands],
            };
          }
        );

        yield* runNamed(cleared.commands, [SaveReady.key]).pipe(
          Effect.provide(
            attachmentsCommandLayers.pipe(
              Layer.provide(CairnConnection.layerDisconnected)
            )
          )
        );

        const [answer] = yield* runCommands(sent, [
          PrepareSend.name,
          SaveDrafts.key,
        ]);

        const prepared = stepOn(
          sent.model,
          answer ?? Message.CompletedRequest(),
          cleared.model
        );

        yield* runSaves(prepared);

        const reloaded = yield* reload(opened, false);

        assert.deepStrictEqual(
          {
            sentToTray: sent.toAttachments,
            text: activeDraft(reloaded.model).text,
            attachments: activeDraft(reloaded.model).attachments,
            tray: readyIds(reloaded.tray, key),
          },
          {
            sentToTray: [AttachmentsMessage.SentDraft({ draftKey: key })],
            text: "",
            attachments: [],
            tray: [],
          }
        );
      }).pipe(Effect.provide(KeyValueStore.layerMemory))
  );

  it.effect(
    "keep a launch's words saved while its scratch project is being made",
    () =>
      Effect.gen(function* () {
        const draftId = "019a0000-0000-7000-8000-000000000b09";
        const base = composerOn(ComposerTarget.Draft({ draftId }));

        // No project: the launch first asks the brain for the scratch project.
        const projectless: Model = {
          ...base,
          context: { ...base.context, projects: [] },
        };

        const typed = stepOn(
          projectless,
          Message.ChangedDraft({ value: "start the migration" })
        ).model;

        const sent = stepOn(typed, Message.ClickedSend({ alternate: false }));

        // The tab closes before the brain answers.
        yield* runSaves(stepOn(sent.model, Message.HidPage()));

        assert.deepStrictEqual(
          {
            launching: sent.commands.some(
              ({ name }) => name === PrepareLaunch.key
            ),
            saved: (yield* storedDrafts)[`draft:${draftId}`]?.text,
          },
          { launching: true, saved: "start the migration" }
        );
      }).pipe(Effect.provide(KeyValueStore.layerMemory))
  );

  it("keeps Send off while only the draft, not the tray, names an attachment", () => {
    composerScene(
      {
        ...onThread,
        drafts: { [key]: { ...emptyDraft, attachments: [pdfRef.id] } },
      },
      (scene) => {
        const running = mountsRunning(scene);

        running.expect(Locator.testId("composer-send")).toBeDisabled();
        assert.lengthOf(running.pending, 0);
      }
    );
  });
});
