import { ProjectId, ThreadId } from "@cairn/domain/Ids";
import type { ShellSidebar } from "@cairn/domain/views/ShellSidebarView";
import type { ThreadSearchHit } from "@cairn/domain/wire/ThreadSearch";
import type { TranscriptItem } from "@cairn/domain/wire/Transcript";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Fiber, Option, Stream } from "effect";
import { Component } from "effect/ui";
import { HtmlCommand } from "effect/ui/html";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Dismissal } from "effect/ui/kit";
import { Locator } from "effect/ui/testing";

import { formatRoute, Route } from "../src/domain/Route.ts";
import {
  CommandPaletteEvents,
  CommandPaletteNoDeps,
  messageSearchArgs,
} from "../src/features/palette/CommandPalette.ts";
import {
  messageRowsOf,
  queryRangesOf,
} from "../src/features/palette/PaletteMessages.ts";
import {
  FindRequests,
  OpenFindAt,
} from "../src/features/thread/FindRequests.ts";
import {
  FocusInput,
  HighlightFind,
} from "../src/features/thread/ThreadFindBar.ts";
import {
  ThreadViewMessage,
  ThreadViewNoDeps,
} from "../src/features/thread/ThreadView.ts";
import { LoadTranscriptThrough } from "../src/queries/BrainCommands.ts";
import { BrainRequestFailed } from "../src/queries/BrainHttp.ts";
import { threadSearchPath } from "../src/queries/SearchedThreads.ts";
import type { SearchedThreads } from "../src/queries/SearchedThreads.ts";
import {
  applyEarlier,
  applyEvent,
  emptyTranscript,
} from "../src/queries/TranscriptState.ts";
import type { TranscriptState } from "../src/queries/TranscriptState.ts";
import { ObserveList } from "../src/timeline/list/Place.ts";
import {
  BRAIN_A,
  detailOf,
  NO_GOAL,
  THREAD,
  threadRecord,
  viewOf,
} from "./Fixtures.ts";

const GARDEN = ProjectId.make("project-garden");

const WORKSHOP = ProjectId.make("project-workshop");

const NOTES = ThreadId.make("thread-flaky-notes");

const PAGE = "https://attic.example";

const SIDEBAR: ShellSidebar = {
  projects: [],
  threads: [],
  requests: [],
  goals: [],
  visits: [],
  rows: [],
  needsYouCount: 0,
};

const shedHit: ThreadSearchHit = {
  threadId: THREAD,
  projectId: GARDEN,
  title: Option.some("Shed tablet"),
  projectTitle: Option.some("Garden"),
  titleMatch: false,
  message: Option.some({
    entryId: 510,
    offset: 10,
    source: "assistant",
    snippet: "…The shed tablet has a flaky login again, so sign in twice.",
    matchingMessages: 2,
  }),
};

const notesHit: ThreadSearchHit = {
  threadId: NOTES,
  projectId: WORKSHOP,
  title: Option.some("Flaky login notes"),
  projectTitle: Option.some("Workshop"),
  titleMatch: true,
  message: Option.none(),
};

const FOUND: SearchedThreads = {
  text: "flaky login",
  hits: [notesHit, shedHit],
  partial: false,
};

const paletteProps = {
  brainId: BRAIN_A,
  brains: [],
  open: true,
  activeProject: Option.some(GARDEN),
  openThread: Option.none(),
  theme: "dark",
  pageOrigin: PAGE,
} as const;

const search = HtmlLocator.role("combobox", {
  name: "Search threads and actions",
});

const messages = HtmlLocator.role("group", { name: "Messages" });

const option = (name: string | RegExp) => HtmlLocator.role("option", { name });

const messagesStatus = Locator.attr("data-slot", "palette-messages-status");

const highlighted = Locator.attr("data-highlighted", "true");

const key = (name: string) =>
  ({
    key: name,
    shift: false,
    ctrl: false,
    meta: false,
    alt: false,
    composing: false,
  }) as const;

const threadPath = (threadId: ThreadId) =>
  formatRoute(
    Route.Thread({ brainId: BRAIN_A, threadId, approvalId: Option.none() })
  );

const openPalette = Effect.gen(function* () {
  const s = yield* HtmlScene.make(CommandPaletteNoDeps, paletteProps);

  return s
    .loaded("sidebar", viewOf(SIDEBAR))
    .loaded("earlier", [{ entries: [], cursor: null }]);
});

