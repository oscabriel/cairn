import {
  Context,
  Duration,
  Effect,
  Latch,
  Option,
  Predicate,
  Queue,
  Schema,
  Stream,
} from "effect";
import { Command, UiSchema } from "effect/ui";
import type { Html } from "effect/ui/html";

import {
  classNames,
  FEEDBACK_MOTION,
  DISABLED,
  FOCUS_RING,
  HIT_TARGET,
  TYPE,
} from "../../kit/Classes.ts";
import { Icon } from "../../kit/Icons.ts";

export const DictationProblem = Schema.Literals([
  "unsupported",
  "denied",
  "no-microphone",
  "no-speech",
  "network",
  "language",
  "failed",
]);

export type DictationProblem = typeof DictationProblem.Type;

export const DictationEvent = UiSchema.TaggedEnum({
  Started: { disclose: Schema.Boolean },
  Heard: { final: Schema.String, interim: Schema.String },
  Failed: { problem: DictationProblem },
  Ended: {},
});

export type DictationEvent = typeof DictationEvent.Type;

export const DictationSession = Schema.Struct({
  id: Schema.String,
  interim: Schema.String,
  disclose: Schema.Boolean,
  finishing: Schema.Boolean,
  sendAfter: Schema.Option(Schema.Boolean),
});

export type DictationSession = typeof DictationSession.Type;

export const DictationState = Schema.Struct({
  supported: Schema.Boolean,
  started: Schema.Finite,
  session: Schema.Option(DictationSession),
  note: Schema.Option(DictationProblem),
});

export type DictationState = typeof DictationState.Type;

export const IDLE_DICTATION: DictationState = {
  supported: false,
  started: 0,
  session: Option.none(),
  note: Option.none(),
};

const hinted = (text: string, keyText: Option.Option<string>): string =>
  Option.match(keyText, {
    onNone: () => text,
    onSome: (key) => `${text} (${key})`,
  });

export const dictateTitle = (keyText: Option.Option<string>): string =>
  hinted("Dictate", keyText);

export const finishTitle = (keyText: Option.Option<string>): string =>
  hinted("Finish dictation", keyText);

export const DISCLOSURE_TEXT =
  "Dictation uses the browser's own speech service, which sends the audio to its maker: Google for Chrome and Edge, Apple for Safari.";

export const PROBLEM_TEXT: Readonly<Record<DictationProblem, string>> = {
  unsupported:
    "This browser has no speech recognition. Dictation works in Chrome, Edge and Safari.",
  denied:
    "Dictation needs the microphone. Allow it for this site in the browser's settings, then try again.",
  "no-microphone":
    "Dictation found no microphone. Connect one, then try again.",
  "no-speech": "Dictation heard no speech. Try again closer to the microphone.",
  network:
    "Dictation could not reach the browser's speech service. Check the connection, then try again.",
  language:
    "The browser's speech service does not support this page's language.",
  failed: "Dictation stopped because the browser's speech service failed.",
};

export interface HeardAlternative {
  readonly transcript: string;
}

export interface HeardResult {
  readonly isFinal: boolean;
  readonly length: number;
  readonly [index: number]: HeardAlternative | undefined;
}

export interface HeardResults {
  readonly length: number;
  readonly [index: number]: HeardResult | undefined;
}

export interface HeardEvent {
  readonly resultIndex: number;
  readonly results: HeardResults;
}

export interface RecognitionError {
  readonly error: string;
}

export interface RecognizerEvents {
  readonly result: HeardEvent;
  readonly error: RecognitionError;
  readonly end: object;
}

export interface Recognizer {
  continuous: boolean;
  interimResults: boolean;
  addEventListener<K extends keyof RecognizerEvents>(
    type: K,
    listener: (event: RecognizerEvents[K]) => void
  ): void;
  start(): void;
  stop(): void;
  abort(): void;
}

export type RecognizerConstructor = new () => Recognizer;

const RECOGNIZER_NAMES = ["SpeechRecognition", "webkitSpeechRecognition"];

