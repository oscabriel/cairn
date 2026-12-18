import { AttachmentId, ThreadId } from "@cairn/domain/Ids";
import { RequestId } from "@cairn/domain/Ports";
import type { AttachmentRef } from "@cairn/domain/Types";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Fiber, Option, Predicate, Stream } from "effect";
import { Component, Subscription } from "effect/ui";
import { HtmlCommand } from "effect/ui/html";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import {
  ComposerInbox,
  PutInComposer,
  quotedMarkdown,
  quoteInsert,
  receivedDraft,
  REPLY_QUOTE_CHARS,
  replyQuote,
} from "../src/domain/ComposerInbox.ts";
import type { ComposerInsert } from "../src/domain/ComposerInbox.ts";
import { EMPTY_HELD } from "../src/domain/DraftStore.ts";
import { PICKABLE_MODES } from "../src/features/Describe.ts";
import {
  ComposerEvents,
  ComposerMessage,
  ComposerNoDeps,
  ComposerTarget,
} from "../src/features/thread/Composer.ts";
import { WriteField } from "../src/features/thread/FieldWrite.ts";
import {
  ClearSelection,
  offersSelectionToolbar,
  replySelectionText,
  SelectionToolbarMessage,
  SelectionToolbarNoDeps,
  TOOLBAR_HEIGHT,
  toolbarPlace,
  TOUCH_GAP,
  TOUCH_TOOLBAR_HEIGHT,
} from "../src/features/thread/SelectionToolbar.ts";
import type { SelectionSpot } from "../src/features/thread/SelectionToolbar.ts";
import { ThreadViewNoDeps } from "../src/features/thread/ThreadView.ts";
import { SubmitTurn } from "../src/queries/BrainCommands.ts";
import { ClearDraft, MintId } from "../src/queries/ClientCommands.ts";
import { applyEvent, emptyTranscript } from "../src/queries/TranscriptState.ts";
import type { TranscriptItem } from "../src/queries/TranscriptWire.ts";
import { ObserveList } from "../src/timeline/list/Place.ts";
import {
  BRAIN_A,
  brainSettings,
  detailOf,
  NO_GOAL,
  SONNET,
  THREAD,
  threadRecord,
  viewOf,
} from "./Fixtures.ts";

const ELSEWHERE = ThreadId.make("thread-orchard");

const REPLY = "Three beds along the **south** fence.\n\nWater them weekly.";

const HEBREW = "שתלו שום באוקטובר";

const NOTES: AttachmentRef = {
  id: AttachmentId.make("att-notes"),
  name: "notes.txt",
  mimeType: "text/plain",
  sizeBytes: 42,
  kind: "text",
  sha256: "a".repeat(64),
};

const PLAN: AttachmentRef = {
  ...NOTES,
  id: AttachmentId.make("att-plan"),
  name: "plan.md",
};

const message = HtmlLocator.role("textbox", { name: "Message" });

const targetOf = (working: boolean) =>
  ComposerTarget.Thread({
    threadId: THREAD,
    model: Option.some(SONNET),
    permissions: { mode: "auto", allow: [] },
    modes: PICKABLE_MODES,
    working,
    stopRequested: false,
  });

const composerProps = (working: boolean) =>
  ({
    brainId: BRAIN_A,
    target: targetOf(working),
    sendShortcut: "enter",
    followUp: "queue",
    workspaceLabel: "Project checkout",
    placeholder: "Write to this thread",
    history: [],
  }) as const;

const INBOX = Subscription.keyOf("composer-inbox", THREAD);

const INBOX_ELSEWHERE = Subscription.keyOf("composer-inbox", ELSEWHERE);

const composerScene = (working: boolean) =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(ComposerNoDeps, composerProps(working));
    s.loaded("settings", viewOf(brainSettings()));

    return s;
  });

const queued = (state: "sending" | "accepted") =>
  ComposerEvents.Outbox({
    requestId: "msg-quote",
    text: "> Water them weekly.\n\nHow much?",
    attachments: [],
    steer: false,
    state,
  });

