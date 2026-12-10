import { AttachmentId } from "@cairn/domain/Ids";
import type { AttachmentRef } from "@cairn/domain/Types";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Fiber, Layer, Option, Queue, Stream } from "effect";
import { KeyValueStore } from "effect/persistence";
import { TestClock } from "effect/testing";
import { Command, Component, Subscription } from "effect/ui";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import {
  draftKeyOf,
  DraftStore,
  EMPTY_HELD,
  heldKeyOf,
  StoredChanges,
} from "../src/domain/DraftStore.ts";
import type { HeldDraft, StoredChange } from "../src/domain/DraftStore.ts";
import {
  AttachmentQueue,
  ReleaseAttachments,
  StageAttachment,
  UploadAttachment,
} from "../src/features/thread/AttachmentQueue.ts";
import {
  ComposerEvents,
  ComposerMessage,
  ComposerNoDeps,
  ComposerTarget,
} from "../src/features/thread/Composer.ts";
import { AttachmentRefused } from "../src/features/thread/ImageFit.ts";
import { BrainAccess } from "../src/queries/BrainAccess.ts";
import { SubmitTurn } from "../src/queries/BrainCommands.ts";
import { BrainRequestFailed } from "../src/queries/BrainHttp.ts";
import { MintId } from "../src/queries/ClientCommands.ts";
import {
  ConnectionSupervisor,
  ConnectionWake,
} from "../src/queries/ConnectionSupervisor.ts";
import { fakeBrainsLayer, pairAll, serverOf } from "./FakeBrain.ts";
import type { Dial, SeenRequest } from "./FakeBrain.ts";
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

const attach = Locator.attr("type", "file");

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

const CHANGES = Subscription.keyOf("draft-changes", THREAD);

const RECOVERY = Subscription.keyOf("upload-recovery", BRAIN_A);

const saveKeyOf = (held: HeldDraft) =>
  Subscription.keyOf("draft-save", [THREAD, heldKeyOf(held)]);

const heldText = (text: string): HeldDraft => ({
  draft: { text, attachments: [] },
  uploading: [],
});

const storedRaw = (text: string, savedAt: number) =>
  JSON.stringify({
    v: 3,
    text,
    attachments: [],
    uploading: [],
    savedAt,
  });

const longOutbox = (text: string, state: "sending" | "failed") =>
  ComposerEvents.Outbox({
    requestId: "msg-long",
    text,
    attachments: [],
    steer: false,
    state,
  });

const loadedScene = (held: HeldDraft) =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(ComposerNoDeps, composerProps);
    s.loaded("settings", viewOf(brainSettings()));

    return s.subscription(LOAD, ComposerMessage.LoadedDraft({ held }));
  });

const storeWith = (changes: Queue.Queue<StoredChange>) =>
  DraftStore.layerNoDeps.pipe(
    Layer.provideMerge(KeyValueStore.layerMemory),
    Layer.provide(Layer.succeed(StoredChanges, Stream.fromQueue(changes)))
  );

