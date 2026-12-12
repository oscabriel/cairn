import { assert, describe, it } from "@effect/vitest";
import { Effect, Layer, Option, Queue, Stream } from "effect";
import type { Scope } from "effect";

import {
  ReadAloud,
  SpeechVoice,
  wordAt,
} from "../src/features/thread/ReadAloud.ts";
import type { Reading, SpokenWord } from "../src/features/thread/ReadAloud.ts";
import { THREAD } from "./Fixtures.ts";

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
  body: (kit: ReadingKit) => Effect.Effect<void, E, Scope.Scope>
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

  it("finds the word a boundary event points at", () => {
    assert.deepStrictEqual(wordAt("Plant the beans.", 10), {
      start: 10,
      end: 15,
    });
  });
});
