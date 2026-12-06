// The composer's sends: a thread turn through the outbox, a refused draft kept, the hero's draft
// moved to its own URL and launched there, notices shown only on the draft they are about, a launch
// in the right project with the right model, a draft opened in its project thread instead of
// launching (ADR 0048), a failed launch put back, a send its uploads release after the user left,
// and a withdrawn queued input. The tray itself is the attachments component's: these tests check
// what the composer sends it and reads from it.

import {
  AttachmentId,
  ProjectId,
  RequestId,
  SubmissionId,
  ThreadId,
} from "@cairn/protocol/Ids";
import { ProjectShell } from "@cairn/protocol/Shell";
import { assert, describe, it } from "@effect/vitest";
import {
  Array,
  DateTime,
  Effect,
  Layer,
  Option,
  Predicate,
  Schema,
} from "effect";
import { Command, Component } from "effect/ui";

import { AttachmentsComponent } from "../attachments/Attachments.ts";
import {
  Events as AttachmentsEvents,
  Message as AttachmentsMessage,
} from "../attachments/Message.ts";
import { AttachmentStatus } from "../attachments/Model.ts";
import type * as Attachments from "../attachments/Model.ts";
import { CairnConnection } from "../connection/Connection.ts";
import { OutboxItem } from "../connection/Outbox.ts";
import {
  MoveHeroToDraftUrl,
  OpenProjectThread,
  PrepareLaunch,
  PrepareSend,
  SaveDrafts,
  WithdrawQueued,
} from "./Command.ts";
import {
  catalog,
  composerOn,
  composerProps,
  composerStory,
  contextFor,
  loadedAttachments,
  otherThreadId,
  project,
  stepOn,
  threadId,
} from "./ComposerFixtures.ts";
import { activeDraft, shownNotice } from "./Drafts.ts";
import { ComposerEvents, Message } from "./Message.ts";
import { appendAttachmentEvent, ComposerTarget, emptyDraft } from "./Model.ts";
import type { Model } from "./Model.ts";
import { inform, pickDraftProject, update } from "./Update.ts";
import type { ComposerStep } from "./Update.ts";

const onThread = composerOn(ComposerTarget.Thread({ threadId }));

/** The first Command of `definition` the step runs, if any. */
const commandOf = (step: ComposerStep, definition: Command.Definition.Any) =>
  Array.findFirst(
    step.commands,
    (command) => command.name === Command.nameOf(definition)
  );

/** The `field` of the launch a send from `model` runs, if it launches. */
const launchArg = (model: Model, field: string): Option.Option<unknown> =>
  Option.flatMap(
    commandOf(
      stepOn(model, Message.ClickedSend({ alternate: false })),
      PrepareLaunch
    ),
    (command) =>
      Predicate.hasProperty(command, "args") &&
      Predicate.hasProperty(command.args, field)
        ? Option.some(command.args[field])
        : Option.none()
  );

/** Whether `step` runs a Command of `definition`. */
const runs = (
  step: ComposerStep,
  definition: Command.Definition.Any
): boolean => Option.isSome(commandOf(step, definition));

/** A PDF attachment's ref. */
const pdfRef = (id: string, name: string) => ({
  id: AttachmentId.make(id),
  name,
  mimeType: "application/pdf",
  sizeBytes: 12,
  kind: "pdf" as const,
  sha256: "0".repeat(64),
});

/** A tray item of the draft at `key`. */
const trayItem = (
  key: string,
  index: number,
  name: string,
  status: AttachmentStatus
): Attachments.Item => ({
  localId: `attachment-${index}`,
  draftKey: key,
  name,
  mimeType: "application/pdf",
  sizeBytes: 12,
  isImage: false,
  file: Option.none(),
  previewUrl: Option.none(),
  pastedAt: Option.none(),
  pasteToRequestMs: Option.none(),
  attempts: 1,
  status,
});

/** The attachments component holding `items`. */
const trayWith = (
  items: ReadonlyArray<Attachments.Item>
): Attachments.Model => ({
  ...loadedAttachments,
  items,
  nextLocalId: items.length + 1,
});

const isMessage = Schema.is(Message);

/** The launch's args, as `PrepareLaunch.make` takes them. */
type LaunchArgs = Parameters<typeof PrepareLaunch.make>[0];

