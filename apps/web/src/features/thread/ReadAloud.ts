import { ThreadId } from "@cairn/domain/Ids";
import {
  Cause,
  Context,
  Effect,
  FiberHandle,
  Layer,
  Option,
  Predicate,
  Queue,
  Ref,
  Schema,
  Stream,
  SubscriptionRef,
} from "effect";
import { Command, Component, Mount, Subscription, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import {
  classNames,
  FOCUS_RING,
  TYPE,
  WEIGHT_MEDIUM,
} from "../../kit/Classes.ts";
import { Icon } from "../../kit/Icons.ts";
import {
  isCopySkipped,
  visibleTextNodesOf,
  visibleTextOf,
} from "./SelectionMarkdown.ts";

export const READ_KEY = "data-read-key";

export const READ_ALOUD_LABEL = "Read aloud";

export const READ_BLOCK_HIGHLIGHT = "read-aloud-block";

export const READ_WORD_HIGHLIGHT = "read-aloud-word";

export const READING_SPEEDS: ReadonlyArray<number> = [0.75, 1, 1.25, 1.5, 2];

export const SpokenWord = Schema.Struct({
  start: Schema.Finite,
  end: Schema.Finite,
});

export type SpokenWord = typeof SpokenWord.Type;

export class SpeechUnavailable extends Schema.TaggedError<SpeechUnavailable>()(
  "SpeechUnavailable",
  {
    message: Schema.String,
    reason: Schema.Literals(["unsupported", "failed"]),
  }
) {}

export const Reading = Schema.Struct({
  threadId: ThreadId,
  rowKey: Schema.String,
  blocks: Schema.Array(Schema.String),
  index: Schema.Finite,
  word: Schema.Option(SpokenWord),
  paused: Schema.Boolean,
  speed: Schema.Finite,
});

export type Reading = typeof Reading.Type;

const WORD_END = /[\s.,;:!?)"\]}]/u;

export const wordAt = (text: string, start: number): SpokenWord => {
  let end = start;

  while (end < text.length && !WORD_END.test(text.charAt(end))) {
    end += 1;
  }

  return { start, end: Math.max(end, start + 1) };
};

const speechOf = (): Option.Option<SpeechSynthesis> =>
  Predicate.hasProperty(globalThis, "speechSynthesis") &&
  Predicate.hasProperty(globalThis, "SpeechSynthesisUtterance")
    ? Option.some(globalThis.speechSynthesis)
    : Option.none();

export const speechAvailable = (): boolean => Option.isSome(speechOf());

const QUIET_ERRORS: ReadonlySet<string> = new Set(["interrupted", "canceled"]);

const spokenStream = (
  synthesis: SpeechSynthesis,
  text: string,
  rate: number
): Stream.Stream<SpokenWord, SpeechUnavailable> =>
  Stream.callback<SpokenWord, SpeechUnavailable>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const utterance = new SpeechSynthesisUtterance(text);
        const controller = new AbortController();
        const listening = { signal: controller.signal };

        utterance.rate = rate;
        utterance.addEventListener(
          "boundary",
          (event) => {
            if (event.name === "word") {
              Queue.offerUnsafe(queue, wordAt(text, event.charIndex));
            }
          },
          listening
        );
        utterance.addEventListener(
          "end",
          () => {
            Queue.endUnsafe(queue);
          },
          listening
        );
        utterance.addEventListener(
          "error",
          (event) => {
            if (QUIET_ERRORS.has(event.error)) {
              Queue.endUnsafe(queue);

              return;
            }

            Queue.failCauseUnsafe(
              queue,
              Cause.fail(
                new SpeechUnavailable({
                  message: `Read aloud stopped: the system voice failed (${event.error}). Try again or pick another voice in the system settings.`,
                  reason: "failed",
                })
              )
            );
          },
          listening
        );
        synthesis.resume();
        synthesis.speak(utterance);

        return controller;
      }),
      (controller) =>
        Effect.sync(() => {
          controller.abort();
          synthesis.cancel();
        })
    )
  );

