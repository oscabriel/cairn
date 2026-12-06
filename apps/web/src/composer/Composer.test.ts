// The composer's editor and footer: the `/`, `@` and `$` menus its typing opens, the thread's
// prompt history, pointer moves that leave the Model alone, the footer's fold at narrow widths, and
// the model pill with its picker's provider rail. Slices of the composer's other behaviour live
// beside it: drafts (`ComposerDrafts.test.ts`), sends (`ComposerSends.test.ts`), and the scratch
// overlay and the hero (`ComposerScratch.test.ts`).

import { ProjectId } from "@cairn/protocol/Ids";
import { ProjectShell } from "@cairn/protocol/Shell";
import { ConversationView } from "@cairn/protocol/Thread";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Option, Schema } from "effect";
import { Subscription } from "effect/ui";
import { HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import { parseAppRoute } from "../Route.ts";
import { SearchEntries } from "./Command.ts";
import {
  afterAll,
  catalog,
  composerOn,
  composerScene,
  contextFor,
  mountsRunning,
  project,
  stepOn,
  threadId,
} from "./ComposerFixtures.ts";
import type { ComposerScene } from "./ComposerFixtures.ts";
import { composerContext } from "./Context.ts";
import { activeDraft } from "./Drafts.ts";
import { ComposerInput } from "./Editor.ts";
import { MeasureFooter } from "./Footer.ts";
import { ComposerEvents, Message } from "./Message.ts";
import { ComposerTarget, Popover } from "./Model.ts";
import type { Model } from "./Model.ts";
import { FocusPopoverInput, pickerRows, PopoverComponent } from "./Popovers.ts";
import { menuContents } from "./TriggerMenu.ts";
import { contextChanged, inform, pickDraftProject } from "./Update.ts";

const editor = Locator.testId("composer-editor");

const menu = Locator.testId("composer-menu");

/** Elements carrying the attribute `name`, equal to `value` when one is given. */
const marked = (name: string, value?: string) => Locator.attr(name, value);

const onThread = composerOn(ComposerTarget.Thread({ threadId }));

/** A scene of the composer at `model`, its box's Mounts running. */
const sceneOn = (model: Model, steps: (scene: ComposerScene) => void) => {
  composerScene(model, (scene) => {
    steps(mountsRunning(scene));
  });
};

/**
 * Typing `value` with the caret after it, as the editor's input and selection events report it; the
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

/** The key of the `@` search's debounce for `query` in `projectId`. */
const pathSearchKey = (projectId: ProjectId, query: string) =>
  Subscription.keyOf("composer/path-search", [projectId, query]);

/** An @ search answer for `src` in `projectId`, listing one file. */
const srcAnswer = (projectId: ProjectId, path: string) =>
  Message.SucceededPathSearch({
    projectId,
    query: "src",
    result: { entries: [{ path, kind: "file" }], truncated: false },
  });

/** The model picker as the pill opens it. */
const modelPicker = Popover.ModelPicker({
  query: "",
  highlighted: Option.none(),
  provider: Option.none(),
});

/** Runs `steps` on a scene of the composer's popover, drawn for `composer`. */
const popoverScene = (
  composer: Model,
  steps: (scene: HtmlScene.Steps<typeof PopoverComponent>) => void
) => {
  Effect.runSync(
    Effect.scoped(
      Effect.gen(function* () {
        const scene = yield* HtmlScene.make(PopoverComponent, { composer });

        steps(scene.expectMount(FocusPopoverInput()));
      })
    )
  );
};

describe("composer triggers", () => {
  it("opens the command menu for a slash at the start of a line", () => {
    sceneOn(onThread, (scene) => {
      typeWithCaret(scene, "/")
        .expect(menu)
        .toHaveAttribute("data-trigger", "slash-command")
        .expect(Locator.text("/model"))
        .toExist()
        .expect(Locator.text("/skill:review"))
        .toExist()
        .expect(editor)
        .toHaveAttribute("aria-expanded", "true");

      assert.lengthOf(scene.pending, 0);
    });
  });

  it("keeps a path like /tmp/x out of the menu", () => {
    sceneOn(onThread, (scene) => {
      typeWithCaret(scene, "/tmp/x")
        .expect(menu)
        .toBeAbsent()
        .expect(editor)
        .toHaveAttribute("aria-expanded", "false");

      assert.lengthOf(scene.pending, 0);
    });
  });

  it("searches the project's files for @src after the debounce and lists the results", () => {
    sceneOn(onThread, (scene) => {
      typeWithCaret(scene, "see @src")
        .expect(menu)
        .toHaveAttribute("data-trigger", "path")
        .expect(Locator.text("Searching workspace files..."))
        .toExist()
        .subscription(
          pathSearchKey(project.id, "src"),
          Message.ElapsedPathSearchDebounce({
            projectId: project.id,
            query: "src",
          })
        )
        .resolve(
          SearchEntries,
          Message.SucceededPathSearch({
            projectId: project.id,
            query: "src",
            result: {
              entries: [
                { path: "src/main.ts", kind: "file" },
                { path: "src/lib", kind: "directory" },
              ],
              truncated: false,
            },
          })
        )
        .expect(Locator.text("src/main.ts"))
        .toExist()
        .expect(Locator.text("src/lib"))
        .toExist();

      assert.lengthOf(scene.pending, 0);
    });
  });

  it("stops searching when the search fails, says why, and asks again when typed again", () => {
    sceneOn(onThread, (scene) => {
      const failed = typeWithCaret(scene, "see @src")
        .subscription(
          pathSearchKey(project.id, "src"),
          Message.ElapsedPathSearchDebounce({
            projectId: project.id,
            query: "src",
          })
        )
        .resolve(
          SearchEntries,
          Message.FailedPathSearch({
            projectId: project.id,
            query: "src",
            message: "The workspace could not be searched.",
          })
        )
        .expect(Locator.text("Searching workspace files..."))
        .toBeAbsent()
        .expect(Locator.text("The workspace could not be searched."))
        .toExist();

      typeWithCaret(failed, "see @src")
        .expect(Locator.text("Searching workspace files..."))
        .toExist();

      assert.lengthOf(scene.pending, 0);
    });
  });

  it("applies an @ search answer only for the target project, and does not spin without one", () => {
    const draftId = "019a0000-0000-7000-8000-000000000b08";
    const target = ComposerTarget.Draft({ draftId });

    const other = ProjectShell.make({
      ...project,
      id: ProjectId.make("prj_other"),
      title: "other",
      workspaceRoot: "/home/user/other",
    });

    const base = inform(composerOn(target), {
      ...contextFor(target),
      projects: [project, other],
    }).model;

    const typed = [
      Message.ChangedDraft({ value: "see @src" }),
      Message.ChangedSelection({ start: 8, end: 8 }),
    ];

    const steps = [
      ...typed,
      Message.ElapsedPathSearchDebounce({
        projectId: project.id,
        query: "src",
      }),
      Message.PickedProject({ projectId: other.id }),
      Message.ElapsedPathSearchDebounce({ projectId: other.id, query: "src" }),
      srcAnswer(project.id, "src/first.ts"),
      srcAnswer(other.id, "src/second.ts"),
    ];

    const answered = afterAll(
      pickDraftProject(base, draftId, project.id),
      steps
    );

    assert.deepStrictEqual(
      Option.map(menuContents(answered), (contents) =>
        contents.items.map((item) => item.description)
      ),
      Option.some(["src/second.ts"]),
      "the menu lists the picked project's files"
    );

    // A draft whose project is gone falls back to the default project, so only a shell with no
    // project at all leaves it with none.
    const orphaned = afterAll(
      pickDraftProject(
        inform(composerOn(target), { ...contextFor(target), projects: [] })
          .model,
        draftId,
        ProjectId.make("prj_gone")
      ),
      typed
    );

    assert.deepStrictEqual(
      Option.map(menuContents(orphaned), ({ error, loading }) => ({
        loading,
        error,
      })),
      Option.some({
        loading: false,
        error: Option.some("Choose a project to search its files."),
      }),
      "a draft with no project shows no endless search"
    );
  });

  it("inserts the picked file as a markdown link", () => {
    const searched = afterAll(onThread, [
      Message.ChangedDraft({ value: "see @src" }),
      Message.ChangedSelection({ start: 8, end: 8 }),
      srcAnswer(project.id, "src/main.ts"),
    ]);

    const picked = stepOn(
      searched,
      Message.PressedMenuKey({ key: "Enter" })
    ).model;

    assert.strictEqual(activeDraft(picked).text, "see [main.ts](src/main.ts) ");
    assert.isTrue(Option.isNone(picked.triggerMenu));
  });

  it("lists skills under $", () => {
    sceneOn(onThread, (scene) => {
      typeWithCaret(scene, "use $")
        .expect(menu)
        .toHaveAttribute("data-trigger", "skill")
        .expect(Locator.text("$review"))
        .toExist()
        .expect(Locator.text("$deploy"))
        .toExist();

      assert.lengthOf(scene.pending, 0);
    });
  });

  it("closes a menu on Escape until the caret leaves the trigger", () => {
    const opened = afterAll(onThread, [
      Message.ChangedDraft({ value: "/" }),
      Message.ChangedSelection({ start: 1, end: 1 }),
    ]);

    const dismissed = stepOn(
      opened,
      Message.PressedMenuKey({ key: "Escape" })
    ).model;

    const typedOn = afterAll(dismissed, [
      Message.ChangedDraft({ value: "/m" }),
      Message.ChangedSelection({ start: 2, end: 2 }),
    ]);

    assert.isTrue(Option.isSome(opened.triggerMenu));
    assert.isTrue(Option.isNone(dismissed.triggerMenu));
    assert.isTrue(Option.isNone(typedOn.triggerMenu));
  });
});

/**
 * The footer's one measured block, the runtime mode, at host widths around its fold: the model pill
 * 120 px, the mode 139.78 px wide and 63 px icon-only, a 4 px gap. The pill names the model and its
 * thinking level, so there is no thinking block and no overflow button to fold into.
 */
const footerStates: ReadonlyArray<{
  readonly host: number;
  readonly mode: "full" | "icon";
}> = [
  { host: 634, mode: "full" },
  { host: 264, mode: "full" },
  { host: 200, mode: "icon" },
  // Too tight even for the glyph: the layout would hide the mode, but there is nowhere to fold it
  // into, so it stays drawn as its glyph and the pill truncates instead.
  { host: 150, mode: "icon" },
];

const block = (name: string) => marked("data-resting-block", name);

/** A thread's view: the user's prompt, the answer, and `live` streaming. */
const viewWith = (live: string) =>
  Schema.decodeSync(ConversationView)({
    conversation: { id: 1 },
    entries: [
      {
        id: 1,
        conversationId: 1,
        kind: "cairn.user",
        data: { from: "owner@loopback", attachments: [] },
        model: [
          {
            role: "user",
            content: [{ type: "text", text: "fix the tests" }],
            timestamp: 1,
          },
        ],
      },
      {
        id: 2,
        conversationId: 1,
        kind: "pi.assistant",
        model: [
          { role: "assistant", content: [{ type: "text", text: "Done." }] },
        ],
      },
      {
        // A brain input: a subagent's question, which the user never typed.
        id: 3,
        conversationId: 1,
        kind: "pi.user",
        model: [
          {
            role: "user",
            content: [
              {
                type: "text",
                text: 'Subagent "Probe" asks: which port?\nAnswer with subagent_reply, or escalate it to the user.',
              },
            ],
            timestamp: 3,
          },
        ],
      },
    ],
    docs: { "pi.live": { generation: live } },
  });

const contextOf = (conversation: ConversationView) =>
  composerContext({
    route: parseAppRoute(`/t/${threadId}`),
    epoch: 1,
    hasClient: true,
    live: true,
    shell: Option.none(),
    threadView: Option.some(conversation),
    defaults: Option.none(),
    scratch: Option.none(),
  });

describe("prompt history", () => {
  it("recalls the user's own prompt from the thread's view with the up arrow, not a brain input after it", () => {
    const informed = inform(onThread, contextOf(viewWith(""))).model;

    const recalled = stepOn(
      informed,
      Message.PressedHistoryKey({ direction: "backward" })
    ).model;

    assert.strictEqual(activeDraft(recalled).text, "fix the tests");
  });

  it("ignores a streamed token, which changes the view but not the prompts or the queue", () => {
    const before = viewWith("I'll");
    const informed = inform(onThread, contextOf(before)).model;

    const streamed = {
      ...before,
      docs: { ...before.docs, "pi.live": { generation: "I'll start" } },
    };

    assert.isFalse(contextChanged(informed, contextOf(streamed)));
  });
});

describe("pointer highlights", () => {
  it("keep the same Model while the pointer moves over the highlighted picker row", () => {
    const opened = stepOn(
      onThread,
      Message.OpenedPopover({ popover: modelPicker })
    ).model;

    const highlighted = stepOn(
      opened,
      Message.MovedPopoverHighlight({ id: "opencode-go/small" })
    ).model;

    const sameRow = stepOn(
      highlighted,
      Message.MovedPopoverHighlight({ id: "opencode-go/small" })
    ).model;

    const nextRow = stepOn(
      highlighted,
      Message.MovedPopoverHighlight({ id: "opencode-go/large" })
    ).model;

    assert.isTrue(Option.isSome(opened.popover));
    assert.notStrictEqual(highlighted, opened);
    assert.strictEqual(sameRow, highlighted);
    assert.notStrictEqual(nextRow, highlighted);
  });

  it("keep the same Model while the pointer moves over the highlighted menu item", () => {
    const opened = afterAll(onThread, [
      Message.ChangedDraft({ value: "/" }),
      Message.ChangedSelection({ start: 1, end: 1 }),
    ]);

    const highlighted = stepOn(
      opened,
      Message.HighlightedMenuItem({ id: "/model" })
    ).model;

    const sameItem = stepOn(
      highlighted,
      Message.HighlightedMenuItem({ id: "/model" })
    ).model;

    assert.isTrue(Option.isSome(opened.triggerMenu));
    assert.notStrictEqual(highlighted, opened);
    assert.strictEqual(sameItem, highlighted);
  });
});

describe("composer footer folding", () => {
  it.each(footerStates)(
    "draws the mode $mode in a $host px host, and no thinking block or overflow",
    ({ host, mode }) => {
      sceneOn(onThread, (scene) => {
        scene
          .mounted(
            MeasureFooter,
            Message.MeasuredFooter({
              width: 390,
              hostWidth: host,
              measurement: {
                gap: 4,
                naturalFixedWidth: 120,
                minimumFixedWidth: 52,
                blockWidths: [139.78],
                iconOnlyBlockWidths: Option.some([63]),
                overflowWidth: 0,
              },
            })
          )
          .expect(block("mode"))
          .toHaveAttributes({
            "data-composer-block-icon-only": String(mode === "icon"),
            "data-composer-block-hidden": "false",
          })
          .expect(block("traits"))
          .toBeAbsent()
          .expect(marked("data-resting-controls-overflow"))
          .toBeAbsent();

        assert.lengthOf(scene.pending, 0);
      });
    }
  );
});

const pill = marked("data-chat-provider-model-picker");

describe("composer model pill", () => {
  it("names the model shortly with its thinking level, and its picker offers the levels", () => {
    sceneOn(onThread, (scene) => {
      scene
        .expect(marked("data-chat-provider-model-picker-label"))
        .toHaveText("kimi-k3 · Medium")
        .expect(pill)
        .toHaveAttribute("title", "Kimi K3")
        .click(pill);

      assert.lengthOf(scene.pending, 0);
    });

    // The picker is the popovers' own chunk: drawn for the composer the pill opened it on.
    popoverScene(
      stepOn(onThread, Message.OpenedPopover({ popover: modelPicker })).model,
      (scene) => {
        const thinking = Locator.testId("composer-model-thinking");

        scene
          .expect(Locator.inside(thinking, Locator.text("High")))
          .toExist()
          .expect(Locator.inside(thinking, marked("aria-pressed", "true")))
          .toHaveText("Medium");
      }
    );
  });
});

/** `model` with the model picker open, as the pill opens it. */
const openPicker = (model: Model) =>
  stepOn(model, Message.OpenedPopover({ popover: modelPicker })).model;

describe("the model picker's provider rail", () => {
  // The fixture catalog with a second provider: the bridge's Claude models.
  const twoProviders = {
    ...onThread,
    catalog: Option.some({
      ...catalog,
      models: [
        ...catalog.models,
        {
          provider: "claude-bridge",
          modelId: "claude-opus-5-5",
          name: "Claude Opus 5.5",
          thinkingLevels: ["off", "low", "medium", "high"] as const,
          acceptsImages: true,
          contextWindow: Option.none(),
          available: true,
        },
      ],
    }),
  };

  it("opens on the current model's provider and lists only its models", () => {
    assert.deepStrictEqual(
      pickerRows(openPicker(twoProviders)).map((listing) => listing.modelId),
      ["kimi-k3", "glm-5"]
    );
  });

  it("shows another provider's models when it is picked on the rail", () => {
    const picked = stepOn(
      openPicker(twoProviders),
      Message.PickedPickerProvider({ provider: "claude-bridge" })
    ).model;

    assert.deepStrictEqual(
      pickerRows(picked).map((listing) => listing.modelId),
      ["claude-opus-5-5"]
    );
  });

  it("searches every provider, whatever the rail shows", () => {
    const searched = afterAll(openPicker(twoProviders), [
      Message.PickedPickerProvider({ provider: "claude-bridge" }),
      Message.ChangedPopoverQuery({ query: "k" }),
    ]);

    assert.include(
      pickerRows(searched).map((listing) => listing.modelId),
      "kimi-k3"
    );
  });

  it("draws one rail button per provider with its mark, and the pill takes the model's mark", () => {
    sceneOn(twoProviders, (scene) => {
      scene
        .expect(Locator.inside(pill, marked("data-provider-mark", "opencode")))
        .toExist()
        .click(pill);

      assert.lengthOf(scene.pending, 0);
    });

    popoverScene(openPicker(twoProviders), (scene) => {
      const bridge = marked("data-model-picker-provider", "claude-bridge");

      scene
        .expect(marked("data-model-picker-provider", "opencode-go"))
        .toHaveAttribute("aria-pressed", "true")
        .expect(Locator.inside(bridge, marked("data-provider-mark", "claude")))
        .toExist()
        .expect(bridge)
        .toHaveAttribute("aria-label", "Claude");
    });
  });
});