const received = (insert: ComposerInsert) =>
  ComposerMessage.ReceivedInsert({ insert });

describe("the composer inbox", () => {
  it.effect("delivers an insert only to the composer scope it names", () =>
    Effect.gen(function* () {
      const inbox = yield* ComposerInbox;
      const heard = yield* inbox
        .inserts(THREAD)
        .pipe(Stream.take(1), Stream.runCollect, Effect.forkChild);

      yield* Effect.yieldNow;
      yield* inbox.publish(ELSEWHERE, quoteInsert("> Prune the apples"));
      yield* inbox.publish(THREAD, quoteInsert("> Three beds"));

      assert.deepStrictEqual(
        (yield* Fiber.join(heard)).map((insert) => insert.text),
        ["> Three beds"]
      );
    }).pipe(Effect.provide(ComposerInbox.layer))
  );

  it.effect(
    "keeps an insert for a composer that is not listening until it listens",
    () =>
      Effect.gen(function* () {
        const inbox = yield* ComposerInbox;

        yield* inbox.publish(THREAD, quoteInsert("> Three beds"));

        const heard = yield* inbox
          .inserts(THREAD)
          .pipe(Stream.take(1), Stream.runCollect);

        assert.deepStrictEqual(
          heard.map((insert) => insert.text),
          ["> Three beds"]
        );
      }).pipe(Effect.provide(ComposerInbox.layer))
  );

  it.effect(
    "appends to that composer's draft with the caret after it, and listens on its own scope only",
    () =>
      Effect.gen(function* () {
        const s = yield* composerScene(false);

        assert.notInclude(s.subscriptions, INBOX);

        s.subscription(
          Subscription.keyOf("draft-load", THREAD),
          ComposerMessage.LoadedDraft({ held: EMPTY_HELD })
        );

        assert.include(s.subscriptions, INBOX);
        assert.notInclude(s.subscriptions, INBOX_ELSEWHERE);

        const joined =
          "Is the south fence enough?\n\n> Three beds along the **south** fence.\n>\n> Water them weekly.\n\n";

        s.type(message, "Is the south fence enough?")
          .subscription(INBOX, received(quoteInsert(replyQuote(REPLY))))
          .expectExact(HtmlCommand.Focus, WriteField)
          .check((current) => {
            assert.deepInclude(current.pending[1]?.command.args, {
              before: "Is the south fence enough?",
              after: joined,
              selection: { start: joined.length, end: joined.length },
            });
          })
          .resolve(HtmlCommand.Focus, { found: true })
          .resolve(WriteField, false)
          .expect(message)
          .toHaveValue(joined);
      })
  );

  it.effect(
    "builds a second insert on the first while the first is still being written",
    () =>
      Effect.gen(function* () {
        const s = yield* composerScene(false);
        const first = "Is it enough?\n\n> Three beds.\n\n";
        const both = `${first}> Water them weekly.\n\n`;

        s.subscription(
          Subscription.keyOf("draft-load", THREAD),
          ComposerMessage.LoadedDraft({ held: EMPTY_HELD })
        )
          .type(message, "Is it enough?")
          .subscription(INBOX, received(quoteInsert("> Three beds.")))
          .expectExact(HtmlCommand.Focus, WriteField)
          .keepPending(WriteField)
          .resolve(HtmlCommand.Focus, { found: true })
          .subscription(INBOX, received(quoteInsert("> Water them weekly.")))
          .expectExact(WriteField, HtmlCommand.Focus, WriteField)
          .check((current) => {
            assert.deepInclude(current.pending[0]?.command.args, {
              before: "Is it enough?",
              after: first,
            });
            assert.deepInclude(current.pending[2]?.command.args, {
              before: first,
              after: both,
              selection: { start: both.length, end: both.length },
            });
          })
          .resolve(HtmlCommand.Focus, { found: true })
          .keepPending(WriteField)
          .type(message, first)
          .resolve(WriteField, true)
          .keepPending(WriteField)
          .type(message, both)
          .resolve(WriteField, true)
          .expect(message)
          .toHaveValue(both);
      })
  );

  it.effect(
    "takes an insert while a run is working, and the reply queues with the quote",
    () =>
      Effect.gen(function* () {
        const s = yield* composerScene(true);

        s.subscription(
          Subscription.keyOf("draft-load", THREAD),
          ComposerMessage.LoadedDraft({ held: EMPTY_HELD })
        )
          .subscription(INBOX, received(quoteInsert("> Water them weekly.")))
          .expectExact(HtmlCommand.Focus, WriteField)
          .resolve(HtmlCommand.Focus, { found: true })
          .resolve(WriteField, false)
          .expect(message)
          .toHaveValue("> Water them weekly.\n\n")
          .type(message, "> Water them weekly.\n\nHow much?")
          .click(HtmlLocator.role("button", { name: /^Queue/u }))
          .expectExact(MintId);

        assert.notInclude(s.subscriptions, INBOX);

        s.resolve(MintId, "msg-quote")
          .emitted(queued("sending"))
          .expectExact(SubmitTurn);

        assert.deepStrictEqual(s.pending[0]?.command.args, {
          brainId: BRAIN_A,
          threadId: THREAD,
          text: "> Water them weekly.\n\nHow much?",
          requestId: "msg-quote",
        });

        s.resolve(SubmitTurn, {
          accepted: true,
          requestId: RequestId.make("msg-quote"),
        })
          .emitted(
            queued("accepted"),
            ComposerEvents.Sent({ threadId: THREAD, launched: false })
          )
          .expectExact(ClearDraft)
          .resolve(ClearDraft, Component.noop);

        assert.include(s.subscriptions, INBOX);
      })
  );
});