export class SpeechVoice extends Context.Service<
  SpeechVoice,
  {
    speak(
      text: string,
      rate: number
    ): Stream.Stream<SpokenWord, SpeechUnavailable>;
    readonly pause: Effect.Effect<void>;
    readonly resume: Effect.Effect<void>;
  }
>()("cairn/web/features/thread/ReadAloud/SpeechVoice") {
  static readonly layer = Layer.succeed(
    SpeechVoice,
    SpeechVoice.of({
      speak: (text, rate) =>
        Option.match(speechOf(), {
          onNone: () =>
            Stream.fail(
              new SpeechUnavailable({
                message:
                  "Read aloud is not available: this browser has no system voices.",
                reason: "unsupported",
              })
            ),
          onSome: (synthesis) => spokenStream(synthesis, text, rate),
        }),
      pause: Effect.sync(() => {
        Option.map(speechOf(), (synthesis) => {
          synthesis.pause();
        });
      }),
      resume: Effect.sync(() => {
        Option.map(speechOf(), (synthesis) => {
          synthesis.resume();
        });
      }),
    })
  );
}

export class ReadAloud extends Context.Service<
  ReadAloud,
  {
    read(
      threadId: ThreadId,
      rowKey: string,
      blocks: ReadonlyArray<string>
    ): Effect.Effect<void>;
    readonly pause: Effect.Effect<void>;
    readonly resume: Effect.Effect<void>;
    readonly stop: Effect.Effect<void>;
    stopIn(threadId: ThreadId): Effect.Effect<void>;
    setSpeed(speed: number): Effect.Effect<void>;
    readonly reading: Stream.Stream<Option.Option<Reading>>;
  }
>()("cairn/web/features/thread/ReadAloud/ReadAloud") {
  static readonly layerNoDeps = Layer.effect(
    ReadAloud,
    Effect.gen(function* () {
      const voice = yield* SpeechVoice;
      const state = yield* SubscriptionRef.make<Option.Option<Reading>>(
        Option.none()
      );
      const playing = yield* FiberHandle.make();
      const lastSpeed = yield* Ref.make(1);

      const resumed = SubscriptionRef.changes(state).pipe(
        Stream.filter((held) => !Option.exists(held, (shown) => shown.paused)),
        Stream.runHead
      );

      const speakBlock = Effect.fnUntraced(function* (shown: Reading) {
        const text = shown.blocks[shown.index] ?? "";

        yield* voice.speak(text, shown.speed).pipe(
          Stream.runForEach((word) =>
            SubscriptionRef.update(state, (held) =>
              Option.map(held, (current) => ({
                ...current,
                word: Option.some(word),
              }))
            )
          ),
          Effect.catchTag("SpeechUnavailable", (unavailable) =>
            Effect.logWarning(unavailable.message).pipe(
              Effect.andThen(SubscriptionRef.set(state, Option.none()))
            )
          )
        );
      });

      const play: Effect.Effect<void> = Effect.gen(function* () {
        while (true) {
          const held = yield* SubscriptionRef.get(state);

          if (Option.isNone(held)) {
            return;
          }

          if (held.value.paused) {
            yield* resumed;
            continue;
          }

          if (held.value.index >= held.value.blocks.length) {
            yield* SubscriptionRef.set(state, Option.none());

            return;
          }

          yield* speakBlock(held.value);
          yield* SubscriptionRef.update(state, (after) =>
            Option.map(after, (current) =>
              current.index === held.value.index
                ? { ...current, index: current.index + 1, word: Option.none() }
                : current
            )
          );
        }
      });

      const restart = FiberHandle.run(playing, play);

      const read = Effect.fn("ReadAloud.read")(function* (
        threadId: ThreadId,
        rowKey: string,
        blocks: ReadonlyArray<string>
      ) {
        yield* FiberHandle.clear(playing);
        yield* SubscriptionRef.set(
          state,
          Option.some({
            threadId,
            rowKey,
            blocks,
            index: 0,
            word: Option.none(),
            paused: false,
            speed: yield* Ref.get(lastSpeed),
          })
        );
        yield* restart;
      });

      const setPaused = (paused: boolean) =>
        SubscriptionRef.update(state, (held) =>
          Option.map(held, (current) => ({ ...current, paused }))
        );

      const pause = Effect.gen(function* () {
        yield* setPaused(true);
        yield* voice.pause;
      }).pipe(Effect.withSpan("ReadAloud.pause"));

      const resume = Effect.gen(function* () {
        yield* voice.resume;
        yield* setPaused(false);
      }).pipe(Effect.withSpan("ReadAloud.resume"));

      const stop = Effect.gen(function* () {
        yield* FiberHandle.clear(playing);
        yield* SubscriptionRef.set(state, Option.none());
      }).pipe(Effect.withSpan("ReadAloud.stop"));

      const stopIn = Effect.fn("ReadAloud.stopIn")(function* (
        threadId: ThreadId
      ) {
        const held = yield* SubscriptionRef.get(state);

        if (Option.exists(held, (shown) => shown.threadId === threadId)) {
          yield* stop;
        }
      });

      const setSpeed = Effect.fn("ReadAloud.setSpeed")(function* (
        next: number
      ) {
        yield* Ref.set(lastSpeed, next);

        const held = yield* SubscriptionRef.get(state);

        if (Option.isNone(held)) {
          return;
        }

        yield* FiberHandle.clear(playing);
        yield* SubscriptionRef.set(
          state,
          Option.some({ ...held.value, speed: next, word: Option.none() })
        );
        yield* restart;
      });

      return ReadAloud.of({
        read,
        pause,
        resume,
        stop,
        stopIn,
        setSpeed,
        reading: SubscriptionRef.changes(state),
      });
    })
  );

  static readonly layer = this.layerNoDeps.pipe(
    Layer.provide(SpeechVoice.layer)
  );
}