const constructorNamed = (
  host: object,
  name: string
): Option.Option<RecognizerConstructor> => {
  if (!Predicate.hasProperty(host, name)) {
    return Option.none();
  }

  const value = host[name];

  return Predicate.isFunction(value)
    ? // oxlint-disable-next-line typescript/no-unsafe-type-assertion
      Option.some(value as RecognizerConstructor)
    : Option.none();
};

export const recognizerOf = (
  host: object
): Option.Option<RecognizerConstructor> =>
  Option.firstSomeOf(
    RECOGNIZER_NAMES.map((name) => constructorNamed(host, name))
  );

const PROBLEM_OF_ERROR: Readonly<Record<string, DictationProblem>> = {
  "not-allowed": "denied",
  "service-not-allowed": "denied",
  "audio-capture": "no-microphone",
  "no-speech": "no-speech",
  network: "network",
  "language-not-supported": "language",
};

export const problemOfError = (
  error: string
): Option.Option<DictationProblem> =>
  error === "aborted"
    ? Option.none()
    : Option.some(PROBLEM_OF_ERROR[error] ?? "failed");

export interface HeardWords {
  readonly final: string;
  readonly interim: string;
  readonly finalised: number;
}

export const heardWordsOf = (
  event: HeardEvent,
  finalised: number
): HeardWords => {
  let final = "";
  let interim = "";
  let reached = finalised;

  for (
    let index = event.resultIndex;
    index < event.results.length;
    index += 1
  ) {
    const result = event.results[index];
    const transcript = result?.[0]?.transcript ?? "";

    if (result?.isFinal === true) {
      if (index >= reached) {
        final += transcript;
        reached = index + 1;
      }
    } else {
      interim += transcript;
    }
  }

  return { final, interim, finalised: reached };
};

export interface Placed {
  readonly text: string;
  readonly caret: number;
}

export const dictatedInto = (
  text: string,
  caret: number,
  heard: string
): Placed => {
  const words = heard.trim().replaceAll(/\s+/gu, " ");
  const at = Math.min(Math.max(0, caret), text.length);

  if (words === "") {
    return { text, caret: at };
  }

  const before = text.slice(0, at);
  const after = text.slice(at);
  const lead = before === "" || /\s$/u.test(before) ? "" : " ";
  const trail = after === "" || /^\s/u.test(after) ? "" : " ";

  return {
    text: `${before}${lead}${words}${trail}${after}`,
    caret: at + lead.length + words.length,
  };
};

export interface DisclosureMemory {
  readonly seen: Effect.Effect<boolean>;
  readonly remember: Effect.Effect<void>;
}

export interface DictationEngine {
  readonly supported: boolean;
  listen(session: string): Stream.Stream<DictationEvent>;
  finish(session: string): Effect.Effect<void>;
}

export const FINISH_GRACE = Duration.seconds(3);

const unsupportedListen = (): Stream.Stream<DictationEvent> =>
  Stream.make(
    DictationEvent.Failed({ problem: "unsupported" }),
    DictationEvent.Ended()
  );

const quietly = (call: () => void) =>
  Effect.try(call).pipe(Effect.option, Effect.asVoid);

