import { RequestId } from "@cairn/domain/Ports";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Fiber, Option, Stream } from "effect";
import { TestClock } from "effect/testing";
import { Component, Subscription } from "effect/ui";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import { PICKABLE_MODES } from "../src/features/Describe.ts";
import {
  ComposerEvents,
  ComposerMessage,
  ComposerNoDeps,
  ComposerTarget,
} from "../src/features/thread/Composer.ts";
import {
  browserDictation,
  dictatedInto,
  dictateTitle,
  DictationEvent,
  FINISH_GRACE,
  finishTitle,
  FinishDictation,
  PROBLEM_TEXT,
  recognizerOf,
} from "../src/features/thread/Dictation.ts";
import type {
  DisclosureMemory,
  HeardEvent,
  Recognizer,
  RecognizerEvents,
} from "../src/features/thread/Dictation.ts";
import { WriteField } from "../src/features/thread/FieldWrite.ts";
import { SubmitTurn } from "../src/queries/BrainCommands.ts";
import { ClearDraft, MintId } from "../src/queries/ClientCommands.ts";
import { BRAIN_A, brainSettings, SONNET, THREAD, viewOf } from "./Fixtures.ts";

type Listeners = {
  [K in keyof RecognizerEvents]: Array<(event: RecognizerEvents[K]) => void>;
};

class FakeRecognizer implements Recognizer {
  continuous = false;
  interimResults = false;
  readonly calls: Array<string> = [];
  readonly listeners: Listeners = { result: [], error: [], end: [] };

  addEventListener<K extends keyof RecognizerEvents>(
    type: K,
    listener: (event: RecognizerEvents[K]) => void
  ): void {
    this.listeners[type].push(listener);
  }

  emit<K extends keyof RecognizerEvents>(
    type: K,
    event: RecognizerEvents[K]
  ): void {
    for (const listener of this.listeners[type]) {
      listener(event);
    }
  }

  start(): void {
    this.calls.push("start");
  }

  stop(): void {
    this.calls.push("stop");
  }

  abort(): void {
    this.calls.push("abort");
  }
}

const recognizersInto = (made: Array<FakeRecognizer>) =>
  class extends FakeRecognizer {
    constructor() {
      super();
      made.push(this);
    }
  };

const memoryOf = (
  seen: boolean
): DisclosureMemory & { remembered: boolean } => {
  const memory: DisclosureMemory & { remembered: boolean } = {
    remembered: seen,
    seen: Effect.sync(() => memory.remembered),
    remember: Effect.sync(() => {
      memory.remembered = true;
    }),
  };

  return memory;
};

const heard = (
  resultIndex: number,
  results: ReadonlyArray<readonly [string, boolean]>
): HeardEvent => ({
  resultIndex,
  results: results.map(([transcript, isFinal]) => ({
    isFinal,
    length: 1,
    0: { transcript },
  })),
});

const listening = (
  seen = true
): Effect.Effect<{
  readonly recognizer: FakeRecognizer;
  readonly memory: ReturnType<typeof memoryOf>;
  readonly engine: ReturnType<typeof browserDictation>;
  readonly events: Fiber.Fiber<ReadonlyArray<DictationEvent>>;
}> =>
  Effect.gen(function* () {
    const made: Array<FakeRecognizer> = [];
    const memory = memoryOf(seen);
    const engine = browserDictation(Option.some(recognizersInto(made)), memory);
    const events = yield* engine
      .listen("session-1")
      .pipe(Stream.runCollect, Effect.forkChild);

    yield* Effect.yieldNow;

    const [recognizer] = made;

    assert.isDefined(recognizer);

    return { recognizer, memory, engine, events };
  });