const BLOCK_SELECTOR = "p, h1, h2, h3, h4, h5, h6, li, blockquote, summary";

const rowSelector = (threadId: ThreadId, rowKey: string): string =>
  `[data-slot="thread-view"][data-thread="${CSS.escape(threadId)}"] [${READ_KEY}="${CSS.escape(rowKey)}"]`;

const isSpokenBlock = (element: Element): boolean =>
  !isCopySkipped(element) &&
  element.closest('[data-slot="code-block"], table') === null &&
  element.querySelector(BLOCK_SELECTOR) === null;

export const spokenBlocksOf = (row: Element): ReadonlyArray<Element> =>
  [...row.querySelectorAll(BLOCK_SELECTOR)].filter(
    (element) => isSpokenBlock(element) && visibleTextOf(element).trim() !== ""
  );

const rowOf = (threadId: ThreadId, rowKey: string): Option.Option<Element> =>
  Option.fromNullishOr(document.querySelector(rowSelector(threadId, rowKey)));

export class ReadRowAloud extends Command.Service<ReadRowAloud>()(
  "cairn/web/ReadRowAloud",
  { args: { threadId: ThreadId, rowKey: Schema.String } }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const reader = yield* ReadAloud;

      return ({ threadId, rowKey }) =>
        Effect.gen(function* () {
          const blocks = yield* Effect.sync(() =>
            Option.match(rowOf(threadId, rowKey), {
              onNone: (): ReadonlyArray<string> => [],
              onSome: (row) => spokenBlocksOf(row).map(visibleTextOf),
            })
          );

          if (blocks.length > 0) {
            yield* reader.read(threadId, rowKey, blocks);
          }
        });
    })
  );
}

export const ReadingAction = Schema.Literals(["pause", "resume", "stop"]);

export type ReadingAction = typeof ReadingAction.Type;

export class ControlReading extends Command.Service<ControlReading>()(
  "cairn/web/ControlReading",
  { args: { action: ReadingAction } }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const reader = yield* ReadAloud;

      return ({ action }) => {
        if (action === "pause") {
          return reader.pause;
        }

        return action === "resume" ? reader.resume : reader.stop;
      };
    })
  );
}