export const browserDictation = (
  recognizer: Option.Option<RecognizerConstructor>,
  disclosure: DisclosureMemory
): DictationEngine => {
  const finishing = new Map<string, Latch.Latch>();

  const listenWith = (
    construct: RecognizerConstructor,
    session: string
  ): Stream.Stream<DictationEvent> =>
    Stream.callback<DictationEvent>((queue) =>
      Effect.gen(function* () {
        const seen = yield* disclosure.seen;
        const finished = yield* Latch.make();
        const listening = new construct();
        const heard = { finalised: 0, over: false };
        const offer = (event: DictationEvent) => {
          if (!heard.over) {
            Queue.offerUnsafe(queue, event);
          }
        };
        const end = () => {
          offer(DictationEvent.Ended());
          heard.over = true;
          Queue.endUnsafe(queue);
        };

        listening.continuous = true;
        listening.interimResults = true;
        listening.addEventListener("result", (event) => {
          const words = heardWordsOf(event, heard.finalised);

          heard.finalised = words.finalised;
          offer(
            DictationEvent.Heard({ final: words.final, interim: words.interim })
          );
        });
        listening.addEventListener("error", (event) => {
          const problem = problemOfError(event.error);

          if (Option.isSome(problem)) {
            offer(DictationEvent.Failed({ problem: problem.value }));
          }
        });
        listening.addEventListener("end", end);

        yield* Effect.addFinalizer(() =>
          Effect.gen(function* () {
            finishing.delete(session);

            if (!heard.over) {
              heard.over = true;
              yield* quietly(() => {
                listening.abort();
              });
            }
          })
        );

        offer(DictationEvent.Started({ disclose: !seen }));

        if (!seen) {
          yield* disclosure.remember;
        }

        finishing.set(session, finished);

        const began = yield* Effect.try(() => {
          listening.start();
        }).pipe(Effect.option);

        if (Option.isNone(began)) {
          offer(DictationEvent.Failed({ problem: "failed" }));
          end();

          return;
        }

        yield* finished.await.pipe(
          Effect.andThen(
            quietly(() => {
              listening.stop();
            })
          ),
          Effect.andThen(Effect.sleep(FINISH_GRACE)),
          Effect.andThen(
            Effect.gen(function* () {
              if (!heard.over) {
                end();
                yield* quietly(() => {
                  listening.abort();
                });
              }
            })
          ),
          Effect.forkScoped
        );
      })
    );

  return {
    supported: Option.isSome(recognizer),
    listen: (session) =>
      Option.match(recognizer, {
        onNone: unsupportedListen,
        onSome: (construct) => listenWith(construct, session),
      }),
    finish: (session) =>
      Effect.sync(() => {
        Option.map(Option.fromUndefinedOr(finishing.get(session)), (finished) =>
          finished.openUnsafe()
        );
      }),
  };
};

const DISCLOSED_KEY = "cairn:dictation-disclosed";

export const browserDisclosure: DisclosureMemory = {
  seen: Effect.try(
    () => globalThis.localStorage.getItem(DISCLOSED_KEY) === "true"
  ).pipe(Effect.orElseSucceed(() => false)),
  remember: quietly(() => {
    globalThis.localStorage.setItem(DISCLOSED_KEY, "true");
  }),
};

export const Dictation = Context.Reference<DictationEngine>(
  "cairn/web/features/thread/Dictation",
  {
    defaultValue: () =>
      browserDictation(recognizerOf(globalThis), browserDisclosure),
  }
);

export const FinishDictation = Command.make(
  "FinishDictation",
  { args: { session: Schema.String } },
  ({ session }) =>
    Effect.gen(function* () {
      const engine = yield* Dictation;

      yield* engine.finish(session);
    })
);

export const dictationSupport = Stream.fromEffect(
  Effect.gen(function* () {
    const engine = yield* Dictation;

    return engine.supported;
  })
);

export const dictationEvents = (session: string) =>
  Stream.unwrap(
    Effect.gen(function* () {
      const engine = yield* Dictation;

      return engine.listen(session);
    })
  );

export const sessionIdOf = (scope: string, started: number): string =>
  `${scope}:${String(started)}`;

export const startedDictation = (
  state: DictationState,
  scope: string
): DictationState => ({
  ...state,
  started: state.started + 1,
  note: Option.none(),
  session: Option.some({
    id: sessionIdOf(scope, state.started + 1),
    interim: "",
    disclose: false,
    finishing: false,
    sendAfter: Option.none(),
  }),
});

export const withSession = (
  state: DictationState,
  change: (session: DictationSession) => Partial<DictationSession>
): DictationState => ({
  ...state,
  session: Option.map(state.session, (session) => ({
    ...session,
    ...change(session),
  })),
});

export const isListening = (state: DictationState): boolean =>
  Option.isSome(state.session);

export const hasInterim = (state: DictationState): boolean =>
  Option.exists(state.session, (session) => session.interim.trim() !== "");

export const isSessionOf = (state: DictationState, session: string): boolean =>
  Option.exists(state.session, (current) => current.id === session);