describe("reading the browser's speech recognition", () => {
  it("reads the recognition constructor as a recognizer, plain or webkit-prefixed", () => {
    const made: Array<FakeRecognizer> = [];
    const Plain = recognizersInto(made);

    assert.deepStrictEqual(
      [
        Option.isSome(recognizerOf({ SpeechRecognition: Plain })),
        Option.isSome(recognizerOf({ webkitSpeechRecognition: Plain })),
        Option.isSome(recognizerOf({ SpeechRecognition: "not a class" })),
        Option.isSome(recognizerOf({})),
      ],
      [true, true, false, false]
    );

    Option.map(
      recognizerOf({ webkitSpeechRecognition: Plain }),
      (Construct) => {
        new Construct().start();
      }
    );

    assert.deepStrictEqual(
      made.map((recognizer) => recognizer.calls),
      [["start"]]
    );
  });

  it.effect(
    "streams interim words as they change and each final phrase once",
    () =>
      Effect.gen(function* () {
        const { recognizer, events } = yield* listening();

        assert.deepStrictEqual(
          {
            continuous: recognizer.continuous,
            interim: recognizer.interimResults,
            calls: recognizer.calls,
          },
          { continuous: true, interim: true, calls: ["start"] }
        );

        recognizer.emit("result", heard(0, [["plant the", false]]));
        recognizer.emit("result", heard(0, [["Plant the beans", true]]));
        recognizer.emit(
          "result",
          heard(0, [
            ["Plant the beans", true],
            [" by the fence", false],
          ])
        );
        recognizer.emit(
          "result",
          heard(1, [
            ["Plant the beans", true],
            [" by the fence", true],
          ])
        );
        recognizer.emit("end", {});

        assert.deepStrictEqual(yield* Fiber.join(events), [
          DictationEvent.Started({ disclose: false }),
          DictationEvent.Heard({ final: "", interim: "plant the" }),
          DictationEvent.Heard({ final: "Plant the beans", interim: "" }),
          DictationEvent.Heard({ final: "", interim: " by the fence" }),
          DictationEvent.Heard({ final: " by the fence", interim: "" }),
          DictationEvent.Ended(),
        ]);
      })
  );

  it.effect("names a refused microphone, and ignores its own abort", () =>
    Effect.gen(function* () {
      const { recognizer, events } = yield* listening();

      recognizer.emit("error", { error: "aborted" });
      recognizer.emit("error", { error: "not-allowed" });
      recognizer.emit("end", {});

      assert.deepStrictEqual(yield* Fiber.join(events), [
        DictationEvent.Started({ disclose: false }),
        DictationEvent.Failed({ problem: "denied" }),
        DictationEvent.Ended(),
      ]);
    })
  );

  it.effect(
    "finishes by stopping the recognizer, and aborts one that never ends",
    () =>
      Effect.gen(function* () {
        const { recognizer, engine, events } = yield* listening();

        yield* engine.finish("session-1");
        yield* Effect.yieldNow;

        assert.deepStrictEqual(recognizer.calls, ["start", "stop"]);

        yield* TestClock.adjust(FINISH_GRACE);

        assert.deepStrictEqual(yield* Fiber.join(events), [
          DictationEvent.Started({ disclose: false }),
          DictationEvent.Ended(),
        ]);
        assert.deepStrictEqual(recognizer.calls, ["start", "stop", "abort"]);
      })
  );

  it.effect("aborts the recognizer when the listener goes away", () =>
    Effect.gen(function* () {
      const { recognizer, events } = yield* listening();

      yield* Fiber.interrupt(events);

      assert.deepStrictEqual(recognizer.calls, ["start", "abort"]);
    })
  );

  it.effect(
    "tells the first session that the audio goes to the browser's maker, and no later one",
    () =>
      Effect.gen(function* () {
        const first = yield* listening(false);

        first.recognizer.emit("end", {});

        const second = yield* first.engine
          .listen("session-2")
          .pipe(Stream.take(1), Stream.runCollect);

        assert.deepStrictEqual(
          {
            first: (yield* Fiber.join(first.events))[0],
            second,
            remembered: first.memory.remembered,
          },
          {
            first: DictationEvent.Started({ disclose: true }),
            second: [DictationEvent.Started({ disclose: false })],
            remembered: true,
          }
        );
      })
  );

  it.effect("reports a browser with no recognition as unsupported", () =>
    Effect.gen(function* () {
      const engine = browserDictation(Option.none(), memoryOf(true));

      assert.deepStrictEqual(
        {
          supported: engine.supported,
          events: yield* Stream.runCollect(engine.listen("session-1")),
        },
        {
          supported: false,
          events: [
            DictationEvent.Failed({ problem: "unsupported" }),
            DictationEvent.Ended(),
          ],
        }
      );
    })
  );
});

describe("placing dictated words", () => {
  it("puts words at the caret with one space on each side that needs it", () => {
    assert.deepStrictEqual(
      [
        dictatedInto("", 0, " Plant the beans "),
        dictatedInto("Water", 5, "the peas"),
        dictatedInto("Water ", 6, "the peas"),
        dictatedInto("Water today", 5, "the peas"),
        dictatedInto("Water", 5, "   "),
      ],
      [
        { text: "Plant the beans", caret: 15 },
        { text: "Water the peas", caret: 14 },
        { text: "Water the peas", caret: 14 },
        { text: "Water the peas today", caret: 14 },
        { text: "Water", caret: 5 },
      ]
    );
  });
});

