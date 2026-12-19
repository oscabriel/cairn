import { ThreadId } from "@cairn/domain/Ids";
import { shellSidebarOf } from "@cairn/domain/views/ShellSidebarView";
import { afterEach, assert, describe, it } from "@effect/vitest";
import { Effect, Fiber, Layer, Option, Stream } from "effect";
import { KeyValueStore } from "effect/persistence";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { MenuEvents, Menu as KitMenu } from "effect/ui/kit";
import { Locator, Scene } from "effect/ui/testing";

import {
  ClientSettings,
  DEFAULT_SETTINGS,
} from "../src/domain/ClientSettings.ts";
import { Route } from "../src/domain/Route.ts";
import { ShellFrameNoDeps } from "../src/features/shell/ShellFrame.ts";
import { ComposerNoDeps } from "../src/features/thread/Composer.ts";
import {
  focusOpenedComposer,
  openingFocus,
  pasteAtEnd,
  strayPasteOf,
  strayPastes,
  takesOpeningFocus,
} from "../src/features/thread/ComposerFocus.ts";
import { ComposerCollapseSetting } from "../src/features/thread/ComposerFooter.ts";
import { HeaderAction } from "../src/features/thread/ThreadHeader.ts";
import {
  recallThread,
  rememberedOf,
  rememberThread,
  ThreadMemory,
} from "../src/features/thread/ThreadMemory.ts";
import type { RememberedThread } from "../src/features/thread/ThreadMemory.ts";
import {
  composerSelector,
  linkedStripSelector,
  PasteIntoComposer,
  ThreadViewMessage,
  ThreadViewNoDeps,
} from "../src/features/thread/ThreadView.ts";
import { deriveFromItems } from "../src/features/thread/TranscriptModel.ts";
import type { DeriveContext } from "../src/features/thread/TranscriptModel.ts";
import { SaveClientSettings } from "../src/queries/ClientCommands.ts";
import {
  applyEvent,
  emptyTranscript,
  NO_LIVE_TEXT,
} from "../src/queries/TranscriptState.ts";
import type { TranscriptItem } from "../src/queries/TranscriptWire.ts";
import { Message } from "../src/timeline/list/Message.ts";
import { init as listInit, Place } from "../src/timeline/list/Model.ts";
import { bindList, ROW_KEY, ObserveList } from "../src/timeline/list/Place.ts";
import {
  BRAIN_A,
  detailOf,
  NO_GOAL,
  PROJECT,
  THREAD,
  threadRecord,
  viewOf,
} from "./Fixtures.ts";

const STARTED = 1_765_000_000_000;

const OTHER = ThreadId.make("thread-orchard");

const item = (
  entryId: number,
  role: TranscriptItem["role"],
  content: TranscriptItem["content"]
): TranscriptItem => ({
  offset: entryId,
  entryId,
  kind: role === "user" ? "cairn.user" : "message",
  role,
  from: role === "user" ? "user" : null,
  content,
  data: null,
  truncated: false,
});

const ITEMS: ReadonlyArray<TranscriptItem> = [
  item(1, "user", [
    { role: "user", content: "Plan the raised beds", timestamp: STARTED },
  ]),
  item(2, "assistant", [
    {
      role: "assistant",
      stopReason: "toolUse",
      timestamp: STARTED + 1000,
      content: [
        { type: "text", text: "Reading the plot notes first." },
        {
          type: "toolCall",
          id: "call-read",
          name: "read_file",
          arguments: { path: "notes/plot.md" },
        },
      ],
    },
  ]),
  item(3, "tool_result", [
    {
      role: "toolResult",
      toolCallId: "call-read",
      toolName: "read_file",
      content: [{ type: "text", text: "south fence, 4m" }],
      isError: false,
    },
  ]),
  item(4, "assistant", [
    {
      role: "assistant",
      stopReason: "stop",
      timestamp: STARTED + 5000,
      content: [{ type: "text", text: "Three beds along the south fence." }],
    },
  ]),
];

const transcript = (threadId: ThreadId) =>
  applyEvent(emptyTranscript({ brainId: BRAIN_A, threadId }), {
    _tag: "Snapshot",
    window: { entriesOffset: 0, activeEntries: ITEMS.length, items: ITEMS },
  });

