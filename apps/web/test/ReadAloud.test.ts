import { ThreadId } from "@cairn/domain/Ids";
import { afterEach, assert, describe, it, vi } from "@effect/vitest";
import { Effect, Fiber, Layer, Option, Queue, Stream } from "effect";
import type { Scope } from "effect";
import { Component } from "effect/ui";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import {
  ControlReading,
  HighlightReading,
  ReadAloud,
  ReadAloudBarMessage,
  ReadAloudBarNoDeps,
  ReadRowAloud,
  readingShownIn,
  SetReadingSpeed,
  SpeechVoice,
  spokenBlocksOf,
  spokenWordRangeOf,
  wordAt,
} from "../src/features/thread/ReadAloud.ts";
import type { Reading, SpokenWord } from "../src/features/thread/ReadAloud.ts";
import { visibleTextOf } from "../src/features/thread/SelectionMarkdown.ts";
import { ThreadViewNoDeps } from "../src/features/thread/ThreadView.ts";
import { applyEvent, emptyTranscript } from "../src/queries/TranscriptState.ts";
import type { TranscriptItem } from "../src/queries/TranscriptWire.ts";
import { ObserveList } from "../src/timeline/list/Place.ts";
import {
  BRAIN_A,
  detailOf,
  NO_GOAL,
  THREAD,
  threadRecord,
} from "./Fixtures.ts";

interface Utterance {
  readonly text: string;
  readonly rate: number;
}

const BLOCKS = ["Plant the beans.", "Water them daily.", "Pick in July."];

interface ReadingKit {
  readonly reader: ReadAloud["Service"];
  readonly said: Queue.Queue<Utterance>;
  readonly ends: Queue.Queue<ReadonlyArray<SpokenWord>>;
  readonly paused: ReadonlyArray<boolean>;
  readonly until: (
    predicate: (shown: Option.Option<Reading>) => boolean
  ) => Effect.Effect<Option.Option<Option.Option<Reading>>>;
}

const reading = <E>(
  body: (kit: ReadingKit) => Effect.Effect<void, E, Scope.Scope | ReadAloud>
) =>
  Effect.gen(function* () {
    const said = yield* Queue.unbounded<Utterance>();
    const ends = yield* Queue.unbounded<ReadonlyArray<SpokenWord>>();
    const paused: Array<boolean> = [];
    const voice = SpeechVoice.of({
      speak: (text, rate) =>
        Stream.unwrap(
          Effect.gen(function* () {
            yield* Queue.offer(said, { text, rate });

            return Stream.fromIterable(yield* Queue.take(ends));
          })
        ),
      pause: Effect.sync(() => {
        paused.push(true);
      }),
      resume: Effect.sync(() => {
        paused.push(false);
      }),
    });

    yield* Effect.gen(function* () {
      const reader = yield* ReadAloud;

      yield* body({
        reader,
        said,
        ends,
        paused,
        until: (predicate) =>
          reader.reading.pipe(Stream.filter(predicate), Stream.runHead),
      });
    }).pipe(
      Effect.provide(
        ReadAloud.layerNoDeps.pipe(
          Layer.provide(Layer.succeed(SpeechVoice, voice))
        )
      )
    );
  }).pipe(Effect.scoped);

const atBlock =
  (index: number, paused: boolean) => (shown: Option.Option<Reading>) =>
    Option.exists(
      shown,
      (current) => current.index === index && current.paused === paused
    );