describe("a draft written in another tab", () => {
  it.effect(
    "reaches this tab when it is newer, and an older one is dropped",
    () =>
      Effect.gen(function* () {
        const changes = yield* Queue.unbounded<StoredChange>();

        const seen = yield* Effect.gen(function* () {
          const drafts = yield* DraftStore;

          yield* Queue.offerAll(changes, [
            {
              key: draftKeyOf("thread-other"),
              value: Option.some(storedRaw("Not this thread", 3000)),
            },
            {
              key: draftKeyOf(THREAD),
              value: Option.some(storedRaw("Plan the beds", 2000)),
            },
            {
              key: draftKeyOf(THREAD),
              value: Option.some(storedRaw("An older draft", 1000)),
            },
            { key: draftKeyOf(THREAD), value: Option.none() },
          ]);

          return yield* drafts
            .changes(THREAD)
            .pipe(Stream.take(2), Stream.runCollect);
        }).pipe(Effect.provide(storeWith(changes)));

        assert.deepStrictEqual(seen, [heldText("Plan the beds"), EMPTY_HELD]);
      })
  );

  it.effect(
    "is stamped with the time it was saved, and saving the same draft again writes nothing",
    () =>
      Effect.gen(function* () {
        const changes = yield* Queue.unbounded<StoredChange>();

        const [first, second] = yield* Effect.gen(function* () {
          const drafts = yield* DraftStore;
          const store = yield* KeyValueStore.KeyValueStore;

          yield* TestClock.adjust("5 seconds");
          yield* drafts.keep(THREAD, heldText("Water the beds"));
          const written = yield* store.get(draftKeyOf(THREAD));

          yield* TestClock.adjust("5 seconds");
          yield* drafts.keep(THREAD, heldText("Water the beds"));

          return [written, yield* store.get(draftKeyOf(THREAD))] as const;
        }).pipe(Effect.provide(storeWith(changes)));

        assert.strictEqual(first, storedRaw("Water the beds", 5000));
        assert.strictEqual(second, first);
      })
  );

  it.effect("replaces the draft of a composer that is not focused", () =>
    Effect.gen(function* () {
      const s = yield* loadedScene(heldText("Water the beds"));

      s.subscription(
        CHANGES,
        ComposerMessage.ChangedDraftElsewhere({
          held: heldText("Water the beds and the roses"),
        })
      )
        .expect(message)
        .toHaveValue("Water the beds and the roses");
    })
  );

  it.effect(
    "replaces a focused composer's draft only while it is unchanged, so typing is never overwritten",
    () =>
      Effect.gen(function* () {
        const s = yield* loadedScene(heldText("Water the beds"));

        s.focus(message)
          .subscription(
            CHANGES,
            ComposerMessage.ChangedDraftElsewhere({
              held: heldText("Water the beds today"),
            })
          )
          .expect(message)
          .toHaveValue("Water the beds today")
          .type(message, "Water the beds today, and mine")
          .subscription(
            CHANGES,
            ComposerMessage.ChangedDraftElsewhere({
              held: heldText("Something from the other tab"),
            })
          )
          .expect(message)
          .toHaveValue("Water the beds today, and mine")
          .blur(message)
          .subscription(
            CHANGES,
            ComposerMessage.ChangedDraftElsewhere({
              held: heldText("Something newer from the other tab"),
            })
          )
          .expect(message)
          .toHaveValue("Something newer from the other tab");
      })
  );

  it.effect(
    "keeps a message the brain refused for its length as the saved draft",
    () =>
      Effect.gen(function* () {
        const long = "The heron waits. ".repeat(4000).trim();
        const s = yield* loadedScene(EMPTY_HELD);

        s.type(message, long)
          .click(HtmlLocator.role("button", { name: "Send" }))
          .resolve(MintId, "msg-long")
          .emitted(longOutbox(long, "sending"))
          .fail(
            SubmitTurn,
            new BrainRequestFailed({
              operation: "submitTurn",
              reason: "invalid_input",
              status: Option.some(400),
              code: Option.some("message_too_long"),
              detail: Option.some(
                "This message has 67,999 characters, over the 65,536 a message may hold, so nothing was sent."
              ),
            })
          )
          .emitted(longOutbox(long, "failed"))
          .subscription(
            CHANGES,
            ComposerMessage.ChangedDraftElsewhere({
              held: heldText("A draft from another tab"),
            })
          )
          .expect(message)
          .toHaveValue(long);

        assert.include(s.subscriptions, saveKeyOf(heldText(long)));
      })
  );
});

