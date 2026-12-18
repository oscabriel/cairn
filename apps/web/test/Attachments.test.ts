import { ProjectThreadConflict } from "@cairn/domain/aggregates/Project";
import { AttachmentId, ThreadId } from "@cairn/domain/Ids";
import { RequestId } from "@cairn/domain/Ports";
import { NOTHING_PREPARED } from "@cairn/domain/Types";
import type { AttachmentRef } from "@cairn/domain/Types";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Option } from "effect";
import { Command, Component } from "effect/ui";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import {
  DraftStore,
  EMPTY_DRAFT,
  parseStoredDraft,
  storedDraftOf,
} from "../src/domain/DraftStore.ts";
import { PICKABLE_MODES } from "../src/features/Describe.ts";
import { LoadAttachmentImage } from "../src/features/thread/AttachmentImage.ts";
import {
  ReleaseAttachments,
  StageAttachment,
  UploadAttachment,
} from "../src/features/thread/AttachmentQueue.ts";
import {
  ComposerEvents,
  ComposerNoDeps,
  ComposerTarget,
} from "../src/features/thread/Composer.ts";
import {
  AttachmentRefused,
  heicPixelCount,
  heicRefusalOf,
  inferMimeType,
  sizeRefusalOf,
} from "../src/features/thread/ImageFit.ts";
import { userTurnsOf } from "../src/features/thread/TranscriptModel.ts";
import type { TimelineRow } from "../src/features/thread/TranscriptModel.ts";
import { SubmitTurn } from "../src/queries/BrainCommands.ts";
import { AttachmentsUnavailable } from "../src/queries/BrainHttp.ts";
import { CairnUi } from "../src/queries/CairnUi.ts";
import {
  CarryDraft,
  ClearDraft,
  MintId,
} from "../src/queries/ClientCommands.ts";
import {
  BRAIN_A,
  brainSettings,
  PROJECT,
  RECEIPT,
  SONNET,
  THREAD,
  viewOf,
} from "./Fixtures.ts";

const SHA = "a".repeat(64);

const refOf = (
  id: string,
  name: string,
  mimeType: string,
  kind: AttachmentRef["kind"],
  sizeBytes: number
): AttachmentRef => ({
  id: AttachmentId.make(id),
  name,
  mimeType,
  sizeBytes,
  kind,
  sha256: SHA,
});

const BEDS = refOf("att-beds", "beds.png", "image/png", "image", 2048);

const NOTES = refOf("att-notes", "notes.txt", "text/plain", "text", 42);

const preparedOf = (ref: AttachmentRef) => ({
  ref,
  preparation: NOTHING_PREPARED,
});

const uploading = (localId: string) =>
  UploadAttachment.make({ brainId: BRAIN_A, localId }).pipe(
    Command.match({
      onSuccess: (step) => step,
      onFailure: (refused) => refused,
    })
  );

const thumbnail = (localId: string) =>
  LoadAttachmentImage({
    brainId: BRAIN_A,
    localId: Option.some(localId),
    attachmentId: Option.none(),
  });

const message = HtmlLocator.role("textbox", { name: "Message" });

const send = HtmlLocator.role("button", { name: "Send" });

const attach = Locator.attr("type", "file");

const THREAD_TARGET = ComposerTarget.Thread({
  threadId: THREAD,
  model: Option.some(SONNET),
  permissions: { mode: "auto", allow: [] },
  modes: PICKABLE_MODES,
  working: false,
  stopRequested: false,
});

const HERO_TARGET = ComposerTarget.Hero({ projectId: PROJECT });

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

const chosen = (files: ReadonlyArray<File>) => ({
  value: "",
  checked: false,
  files,
});

const fileOf = (name: string, type: string, body: string) =>
  new File([body], name, { type });

const box = (type: string, body: Uint8Array): Uint8Array => {
  const out = new Uint8Array(8 + body.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, out.length);
  out.set(new TextEncoder().encode(type), 4);
  out.set(body, 8);
  return out;
};