describe("putting text into a draft", () => {
  it("leaves the draft as it was when the insert carries only files", () => {
    assert.deepStrictEqual(
      receivedDraft(
        { text: "Plan the beds", attachments: [NOTES] },
        {
          text: "",
          attachments: [NOTES, PLAN],
          files: [],
          placement: "append",
        }
      ),
      { text: "Plan the beds", attachments: [NOTES, PLAN] }
    );
  });

  it("replaces the text and keeps the tray when told to", () => {
    assert.deepStrictEqual(
      receivedDraft(
        { text: "Plan the beds", attachments: [NOTES] },
        {
          text: "Water the beds",
          attachments: [],
          files: [],
          placement: "replaceText",
        }
      ),
      { text: "Water the beds\n\n", attachments: [NOTES] }
    );
  });

  it("quotes each line and keeps right-to-left text in its order", () => {
    assert.deepStrictEqual(
      [
        quotedMarkdown(`\n\n  indented\n\n${HEBREW}\r\nend  \n\n`),
        quotedMarkdown(" \n "),
      ],
      [`>   indented\n>\n> ${HEBREW}\n> end`, ""]
    );
  });

  it("quotes the opening of a long reply and says it goes on", () => {
    const long = `${"Mulch the beds before frost. ".repeat(20)}\nSecond line`;
    const quote = replyQuote(long);

    assert.isTrue(quote.startsWith("> Mulch the beds before frost."));
    assert.isTrue(quote.endsWith(" …"));
    assert.isAtMost(quote.length, REPLY_QUOTE_CHARS + 4);
    assert.notInclude(quote, "Second line");
    assert.strictEqual(
      replyQuote(`Short opening\n${"x".repeat(400)}`),
      "> Short opening …"
    );
  });

  it("ends a reply's opening between paragraphs, never inside a code block", () => {
    const reply = [
      "Sow beans.",
      "```ts\nconst beds = 4;\n\nconst rows = beds * 3;\n```",
      "Mulch the paths. ".repeat(20),
    ].join("\n\n");

    assert.strictEqual(
      replyQuote(reply),
      "> Sow beans.\n>\n> ```ts\n> const beds = 4;\n>\n> const rows = beds * 3;\n> ```\n>\n> …"
    );
  });
});