const propsOf = (threadId: ThreadId) =>
  ({
    brainId: BRAIN_A,
    threadId,
    sendShortcut: "enter",
    followUp: "queue",
    timestampFormat: "relative",
    toolVisibility: "showAll",
    panel: "none",
    keyboardScope: "page",
    overlayActive: false,
    isProjectThread: false,
    projectRoot: Option.none(),
  }) as const;

const opened = (
  threadId: ThreadId,
  toolVisibility: "showAll" | "zen" = "showAll"
) =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(ThreadViewNoDeps, {
      ...propsOf(threadId),
      toolVisibility,
    });

    return s
      .loaded("detail", detailOf(threadRecord()))
      .loaded("goal", NO_GOAL)
      .keepPending("sidebar")
      .loaded("transcript", transcript(threadId))
      .expectMount(ObserveList({ id: `transcript-${threadId}` }));
  });

const keyStarting = (
  keys: ReadonlyArray<string>,
  name: string
): Option.Option<string> =>
  Option.fromUndefinedOr(keys.find((key) => key.startsWith(`${name}:`)));

const fold = Locator.attr("data-slot", "turn-fold");

const workItem = Locator.text("Reading the plot notes first.");

const AFTER_SCROLL: RememberedThread = {
  place: Place.Row({ key: "entry:1", offset: -40 }),
  expandedTurns: ["fold:entry:1"],
  expandedGroups: [],
  expandedItems: [],
  expandedMessages: [],
  wrapped: [],
  findQuery: "",
};