export const DICTATE_WIDTH = 36;

export const dictateWidthOf = (state: DictationState): number =>
  state.supported ? DICTATE_WIDTH : 0;

const ICON_BUTTON = classNames(
  "relative inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-(--radius-small) text-ink-2 hover:bg-select-1 hover:text-ink-1",
  FEEDBACK_MOTION,
  FOCUS_RING,
  HIT_TARGET
);

export const dictateButton = <Msg>(
  h: Html.H<Msg>,
  state: DictationState,
  onPress: Msg,
  keyText: Option.Option<string>
) =>
  state.supported &&
  h.button
    .attrs({
      type: "button",
      "data-slot": "dictate",
      "aria-label": dictateTitle(keyText),
      "aria-pressed": isListening(state) ? "true" : "false",
      title: dictateTitle(keyText),
    })
    .class(
      ICON_BUTTON,
      "aria-pressed:bg-tone-failed-wash aria-pressed:text-tone-failed"
    )
    .on("click", onPress)
    .children(Icon(h, "Mic", "regular"));

export interface DictationPillInput<Msg> {
  readonly onFinish: Msg;
  readonly onCancel: Msg;
  readonly keyText: Option.Option<string>;
}

const pillOf = <Msg>(
  h: Html.H<Msg>,
  session: DictationSession,
  input: DictationPillInput<Msg>
) =>
  h.div
    .attrs({ "data-slot": "dictation" })
    .class(
      "flex w-full min-w-0 items-center gap-2 rounded-(--radius-medium) bg-surface-sunken py-1 ps-2.5 pe-1",
      TYPE.small
    )
    .children(
      h.span
        .attr("aria-hidden", "true")
        .class(
          "inline-block size-2 shrink-0 rounded-(--radius-round) bg-tone-failed",
          !session.finishing && "cairn-pulse-dot"
        ),
      h.span
        .attrs({ role: "status", "data-slot": "dictation-status" })
        .class("shrink-0 text-ink-2")
        .children(session.finishing ? "Finishing" : "Listening"),
      h.span
        .attrs({ "data-slot": "dictation-interim", "aria-live": "off" })
        .class("min-w-0 flex-1 truncate text-ink-3 italic")
        .children(session.interim),
      h.button
        .attrs({
          type: "button",
          "aria-label": "Cancel dictation (Escape)",
          title: "Cancel dictation (Escape)",
        })
        .class(ICON_BUTTON)
        .on("click", input.onCancel)
        .children(Icon(h, "X", "small")),
      h.button
        .attrs({
          type: "button",
          "aria-label": finishTitle(input.keyText),
          title: finishTitle(input.keyText),
          "aria-disabled": session.finishing ? "true" : "false",
        })
        .class(ICON_BUTTON, DISABLED)
        .on("click", input.onFinish)
        .children(Icon(h, "Check", "small"))
    );

export const dictationPill = <Msg>(
  h: Html.H<Msg>,
  state: DictationState,
  input: DictationPillInput<Msg>
) => Option.isSome(state.session) && pillOf(h, state.session.value, input);

export const dictationNotes = <Msg>(
  h: Html.H<Msg>,
  state: DictationState,
  onDismiss: Msg
) => [
  Option.exists(state.session, (session) => session.disclose) &&
    h.p
      .attrs({ role: "note", "data-slot": "dictation-disclosure" })
      .class("w-full px-2 pt-1 text-ink-2", TYPE.small)
      .children(DISCLOSURE_TEXT),
  Option.isSome(state.note) &&
    h.p
      .attrs({ role: "status", "data-slot": "dictation-note" })
      .class("flex w-full items-center gap-2 px-2 pt-1 text-ink-2", TYPE.small)
      .children(
        h.span.class("min-w-0 flex-1").children(PROBLEM_TEXT[state.note.value]),
        h.button
          .attrs({ type: "button", "aria-label": "Dismiss the dictation note" })
          .class(ICON_BUTTON)
          .on("click", onDismiss)
          .children(Icon(h, "X", "small"))
      ),
];