describe("uploads across a drop and a reload", () => {
  it.effect("retries a failed upload when the brain is live again", () =>
    Effect.gen(function* () {
      const s = yield* loadedScene(EMPTY_HELD);
      const localId = `${THREAD}:0`;
      const upload = UploadAttachment.make({ brainId: BRAIN_A, localId }).pipe(
        Command.match({
          onSuccess: (step) => step,
          onFailure: (failure) => failure,
        })
      );

      s.fire(attach, "change", {
        value: "",
        checked: false,
        files: [new File(["Notes"], "notes.txt", { type: "text/plain" })],
      })
        .resolve(StageAttachment, {
          name: "notes.txt",
          mimeType: "text/plain",
          sizeBytes: 5,
          image: false,
        })
        .fail(
          upload,
          new AttachmentRefused({
            fileName: "notes.txt",
            message:
              "The brain is not connected, so notes.txt did not upload. Retry it once it is back.",
            retryable: true,
          })
        )
        .expect(
          HtmlLocator.role("listitem", { name: "notes.txt, Not uploaded" })
        )
        .toExist();

      assert.include(s.subscriptions, RECOVERY);

      s.subscription(RECOVERY, ComposerMessage.CameBackLive())
        .expectExact(UploadAttachment)
        .expect(
          HtmlLocator.role("listitem", { name: "notes.txt, Uploading 0%" })
        )
        .toExist()
        .next(upload, {
          _tag: "Uploaded",
          attachment: {
            ref: NOTES,
            preparation: {
              preparedMimeType: Option.none(),
              pages: Option.none(),
              textChars: Option.none(),
              textTruncated: false,
            },
          },
        })
        .end(upload)
        .expect(HtmlLocator.role("listitem", { name: "notes.txt, Ready" }))
        .toExist();

      assert.notInclude(s.subscriptions, RECOVERY);
    })
  );

  it.effect(
    "signals when a brain that dropped is live again, and not while it is live or down",
    () =>
      Effect.gen(function* () {
        const studio = serverOf(
          "studio.example.test:3774",
          "Studio",
          "studio-token"
        );
        const seen: Array<SeenRequest> = [];
        const dials = yield* Queue.unbounded<Dial>();
        const layer = AttachmentQueue.layerNoDeps.pipe(
          Layer.provideMerge(BrainAccess.layer),
          Layer.provideMerge(ConnectionSupervisor.layerNoDeps),
          Layer.provideMerge(fakeBrainsLayer([studio], seen, dials, true)),
          Layer.provide(Layer.succeed(ConnectionWake, Stream.never))
        );

        const [before, after] = yield* Effect.gen(function* () {
          yield* pairAll([studio]);
          const supervisor = yield* ConnectionSupervisor;
          const queue = yield* AttachmentQueue;

          yield* supervisor.connectAll;

          const watching = yield* queue
            .cameLive(studio.brainId)
            .pipe(Stream.take(1), Stream.runCollect, Effect.forkChild);

          yield* Effect.repeat(Effect.yieldNow, { times: 50 });
          studio.reachable = false;
          yield* supervisor.reconnect(studio.brainId);
          yield* Effect.repeat(Effect.yieldNow, { times: 50 });
          const early = watching.pollUnsafe();

          studio.reachable = true;
          yield* supervisor.reconnect(studio.brainId);

          return [early, yield* Fiber.join(watching)] as const;
        }).pipe(Effect.scoped, Effect.provide(layer));

        assert.isUndefined(before);
        assert.deepStrictEqual(after, [undefined]);
      })
  );

  it.effect(
    "records an upload still in flight in the draft and shows it after a reload as a file to attach again",
    () =>
      Effect.gen(function* () {
        const s = yield* loadedScene(EMPTY_HELD);

        s.type(message, "Here are the notes").fire(attach, "change", {
          value: "",
          checked: false,
          files: [new File(["Notes"], "notes.txt", { type: "text/plain" })],
        });

        assert.include(
          s.subscriptions,
          saveKeyOf({
            draft: { text: "Here are the notes", attachments: [] },
            uploading: ["notes.txt"],
          })
        );

        s.fail(
          StageAttachment,
          new AttachmentRefused({
            fileName: "notes.txt",
            message: "notes.txt could not be read.",
            retryable: false,
          })
        );

        const reloaded = yield* loadedScene({
          draft: { text: "Here are the notes", attachments: [] },
          uploading: ["notes.txt"],
        });

        reloaded
          .expect(message)
          .toHaveValue("Here are the notes")
          .expect(
            HtmlLocator.role("listitem", { name: "notes.txt, Attach again" })
          )
          .toHaveText(
            "notes.txtThe page reloaded before this file finished uploading. Remove it and attach it again."
          )
          .click(HtmlLocator.role("button", { name: "Send" }))
          .expectNone()
          .expect(HtmlLocator.role("alert"))
          .toHaveText("notes.txt did not upload. Remove it, then send again.")
          .click(HtmlLocator.role("button", { name: "Remove notes.txt" }))
          .expectExact(ReleaseAttachments)
          .resolve(ReleaseAttachments, Component.noop);
      })
  );
});