describe("a thread opened again", () => {
  it.effect(
    "reopens with its fold expanded and at the place it was left, after another thread was open",
    () =>
      Effect.gen(function* () {
        const first = yield* opened(THREAD);
        const recall = keyStarting(first.subscriptions, "thread-recall");

        assert.isTrue(Option.isSome(recall));
        assert.isTrue(
          Option.isNone(keyStarting(first.subscriptions, "thread-remember"))
        );

        first
          .subscription(
            Option.getOrElse(recall, () => ""),
            ThreadViewMessage.Restored({ remembered: Option.none() })
          )
          .click(fold)
          .expect(workItem)
          .toExist()
          .mounted(
            ObserveList({ id: `transcript-${THREAD}` }),
            Message.Scrolled({
              scrollTop: 120,
              viewportHeight: 600,
              place: Place.Row({ key: "entry:1", offset: -40.4 }),
              byUser: true,
              jumpSeq: 0,
            })
          );

        assert.isTrue(
          Option.isNone(keyStarting(first.subscriptions, "thread-remember"))
        );

        first.mounted(
          ObserveList({ id: `transcript-${THREAD}` }),
          Message.SettledScroll()
        );

        const writes = rememberThread(BRAIN_A, THREAD, AFTER_SCROLL);

        assert.include(first.subscriptions, writes.key);

        const memory = yield* ThreadMemory;

        yield* Stream.runDrain(writes.stream);

        const other = yield* opened(OTHER);

        other.subscription(
          Option.getOrElse(
            keyStarting(other.subscriptions, "thread-recall"),
            () => ""
          ),
          ThreadViewMessage.Restored({ remembered: Option.none() })
        );
        yield* Stream.runDrain(
          rememberThread(
            BRAIN_A,
            OTHER,
            rememberedOf({
              list: listInit(`transcript-${OTHER}`),
              expandedTurns: [],
              expandedGroups: [],
              expandedItems: [],
              expandedMessages: [],
              wrapped: [],
              findOpen: false,
              findQuery: "",
            })
          ).stream
        );

        const restored = yield* Stream.runHead(
          recallThread(BRAIN_A, THREAD, (remembered) =>
            ThreadViewMessage.Restored({ remembered })
          ).stream
        );

        assert.deepStrictEqual(
          yield* memory.recall(BRAIN_A, THREAD),
          Option.some(AFTER_SCROLL)
        );

        const again = yield* opened(THREAD);

        again
          .expect(workItem)
          .toBeAbsent()
          .subscription(
            Option.getOrElse(
              keyStarting(again.subscriptions, "thread-recall"),
              () => ""
            ),
            Option.getOrElse(restored, () => ThreadViewMessage.Ignored())
          )
          .expect(workItem)
          .toExist()
          .expect(HtmlLocator.role("list", { name: "Transcript" }))
          .toHaveAttributes({
            "data-place-key": "entry:1",
            "data-place-offset": "-40",
            "data-jump-seq": "1",
            "data-following": "false",
          })
          .expect(Locator.attr("aria-label", "Scroll to end"))
          .toExist();
      }).pipe(Effect.provide(ThreadMemory.layer))
  );

  it.effect("opens at the end when nothing was remembered for it", () =>
    Effect.gen(function* () {
      const s = yield* opened(THREAD);

      s.subscription(
        Option.getOrElse(
          keyStarting(s.subscriptions, "thread-recall"),
          () => ""
        ),
        ThreadViewMessage.Restored({ remembered: Option.none() })
      )
        .expect(HtmlLocator.role("list", { name: "Transcript" }))
        .toHaveAttribute("data-place-key", false)
        .expect(Locator.attr("aria-label", "Scroll to end"))
        .toBeAbsent();

      assert.isTrue(
        Option.isSome(keyStarting(s.subscriptions, "thread-remember"))
      );
    })
  );

  it.effect(
    "opens at the end and follows it when the remembered row is no longer in the transcript",
    () =>
      Effect.gen(function* () {
        const s = yield* opened(THREAD);

        s.subscription(
          Option.getOrElse(
            keyStarting(s.subscriptions, "thread-recall"),
            () => ""
          ),
          ThreadViewMessage.Restored({
            remembered: Option.some({
              ...AFTER_SCROLL,
              place: Place.Row({ key: "live:gone", offset: -40 }),
            }),
          })
        )
          .expect(HtmlLocator.role("list", { name: "Transcript" }))
          .toHaveAttributes({
            "data-place-key": false,
            "data-jump-seq": false,
            "data-following": "true",
          })
          .expect(Locator.attr("aria-label", "Scroll to end"))
          .toBeAbsent()
          .expect(workItem)
          .toExist();
      })
  );

  it.effect(
    "lands on the remembered row once a transcript that was still loading arrives",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(ThreadViewNoDeps, propsOf(THREAD));

        s.loaded("detail", detailOf(threadRecord()))
          .loaded("goal", NO_GOAL)
          .keepPending("sidebar")
          .keepPending("transcript")
          .subscription(
            Option.getOrElse(
              keyStarting(s.subscriptions, "thread-recall"),
              () => ""
            ),
            ThreadViewMessage.Restored({
              remembered: Option.some(AFTER_SCROLL),
            })
          )
          .loaded("transcript", transcript(THREAD))
          .expectMount(ObserveList({ id: `transcript-${THREAD}` }))
          .mounted(
            ObserveList({ id: `transcript-${THREAD}` }),
            Message.Resized({ width: 800, height: 600 })
          )
          .expect(HtmlLocator.role("list", { name: "Transcript" }))
          .toHaveAttributes({
            "data-place-key": "entry:1",
            "data-place-offset": "-40",
            "data-jump-seq": "1",
            "data-following": "false",
          });
      })
  );

  it.effect("keeps no more threads than its limit, dropping the oldest", () =>
    Effect.gen(function* () {
      const memory = yield* ThreadMemory;

      for (let index = 0; index <= 50; index += 1) {
        yield* memory.remember(
          BRAIN_A,
          ThreadId.make(`thread-${String(index)}`),
          AFTER_SCROLL
        );
      }

      assert.isTrue(
        Option.isNone(yield* memory.recall(BRAIN_A, ThreadId.make("thread-0")))
      );
      assert.isTrue(
        Option.isSome(yield* memory.recall(BRAIN_A, ThreadId.make("thread-1")))
      );
    }).pipe(Effect.provide(ThreadMemory.layer))
  );
});

const ROW_PX = 100;

const bound: Array<() => void> = [];

const releasesDom = () => {
  afterEach(() => {
    for (const release of bound.splice(0)) {
      release();
    }

    document.body.replaceChildren();
  });
};