describe("reading a reply aloud", () => {
  it.effect(
    "queues the reply's blocks in order and a pause holds the queue",
    () =>
      reading(({ ends, paused, reader, said, until }) =>
        Effect.gen(function* () {
          yield* reader.read(THREAD, "assistant:1", BLOCKS);

          assert.strictEqual(
            (yield* Queue.take(said)).text,
            "Plant the beans."
          );

          yield* Queue.offer(ends, []);

          assert.strictEqual(
            (yield* Queue.take(said)).text,
            "Water them daily."
          );

          yield* reader.pause;
          yield* Queue.offer(ends, []);
          yield* until(atBlock(2, true));
          yield* Effect.yieldNow;
          yield* Effect.yieldNow;

          assert.strictEqual(yield* Queue.size(said), 0);
          assert.deepStrictEqual(paused, [true]);

          yield* reader.resume;

          assert.strictEqual((yield* Queue.take(said)).text, "Pick in July.");

          yield* Queue.offer(ends, []);
          yield* until(Option.isNone);
        })
      )
  );

  it.effect(
    "restarts the block at a new speed and keeps it for the next block",
    () =>
      reading(({ ends, reader, said, until }) =>
        Effect.gen(function* () {
          yield* reader.read(THREAD, "assistant:1", BLOCKS);
          yield* Queue.take(said);
          yield* reader.setSpeed(1.5);

          assert.deepStrictEqual(yield* Queue.take(said), {
            text: "Plant the beans.",
            rate: 1.5,
          });

          yield* Queue.offer(ends, [wordAt(BLOCKS[0] ?? "", 6)]);

          const next = yield* until(atBlock(1, false));

          assert.isTrue(Option.isSome(next));
          assert.deepStrictEqual(yield* Queue.take(said), {
            text: "Water them daily.",
            rate: 1.5,
          });

          yield* reader.stop;
          yield* until(Option.isNone);
        })
      )
  );

  it.effect(
    "stops when the bar of the thread being read leaves, not another thread's",
    () =>
      reading(({ reader, said, until }) =>
        Effect.gen(function* () {
          yield* reader.read(THREAD, "assistant:1", BLOCKS);
          yield* Queue.take(said);

          const elsewhere = yield* Effect.forkChild(
            Stream.runDrain(readingShownIn(ThreadId.make("thread-elsewhere")))
          );
          const here = yield* Effect.forkChild(
            Stream.runDrain(readingShownIn(THREAD))
          );

          yield* Effect.yieldNow;
          yield* Fiber.interrupt(elsewhere);

          assert.isTrue(Option.isSome(yield* until(atBlock(0, false))));

          yield* Fiber.interrupt(here);

          assert.deepStrictEqual(
            yield* Stream.runHead(reader.reading),
            Option.some(Option.none())
          );
        })
      )
  );

  it("finds the word a boundary event points at", () => {
    assert.deepStrictEqual(wordAt("Plant the beans.", 10), {
      start: 10,
      end: 15,
    });
  });
});

const CHIPPED =
  '<p id="chipped">Open <button type="button" data-slot="file-link">main.ts</button> and <span aria-hidden="true">x</span>read it.</p>';

describe("the word highlight", () => {
  it("marks the spoken word past a file chip and hidden text", () => {
    document.body.innerHTML = CHIPPED;

    const block = document.querySelector("#chipped");

    assert.isNotNull(block);

    const text = visibleTextOf(block);
    const start = text.indexOf("read");

    assert.strictEqual(text, "Open main.ts and read it.");
    assert.deepStrictEqual(
      Option.map(spokenWordRangeOf(block, wordAt(text, start)), String),
      Option.some("read")
    );
    assert.deepStrictEqual(
      Option.map(
        spokenWordRangeOf(block, wordAt(text, text.indexOf("main"))),
        String
      ),
      Option.some("main")
    );
  });
});

const ROW =
  '<div data-slot="thread-view" data-thread="thread-garden"><article data-read-key="assistant:1">' +
  '<h3 class="sr-only" data-copy-skip="">Assistant</h3>' +
  '<div class="chat-markdown">' +
  "<h2>Beds</h2>" +
  "<p>Plant the beans.</p>" +
  "<ul><li>Water them <strong>daily</strong>.</li><li><p>Pick in July.</p></li></ul>" +
  '<div data-slot="code-block"><pre><code><p>const skipped = 1;</p></code></pre></div>' +
  "<table><tbody><tr><td><p>In a table</p></td></tr></tbody></table>" +
  "<blockquote><p>Quoted.</p></blockquote>" +
  "<p> </p>" +
  "</div>" +
  '<div data-slot="assistant-meta" data-copy-skip=""><span>10:42</span><button type="button">Read aloud</button></div>' +
  "</article></div>";

describe("choosing what a reply reads", () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  it("reads headings, paragraphs, list items and quotes, not code, tables, meta or empty blocks", () => {
    document.body.innerHTML = ROW;

    const row = document.querySelector('[data-read-key="assistant:1"]');

    assert.isNotNull(row);
    assert.deepStrictEqual(spokenBlocksOf(row).map(visibleTextOf), [
      "Beds",
      "Plant the beans.",
      "Water them daily.",
      "Pick in July.",
      "Quoted.",
    ]);
  });
});