describe("naming dictation's shortcut", () => {
  it("names the shortcut as it is bound, and leaves out an unassigned one", () => {
    assert.deepStrictEqual(
      [
        dictateTitle(Option.some("Ctrl+Alt+V")),
        dictateTitle(Option.none()),
        finishTitle(Option.some("Ctrl+Alt+V")),
        finishTitle(Option.none()),
      ],
      [
        "Dictate (Ctrl+Alt+V)",
        "Dictate",
        "Finish dictation (Ctrl+Alt+V)",
        "Finish dictation",
      ]
    );
  });
});

const message = HtmlLocator.role("textbox", { name: "Message" });

const dictate = HtmlLocator.role("button", { name: /^Dictate/u });

const SUPPORT = Subscription.keyOf("dictation-support");

const SESSION = Subscription.keyOf("dictation", `${THREAD}:1`);

const dictated = (event: DictationEvent) =>
  ComposerMessage.Dictated({ session: `${THREAD}:1`, event });

const composerScene = () =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(ComposerNoDeps, {
      brainId: BRAIN_A,
      target: ComposerTarget.Thread({
        threadId: THREAD,
        model: Option.some(SONNET),
        permissions: { mode: "auto", allow: [] },
        modes: PICKABLE_MODES,
        working: false,
        stopRequested: false,
      }),
      sendShortcut: "enter",
      followUp: "queue",
      workspaceLabel: "Project checkout",
      placeholder: "Describe the work",
      history: [],
    });
    s.loaded("settings", viewOf(brainSettings()));

    return s;
  });

const supportedScene = () =>
  Effect.gen(function* () {
    const s = yield* composerScene();

    s.subscription(
      SUPPORT,
      ComposerMessage.FoundDictation({ supported: true })
    );

    return s;
  });

