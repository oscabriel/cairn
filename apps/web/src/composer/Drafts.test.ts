// The saved drafts across builds: a draft this build cannot decode is kept as stored beside the ones
// it can, a save writes it back untouched, a value unreadable as a whole is never written over, and
// the page says once when it holds drafts it cannot show.

import { ThreadId } from "@cairn/protocol/Ids";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Option, Predicate, Schema } from "effect";
import { KeyValueStore } from "effect/persistence";
import { Component } from "effect/ui";
import { Story } from "effect/ui/testing";

import { AttachmentsComponent } from "../attachments/Attachments.ts";
import {
  DetectPlatform,
  LoadDrafts,
  LoadSettings,
  MoveHeroToDraftUrl,
} from "./Command.ts";
import { contextFor, loadedAttachments, project } from "./ComposerFixtures.ts";
import {
  DRAFTS_STORAGE_KEY,
  readDrafts,
  saveDrafts,
  shownNotice,
} from "./Drafts.ts";
import { ComposerEvents, Message } from "./Message.ts";
import {
  ComposerTarget,
  defaultSettings,
  Draft,
  emptyDraft,
  propsFor,
} from "./Model.ts";
import { ComposerNoDeps } from "./View.ts";

const one = { ...emptyDraft, text: "first thought" };

const two = { ...emptyDraft, text: "second thought" };

const three = { ...emptyDraft, text: "typed after the deploy" };

const draftJson = Schema.encodeSync(
  Schema.fromJsonString(Schema.toCodecJson(Draft))
);

/** The keys of the stored drafts object, whatever its drafts hold. */
const storedKeys = (text: string | undefined) =>
  Object.keys(
    Schema.decodeSync(
      Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json))
    )(text ?? "{}")
  ).toSorted();

/**
 * A composer started on `target`, its drafts loaded with `tell` (storage holds drafts this build
 * cannot decode that no load told about), then given `steps`.
 */
const loadedOn = (
  target: ComposerTarget,
  tell: boolean,
  steps: (story: Story.Steps<typeof ComposerNoDeps>) => void
): void => {
  Effect.runSync(
    Effect.scoped(
      Effect.gen(function* () {
        const story = yield* Story.make(
          ComposerNoDeps,
          propsFor(contextFor(target))
        );

        const shared = story.shared(AttachmentsComponent, loadedAttachments);

        // The parent hears which draft the composer edits as soon as it starts, when it edits one.
        const told = Option.match(shared.model.reportedDraftKey, {
          onNone: () => shared,
          onSome: (key) =>
            shared.emitted(
              ComposerEvents.ChangedDraftKey({ draftKey: Option.some(key) })
            ),
        });

        steps(
          told
            .resolve(DetectPlatform, Message.DetectedPlatform({ isMac: false }))
            .resolve(
              LoadSettings,
              Message.LoadedSettings({ settings: defaultSettings })
            )
            .resolve(
              LoadDrafts,
              Message.LoadedDrafts({ drafts: {}, tell, read: Option.none() })
            )
        );
      })
    )
  );
};

describe("the saved drafts", () => {
  it.effect(
    "keep a draft this build cannot read, and write it back on the next save",
    () =>
      Effect.gen(function* () {
        const store = yield* KeyValueStore.KeyValueStore;

        // `thread:b` as a build with one field fewer saved it.
        const older = draftJson(two).replace(/,?"envMode":"local"/u, "");

        yield* store.set(
          DRAFTS_STORAGE_KEY,
          `{"thread:a":${draftJson(one)},"thread:b":${older}}`
        );

        const read = yield* readDrafts;

        yield* saveDrafts(read.value, read.read, {
          ...read.value,
          "thread:c": three,
        });

        const after = yield* store.get(DRAFTS_STORAGE_KEY);
        const reread = yield* readDrafts;

        assert.notInclude(older, "envMode");
        assert.deepStrictEqual(
          { value: read.value, tell: read.tell },
          { value: { "thread:a": one }, tell: true }
        );
        assert.deepStrictEqual(storedKeys(after), [
          "thread:a",
          "thread:b",
          "thread:c",
        ]);
        assert.include(after, `"thread:b":${older}`);
        // The next load does not tell again about the draft the last one told about.
        assert.deepStrictEqual(
          { value: reread.value, tell: reread.tell },
          { value: { "thread:a": one, "thread:c": three }, tell: false }
        );
      }).pipe(Effect.provide(KeyValueStore.layerMemory))
  );

  it.effect("never write over drafts unreadable as a whole", () =>
    Effect.gen(function* () {
      const store = yield* KeyValueStore.KeyValueStore;

      yield* store.set(DRAFTS_STORAGE_KEY, "[1, 2");

      const read = yield* readDrafts;

      const saved = yield* saveDrafts(read.value, read.read, {
        "thread:a": one,
      });

      const reread = yield* readDrafts;

      assert.deepStrictEqual(
        { value: read.value, tell: read.tell },
        { value: {}, tell: true }
      );
      assert.deepStrictEqual(
        Option.map(saved, ({ value }) => value),
        Option.some({ "thread:a": one })
      );
      assert.deepStrictEqual(
        { value: reread.value, tell: reread.tell },
        { value: { "thread:a": one }, tell: false }
      );
      assert.strictEqual(yield* store.get(DRAFTS_STORAGE_KEY), "[1, 2");
    }).pipe(Effect.provide(KeyValueStore.layerMemory))
  );

  it("say so when storage holds drafts this build cannot show", () => {
    const thread = ComposerTarget.Thread({
      threadId: ThreadId.make("01890a5d-ac96-774b-bcce-b302099a8057"),
    });

    loadedOn(thread, true, (story) => {
      story.emitted(
        ComposerEvents.FoundUnreadDrafts(),
        ComposerEvents.ReportedDrafts({
          projectId: Option.none(),
          retryDraftIds: [],
        })
      );
    });
    loadedOn(thread, false, (story) => {
      story.emitted(
        ComposerEvents.ReportedDrafts({
          projectId: Option.none(),
          retryDraftIds: [],
        })
      );
      assert.deepStrictEqual(shownNotice(story.model), Option.none());
    });
  });

  it("keep saying so on a load of `/`, where the hero's new draft moves the URL", () => {
    const draftId = ThreadId.make("01890a5d-ac96-774b-bcce-b302099a8057");

    // The parent holds the notice: moving the hero to its draft's URL withdraws nothing.
    loadedOn(ComposerTarget.Home(), true, (story) => {
      story
        .emitted(
          ComposerEvents.FoundUnreadDrafts(),
          ComposerEvents.ReportedDrafts({
            projectId: Option.some(project.id),
            retryDraftIds: [],
          })
        )
        .send(Message.MintedHomeDraft({ draftId }))
        .emitted(
          ComposerEvents.ChangedDraftKey({
            draftKey: Option.some(`draft:${draftId}`),
          })
        )
        .expectExact(MoveHeroToDraftUrl.make({ draftId }))
        .resolve(MoveHeroToDraftUrl, Component.noop)
        .props(propsFor(contextFor(ComposerTarget.Draft({ draftId }))))
        .send(Message.ChangedContext());

      assert.isTrue(Predicate.isTagged(story.model.context.target, "Draft"));
    });
  });
});