describe("a remembered place given to a list that already shows", () => {
  releasesDom();

  it.live("lands the remembered row at its remembered offset", () =>
    Effect.gen(function* () {
      Object.defineProperty(document, "fonts", {
        configurable: true,
        value: new EventTarget(),
      });
      const scroller = document.createElement("div");

      Object.defineProperties(scroller, {
        clientHeight: { get: () => 600 },
        clientWidth: { get: () => 800 },
        scrollHeight: { get: () => 20 * ROW_PX },
      });
      scroller.getBoundingClientRect = () => new DOMRect(0, 0, 800, 600);
      Object.assign(scroller.dataset, { following: "true" });
      document.body.append(scroller);

      for (let index = 0; index < 20; index += 1) {
        const row = document.createElement("div");

        row.setAttribute(`data-${ROW_KEY}`, `r${String(index)}`);
        row.getBoundingClientRect = () =>
          new DOMRect(0, index * ROW_PX - scroller.scrollTop, 800, ROW_PX);
        scroller.append(row);
      }

      bound.push(bindList(scroller, () => {}));

      Object.assign(scroller.dataset, {
        following: "false",
        placeKey: "r6",
        placeOffset: "-40",
        jumpKey: "r6",
        jumpSeq: "1",
      });
      yield* Effect.sleep("5 millis");

      assert.strictEqual(scroller.scrollTop, 6 * ROW_PX + 40);
    })
  );
});

const zen = (overrides: Partial<DeriveContext> = {}): DeriveContext => ({
  phase: "idle",
  runStartedAtMs: Option.none(),
  live: NO_LIVE_TEXT,
  approvals: [],
  children: [],
  visibility: "zen",
  expandedTurns: new Set(["fold:entry:1"]),
  expandedGroups: new Set(),
  expandAll: false,
  outbox: [],
  ...overrides,
});