describe("dictating into the composer", () => {
  it.effect(
    "shows the microphone only where the browser recognises speech",
    () =>
      Effect.gen(function* () {
        const s = yield* composerScene();

        assert.include(s.subscriptions, SUPPORT);

        s.expect(dictate)
          .toBeAbsent()
          .subscription(
            SUPPORT,
            ComposerMessage.FoundDictation({ supported: false })
          )
          .expect(dictate)
          .toBeAbsent()
          .subscription(
            SUPPORT,
            ComposerMessage.FoundDictation({ supported: true })
          )
          .expect(dictate)
          .toExist();
      })
  );

  it.effect(
    "folds the footer's pickers into More sooner when the microphone takes its room",
    () =>
      Effect.gen(function* () {
        const s = yield* composerScene();
        const footer = Locator.attr("data-slot", "composer-footer");

        s.subscription(
          Subscription.keyOf("composer-width", THREAD),
          ComposerMessage.MeasuredWidth({ width: 400 })
        )
          .expect(footer)
          .toHaveAttributes({ "data-folded": "" })
          .subscription(
            SUPPORT,
            ComposerMessage.FoundDictation({ supported: true })
          )
          .expect(footer)
          .toHaveAttributes({ "data-folded": "model mode workspace" });
      })
  );

  it.effect(
    "shows interim words in the pill and writes final ones into the draft at the caret",
    () =>
      Effect.gen(function* () {
        const s = yield* supportedScene();

        assert.notInclude(s.subscriptions, SESSION);

        s.type(message, "Today:").click(dictate);

        assert.include(s.subscriptions, SESSION);

        s.expect(Locator.attr("data-slot", "dictation-status"))
          .toHaveText("Listening")
          .subscription(
            SESSION,
            dictated(DictationEvent.Heard({ final: "", interim: "plant the" }))
          )
          .expect(Locator.attr("data-slot", "dictation-interim"))
          .toHaveText("plant the")
          .expect(message)
          .toHaveValue("Today:")
          .subscription(
            SESSION,
            dictated(
              DictationEvent.Heard({ final: "plant the beans", interim: "" })
            )
          )
          .expectExact(WriteField)
          .check((current) => {
            assert.deepInclude(current.pending[0]?.command.args, {
              before: "Today:",
              after: "Today: plant the beans",
              selection: { start: 22, end: 22 },
            });
          })
          .resolve(WriteField, false)
          .expect(message)
          .toHaveValue("Today: plant the beans")
          .expect(Locator.attr("data-slot", "dictation-interim"))
          .toHaveText("");
      })
  );

  it.effect(
    "finishes dictation on Send, then sends the draft with the last words in it",
    () =>
      Effect.gen(function* () {
        const s = yield* supportedScene();

        s.click(dictate)
          .subscription(
            SESSION,
            dictated(DictationEvent.Heard({ final: "", interim: "water the" }))
          )
          .click(HtmlLocator.role("button", { name: "Send" }))
          .expectExact(FinishDictation)
          .check((current) => {
            assert.deepStrictEqual(current.pending[0]?.command.args, {
              session: `${THREAD}:1`,
            });
          })
          .resolve(FinishDictation, undefined)
          .expect(Locator.attr("data-slot", "dictation-status"))
          .toHaveText("Finishing")
          .subscription(
            SESSION,
            dictated(
              DictationEvent.Heard({ final: "water the peas", interim: "" })
            )
          )
          .expectExact(WriteField)
          .resolve(WriteField, false)
          .subscription(SESSION, dictated(DictationEvent.Ended()))
          .expectExact(MintId)
          .resolve(MintId, "msg-dictated")
          .emitted(
            ComposerEvents.Outbox({
              requestId: "msg-dictated",
              text: "water the peas",
              attachments: [],
              steer: false,
              state: "sending",
            })
          )
          .expectExact(SubmitTurn);

        assert.notInclude(s.subscriptions, SESSION);
        assert.deepInclude(s.pending[0]?.command.args, {
          text: "water the peas",
        });

        s.resolve(SubmitTurn, {
          accepted: true,
          requestId: RequestId.make("msg-dictated"),
        })
          .emitted(
            ComposerEvents.Outbox({
              requestId: "msg-dictated",
              text: "water the peas",
              attachments: [],
              steer: false,
              state: "accepted",
            }),
            ComposerEvents.Sent({ threadId: THREAD, launched: false })
          )
          .expectExact(ClearDraft)
          .resolve(ClearDraft, Component.noop)
          .expect(message)
          .toHaveValue("");
      })
  );

  it.effect(
    "starts and finishes from the keyboard, and Escape cancels without sending",
    () =>
      Effect.gen(function* () {
        const s = yield* supportedScene();
        const chord = {
          key: "D",
          code: "KeyD",
          shift: true,
          ctrl: true,
          meta: false,
          alt: false,
          composing: false,
          repeat: false,
        };

        s.fireDocument("keydown", chord).expectDefaultPrevented();

        assert.include(s.subscriptions, SESSION);

        s.fireDocument("keydown", chord).expectExact(FinishDictation);
        s.resolve(FinishDictation, undefined)
          .subscription(SESSION, dictated(DictationEvent.Ended()))
          .expect(Locator.attr("data-slot", "dictation"))
          .toBeAbsent()
          .fireDocument("keydown", chord);

        const second = Subscription.keyOf("dictation", `${THREAD}:2`);

        assert.include(s.subscriptions, second);

        s.fireDocument("keydown", {
          ...chord,
          key: "Escape",
          code: "Escape",
          shift: false,
          ctrl: false,
        });

        assert.notInclude(s.subscriptions, second);
        assert.deepStrictEqual(s.pending, []);
      })
  );

  it.effect(
    "shows a note when the browser refuses the microphone, and keeps it after the session ends",
    () =>
      Effect.gen(function* () {
        const s = yield* supportedScene();

        s.click(dictate)
          .subscription(
            SESSION,
            dictated(DictationEvent.Failed({ problem: "denied" }))
          )
          .subscription(SESSION, dictated(DictationEvent.Ended()))
          .expect(Locator.attr("data-slot", "dictation"))
          .toBeAbsent()
          .expect(Locator.attr("data-slot", "dictation-note"))
          .toHaveText(PROBLEM_TEXT.denied)
          .click(
            HtmlLocator.role("button", { name: "Dismiss the dictation note" })
          )
          .expect(Locator.attr("data-slot", "dictation-note"))
          .toBeAbsent();
      })
  );

  it.effect(
    "says on the first session that the browser sends the audio to its maker",
    () =>
      Effect.gen(function* () {
        const s = yield* supportedScene();
        const disclosure = Locator.attr("data-slot", "dictation-disclosure");

        s.click(dictate)
          .expect(disclosure)
          .toBeAbsent()
          .subscription(
            SESSION,
            dictated(DictationEvent.Started({ disclose: true }))
          )
          .expect(disclosure)
          .toHaveText(/sends the audio to its maker/u)
          .subscription(SESSION, dictated(DictationEvent.Ended()))
          .expect(disclosure)
          .toBeAbsent();
      })
  );

  it.effect(
    "tells a browser without recognition so when the shortcut is pressed",
    () =>
      Effect.gen(function* () {
        const s = yield* composerScene();

        s.subscription(
          SUPPORT,
          ComposerMessage.FoundDictation({ supported: false })
        )
          .fireDocument("keydown", {
            key: "D",
            code: "KeyD",
            shift: true,
            ctrl: true,
            meta: false,
            alt: false,
            composing: false,
            repeat: false,
          })
          .expect(Locator.attr("data-slot", "dictation-note"))
          .toHaveText(PROBLEM_TEXT.unsupported);

        assert.notInclude(s.subscriptions, SESSION);
      })
  );
});