const READING: Reading = {
  threadId: THREAD,
  rowKey: "assistant:1",
  blocks: BLOCKS,
  index: 1,
  word: Option.none(),
  paused: false,
  speed: 1,
};

const bar = HtmlLocator.role("toolbar", { name: "Read aloud" });

const readAloudButton = (name: string) => HtmlLocator.role("button", { name });

const heard = (shown: Option.Option<Reading>) =>
  ReadAloudBarMessage.GotReading({ reading: shown });

const highlightOf = (shown: Reading) =>
  HighlightReading({
    threadId: shown.threadId,
    rowKey: shown.rowKey,
    index: shown.index,
    word: shown.word,
  });

describe("the read aloud bar", () => {
  it.effect("shows nothing until its thread is being read", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ReadAloudBarNoDeps, { threadId: THREAD });

      s.expect(bar).toBeAbsent();
    })
  );

  it.effect(
    "says the part being read and pauses, resumes, changes speed and stops",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(ReadAloudBarNoDeps, {
          threadId: THREAD,
        });
        const key = s.subscriptions[0] ?? "";

        s.subscription(key, heard(Option.some(READING)))
          .expectMount(highlightOf(READING))
          .expect(Locator.attr("data-slot", "read-aloud-status"))
          .toHaveText("Reading aloud, part 2 of 3")
          .click(readAloudButton("Pause"))
          .expectExact(ControlReading.make({ action: "pause" }))
          .resolve(ControlReading, Component.noop)
          .subscription(key, heard(Option.some({ ...READING, paused: true })))
          .expect(Locator.attr("data-slot", "read-aloud-status"))
          .toHaveText("Paused")
          .click(readAloudButton("Resume"))
          .expectExact(ControlReading.make({ action: "resume" }))
          .resolve(ControlReading, Component.noop)
          .change(
            HtmlLocator.role("combobox", { name: "Reading speed" }),
            "1.5"
          )
          .expectExact(SetReadingSpeed.make({ speed: 1.5 }))
          .resolve(SetReadingSpeed, Component.noop)
          .click(readAloudButton("Stop"))
          .expectExact(ControlReading.make({ action: "stop" }))
          .resolve(ControlReading, Component.noop)
          .subscription(key, heard(Option.none()))
          .expect(bar)
          .toBeAbsent();
      })
  );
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

const answered = applyEvent(
  emptyTranscript({ brainId: BRAIN_A, threadId: THREAD }),
  {
    _tag: "Snapshot",
    window: {
      entriesOffset: 0,
      activeEntries: 2,
      items: [
        itemAt(0, "user", "Plan the raised beds"),
        itemAt(1, "assistant", "Three beds along the south fence."),
      ],
    },
  }
);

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

const openThread = Effect.gen(function* () {
  const s = yield* HtmlScene.make(ThreadViewNoDeps, threadProps);

  return s
    .loaded("detail", detailOf(threadRecord()))
    .loaded("goal", NO_GOAL)
    .keepPending("sidebar")
    .loaded("transcript", answered)
    .expectMount(ObserveList({ id: "transcript-thread-garden" }));
});

const readAloudInMeta = Locator.inside(
  Locator.attr("data-slot", "assistant-meta"),
  readAloudButton("Read aloud")
);

describe("the Read aloud button", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.effect("sits in a reply's meta line and reads that reply", () =>
    Effect.gen(function* () {
      vi.stubGlobal("speechSynthesis", {});
      vi.stubGlobal("SpeechSynthesisUtterance", Object);

      const s = yield* openThread;

      s.expect(readAloudInMeta).toHaveCount(1).click(readAloudInMeta);

      s.expectExact(
        ReadRowAloud.make({ threadId: THREAD, rowKey: "assistant:501:0" })
      )
        .resolve(ReadRowAloud, Component.noop)
        .expect(Locator.attr("data-read-key", "assistant:501:0"))
        .toHaveText(/Three beds along the south fence\./u);
    })
  );

  it.effect("is not offered where the browser has no voice", () =>
    Effect.gen(function* () {
      const s = yield* openThread;

      s.expect(readAloudInMeta).toBeAbsent();
    })
  );
});