export class SetReadingSpeed extends Command.Service<SetReadingSpeed>()(
  "cairn/web/SetReadingSpeed",
  { args: { speed: Schema.Finite } }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const reader = yield* ReadAloud;

      return ({ speed }) => reader.setSpeed(speed);
    })
  );
}

export const spokenWordRangeOf = (
  block: Element,
  word: SpokenWord
): Option.Option<Range> => {
  let offset = 0;

  for (const node of visibleTextNodesOf(block)) {
    const { length } = node.data;

    if (word.start < offset + length) {
      const range = document.createRange();

      range.setStart(node, word.start - offset);
      range.setEnd(node, Math.min(length, word.end - offset));

      return Option.some(range);
    }

    offset += length;
  }

  return Option.none();
};

export const ReadingMark = Schema.Struct({
  threadId: ThreadId,
  rowKey: Schema.String,
  index: Schema.Finite,
  word: Schema.Option(SpokenWord),
});

export type ReadingMark = typeof ReadingMark.Type;

const supportsHighlights = (): boolean =>
  Predicate.hasProperty(CSS, "highlights") &&
  Predicate.hasProperty(globalThis, "Highlight");

const clearReadingHighlights = () => {
  CSS.highlights.delete(READ_BLOCK_HIGHLIGHT);
  CSS.highlights.delete(READ_WORD_HIGHLIGHT);
};

const paintReading = (mark: ReadingMark) => {
  const block = Option.flatMap(rowOf(mark.threadId, mark.rowKey), (row) =>
    Option.fromUndefinedOr(spokenBlocksOf(row)[mark.index])
  );

  if (Option.isNone(block)) {
    clearReadingHighlights();

    return;
  }

  const whole = document.createRange();

  whole.selectNodeContents(block.value);
  CSS.highlights.set(READ_BLOCK_HIGHLIGHT, new Highlight(whole));

  const word = Option.flatMap(mark.word, (spoken) =>
    spokenWordRangeOf(block.value, spoken)
  );

  if (Option.isSome(word)) {
    CSS.highlights.set(READ_WORD_HIGHLIGHT, new Highlight(word.value));
  } else {
    CSS.highlights.delete(READ_WORD_HIGHLIGHT);
  }
};

const OBSERVED: MutationObserverInit = {
  childList: true,
  subtree: true,
  characterData: true,
};

const makeReadingPainter = (first: ReadingMark) => {
  let current = first;
  let frame = 0;
  const observer = new MutationObserver(() => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      paintReading(current);
    });
  });

  observer.observe(document.body, OBSERVED);
  paintReading(current);

  return {
    follow: (next: ReadingMark) => {
      current = next;
      paintReading(current);
    },
    dispose: () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
      clearReadingHighlights();
    },
  };
};

export const HighlightReading = Mount.make(
  "HighlightReading",
  { args: ReadingMark.fields },
  (_node: HTMLElement, args, changes) =>
    supportsHighlights()
      ? Effect.gen(function* () {
          const painter = yield* Effect.acquireRelease(
            Effect.sync(() => makeReadingPainter(args)),
            (held) => Effect.sync(held.dispose)
          );

          yield* Stream.runForEach(changes, (next) =>
            Effect.sync(() => {
              painter.follow(next);
            })
          );

          return Component.noop;
        })
      : Effect.succeed(Component.noop)
);

export const ReadAloudBarProps = Schema.Struct({ threadId: ThreadId });

export const ReadAloudBarModel = Schema.Struct({
  reading: Schema.Option(Reading),
});

export const ReadAloudBarMessage = UiSchema.TaggedEnum({
  GotReading: { reading: Schema.Option(Reading) },
  ClickedPause: {},
  ClickedResume: {},
  ClickedStop: {},
  PickedSpeed: { value: Schema.String },
});

export const readingShownIn = (threadId: ThreadId) =>
  Stream.unwrap(
    Effect.gen(function* () {
      const reader = yield* ReadAloud;

      return reader.reading.pipe(
        Stream.map((reading) =>
          ReadAloudBarMessage.GotReading({
            reading: Option.filter(
              reading,
              (shown) => shown.threadId === threadId
            ),
          })
        ),
        Stream.ensuring(reader.stopIn(threadId))
      );
    })
  );