const joined = (...parts: ReadonlyArray<Uint8Array>): Uint8Array => {
  let total = 0;
  for (const part of parts) {
    total += part.length;
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
};

const fullBox = (type: string, body: Uint8Array) =>
  box(type, joined(new Uint8Array(4), body));

const ispe = (width: number, height: number) => {
  const body = new Uint8Array(8);
  const view = new DataView(body.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  return fullBox("ispe", body);
};

const heicOf = (width: number, height: number) =>
  joined(
    box("ftyp", new TextEncoder().encode("heicmif1")),
    fullBox("meta", box("iprp", box("ipco", ispe(width, height))))
  );

const userRow = (
  text: string,
  files: ReadonlyArray<AttachmentRef>,
  images: number
): TimelineRow => ({
  _tag: "User",
  key: `user-${text}`,
  turnKey: Option.none(),
  groupKey: Option.none(),
  searchText: text,
  entryId: 1,
  steered: false,
  text,
  images: Array.from({ length: images }, (_, index) => ({
    entryId: 1,
    index,
    mimeType: "image/png",
    bytes: 2048,
  })),
  files,
  timestampMs: Option.none(),
  groupedWithPrevious: false,
  groupedWithNext: false,
});

describe("attachments", () => {
  it("names a file's type from its extension when the browser gives none", () => {
    assert.deepStrictEqual(
      [
        inferMimeType("IMG_0042.HEIC", ""),
        inferMimeType("notes.md", "application/octet-stream"),
        inferMimeType("plot.png", "image/png"),
        inferMimeType("archive.bin", ""),
      ],
      ["image/heic", "text/markdown", "image/png", "application/octet-stream"]
    );
  });

  it("refuses empty and oversized files in plain words", () => {
    assert.deepStrictEqual(
      [
        sizeRefusalOf("empty.csv", 0),
        sizeRefusalOf("film.mov", 60 * 1024 * 1024),
        sizeRefusalOf("notes.txt", 42),
      ],
      [
        Option.some("empty.csv is empty, so there is nothing to attach."),
        Option.some(
          "film.mov is 60 MB, more than the 50 MB one attachment may be."
        ),
        Option.none(),
      ]
    );
  });

  it("counts a HEIC photo's pixels before decoding it", () => {
    const small = heicPixelCount(heicOf(4032, 3024));
    const huge = heicPixelCount(heicOf(12_000, 9000));

    assert.deepStrictEqual(small, Option.some(4032 * 3024));
    assert.deepStrictEqual(heicRefusalOf("IMG_1.heic", small), Option.none());
    assert.deepStrictEqual(
      heicRefusalOf("IMG_2.heic", huge),
      Option.some(
        "IMG_2.heic is 108 megapixels, more than the 64 megapixels Cairn converts. Export a smaller copy and attach it again."
      )
    );
    assert.isTrue(
      Option.isSome(
        heicRefusalOf("IMG_3.heic", heicPixelCount(new Uint8Array(12)))
      )
    );
  });

  it("keeps a draft's uploaded attachments and reads an old plain-text draft", () => {
    const draft = { text: "Look at these", attachments: [BEDS, NOTES] };

    assert.deepStrictEqual(
      parseStoredDraft(storedDraftOf(draft)),
      Option.some(draft)
    );
    assert.deepStrictEqual(
      parseStoredDraft("Water the north bed"),
      Option.some({ text: "Water the north bed", attachments: [] })
    );
    assert.deepStrictEqual(
      parseStoredDraft(storedDraftOf(EMPTY_DRAFT)),
      Option.none()
    );
  });

  it.effect("carries a hero draft into the project thread's draft", () =>
    Effect.gen(function* () {
      const drafts = yield* DraftStore;
      const hero = `hero-${PROJECT}`;

      yield* drafts.save(THREAD, {
        text: "Earlier note",
        attachments: [NOTES],
      });
      yield* drafts.carry(hero, THREAD, {
        text: "Plan the beds",
        attachments: [BEDS, NOTES],
      });

      assert.deepStrictEqual(
        yield* drafts.load(THREAD),
        Option.some({
          text: "Earlier note\n\nPlan the beds",
          attachments: [NOTES, BEDS],
        })
      );
      assert.deepStrictEqual(yield* drafts.load(hero), Option.none());
    }).pipe(Effect.provide(DraftStore.layerTest))
  );

  it("labels an attachments-only turn by what it carries", () => {
    assert.deepStrictEqual(
      userTurnsOf([
        userRow("", [NOTES], 2),
        userRow("", [], 1),
        userRow("Plan the beds", [NOTES], 1),
      ]).map((mark) => mark.prompt),
      ["2 images, notes.txt", "1 image", "Plan the beds"]
    );
  });
});

describe("the attachment tray", () => {
  it.effect(
    "waits for uploads before sending and sends the attachments with the text",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(
          ComposerNoDeps,
          composerProps(THREAD_TARGET)
        );
        s.loaded("settings", viewOf(brainSettings()));
        const image = fileOf("beds.png", "image/png", "png");
        const text = fileOf("notes.txt", "", "Notes");
        const imageId = `${THREAD}:0`;
        const textId = `${THREAD}:1`;

        s.fire(attach, "change", chosen([image, text]))
          .expectExact(StageAttachment, StageAttachment)
          .resolve(StageAttachment, {
            name: "beds.png",
            mimeType: "image/png",
            sizeBytes: 3,
            image: true,
          })
          .expectMount(thumbnail(imageId))
          .resolve(StageAttachment, {
            name: "notes.txt",
            mimeType: "text/plain",
            sizeBytes: 5,
            image: false,
          })
          .expectExact(UploadAttachment, UploadAttachment)
          .next(uploading(textId), {
            _tag: "Progressed",
            fraction: 0.5,
          })
          .expect(
            HtmlLocator.role("listitem", { name: "notes.txt, Uploading 50%" })
          )
          .toExist()
          .next(uploading(textId), {
            _tag: "Uploaded",
            attachment: preparedOf(NOTES),
          })
          .end(uploading(textId))
          .type(message, "Here are the beds")
          .click(send)
          .expectExact(UploadAttachment)
          .expect(HtmlLocator.role("status"))
          .toHaveText("Sends when the last upload finishes.")
          .next(uploading(imageId), {
            _tag: "Uploaded",
            attachment: preparedOf(BEDS),
          })
          .expectExact(UploadAttachment, MintId)
          .end(uploading(imageId))
          .resolve(MintId, "msg-beds")
          .emitted(
            ComposerEvents.Outbox({
              requestId: "msg-beds",
              text: "Here are the beds",
              attachments: [BEDS, NOTES],
              steer: false,
              state: "sending",
            })
          )
          .expectExact(SubmitTurn);

        assert.deepStrictEqual(s.pending[0]?.command.args, {
          brainId: BRAIN_A,
          threadId: THREAD,
          text: "Here are the beds",
          attachments: [BEDS.id, NOTES.id],
          requestId: "msg-beds",
        });

        s.resolve(SubmitTurn, {
          accepted: true,
          requestId: RequestId.make("msg-beds"),
        })
          .emitted(
            ComposerEvents.Outbox({
              requestId: "msg-beds",
              text: "Here are the beds",
              attachments: [BEDS, NOTES],
              steer: false,
              state: "accepted",
            }),
            ComposerEvents.Sent({ threadId: THREAD, launched: false })
          )
          .expectExact(ClearDraft, ReleaseAttachments);

        assert.deepStrictEqual(s.pending[1]?.command.args, {
          localIds: [imageId, textId],
        });

        s.resolve(ClearDraft, Component.noop).resolve(
          ReleaseAttachments,
          Component.noop
        );
      })
  );

  it.effect(
    "holds Send on a refused file, and removing it discards nothing on the brain",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(
          ComposerNoDeps,
          composerProps(THREAD_TARGET)
        );
        s.loaded("settings", viewOf(brainSettings()));

        s.fire(attach, "change", chosen([fileOf("empty.csv", "text/csv", "")]))
          .expectNone()
          .expect(
            HtmlLocator.role("listitem", { name: "empty.csv, Not uploaded" })
          )
          .toHaveText(
            "empty.csvempty.csv is empty, so there is nothing to attach."
          )
          .expect(HtmlLocator.role("button", { name: "Retry empty.csv" }))
          .toBeAbsent()
          .click(send)
          .expectNone()
          .expect(HtmlLocator.role("alert"))
          .toHaveText("empty.csv did not upload. Remove it, then send again.")
          .click(HtmlLocator.role("button", { name: "Remove empty.csv" }))
          .expectExact(ReleaseAttachments)
          .resolve(ReleaseAttachments, Component.noop)
          .expect(HtmlLocator.role("list", { name: "Attachments" }))
          .toBeAbsent();
      })
  );

  it.effect(
    "retries a failed upload, and removing an uploaded one discards it on the brain",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(
          ComposerNoDeps,
          composerProps(THREAD_TARGET)
        );
        s.loaded("settings", viewOf(brainSettings()));
        const localId = `${THREAD}:0`;
        const upload = uploading(localId);

        s.fire(
          attach,
          "change",
          chosen([fileOf("notes.txt", "text/plain", "Notes")])
        )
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
              message: "notes.txt did not finish uploading. Retry it.",
              retryable: true,
            })
          )
          .click(HtmlLocator.role("button", { name: "Retry notes.txt" }))
          .expectExact(UploadAttachment)
          .next(upload, { _tag: "Uploaded", attachment: preparedOf(NOTES) })
          .end(upload)
          .expect(HtmlLocator.role("listitem", { name: "notes.txt, Ready" }))
          .toExist()
          .click(HtmlLocator.role("button", { name: "Remove notes.txt" }))
          .expectExact(ReleaseAttachments, CairnUi.DiscardAttachment);

        assert.deepStrictEqual(s.pending[1]?.command.args, {
          input: { attachmentId: NOTES.id },
        });

        s.resolve(ReleaseAttachments, Component.noop).resolve(
          CairnUi.DiscardAttachment,
          RECEIPT
        );
      })
  );

  it.effect(
    "names the files the brain no longer holds when it refuses a send",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(
          ComposerNoDeps,
          composerProps(THREAD_TARGET)
        );
        s.loaded("settings", viewOf(brainSettings()));
        const upload = uploading(`${THREAD}:0`);

        s.fire(
          attach,
          "change",
          chosen([fileOf("beds.png", "image/png", "png")])
        )
          .resolve(StageAttachment, {
            name: "beds.png",
            mimeType: "image/png",
            sizeBytes: 3,
            image: true,
          })
          .expectMount(thumbnail(`${THREAD}:0`))
          .next(upload, { _tag: "Uploaded", attachment: preparedOf(BEDS) })
          .end(upload)
          .click(send)
          .resolve(MintId, "msg-gone")
          .emitted(
            ComposerEvents.Outbox({
              requestId: "msg-gone",
              text: "",
              attachments: [BEDS],
              steer: false,
              state: "sending",
            })
          )
          .fail(
            SubmitTurn,
            new AttachmentsUnavailable({
              attachments: [{ attachmentId: BEDS.id, reason: "missing" }],
            })
          )
          .emitted(
            ComposerEvents.Outbox({
              requestId: "msg-gone",
              text: "",
              attachments: [BEDS],
              steer: false,
              state: "failed",
            })
          )
          .expect(HtmlLocator.role("alert"))
          .toHaveText(
            "The brain no longer holds beds.png. Remove it and send again."
          )
          .expect(
            HtmlLocator.role("listitem", { name: "beds.png, Not uploaded" })
          )
          .toExist();
      })
  );

  it.effect(
    "carries the hero's attachments into the project thread it finds",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(
          ComposerNoDeps,
          composerProps(HERO_TARGET)
        );
        s.loaded("settings", viewOf(brainSettings()));
        const existing = ThreadId.make("thread-existing");
        const upload = uploading(`hero-${PROJECT}:0`);

        s.fire(
          attach,
          "change",
          chosen([fileOf("beds.png", "image/png", "png")])
        )
          .resolve(StageAttachment, {
            name: "beds.png",
            mimeType: "image/png",
            sizeBytes: 3,
            image: true,
          })
          .expectMount(thumbnail(`hero-${PROJECT}:0`))
          .next(upload, { _tag: "Uploaded", attachment: preparedOf(BEDS) })
          .end(upload)
          .type(message, "Plan the beds")
          .click(send)
          .resolve(MintId, "msg-hero")
          .resolve(MintId, ThreadId.make("thread-new"))
          .emitted(
            ComposerEvents.Launching({ threadId: ThreadId.make("thread-new") })
          )
          .fail(CairnUi.LaunchProjectThread, {
            _tag: "Rejected" as const,
            commandId: "cmd-launch",
            rejection: new ProjectThreadConflict({
              reason: "project_thread_exists",
              current: Option.some(existing),
            }),
          })
          .expectExact(CarryDraft);

        assert.deepStrictEqual(s.pending[0]?.command.args, {
          from: `hero-${PROJECT}`,
          to: existing,
          draft: { text: "Plan the beds", attachments: [BEDS] },
        });

        s.resolve(CarryDraft, Component.noop)
          .emitted(ComposerEvents.CarriedOver({ threadId: existing }))
          .expectExact(ReleaseAttachments)
          .resolve(ReleaseAttachments, Component.noop)
          .expect(message)
          .toHaveValue("");
      })
  );

  it.effect("leaves a plain-text paste to the browser", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(
        ComposerNoDeps,
        composerProps(THREAD_TARGET)
      );
      s.loaded("settings", viewOf(brainSettings()));

      s.fire(message, "paste", { text: "Water the north bed", files: [] })
        .expectIgnored()
        .fire(message, "paste", {
          text: "",
          files: [fileOf("beds.png", "image/png", "png")],
        })
        .expectExact(StageAttachment)
        .expectMount(thumbnail(`${THREAD}:0`))
        .fail(
          StageAttachment,
          new AttachmentRefused({
            fileName: "beds.png",
            message: "beds.png could not be read as an image.",
            retryable: false,
          })
        );
    })
  );
});