describe("answers only", () => {
  it("keeps the user's message and the turn's final answer, and hides the work and its fold", () => {
    const rows = deriveFromItems(ITEMS, zen());

    assert.deepStrictEqual(
      rows.map((row) => row._tag),
      ["User", "Assistant"]
    );
    assert.include(
      rows.map((row) => row.searchText),
      "Three beds along the south fence."
    );
  });

  it("keeps the brain's notices and the pages a turn rendered, as T3 Code keeps them", () => {
    const rows = deriveFromItems(
      [
        ...ITEMS.slice(0, 1),
        {
          ...item(2, "notice", null),
          kind: "cairn.notice",
          data: { reason: "run_failed", text: "The model stopped answering." },
        },
        item(3, "assistant", [
          {
            role: "assistant",
            stopReason: "toolUse",
            timestamp: STARTED + 1000,
            content: [
              {
                type: "toolCall",
                id: "call-render",
                name: "html_render",
                arguments: { html: "<p>beds</p>", title: "Bed yields" },
              },
            ],
          },
        ]),
        item(4, "tool_result", [
          {
            role: "toolResult",
            toolCallId: "call-render",
            toolName: "html_render",
            content: [{ type: "text", text: "Shown to the reader." }],
            isError: false,
            details: {
              htmlRender: {
                attachmentId: "att-0123456789abcdef01234567",
                title: "Bed yields",
                height: 400,
                heights: [[640, 400]],
              },
            },
          },
        ]),
      ],
      zen()
    );

    assert.deepStrictEqual(
      rows.map((row) => row._tag),
      ["User", "Notice", "HtmlRender"]
    );
    assert.include(
      rows.map((row) => row.searchText),
      "The model stopped answering."
    );
  });

  it("hides even an expanded fold's work and the live work while the turn runs", () => {
    const rows = deriveFromItems(
      ITEMS.slice(0, 3),
      zen({
        phase: "working",
        live: { ...NO_LIVE_TEXT, thinking: "Measuring", text: "Three beds" },
      })
    );

    assert.deepStrictEqual(
      rows.map((row) => row._tag),
      ["User", "LiveAssistant", "WorkingHeader"]
    );
  });

  it.effect(
    "shows a thread's answers only when the saved setting says so",
    () =>
      Effect.gen(function* () {
        const s = yield* opened(THREAD, "zen");

        s.expect(fold)
          .toBeAbsent()
          .expect(Locator.text("Three beds along the south fence."))
          .toExist()
          .expect(Locator.text("Plan the raised beds"))
          .toExist();
      })
  );

  it.effect(
    "saves the pick from the thread menu as this device's setting",
    () =>
      Effect.gen(function* () {
        const s = yield* opened(THREAD);

        s.childEmit(
          KitMenu,
          "thread-menu",
          MenuEvents.Picked({ value: HeaderAction.zen })
        ).expectExact(SaveClientSettings);

        assert.deepStrictEqual(s.pending[0]?.command.args, {
          patch: { toolVisibility: "zen" },
        });

        s.resolve(SaveClientSettings, {
          ...DEFAULT_SETTINGS,
          toolVisibility: "zen",
        });
      })
  );

  it.effect(
    "keeps the pick across a reload, and the shell hands it to the thread",
    () =>
      Effect.gen(function* () {
        const store = yield* Layer.build(KeyValueStore.layerMemory);
        const settingsLayer = ClientSettings.layerNoDeps.pipe(
          Layer.provide(Layer.succeedContext(store))
        );

        yield* ClientSettings.use((settings) =>
          settings.update({ toolVisibility: "zen" })
        ).pipe(Effect.provide(settingsLayer));

        const reloaded = yield* ClientSettings.use(
          (settings) => settings.get
        ).pipe(Effect.provide(settingsLayer));

        assert.strictEqual(reloaded.toolVisibility, "zen");

        const shell = yield* HtmlScene.make(ShellFrameNoDeps, {
          brainId: BRAIN_A,
          brains: [],
          route: Route.Thread({
            brainId: BRAIN_A,
            threadId: THREAD,
            approvalId: Option.none(),
          }),
          panel: "none",
          overlay: "none",
          clientSettings: reloaded,
          brainUrl: "https://attic.example",
        });

        shell.loaded(
          "sidebar",
          viewOf(
            shellSidebarOf({
              projects: [
                {
                  projectId: PROJECT,
                  title: "Garden",
                  root: "/home/garden",
                  isScratch: false,
                  projectThreadId: Option.some(THREAD),
                  earlierThreadIds: [],
                },
              ],
              threads: [],
              requests: [],
              goals: [],
              visits: [],
            })
          )
        );

        const threads = Scene.children(shell.view, ThreadViewNoDeps);

        assert.lengthOf(threads, 1);
        assert.nestedPropertyVal(threads[0]?.props, "toolVisibility", "zen");
      })
  );
});

const threadDom = (value: string) => {
  const view = document.createElement("div");
  const field = document.createElement("textarea");

  view.dataset.slot = "thread-view";
  view.dataset.thread = THREAD;
  field.setAttribute("aria-label", "Message");
  field.value = value;
  view.append(field);
  document.body.append(view);

  return field;
};

const pasteOf = (text: string) => {
  const data = new DataTransfer();

  data.setData("text/plain", text);

  return new ClipboardEvent("paste", {
    clipboardData: data,
    bubbles: true,
    cancelable: true,
  });
};

const noBlock = () => false;