const STARTED = 1_765_000_000_000;

const ITEMS: ReadonlyArray<TranscriptItem> = [
  {
    offset: 1,
    entryId: 1,
    kind: "cairn.user",
    role: "user",
    from: "user",
    content: [
      { role: "user", content: "Plan the raised beds", timestamp: STARTED },
    ],
    data: null,
    truncated: false,
  },
  {
    offset: 2,
    entryId: 2,
    kind: "message",
    role: "assistant",
    from: null,
    content: [
      {
        role: "assistant",
        stopReason: "stop",
        timestamp: STARTED + 5000,
        content: [{ type: "text", text: REPLY }],
      },
    ],
    data: null,
    truncated: false,
  },
];

const threadProps = {
  brainId: BRAIN_A,
  threadId: THREAD,
  sendShortcut: "enter",
  followUp: "queue",
  timestampFormat: "relative",
  toolVisibility: "showAll",
  panel: "none",
  keyboardScope: "page",
  overlayActive: false,
  isProjectThread: false,
  projectRoot: Option.none(),
} as const;

const threadScene = (archived: boolean) =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(ThreadViewNoDeps, threadProps);

    return s
      .loaded("detail", detailOf(threadRecord({ archived })))
      .loaded("goal", NO_GOAL)
      .keepPending("sidebar")
      .loaded(
        "transcript",
        applyEvent(emptyTranscript({ brainId: BRAIN_A, threadId: THREAD }), {
          _tag: "Snapshot",
          window: {
            entriesOffset: 0,
            activeEntries: ITEMS.length,
            items: ITEMS,
          },
        })
      )
      .expectMount(ObserveList({ id: "transcript-thread-garden" }));
  });

const replyButton = HtmlLocator.role("button", {
  name: "Reply to this response",
});

const nodesUnder = (node: Locator.Node): ReadonlyArray<Locator.Node> => [
  node,
  ...(node.children ?? []).flatMap(nodesUnder),
];

const toolbarProps = (root: Locator.Node): ReadonlyArray<unknown> =>
  nodesUnder(root).flatMap((node) =>
    Predicate.hasProperty(node, "component") &&
    node.component === SelectionToolbarNoDeps
      ? [node.props]
      : []
  );

describe("Reply on a response", () => {
  it.effect(
    "puts a blockquote of the response into this thread's composer",
    () =>
      Effect.gen(function* () {
        const s = yield* threadScene(false);

        assert.deepStrictEqual(
          toolbarProps(s.get(Locator.attr("data-slot", "thread-view"))),
          [{ threadId: THREAD, quotable: true }]
        );

        s.click(replyButton)
          .expectExact(
            PutInComposer.make({
              scope: THREAD,
              insert: quoteInsert(
                "> Three beds along the **south** fence.\n>\n> Water them weekly."
              ),
            })
          )
          .resolve(PutInComposer, Component.noop);
      })
  );

  it.effect(
    "is not offered on a read-only thread, whose selections can be copied but not quoted",
    () =>
      Effect.gen(function* () {
        const s = yield* threadScene(true);

        s.expect(HtmlLocator.role("button", { name: "Copy response" }))
          .toExist()
          .expect(replyButton)
          .toBeAbsent();
        assert.deepStrictEqual(
          toolbarProps(s.get(Locator.attr("data-slot", "thread-view"))),
          [{ threadId: THREAD, quotable: false }]
        );
      })
  );
});

const spotOf = (text: string, overrides: Partial<SelectionSpot> = {}) =>
  Option.some<SelectionSpot>({
    text,
    top: 300,
    bottom: 320,
    left: 400,
    right: 520,
    areaTop: 56,
    areaBottom: 800,
    viewportWidth: 1280,
    touch: false,
    ...overrides,
  });

const toolbar = HtmlLocator.role("toolbar", { name: "Selection actions" });

const SELECTIONS = Subscription.keyOf("reply-selection");

const MOVES = Subscription.keyOf("reply-selection-moves");