describe("searching every thread from the palette", () => {
  it.effect(
    "shows message results under their own heading and opens one at its message with find",
    () =>
      Effect.gen(function* () {
        const s = yield* openPalette;

        s.type(search, "f")
          .expect(messages)
          .toBeAbsent()
          .type(search, "flaky login")
          .expect(messagesStatus)
          .toHaveText("Searching messages")
          .loaded("messages", FOUND)
          .expect(option(/Flaky login notes/u))
          .toHaveText(/Workshop · Title matches/u)
          .expect(option(/Shed tablet/u))
          .toHaveText(
            /Agent: …The shed tablet has a flaky login again.*Garden · 2 matching messages/u
          )
          .expect(Locator.and(HtmlLocator.role("option"), highlighted))
          .toHaveText(/Flaky login notes/u)
          .fire(search, "keydown", key("ArrowDown"))
          .expectExact(HtmlCommand.ScrollIntoView)
          .resolve(HtmlCommand.ScrollIntoView, { found: true })
          .expect(highlighted)
          .toHaveText(/Shed tablet/u)
          .fire(search, "keydown", key("Enter"))
          .expectDefaultPrevented()
          .emitted(CommandPaletteEvents.Navigate({ path: threadPath(THREAD) }))
          .expectExact(OpenFindAt);

        assert.deepStrictEqual(s.pending[0]?.command.args, {
          threadId: THREAD,
          request: { query: "flaky login", entryId: 510, offset: 10 },
        });

        s.resolve(OpenFindAt, Component.noop);
      })
  );

  it.effect(
    "opens a result kept while the next search runs at the text that found it",
    () =>
      Effect.gen(function* () {
        const s = yield* openPalette;

        s.type(search, "flaky login")
          .loaded("messages", FOUND)
          .type(search, "flaky logout")
          .keepPending("messages")
          .click(option(/Shed tablet/u))
          .emitted(CommandPaletteEvents.Navigate({ path: threadPath(THREAD) }))
          .expectExact(OpenFindAt);

        assert.deepStrictEqual(s.pending[0]?.command.args, {
          threadId: THREAD,
          request: { query: "flaky login", entryId: 510, offset: 10 },
        });

        s.resolve(OpenFindAt, Component.noop);
      })
  );

  it.effect("opens a thread found by its title alone without find", () =>
    Effect.gen(function* () {
      const s = yield* openPalette;

      s.type(search, "flaky login")
        .loaded("messages", FOUND)
        .click(option(/Flaky login notes/u))
        .emitted(CommandPaletteEvents.Navigate({ path: threadPath(NOTES) }));

      assert.strictEqual(s.pending.length, 0);
    })
  );

  it.effect("says when nothing matches and when the search fails", () =>
    Effect.gen(function* () {
      const s = yield* openPalette;

      s.type(search, "zzqqxx")
        .loaded("messages", { text: "zzqqxx", hits: [], partial: true })
        .expect(messagesStatus)
        .toHaveText(/No message matches that\./u)
        .expect(Locator.attr("data-slot", "palette-messages-partial"))
        .toHaveText(/Some older threads were not searched/u)
        .type(search, "zzqqxy")
        .loadFailed(
          "messages",
          new BrainRequestFailed({
            operation: "searchThreads",
            reason: "unreachable",
            status: Option.none(),
            code: Option.none(),
            detail: Option.none(),
          })
        )
        .expect(Locator.and(messagesStatus, HtmlLocator.role("alert")))
        .toExist();
    })
  );

  it.effect("wraps an excerpt to two lines on a phone and to one wider", () =>
    Effect.gen(function* () {
      const s = yield* openPalette;

      s.type(search, "flaky login")
        .loaded("messages", FOUND)
        .expect(Locator.attr("data-slot", "palette-message-excerpt"))
        .toHaveAttributes({ class: /\bline-clamp-2\b.*\bmd:truncate\b/u });
    })
  );

  it("searches only in the command list, with at least two characters", () => {
    const model = {
      mode: "command",
      query: "  flaky login  ",
      highlighted: 0,
      findAfterClose: false,
      problem: Option.none(),
      options: { caseSensitive: false, wholeWord: false, regex: false },
    } as const;

    assert.deepStrictEqual(
      messageSearchArgs(paletteProps, model),
      Option.some({ brainId: BRAIN_A, text: "flaky login", limit: 20 })
    );
    assert.isTrue(
      Option.isNone(messageSearchArgs(paletteProps, { ...model, query: " f " }))
    );
    assert.isTrue(
      Option.isNone(
        messageSearchArgs(paletteProps, { ...model, mode: "contents" })
      )
    );
    assert.strictEqual(
      threadSearchPath("  flaky & login ", 20),
      "/api/search/threads?q=flaky%20%26%20login&limit=20"
    );
  });

  it("leaves out a title match the thread list already shows and marks every match", () => {
    const rows = messageRowsOf(FOUND.hits, new Set([NOTES]), "flaky login");

    assert.deepStrictEqual(
      rows.map((row) => row.threadId),
      [THREAD]
    );
    assert.deepStrictEqual(
      queryRangesOf("Flaky login, then flaky  LOGIN.", "flaky login"),
      [{ start: 0, end: 11 }]
    );
  });
});