const BAR_BUTTON = classNames(
  "inline-flex h-7 cursor-pointer items-center gap-(--space-1) rounded-(--radius-small) px-2 text-ink-2 hover:bg-select-1 hover:text-ink-1",
  FOCUS_RING
);

export const speedLabel = (speed: number): string => `${String(speed)}×`;

export const readingStatus = (reading: Reading): string =>
  reading.paused
    ? "Paused"
    : `Reading aloud, part ${String(Math.min(reading.index + 1, reading.blocks.length))} of ${String(reading.blocks.length)}`;

export const ReadAloudBarNoDeps = Html.component({
  name: "ReadAloudBar",
  props: ReadAloudBarProps,
  model: ReadAloudBarModel,
  message: ReadAloudBarMessage,
}).make({
  init: () => ({ reading: Option.none() }),
  update: {
    GotReading: ($, { reading }) => $.set({ reading }),
    ClickedPause: ($) => $.run(ControlReading.make({ action: "pause" })),
    ClickedResume: ($) => $.run(ControlReading.make({ action: "resume" })),
    ClickedStop: ($) => $.run(ControlReading.make({ action: "stop" })),
    PickedSpeed: ($, { value }) => {
      const speed = Number(value);

      return READING_SPEEDS.includes(speed)
        ? $.run(SetReadingSpeed.make({ speed }))
        : $.model;
    },
  },
  subscriptions: ($) => [
    Subscription.make("read-aloud", $.props.threadId, readingShownIn),
  ],
  view: (h, model) =>
    Option.match(model.reading, {
      onNone: () => h.div.key("read-aloud-idle").class("contents"),
      onSome: (reading) =>
        h.div
          .key("read-aloud-bar")
          .attrs({
            "data-slot": "read-aloud-bar",
            role: "toolbar",
            "aria-label": READ_ALOUD_LABEL,
          })
          .class(
            "mx-auto flex w-full max-w-(--chat-content-max-width) items-center gap-(--space-2) px-(--space-4) py-(--space-1) text-ink-2",
            TYPE.small
          )
          .onMount(
            HighlightReading({
              threadId: reading.threadId,
              rowKey: reading.rowKey,
              index: reading.index,
              word: reading.word,
            })
          )
          .children(
            h.button
              .attrs({ type: "button", "data-slot": "read-aloud-toggle" })
              .class(BAR_BUTTON)
              .on(
                "click",
                reading.paused
                  ? ReadAloudBarMessage.ClickedResume()
                  : ReadAloudBarMessage.ClickedPause()
              )
              .children(
                reading.paused && Icon(h, "Play", "small"),
                reading.paused ? "Resume" : "Pause"
              ),
            h.span
              .attr("data-slot", "read-aloud-status")
              .class("min-w-0 flex-1 truncate", WEIGHT_MEDIUM)
              .children(readingStatus(reading)),
            h.select
              .attrs({ "aria-label": "Reading speed", name: "reading-speed" })
              .class(
                classNames(
                  "h-7 cursor-pointer rounded-(--radius-small) bg-transparent px-1 text-ink-2",
                  FOCUS_RING
                ),
                TYPE.small
              )
              .value(String(reading.speed))
              .on("change", ({ value }) =>
                ReadAloudBarMessage.PickedSpeed({ value })
              )
              .children(
                READING_SPEEDS.map((speed) =>
                  h.option
                    .key(String(speed))
                    .attr("value", String(speed))
                    .selected(speed === reading.speed)
                    .children(speedLabel(speed))
                )
              ),
            h.button
              .attrs({ type: "button", "data-slot": "read-aloud-stop" })
              .class(BAR_BUTTON)
              .on("click", ReadAloudBarMessage.ClickedStop())
              .children(Icon(h, "StopCircle", "small"), "Stop")
          ),
    }),
});