describe("the selection toolbar", () => {
  it.effect("quotes only the selected text into this thread's composer", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SelectionToolbarNoDeps, {
        threadId: THREAD,
        quotable: true,
      });

      s.expect(toolbar)
        .toBeAbsent()
        .subscription(
          SELECTIONS,
          SelectionToolbarMessage.Selected({
            spot: spotOf(`south fence.\n\n${HEBREW}`),
          })
        )
        .expect(toolbar)
        .toExist()
        .click(HtmlLocator.role("button", { name: "Quote in composer" }))
        .expectExact(
          PutInComposer.make({
            scope: THREAD,
            insert: quoteInsert(`> south fence.\n>\n> ${HEBREW}`),
          }),
          ClearSelection.make({})
        )
        .resolve(PutInComposer, Component.noop)
        .resolve(ClearSelection, SelectionToolbarMessage.Ignored())
        .expect(toolbar)
        .toBeAbsent();
    })
  );

  it.effect(
    "goes away on Escape and while the page scrolls, and comes back only for a selection still held",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(SelectionToolbarNoDeps, {
          threadId: THREAD,
          quotable: true,
        });
        const shown = SelectionToolbarMessage.Selected({
          spot: spotOf("south fence"),
        });

        assert.notInclude(s.subscriptions, MOVES);

        s.subscription(SELECTIONS, shown)
          .subscription(MOVES, SelectionToolbarMessage.Moved())
          .expect(toolbar)
          .toBeAbsent()
          .subscription(
            MOVES,
            SelectionToolbarMessage.Settled({ spot: Option.none() })
          )
          .expect(toolbar)
          .toBeAbsent()
          .subscription(
            MOVES,
            SelectionToolbarMessage.Settled({ spot: spotOf("south fence") })
          )
          .expect(toolbar)
          .toExist()
          .fireDocument("keydown", { key: "Escape" })
          .expect(toolbar)
          .toBeAbsent();

        assert.notInclude(s.subscriptions, MOVES);

        s.subscription(SELECTIONS, shown)
          .expect(toolbar)
          .toExist()
          .subscription(
            SELECTIONS,
            SelectionToolbarMessage.Selected({ spot: Option.none() })
          )
          .expect(toolbar)
          .toBeAbsent();

        assert.notInclude(s.subscriptions, MOVES);
      })
  );

  it.effect("offers only Copy on a thread without a composer", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SelectionToolbarNoDeps, {
        threadId: THREAD,
        quotable: false,
      });

      s.subscription(
        SELECTIONS,
        SelectionToolbarMessage.Selected({ spot: spotOf("south fence") })
      )
        .expect(toolbar)
        .toExist()
        .expect(HtmlLocator.role("button", { name: "Copy selection" }))
        .toExist()
        .expect(HtmlLocator.role("button", { name: "Quote in composer" }))
        .toBeAbsent();
    })
  );

  it.effect("waits for a press to end before it shows", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SelectionToolbarNoDeps, {
        threadId: THREAD,
        quotable: true,
      });

      s.subscription(SELECTIONS, SelectionToolbarMessage.Pressed())
        .subscription(
          SELECTIONS,
          SelectionToolbarMessage.Selected({ spot: spotOf("south") })
        )
        .expect(toolbar)
        .toBeAbsent()
        .subscription(
          SELECTIONS,
          SelectionToolbarMessage.Released({ spot: spotOf("south fence") })
        )
        .expect(toolbar)
        .toExist();
    })
  );

  it("sits above a mouse selection and below a touch one, clear of the handles", () => {
    const mouse = toolbarPlace(Option.getOrThrow(spotOf("x")));
    const touch = toolbarPlace(
      Option.getOrThrow(spotOf("x", { touch: true, viewportWidth: 390 }))
    );
    const lowTouch = toolbarPlace(
      Option.getOrThrow(
        spotOf("x", { touch: true, top: 760, bottom: 790, viewportWidth: 390 })
      )
    );
    const edge = toolbarPlace(
      Option.getOrThrow(spotOf("x", { left: 0, right: 10 }))
    );
    const underHeader = toolbarPlace(
      Option.getOrThrow(spotOf("x", { top: 60, bottom: 80 }))
    );
    const tall = toolbarPlace(
      Option.getOrThrow(spotOf("x", { top: -400, bottom: 1400 }))
    );

    assert.deepStrictEqual(
      [mouse, touch, lowTouch, edge.left, underHeader.top, tall.top],
      [
        { left: 460, top: 300 - 8 - TOOLBAR_HEIGHT },
        { left: 390 - 8 - 92, top: 320 + TOUCH_GAP },
        { left: 390 - 8 - 92, top: 760 - TOUCH_GAP - TOUCH_TOOLBAR_HEIGHT },
        8 + 92,
        80 + 8,
        56 + 8,
      ]
    );
  });
});

