// The scratch overlay's composer (U-16), the new-thread hero and the model picker's keyboard: the
// overlay's own draft, launch and sends, the keyboard's return to the page's editor, the hero's
// headline, project picker and menu drawer, and the picker's search field and unavailable models.

import { AttachmentRef } from "@cairn/protocol/Attachments";
import {
  AttachmentId,
  ProjectId,
  RequestId,
  SubmissionId,
  ThreadId,
} from "@cairn/protocol/Ids";
import { ModelRef } from "@cairn/protocol/Models";
import { RuntimeMode } from "@cairn/protocol/Policy";
import { ProjectShell } from "@cairn/protocol/Shell";
import { TurnInput, WhenBusy } from "@cairn/protocol/Thread";
import { assert, describe, it } from "@effect/vitest";
import {
  Array,
  Effect,
  Layer,
  Option,
  Predicate,
  Record,
  Schema,
} from "effect";
import { KeyValueStore } from "effect/persistence";
import { Command, Router } from "effect/ui";
import { HtmlCommand } from "effect/ui/html";
import { HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import { Message as AttachmentsMessage } from "../attachments/Message.ts";
import * as Attachments from "../attachments/Model.ts";
import { CairnConnection } from "../connection/Connection.ts";
import { OutboxItem } from "../connection/Outbox.ts";
import { AppRoute } from "../Route.ts";
import {
  composerCommandLayers,
  ConfigureThread,
  PrepareLaunch,
  PrepareSend,
  StopThread,
  WithdrawQueued,
} from "./Command.ts";
import {
  afterAll,
  catalog,
  composerOn,
  composerScene,
  composerStory,
  contextFor,
  loadedAttachments,
  mountsRunning,
  project,
  stepOn,
  threadId,
} from "./ComposerFixtures.ts";
import type { ComposerScene } from "./ComposerFixtures.ts";
import { activeDraft, draftProject, shownNotice } from "./Drafts.ts";
import { ComposerInput } from "./Editor.ts";
import { drawerRoomOf } from "./HeroDrawerRoom.ts";
import { ComposerEvents, Message } from "./Message.ts";
import { ComposerTarget, emptyDraft, Popover, propsFor } from "./Model.ts";
import type { Model } from "./Model.ts";
import {
  FocusPopoverInput,
  pickerRows,
  PopoverComponent,
  popoverSide,
} from "./Popovers.ts";
import type { ComposerStep } from "./Update.ts";
import { inform, pickDraftProject, restoreScratchTurn } from "./Update.ts";

const editor = Locator.testId("composer-editor");

const menu = Locator.testId("composer-menu");

const onThread = composerOn(ComposerTarget.Thread({ threadId }));

const TurnContent = Schema.Struct({
  text: Schema.String,
  attachments: TurnInput.fields.attachments,
  skillRefs: TurnInput.fields.skillRefs,
});

/** The parts of a launch's args these tests read. */
const LaunchArgs = Schema.Struct({
  draftKey: Schema.String,
  draftId: Schema.Option(Schema.String),
  projectId: Schema.Option(ProjectId),
  stay: Schema.Boolean,
  model: ModelRef,
  runtimeMode: RuntimeMode,
  content: TurnContent,
});

/** The parts of a send's args these tests read. */
const SendArgs = Schema.Struct({
  threadId: ThreadId,
  whenBusy: WhenBusy,
  draftKey: Schema.String,
  content: TurnContent,
  attachments: Schema.Array(AttachmentRef),
});

const StopArgs = Schema.Struct({
  threadId: ThreadId,
  clearQueue: Schema.Boolean,
  draftKey: Schema.Option(Schema.String),
});

/** The Commands of `step` made from `definition`. */
const commandsOf = (step: ComposerStep, definition: Command.Definition.Any) =>
  step.commands.filter(
    (command) => command.name === Command.nameOf(definition)
  );

/** The args of the first Command of `step` made from `definition`, read as `schema`. */
const argsOf = <S extends Schema.Top>(
  step: ComposerStep,
  definition: Command.Definition.Any,
  schema: S
): Option.Option<S["Type"]> =>
  Option.flatMap(Array.head(commandsOf(step, definition)), (command) =>
    Predicate.hasProperty(command, "args")
      ? Schema.decodeUnknownOption(Schema.toType(schema))(command.args)
      : Option.none()
  );

/** The launch a send from `model` mints, if any. */
const launchOf = (model: Model) =>
  argsOf(
    stepOn(model, Message.ClickedSend({ alternate: false })),
    PrepareLaunch,
    LaunchArgs
  );

/**
 * Types `value` into the scene's editor, the caret after it, as its input and selection report; the
 * parent hears the user typed.
 */
const typeWithCaret = (scene: ComposerScene, value: string): ComposerScene =>
  scene
    .type(editor, value)
    .emitted(ComposerEvents.Typed())
    .mounted(
      ComposerInput,
      Message.ChangedSelection({ start: value.length, end: value.length })
    );

/** The Runtime mode menu's trigger in the footer. */
const modeTrigger = Locator.attr("aria-label", "Runtime mode");

/**
 * Runs `steps` on a scene of the composer's popovers for `model`: the composer's own scene leaves
 * them to their lazily loaded chunk.
 */
const popoversOf = (
  model: Model,
  steps: (scene: HtmlScene.Steps<typeof PopoverComponent>) => void
): void => {
  Effect.runSync(
    Effect.scoped(
      Effect.gen(function* () {
        const scene = yield* HtmlScene.make(PopoverComponent, {
          composer: model,
        });

        steps(scene.expectMount(FocusPopoverInput()));
      })
    )
  );
};

/** The parent told the composer edits the draft at `key`. */
const toldKey = (key: string) =>
  ComposerEvents.ChangedDraftKey({ draftKey: Option.some(key) });

describe("the scratch overlay's composer (U-16)", () => {
  const firstMessage = composerOn(
    ComposerTarget.Scratch({ threadId: Option.none() })
  );

  const onScratch = composerOn(
    ComposerTarget.Scratch({ threadId: Option.some(threadId) })
  );

  /** The scratch thread with a run working, as its shell row says. */
  const running: Model = {
    ...onScratch,
    context: {
      ...onScratch.context,
      thread: Option.map(onScratch.context.thread, (row) => ({
        ...row,
        activity: "running" as const,
      })),
    },
  };

  const ref = {
    id: AttachmentId.make("att_7"),
    name: "screenshot.png",
    mimeType: "image/png",
    sizeBytes: 12,
    kind: "image" as const,
    sha256: "0".repeat(64),
  };

  /** The scratch draft naming a pasted screenshot. */
  const withScreenshot = (model: Model): Model => ({
    ...model,
    drafts: {
      scratch: { ...emptyDraft, text: "what is this?", attachments: [ref.id] },
    },
  });

  /** The attachments component holding the scratch draft's screenshot, ready to go. */
  const screenshotTray: Attachments.Model = {
    ...loadedAttachments,
    nextLocalId: 2,
    items: [
      {
        localId: "attachment-1",
        draftKey: "scratch",
        name: ref.name,
        mimeType: ref.mimeType,
        sizeBytes: ref.sizeBytes,
        isImage: true,
        file: Option.none(),
        previewUrl: Option.none(),
        pastedAt: Option.none(),
        pasteToRequestMs: Option.none(),
        attempts: 1,
        status: Attachments.AttachmentStatus.Ready({ ref }),
      },
    ],
  };

  it("launches its first message in the scratch project and stays in the overlay, with the model picked on it", () => {
    const picked = { provider: "opencode-go", modelId: "glm-5" };

    const typed = afterAll(firstMessage, [
      Message.PickedModel({ model: picked }),
      Message.ChangedDraft({ value: "what does fsync promise?" }),
    ]);

    assert.deepStrictEqual(
      launchOf(typed),
      Option.some({
        draftKey: "scratch",
        draftId: Option.none(),
        projectId: Option.none(),
        stay: true,
        model: picked,
        runtimeMode: "full-access" as const,
        content: {
          text: "what does fsync promise?",
          attachments: [],
          skillRefs: [],
        },
      })
    );
  });

  it("keeps its draft under its own key, apart from the page's thread", () => {
    const typed = stepOn(
      onScratch,
      Message.ChangedDraft({ value: "and on a rename?" })
    ).model;

    const onPage = inform(
      typed,
      contextFor(ComposerTarget.Thread({ threadId }))
    ).model;

    const shownAgain = inform(
      onPage,
      contextFor(ComposerTarget.Scratch({ threadId: Option.some(threadId) }))
    ).model;

    assert.deepStrictEqual(
      {
        scratch: Option.map(Record.get(typed.drafts, "scratch"), (d) => d.text),
        thread: Option.map(
          Record.get(typed.drafts, `thread:${threadId}`),
          (d) => d.text
        ),
        onPage: activeDraft(onPage).text,
        shownAgain: activeDraft(shownAgain).text,
      },
      {
        scratch: Option.some("and on a rename?"),
        thread: Option.none(),
        onPage: "",
        shownAgain: "and on a rename?",
      }
    );
  });

  it("sends to the scratch thread once it exists, queued while it runs or steering on the alternate key", () => {
    const typed = stepOn(
      running,
      Message.ChangedDraft({ value: "also check ext4" })
    ).model;

    const sendOf = (intent: "foreground" | "alternate") =>
      Option.map(
        argsOf(
          stepOn(typed, Message.PressedSubmitKey({ intent })),
          PrepareSend,
          SendArgs
        ),
        (send) => ({
          threadId: send.threadId,
          whenBusy: send.whenBusy,
          draftKey: send.draftKey,
        })
      );

    assert.deepStrictEqual(
      [sendOf("foreground"), sendOf("alternate")],
      [
        Option.some({
          threadId,
          whenBusy: "followUp" as const,
          draftKey: "scratch",
        }),
        Option.some({
          threadId,
          whenBusy: "steer" as const,
          draftKey: "scratch",
        }),
      ]
    );
  });

  it("stops the scratch thread's run from its Stop", () => {
    assert.deepStrictEqual(
      argsOf(
        stepOn(running, Message.ClickedStop({ clearQueue: false })),
        StopThread,
        StopArgs
      ),
      Option.some({
        threadId,
        clearQueue: false,
        draftKey: Option.some("scratch"),
      })
    );
  });

  it("carries the scratch draft's screenshot in its turn, and a refused turn comes back to the scratch draft with it", () => {
    const sent = stepOn(
      withScreenshot(onScratch),
      Message.ClickedSend({ alternate: false }),
      screenshotTray
    );

    const send = argsOf(sent, PrepareSend, SendArgs);

    const item = OutboxItem.Send({
      input: {
        threadId,
        input: {
          requestId: RequestId.make("req-7"),
          text: "what is this?",
          attachments: [ref.id],
          skillRefs: [],
        },
        whenBusy: "followUp",
      },
    });

    const restored = restoreScratchTurn(sent.model, item, [ref]);

    const actual = {
      content: Option.map(send, ({ content }) => content),
      refs: Option.map(send, ({ attachments }) => attachments),
      emptied: activeDraft(sent.model).text,
      text: Option.map(
        Record.get(restored.model.drafts, "scratch"),
        (draft) => draft.text
      ),
      draftNames: Option.map(
        Record.get(restored.model.drafts, "scratch"),
        (draft) => draft.attachments
      ),
      tray: restored.toAttachments,
      thread: Record.get(restored.model.drafts, `thread:${threadId}`),
    };

    const expected: typeof actual = {
      content: Option.some({
        text: "what is this?",
        attachments: [ref.id],
        skillRefs: [],
      }),
      refs: Option.some([ref]),
      emptied: "",
      text: Option.some("what is this?"),
      draftNames: Option.some([ref.id]),
      // The tray takes the screenshot back into the scratch draft, ready.
      tray: [
        AttachmentsMessage.RestoredAttachments({
          draftKey: "scratch",
          refs: [ref],
        }),
      ],
      thread: Option.none(),
    };

    assert.deepStrictEqual(actual, expected);
  });

  it("puts the keyboard back in the page's editor when the overlay opened from it closes, and only then", () => {
    const scratch = contextFor(
      ComposerTarget.Scratch({ threadId: Option.none() })
    );

    const page = contextFor(ComposerTarget.Thread({ threadId }));

    // Opened from the editor: once the page's editor is painted again, it takes the keyboard.
    composerStory({ ...onThread, focused: true }, (story) => {
      story
        .props(propsFor(scratch))
        .send(Message.ChangedContext())
        .emitted(toldKey("scratch"))
        .expectExact(HtmlCommand.Focus)
        .resolve(HtmlCommand.Focus, { found: true })
        .props(propsFor(page))
        .send(Message.ChangedContext())
        .emitted(toldKey(`thread:${threadId}`))
        .expectExact(HtmlCommand.WaitForPaint)
        .resolve(HtmlCommand.WaitForPaint, undefined)
        .expectExact(HtmlCommand.Focus)
        .resolve(HtmlCommand.Focus, { found: true })
        .check(({ pending }) => {
          // Nothing the composer started is still in flight.
          assert.lengthOf(pending, 0);
        });
    });

    // Opened from elsewhere: the keyboard stays where the user put it.
    composerStory({ ...onThread, focused: false }, (story) => {
      story
        .props(propsFor(scratch))
        .send(Message.ChangedContext())
        .emitted(toldKey("scratch"))
        .expectExact(HtmlCommand.Focus)
        .resolve(HtmlCommand.Focus, { found: true })
        .props(propsFor(page))
        .send(Message.ChangedContext())
        .emitted(toldKey(`thread:${threadId}`))
        .check(({ pending }) => {
          // Nothing the composer started is still in flight.
          assert.lengthOf(pending, 0);
        });
    });
  });

  it("launches the scratch thread with full access whatever mode was picked, and offers no other", () => {
    const typed = afterAll(firstMessage, [
      Message.PickedRuntimeMode({ mode: "approval-required" }),
      Message.ChangedDraft({ value: "what does fsync promise?" }),
    ]);

    // The overlay cannot answer approvals: the request card serves the routed page's thread.
    assert.deepStrictEqual(
      Option.map(launchOf(typed), ({ runtimeMode }) => runtimeMode),
      Option.some("full-access" as const)
    );
  });

  it("holds a second first message while the scratch thread's launch is being prepared", () => {
    const typed = stepOn(
      firstMessage,
      Message.ChangedDraft({ value: "what does fsync promise?" })
    ).model;

    const sent = stepOn(typed, Message.ClickedSend({ alternate: false })).model;

    const again = stepOn(
      stepOn(sent, Message.ChangedDraft({ value: "and fdatasync?" })).model,
      Message.ClickedSend({ alternate: false })
    );

    assert.deepStrictEqual(
      {
        launches: commandsOf(again, PrepareLaunch).length,
        kept: activeDraft(again.model).text,
        said: Option.isSome(shownNotice(again.model)),
      },
      { launches: 0, kept: "and fdatasync?", said: true }
    );
  });

  it.effect(
    "shows a failed Stop, withdraw or model change in the overlay, not on the thread's own page",
    () =>
      Effect.gen(function* () {
        const controls = new Set(
          [StopThread, WithdrawQueued, ConfigureThread].map((definition) =>
            Command.nameOf(definition)
          )
        );

        // Each control runs with the connection gone, so it fails.
        const failedFrom = (step: ComposerStep) =>
          Effect.gen(function* () {
            const command = Array.findFirst(step.commands, (each) =>
              controls.has(each.name)
            );

            const answer = yield* Option.match(
              Option.flatMap(command, (found) =>
                Option.fromNullishOr(
                  Predicate.hasProperty(found, "effect")
                    ? found.effect
                    : undefined
                )
              ),
              {
                onNone: () => Effect.die("no request"),
                onSome: (effect) => effect,
              }
            );

            return Predicate.isTagged(answer, "FailedRequest")
              ? Option.isSome(shownNotice(stepOn(step.model, answer).model))
              : false;
          });

        const stopped = yield* failedFrom(
          stepOn(running, Message.ClickedStop({ clearQueue: false }))
        );

        const withdrawn = yield* failedFrom(
          stepOn(
            running,
            Message.ClickedWithdraw({ submissionId: SubmissionId.make(4) })
          )
        );

        const configured = yield* failedFrom(
          stepOn(
            running,
            Message.PickedModel({
              model: { provider: "opencode-go", modelId: "glm-5" },
            })
          )
        );

        assert.deepStrictEqual(
          { stopped, withdrawn, configured },
          { stopped: true, withdrawn: true, configured: true }
        );
      }).pipe(
        Effect.provide(
          composerCommandLayers.pipe(
            Layer.provide(
              Layer.mergeAll(
                CairnConnection.layerDisconnected,
                KeyValueStore.layerMemory,
                Router.memory({ routes: AppRoute })
              )
            )
          )
        )
      )
  );

  it("closes an open menu on an Escape from anywhere in the box, so the overlay around it stays", () => {
    // Focus stays on a menu's trigger, outside the menu: the box takes the Escape (and keeps it
    // from the dialog) rather than the menu alone. The docked box is the same card.
    composerScene(
      { ...onThread, popover: Option.some(Popover.RuntimeMode()) },
      (scene) => {
        mountsRunning(scene)
          .expect(modeTrigger)
          .toHaveAttribute("aria-expanded", "true")
          .keydown(Locator.attr("data-slot", "composer-shell"), "Escape")
          .expectHandled()
          .expect(modeTrigger)
          .toHaveAttribute("aria-expanded", "false")
          .check(({ pending }) => {
            // Nothing the composer started is still in flight.
            assert.lengthOf(pending, 0);
          });
      }
    );
  });

  it("opens its menus above the box, at the overlay's foot", () => {
    assert.deepStrictEqual(
      [
        popoverSide(firstMessage),
        popoverSide(onScratch),
        popoverSide(composerOn(ComposerTarget.Home())),
      ],
      ["top", "top", "bottom"]
    );
  });
});

describe("the new-thread hero", () => {
  const draftId = "019a0000-0000-7000-8000-000000000b02";

  it("asks what to build in the project and offers the project picker", () => {
    composerScene(composerOn(ComposerTarget.Draft({ draftId })), (scene) => {
      mountsRunning(scene, true)
        .expect(Locator.testId("hero-headline"))
        .toHaveText(/What should we build/u)
        .expect(Locator.testId("hero-project-trigger"))
        .toHaveText("cairn")
        .expect(Locator.testId("hero-start-without-project"))
        .toExist()
        .expect(Locator.testId("composer-context-strip"))
        .toHaveText(/Current checkout/u)
        .click(Locator.testId("hero-project-trigger"))
        .expect(Locator.testId("hero-project-trigger"))
        .toHaveAttribute("aria-expanded", "true")
        .check(({ pending }) => {
          // Nothing the composer started is still in flight.
          assert.lengthOf(pending, 0);
        });
    });

    // The picker it opens, drawn by the popovers' own chunk.
    popoversOf(
      {
        ...composerOn(ComposerTarget.Draft({ draftId })),
        popover: Option.some(
          Popover.Project({ query: "", highlighted: Option.none() })
        ),
      },
      (scene) => {
        scene
          .expect(Locator.testId("hero-project-list"))
          .toHaveText(/Add project/u);
      }
    );
  });

  it("keeps the menu drawer's list within the room above the box, measured on the page (U-21)", () => {
    // Box 200 px below the scroller's top, unscrolled: 200 px of room.
    assert.strictEqual(
      drawerRoomOf({ scrollerTop: 56, scrollTop: 0, boxTop: 256 }),
      200
    );
    // Scrolled 120 px: the room is still counted from the top a scroll reaches.
    assert.strictEqual(
      drawerRoomOf({ scrollerTop: 56, scrollTop: 120, boxTop: 136.6 }),
      200
    );
    assert.strictEqual(
      drawerRoomOf({ scrollerTop: 56, scrollTop: 0, boxTop: 40 }),
      0
    );

    composerScene(composerOn(ComposerTarget.Draft({ draftId })), (scene) => {
      typeWithCaret(mountsRunning(scene, true), "/")
        .expect(menu)
        .toExist()
        // At most 18rem, at most the room less a margin, so its top never meets the page's top
        // edge; at least one whole row (a touch row and the list's padding), however little room.
        .expect(Locator.attr("data-chat-composer-stack"))
        .toHaveAttribute(
          "class",
          /\[&_\[data-slot=command-list\]\]:max-h-\[max\(calc\(var\(--hit-target\)_\+_2_\*_var\(--space-1-5\)\),min\(18rem,calc\(var\(--hero-drawer-room,18rem\)_-_var\(--space-3\)\)\)\)\]/u
        );
    });
  });

  it("keeps the headline drawn behind a menu's drawer (U-21; the user, 2026-11-10)", () => {
    const headline = Locator.attr("data-hero-headline-block");

    const visible = Locator.and(
      headline,
      Locator.not(Locator.className("invisible"))
    );

    composerScene(composerOn(ComposerTarget.Draft({ draftId })), (scene) => {
      typeWithCaret(
        typeWithCaret(mountsRunning(scene, true).expect(visible).toExist(), "/")
          .expect(menu)
          .toExist()
          // The drawer lies over the headline; the headline is not hidden for it.
          .expect(visible)
          .toExist()
          .expect(headline)
          .toHaveText(/What should we build/u),
        ""
      )
        .expect(menu)
        .toBeAbsent()
        .expect(visible)
        .toExist()
        .check(({ pending }) => {
          // Nothing the composer started is still in flight.
          assert.lengthOf(pending, 0);
        });
    });
  });

  it("launches a draft whose project was removed in the hero's default project, not the scratch project", () => {
    const myr = ProjectShell.make({
      ...project,
      id: ProjectId.make("prj_myr"),
      title: "myr",
      workspaceRoot: "/home/user/myr",
    });

    const target = ComposerTarget.Draft({ draftId });

    const picked = pickDraftProject(
      inform(composerOn(target), {
        ...contextFor(target),
        projects: [project, myr],
      }).model,
      draftId,
      myr.id
    );

    assert.deepStrictEqual(
      Option.map(draftProject(picked), ({ id }) => id),
      Option.some(myr.id)
    );

    // myr is removed from its menu: the shell no longer holds it.
    const removed = inform(picked, {
      ...contextFor(target),
      projects: [project],
    }).model;

    assert.deepStrictEqual(
      Option.map(draftProject(removed), ({ id }) => id),
      Option.some(project.id)
    );

    const typed = stepOn(removed, Message.ChangedDraft({ value: "go" })).model;

    assert.deepStrictEqual(
      Option.map(launchOf(typed), ({ projectId }) => projectId),
      Option.some(Option.some(project.id))
    );
  });

  it("asks for a project first when there is none", () => {
    const empty: Model = {
      ...composerOn(ComposerTarget.Draft({ draftId })),
      context: {
        ...contextFor(ComposerTarget.Draft({ draftId })),
        projects: [],
      },
    };

    composerScene(empty, (scene) => {
      scene
        .expect(Locator.testId("hero-no-projects"))
        .toHaveText(/What should we work on\?/u)
        .expect(editor)
        .toBeAbsent()
        .click(Locator.testId("hero-add-project"))
        .emitted(ComposerEvents.RequestedAddProject())
        .check(({ pending }) => {
          // Nothing the composer started is still in flight.
          assert.lengthOf(pending, 0);
        });
    });
  });
});

describe("the model picker and the keyboard", () => {
  // The catalog with GLM 5 unavailable (no key for its provider).
  const withUnavailable: Model = {
    ...onThread,
    catalog: Option.some({
      ...catalog,
      models: catalog.models.map((listing) =>
        listing.modelId === "glm-5" ? { ...listing, available: false } : listing
      ),
    }),
  };

  const openPicker = Message.OpenedPopover({
    popover: Popover.ModelPicker({
      query: "",
      highlighted: Option.none(),
      provider: Option.none(),
    }),
  });

  it("puts the keyboard in the search field when a picker opens", () => {
    const opened = stepOn(onThread, openPicker).model;

    Effect.runSync(
      Effect.scoped(
        Effect.gen(function* () {
          const scene = yield* HtmlScene.make(PopoverComponent, {
            composer: opened,
          });

          scene
            .expect(Locator.testId("composer-popover-search"))
            .toExist()
            .expectMount(FocusPopoverInput());
          assert.lengthOf(scene.pending, 0);
        })
      )
    );
  });

  it("never lists or picks an unavailable model", () => {
    const opened = stepOn(withUnavailable, openPicker).model;

    assert.deepStrictEqual(
      pickerRows(opened).map((listing) => listing.modelId),
      ["kimi-k3"]
    );

    const picked = stepOn(
      opened,
      Message.PickedModel({
        model: { provider: "opencode-go", modelId: "glm-5" },
      })
    ).model;

    assert.strictEqual(picked, opened);
  });
});