const isLaunchArgs = (args: unknown): args is LaunchArgs =>
  Schema.is(PrepareLaunch.args)(args);

/** What a failed launch says. */
const NOT_STARTED =
  "The thread did not start. Your message is back in the composer.";

describe("composer sends", () => {
  it("sends a thread turn through the outbox and empties the composer", () => {
    const key = `thread:${threadId}`;

    const item = OutboxItem.Send({
      input: {
        threadId,
        input: {
          requestId: RequestId.make("req-1"),
          text: "run the tests $review",
          attachments: [],
          skillRefs: ["review"],
        },
        whenBusy: "followUp",
      },
    });

    composerStory(onThread, (story) => {
      story
        .send(Message.ChangedDraft({ value: "  run the tests $review  " }))
        .emitted(ComposerEvents.Typed())
        .send(Message.PressedSubmitKey({ intent: "foreground" }))
        .sent(
          AttachmentsComponent,
          AttachmentsMessage.SentDraft({ draftKey: key })
        );

      assert.strictEqual(activeDraft(story.model).text, "");

      story
        .expectHas(PrepareSend)
        .resolve(
          PrepareSend,
          Message.PreparedTurn({
            draftKey: key,
            item,
            navigateTo: Option.none(),
            attachments: [],
          })
        )
        .emitted(
          ComposerEvents.Submitted({
            draftKey: key,
            item,
            navigateTo: Option.none(),
            attachments: [],
          })
        )
        .expectHas(SaveDrafts);

      story.resolve(
        SaveDrafts,
        Message.CompletedSaveDrafts({
          version: story.model.draftsVersion,
          written: {},
          stored: Option.some({}),
          read: Option.none(),
        })
      );

      assert.deepStrictEqual(story.model.sending, {});
    });
  });

  it("refuses an oversized draft and keeps it", () => {
    const long = "x".repeat(120_001);

    const refused = stepOn(
      stepOn(onThread, Message.ChangedDraft({ value: long })).model,
      Message.PressedSubmitKey({ intent: "foreground" })
    );

    assert.strictEqual(activeDraft(refused.model).text, long);
    assert.isTrue(Option.isSome(refused.model.notice));
    assert.deepStrictEqual(refused.commands, []);
    assert.deepStrictEqual(refused.toAttachments, []);
  });

  it("moves the hero to its draft's URL once the draft has an id, so a reload restores it", () => {
    const draftId = ThreadId.make("019a0000-0000-7000-8000-000000000b02");

    composerStory(composerOn(ComposerTarget.Home()), (story) => {
      story
        .send(Message.MintedHomeDraft({ draftId }))
        .emitted(
          ComposerEvents.ChangedDraftKey({
            draftKey: Option.some(`draft:${draftId}`),
          })
        )
        .expectHas(MoveHeroToDraftUrl)
        .resolve(MoveHeroToDraftUrl, Component.noop);

      assert.isTrue(Option.contains(story.model.homeDraftId, draftId));
    });

    const moved = inform(
      {
        ...composerOn(ComposerTarget.Home()),
        homeDraftId: Option.some(draftId),
      },
      contextFor(ComposerTarget.Draft({ draftId }))
    );

    assert.isUndefined(
      moved.commands?.find(
        (command) => command.name === Command.nameOf(MoveHeroToDraftUrl)
      )
    );
  });

  it("forgets the hero's draft id once that draft launches from its own URL", () => {
    const draftId = "019a0000-0000-7000-8000-000000000b03";
    const key = `draft:${draftId}`;

    composerStory(
      {
        ...composerOn(ComposerTarget.Draft({ draftId })),
        homeDraftId: Option.some(draftId),
      },
      (story) => {
        story
          .send(Message.ChangedDraft({ value: "start here" }))
          .emitted(ComposerEvents.Typed())
          .send(Message.ClickedSend({ alternate: false }))
          .sent(
            AttachmentsComponent,
            AttachmentsMessage.SentDraft({ draftKey: key })
          )
          .expectHas(PrepareLaunch);

        assert.isTrue(Option.isNone(story.model.homeDraftId));

        story
          .resolve(
            PrepareLaunch,
            Message.FailedPrepareTurn({
              draftKey: key,
              draft: { ...emptyDraft, text: "start here" },
              attachments: [],
              message: "no",
            })
          )
          .sent(
            AttachmentsComponent,
            AttachmentsMessage.RestoredAttachments({ draftKey: key, refs: [] })
          );
      }
    );
  });

  it("shows an answer's notice only on the draft it is about", () => {
    const draftId = "019a0000-0000-7000-8000-000000000b07";
    const onDraft = composerOn(ComposerTarget.Draft({ draftId }));

    const sent = stepOn(
      stepOn(onDraft, Message.ChangedDraft({ value: "start here" })).model,
      Message.ClickedSend({ alternate: false })
    );

    assert.isTrue(runs(sent, PrepareLaunch));

    const elsewhere = inform(
      sent.model,
      contextFor(ComposerTarget.Thread({ threadId }))
    ).model;

    const failed = stepOn(
      elsewhere,
      Message.FailedPrepareTurn({
        draftKey: `draft:${draftId}`,
        draft: { ...emptyDraft, text: "start here" },
        attachments: [],
        message: NOT_STARTED,
      })
    ).model;

    assert.isTrue(
      Option.isNone(shownNotice(failed)),
      "the thread opened meanwhile shows no notice about the draft"
    );

    const backOnDraft = inform(
      failed,
      contextFor(ComposerTarget.Draft({ draftId }))
    ).model;

    assert.strictEqual(activeDraft(backOnDraft).text, "start here");
    assert.deepStrictEqual(
      shownNotice(backOnDraft),
      Option.some(NOT_STARTED),
      "the draft the message went back to says so when the user returns"
    );

    const stopFailed = stepOn(
      inform(
        failed,
        contextFor(ComposerTarget.Thread({ threadId: otherThreadId }))
      ).model,
      Message.FailedRequest({
        draftKey: Option.some(`thread:${threadId}`),
        message: "The run could not be stopped.",
      })
    ).model;

    assert.isTrue(
      Option.isNone(shownNotice(stopFailed)),
      "a failed Stop of the thread the user left shows nothing on the thread now open"
    );
  });

  it("keeps a draft's notice while the user types in another draft", () => {
    const draftId = "019a0000-0000-7000-8000-000000000b08";

    const failed = stepOn(
      composerOn(ComposerTarget.Thread({ threadId })),
      Message.FailedPrepareTurn({
        draftKey: `draft:${draftId}`,
        draft: { ...emptyDraft, text: "start here" },
        attachments: [],
        message: NOT_STARTED,
      })
    ).model;

    const typed = stepOn(
      failed,
      Message.ChangedDraft({ value: "meanwhile" })
    ).model;

    const backOnDraft = inform(
      typed,
      contextFor(ComposerTarget.Draft({ draftId }))
    ).model;

    assert.deepStrictEqual(shownNotice(backOnDraft), Option.some(NOT_STARTED));
  });

  it("launches a draft with the server's default model", () => {
    const draftId = "019a0000-0000-7000-8000-000000000b01";
    const key = `draft:${draftId}`;
    const draft = composerOn(ComposerTarget.Draft({ draftId }));

    composerStory(draft, (story) => {
      story
        .send(Message.ChangedDraft({ value: "start here" }))
        .emitted(ComposerEvents.Typed())
        .send(Message.ClickedSend({ alternate: false }))
        .sent(
          AttachmentsComponent,
          AttachmentsMessage.SentDraft({ draftKey: key })
        )
        .expectHas(PrepareLaunch);

      assert.deepStrictEqual(story.model.drafts, {});

      story
        .resolve(
          PrepareLaunch,
          Message.FailedPrepareTurn({
            draftKey: key,
            draft: { ...emptyDraft, text: "start here" },
            attachments: [],
            message: "no",
          })
        )
        .sent(
          AttachmentsComponent,
          AttachmentsMessage.RestoredAttachments({ draftKey: key, refs: [] })
        );

      assert.strictEqual(activeDraft(story.model).text, "start here");
    });

    const typed = stepOn(
      draft,
      Message.ChangedDraft({ value: "start here" })
    ).model;

    assert.deepStrictEqual(
      launchArg(typed, "model"),
      Option.some(catalog.defaults.model)
    );
  });

  it("launches a draft the shell gave a project in that project, not the most recently updated one", () => {
    const draftId = "019a0000-0000-7000-8000-000000000b05";

    const myr = ProjectShell.make({
      ...project,
      id: ProjectId.make("prj_myr"),
      title: "myr",
      workspaceRoot: "/home/user/myr",
    });

    const recent = ProjectShell.make({
      ...project,
      updatedAt: DateTime.makeUnsafe("2026-10-29T08:00:00Z"),
    });

    const target = ComposerTarget.Draft({ draftId });

    const base = inform(composerOn(target), {
      ...contextFor(target),
      projects: [recent, myr],
    }).model;

    const unpicked = stepOn(base, Message.ChangedDraft({ value: "go" })).model;

    // Without the shell's pick the draft falls back to the most recently updated project.
    assert.deepStrictEqual(
      launchArg(unpicked, "projectId"),
      Option.some(Option.some(recent.id))
    );

    const picked = stepOn(
      pickDraftProject(base, draftId, myr.id),
      Message.ChangedDraft({ value: "go" })
    ).model;

    assert.deepStrictEqual(
      launchArg(picked, "projectId"),
      Option.some(Option.some(myr.id))
    );
  });

  it("opens the project thread with the draft's words and attachments instead of launching while its project has one (ADR 0048)", () => {
    const draftId = "019a0000-0000-7000-8000-000000000b0a";
    const key = `draft:${draftId}`;
    const to = `thread:${otherThreadId}`;
    const ref = pdfRef("att_9", "plan.pdf");

    const tray = trayWith([
      trayItem(key, 1, ref.name, AttachmentStatus.Ready({ ref })),
    ]);

    const base = composerOn(ComposerTarget.Draft({ draftId }));

    const ready: Model = {
      ...base,
      context: {
        ...base.context,
        projects: [{ ...project, projectThreadId: Option.some(otherThreadId) }],
      },
      drafts: {
        [key]: {
          ...emptyDraft,
          text: "and one more thing",
          attachments: [ref.id],
        },
      },
    };

    const sent = stepOn(
      ready,
      Message.PressedSubmitKey({ intent: "foreground" }),
      tray
    );

    // The tray lets the hero's draft go and takes the attachments back under the project thread's.
    assert.isFalse(runs(sent, PrepareLaunch));
    assert.deepStrictEqual(
      Option.flatMap(commandOf(sent, OpenProjectThread), (command) =>
        Predicate.hasProperty(command, "args")
          ? Option.some<unknown>(command.args)
          : Option.none()
      ),
      Option.some<unknown>({ threadId: otherThreadId })
    );
    assert.lengthOf(sent.events, 0);
    assert.isUndefined(sent.model.drafts[key]);
    assert.strictEqual(sent.model.drafts[to]?.text, "and one more thing");
    assert.deepStrictEqual(sent.model.drafts[to]?.attachments, [ref.id]);
    assert.deepStrictEqual(sent.toAttachments, [
      AttachmentsMessage.SentDraft({ draftKey: key }),
      AttachmentsMessage.RestoredAttachments({ draftKey: to, refs: [ref] }),
    ]);

    // On the project thread's page its composer holds the words, unsent, and says why.
    const opened = inform(
      sent.model,
      contextFor(ComposerTarget.Thread({ threadId: otherThreadId }))
    ).model;

    assert.strictEqual(activeDraft(opened).text, "and one more thing");
    assert.match(
      Option.getOrElse(shownNotice(opened), () => ""),
      /already has a project thread/u
    );
  });

  it("still launches the first thread of a project with no project thread", () => {
    const draftId = "019a0000-0000-7000-8000-000000000b0b";

    const typed = stepOn(
      composerOn(ComposerTarget.Draft({ draftId })),
      Message.ChangedDraft({ value: "begin" })
    ).model;

    assert.isTrue(
      runs(
        stepOn(typed, Message.ClickedSend({ alternate: false })),
        PrepareLaunch
      )
    );
  });

  it("puts back the text, both ready attachments and the picked model when a launch cannot start", () => {
    const draftId = "019a0000-0000-7000-8000-000000000b04";
    const key = `draft:${draftId}`;
    const picked = { provider: "opencode-go", modelId: "glm-5" };
    const refs = [pdfRef("att_1", "doc-1.pdf"), pdfRef("att_2", "doc-2.pdf")];

    const tray = trayWith(
      refs.map((ref, index) =>
        trayItem(key, index + 1, ref.name, AttachmentStatus.Ready({ ref }))
      )
    );

    // No project: the launch first asks the brain for the scratch project, which fails.
    const base = composerOn(ComposerTarget.Draft({ draftId }));

    const ready: Model = {
      ...base,
      context: { ...base.context, projects: [] },
      drafts: {
        [key]: {
          ...emptyDraft,
          text: "start here",
          model: Option.some(picked),
          attachments: refs.map(({ id }) => id),
        },
      },
    };

    composerStory(
      ready,
      (story) => {
        story
          .send(Message.ClickedSend({ alternate: false }))
          .sent(
            AttachmentsComponent,
            AttachmentsMessage.SentDraft({ draftKey: key })
          )
          .expectHas(PrepareLaunch);

        assert.strictEqual(activeDraft(story.model).text, "");

        // The launch's own Effect, over a connection that is not open.
        const answer = Option.getOrThrow(
          Array.findFirst(
            story.pending,
            ({ command }) => command.name === Command.nameOf(PrepareLaunch)
          ).pipe(
            Option.map(({ command }) => command.args),
            Option.filter(isLaunchArgs),
            Option.map((args) =>
              Effect.runSync(
                PrepareLaunch.make(args).effect.pipe(
                  Effect.provide(
                    PrepareLaunch.layer.pipe(
                      Layer.provide(CairnConnection.layerDisconnected)
                    )
                  )
                )
              )
            ),
            Option.filter(isMessage)
          )
        );

        story
          .resolve(PrepareLaunch, answer)
          .sent(
            AttachmentsComponent,
            AttachmentsMessage.RestoredAttachments({ draftKey: key, refs })
          );

        assert.deepStrictEqual(
          {
            text: activeDraft(story.model).text,
            model: activeDraft(story.model).model,
            attachments: activeDraft(story.model).attachments,
          },
          {
            text: "start here",
            model: Option.some(picked),
            attachments: refs.map(({ id }) => id),
          }
        );
      },
      tray
    );
  });

  it("says a send is not sent when its uploads finish after the user moved to another draft", () => {
    const key = `thread:${threadId}`;

    const uploading = trayWith([
      trayItem(
        key,
        1,
        "doc.pdf",
        AttachmentStatus.Uploading({ progress: 0.5 })
      ),
    ]);

    const typed: Model = {
      ...onThread,
      drafts: { [key]: { ...emptyDraft, text: "with a file" } },
    };

    // The send waits in the tray for its upload.
    const waiting = stepOn(
      typed,
      Message.ClickedSend({ alternate: false }),
      uploading
    );

    assert.deepStrictEqual(waiting.toAttachments, [
      AttachmentsMessage.RequestedSend({ draftKey: key, intent: "foreground" }),
    ]);

    const moved = inform(
      waiting.model,
      contextFor(ComposerTarget.Thread({ threadId: otherThreadId }))
    ).model;

    // The upload answers on another thread's page: the tray releases the send, and the composer
    // lets it go rather than send a draft that is not open; the tray's notice says "Not sent".
    const answered = update(
      moved,
      {
        props: {
          ...composerProps(moved),
          attachmentEvents: appendAttachmentEvent(
            [],
            AttachmentsEvents.ReadyToSend({
              draftKey: key,
              intent: "foreground",
            })
          ),
        },
        attachments: loadedAttachments,
      },
      Message.ReceivedAttachmentEvents()
    );

    assert.deepStrictEqual(
      {
        prepared: runs(answered, PrepareSend),
        toAttachments: answered.toAttachments,
      },
      {
        prepared: false,
        toAttachments: [AttachmentsMessage.LetGoSend({ draftKey: key })],
      }
    );
  });

  it("withdraws a queued input", () => {
    composerStory(onThread, (story) => {
      story
        .send(Message.ClickedWithdraw({ submissionId: SubmissionId.make(4) }))
        .expectHas(WithdrawQueued)
        .resolve(WithdrawQueued, Message.CompletedRequest());

      assert.isTrue(Option.isNone(story.model.notice));
    });
  });
});