describe("a paste with no field focused", () => {
  releasesDom();

  it.effect("is offered to the thread while its composer shows", () =>
    Effect.gen(function* () {
      const s = yield* opened(THREAD);
      const key = keyStarting(s.subscriptions, "composer-stray-paste");

      assert.isTrue(Option.isSome(key));

      s.subscription(
        Option.getOrElse(key, () => ""),
        ThreadViewMessage.PastedOutside({
          text: "beds/north",
          file: Option.none(),
        })
      ).expectExact(PasteIntoComposer);

      assert.deepStrictEqual(s.pending[0]?.command.args, {
        text: "beds/north",
        threadId: THREAD,
      });

      s.resolve(PasteIntoComposer, ThreadViewMessage.Ignored());
    })
  );

  it.live("lands at the end of the composer draft, and focuses it", () =>
    Effect.gen(function* () {
      const field = threadDom("Water the beds ");
      const selector = composerSelector(THREAD);
      const listening = yield* Effect.forkChild(
        Stream.runHead(strayPastes(selector, noBlock, (paste) => paste))
      );

      yield* Effect.sleep("5 millis");
      const paste = pasteOf("at dawn");

      document.body.dispatchEvent(paste);
      const heard = yield* Fiber.join(listening);

      assert.deepStrictEqual(
        Option.map(heard, (held) => held.text),
        Option.some("at dawn")
      );
      assert.isTrue(paste.defaultPrevented);
      assert.isTrue(pasteAtEnd(selector, "at dawn"));
      assert.strictEqual(field.value, "Water the beds at dawn");
      assert.strictEqual(document.activeElement, field);
    })
  );

  it("is left alone when a field has focus or the paste carries files", () => {
    const field = threadDom("");
    const input = document.createElement("input");

    document.body.append(input);
    input.focus();
    const selector = composerSelector(THREAD);
    const typed = pasteOf("beds/north");

    Object.defineProperty(typed, "target", { value: input });

    assert.isTrue(Option.isNone(strayPasteOf(typed, noBlock, selector)));

    input.blur();
    const files = new DataTransfer();

    files.items.add(new File(["x"], "plot.txt"));

    assert.isTrue(
      Option.isNone(
        strayPasteOf(
          new ClipboardEvent("paste", { clipboardData: files }),
          noBlock,
          selector
        )
      )
    );
    assert.isTrue(Option.isSome(strayPasteOf(pasteOf("x"), noBlock, selector)));
    assert.strictEqual(field.value, "");
  });
});

describe("opening a thread", () => {
  releasesDom();

  it("focuses the composer unless the pointer is coarse or a field is being typed in", () => {
    const input = document.createElement("input");

    assert.deepStrictEqual(
      [
        takesOpeningFocus(document.body, false),
        takesOpeningFocus(null, false),
        takesOpeningFocus(document.body, true),
        takesOpeningFocus(input, false),
      ],
      [true, true, false, false]
    );
  });

  it.live("focuses the composer once it is drawn", () =>
    Effect.gen(function* () {
      const selector = composerSelector(THREAD);
      const focusing = yield* Effect.forkChild(
        focusOpenedComposer(selector, linkedStripSelector(THREAD))
      );

      yield* Effect.sleep("10 millis");
      const field = threadDom("");

      assert.isTrue(yield* Fiber.join(focusing));
      assert.strictEqual(document.activeElement, field);
    })
  );

  it.live(
    "leaves the composer resting on one line when the composer rests collapsed",
    () =>
      Effect.gen(function* () {
        const field = threadDom("");
        const focusedWith = (collapsed: boolean) =>
          Stream.runDrain(
            openingFocus(composerSelector(THREAD), linkedStripSelector(THREAD))
          ).pipe(
            Effect.provideService(
              ComposerCollapseSetting,
              Stream.make(collapsed)
            ),
            Effect.map(() => document.activeElement === field)
          );

        const collapsed = yield* focusedWith(true);
        const open = yield* focusedWith(false);

        assert.deepStrictEqual(
          { collapsed, open },
          { collapsed: false, open: true }
        );
      })
  );

  it.live("leaves focus in a field the user is typing in", () =>
    Effect.gen(function* () {
      threadDom("");
      const rename = document.createElement("input");

      document.body.append(rename);
      rename.focus();

      assert.isFalse(
        yield* focusOpenedComposer(
          composerSelector(THREAD),
          linkedStripSelector(THREAD)
        )
      );
      assert.strictEqual(document.activeElement, rename);
    })
  );

  it.effect("teaches @, $ and / in the empty composer", () =>
    Effect.gen(function* () {
      const s = yield* opened(THREAD);

      const composers = Scene.children(s.view, ComposerNoDeps);

      assert.lengthOf(composers, 1);
      assert.nestedPropertyVal(
        composers[0]?.props,
        "placeholder",
        "Write to this thread. @ files, $ skills, / commands"
      );
      assert.isTrue(
        Option.isSome(keyStarting(s.subscriptions, "composer-opening-focus"))
      );
    })
  );
});