const page = () => {
  document.body.innerHTML = [
    '<article data-role="assistant"><p id="first">Plant garlic in October. Water it weekly.</p>',
    '<div class="chat-markdown-codeblock-header"><span id="label">ts</span></div>',
    `<p id="hebrew" dir="rtl">${HEBREW}</p></article>`,
    '<article data-role="assistant"><p id="second">Mulch in November.</p></article>',
    '<article data-role="user"><p id="mine">Plan the beds</p></article>',
    '<div data-slot="approval-card"><p id="secret">Paste the token</p><input id="token" type="password" /></div>',
    '<form data-slot="composer"><p id="draft">My draft</p></form>',
  ].join("");
};

const textOf = (id: string) =>
  Option.getOrThrow(
    Option.fromNullishOr(document.querySelector(`#${id}`)?.firstChild)
  );

const select = (
  startId: string,
  start: number,
  endId: string,
  end: number
): Selection | null => {
  const range = document.createRange();

  range.setStart(textOf(startId), start);
  range.setEnd(textOf(endId), end);

  const selection = globalThis.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);

  return selection;
};

describe("a selection in a reply", () => {
  it("is quotable when it lies inside one reply's text", () => {
    page();

    assert.deepStrictEqual(
      [
        replySelectionText(select("first", 25, "first", 41)),
        replySelectionText(select("hebrew", 0, "hebrew", HEBREW.length)),
      ],
      [Option.some("Water it weekly."), Option.some(HEBREW)]
    );
  });

  it("is not quotable across replies, outside a reply or in a control", () => {
    page();

    assert.deepStrictEqual(
      [
        replySelectionText(select("first", 0, "second", 5)),
        replySelectionText(select("mine", 0, "mine", 4)),
        replySelectionText(select("secret", 0, "secret", 5)),
        replySelectionText(select("draft", 0, "draft", 2)),
        replySelectionText(select("label", 0, "label", 2)),
        replySelectionText(select("first", 3, "first", 3)),
        replySelectionText(null),
      ],
      [
        Option.none(),
        Option.none(),
        Option.none(),
        Option.none(),
        Option.none(),
        Option.none(),
        Option.none(),
      ]
    );
  });

  it("is not quotable while the user is typing in a field", () => {
    page();

    const field = Option.getOrThrow(
      Option.fromNullishOr(document.querySelector<HTMLInputElement>("#token"))
    );

    field.focus();

    const whileTyping = replySelectionText(select("first", 0, "first", 5));

    field.blur();

    assert.deepStrictEqual(
      [whileTyping, replySelectionText(select("first", 0, "first", 5))],
      [Option.none(), Option.some("Plant")]
    );
  });
});

const device =
  (fine: boolean) =>
  (query: string): boolean =>
    query === "(any-pointer: fine)" && fine;

describe("where the selection toolbar is offered", () => {
  it("is offered wherever a fine pointer can select, and not on a touch-only device", () => {
    assert.deepStrictEqual(
      [
        offersSelectionToolbar(device(true)),
        offersSelectionToolbar(device(false)),
      ],
      [true, false]
    );
  });
});