const itemAt = (
  offset: number,
  role: TranscriptItem["role"],
  content: string
): TranscriptItem => ({
  offset,
  entryId: offset + 500,
  kind: "message",
  role,
  from: null,
  content,
  data: null,
  truncated: false,
});

const windowed: TranscriptState = applyEvent(
  emptyTranscript({ brainId: BRAIN_A, threadId: THREAD }),
  {
    _tag: "Snapshot",
    window: {
      entriesOffset: 250,
      activeEntries: 300,
      items: [
        itemAt(298, "user", "Water the beds"),
        itemAt(299, "assistant", "Watered along the south fence."),
      ],
    },
  }
);

const throughTen = applyEarlier(windowed, {
  entriesOffset: 0,
  activeEntries: 300,
  items: [
    itemAt(10, "assistant", "The shed tablet has a flaky login again."),
    itemAt(11, "user", "Thanks"),
  ],
});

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

const LIST_ID = `transcript-${THREAD}`;

const findInput = HtmlLocator.role("searchbox", { name: "Find" });

const findRequestsKey = (keys: ReadonlyArray<string>): string =>
  keys.find((held) => held.startsWith("find-requests:")) ?? "";

describe("a thread opened from a message result", () => {
  it.effect(
    "opens find with the search text and loads back to the message",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(ThreadViewNoDeps, threadProps);

        s.loaded("detail", detailOf(threadRecord()))
          .loaded("goal", NO_GOAL)
          .keepPending("sidebar");

        assert.strictEqual(findRequestsKey(s.subscriptions), "");

        s.loaded("transcript", windowed).expectMount(
          ObserveList({ id: LIST_ID })
        );

        s.subscription(
          findRequestsKey(s.subscriptions),
          ThreadViewMessage.RequestedFind({
            request: { query: "flaky login", entryId: 510, offset: 10 },
          })
        )
          .expectMount(HighlightFind({ listId: LIST_ID, query: "flaky login" }))
          .expectMount(Dismissal.TrackDismissal({ reasons: ["escape-key"] }))
          .expectMount(FocusInput({ focusToken: 1 }))
          .expect(findInput)
          .toHaveValue("flaky login")
          .expectExact(LoadTranscriptThrough);

        assert.deepStrictEqual(s.pending[0]?.command.args, {
          brainId: BRAIN_A,
          threadId: THREAD,
          offset: 10,
        });

        s.keepPending("find")
          .loaded("transcript", throughTen)
          .resolve(LoadTranscriptThrough, "loaded")
          .expect(Locator.attr("data-jump-key", "assistant:510:0"))
          .toExist();
      })
  );

  it.effect("holds a request until that thread asks for it", () =>
    Effect.gen(function* () {
      const requests = yield* FindRequests;

      yield* requests.publish(NOTES, {
        query: "older",
        entryId: 1,
        offset: 1,
      });
      yield* requests.publish(NOTES, {
        query: "flaky login",
        entryId: 2,
        offset: 2,
      });

      const taken = yield* requests
        .requests(NOTES)
        .pipe(
          Stream.take(1),
          Stream.runCollect,
          Effect.forkChild,
          Effect.flatMap(Fiber.join)
        );

      assert.deepStrictEqual(taken, [
        { query: "flaky login", entryId: 2, offset: 2 },
      ]);
    }).pipe(Effect.provide(FindRequests.layer))
  );
});
