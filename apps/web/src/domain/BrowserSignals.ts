import { BrainId, ThreadId } from "@cairn/domain/Ids";
import {
  Context,
  Effect,
  Layer,
  Option,
  Random,
  Ref,
  Schema,
  Stream,
} from "effect";

export const ICON_LINK_ID = "cairn-icon";

export const PRESENCE_CHANNEL = "cairn:page-presence";

export const ChimeKind = Schema.Literals(["finished", "asked"]);

export type ChimeKind = typeof ChimeKind.Type;

export const TabPresence = Schema.Struct({
  brainId: BrainId,
  visible: Schema.Boolean,
  threadId: Schema.Option(ThreadId),
  chimes: Schema.Boolean,
});

export type TabPresence = typeof TabPresence.Type;

const PresenceNote = Schema.Struct({
  type: Schema.Literal("presence"),
  tab: Schema.String,
  brainId: BrainId,
  visible: Schema.Boolean,
  threadId: Schema.OptionFromNullOr(ThreadId),
  chimes: Schema.Boolean,
});

const GoneNote = Schema.Struct({
  type: Schema.Literal("gone"),
  tab: Schema.String,
});

const HelloNote = Schema.Struct({
  type: Schema.Literal("hello"),
  tab: Schema.String,
});

const TabNote = Schema.Union([PresenceNote, GoneNote, HelloNote]);

type TabNote = typeof TabNote.Type;

const decodeTabNote = Schema.decodeUnknownOption(TabNote);

const encodeTabNote = Schema.encodeSync(TabNote);

const broadcastNote = (channel: BroadcastChannel, note: TabNote): void => {
  // oxlint-disable-next-line unicorn/require-post-message-target-origin
  channel.postMessage(encodeTabNote(note));
};

export class BrowserSignalFailed extends Schema.TaggedError<BrowserSignalFailed>()(
  "BrowserSignalFailed",
  {
    operation: Schema.Literals([
      "showBadge",
      "closeNotifications",
      "armChime",
      "playChime",
    ]),
    cause: Schema.Defect(),
  }
) {}

const CHIME_NOTES: Record<ChimeKind, ReadonlyArray<number>> = {
  finished: [783.99, 523.25],
  asked: [523.25, 783.99],
};

const NOTE_SPACING_SECONDS = 0.14;

const NOTE_SECONDS = 0.22;

const PEAK_GAIN = 0.12;

const QUIET_GAIN = 0.0001;

const chimeOn = (context: AudioContext, kind: ChimeKind): void => {
  const start = context.currentTime;

  for (const [index, frequency] of CHIME_NOTES[kind].entries()) {
    const at = start + index * NOTE_SPACING_SECONDS;
    const oscillator = context.createOscillator();
    const gain = context.createGain();

    oscillator.type = "sine";
    oscillator.frequency.setValueAtTime(frequency, at);
    gain.gain.setValueAtTime(QUIET_GAIN, at);
    gain.gain.exponentialRampToValueAtTime(PEAK_GAIN, at + 0.015);
    gain.gain.exponentialRampToValueAtTime(QUIET_GAIN, at + NOTE_SECONDS);
    oscillator.connect(gain).connect(context.destination);
    oscillator.start(at);
    oscillator.stop(at + NOTE_SECONDS + 0.02);
  }
};

const GESTURE_EVENTS = ["pointerdown", "pointerup", "touchend", "keydown"];

const hasAudio = (): boolean => "AudioContext" in globalThis;

const hasBadge = (): boolean =>
  "navigator" in globalThis && "setAppBadge" in globalThis.navigator;

const hasServiceWorker = (): boolean =>
  "navigator" in globalThis && "serviceWorker" in globalThis.navigator;

const hasDocument = (): boolean => "document" in globalThis;

const logFailure = (failure: BrowserSignalFailed) =>
  Effect.logDebug(`BrowserSignals: ${failure.operation} did not run`);

export class BrowserSignals extends Context.Service<
  BrowserSignals,
  {
    showIcon(href: string): Effect.Effect<void>;
    showBadge(count: number): Effect.Effect<void>;
    closeNotifications(tag: ThreadId): Effect.Effect<void>;
    sharePresence(presence: TabPresence): Effect.Effect<void>;
    readonly otherTabs: Effect.Effect<ReadonlyArray<TabPresence>>;
    armChime(on: boolean): Effect.Effect<void>;
    playChime(kind: ChimeKind): Effect.Effect<void>;
  }
>()("cairn/web/domain/BrowserSignals") {
  static readonly layerBrowser = Layer.effect(
    BrowserSignals,
    Effect.gen(function* () {
      const tab = String(yield* Random.nextInt);
      const own = yield* Ref.make(Option.none<TabPresence>());
      const others = yield* Ref.make<ReadonlyMap<string, TabPresence>>(
        new Map()
      );
      const audio = yield* Ref.make(Option.none<AudioContext>());

      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          for (const context of Option.toArray(Ref.getUnsafe(audio))) {
            void context.close();
          }
        })
      );

      const resumeSuspended = () => {
        for (const context of Option.toArray(Ref.getUnsafe(audio))) {
          if (context.state === "suspended") {
            void context.resume();
          }
        }
      };

      const channel = yield* Effect.acquireRelease(
        Effect.sync(() =>
          "BroadcastChannel" in globalThis
            ? Option.some(new BroadcastChannel(PRESENCE_CHANNEL))
            : Option.none()
        ),
        (opened) =>
          Effect.sync(() => {
            for (const presenceChannel of Option.toArray(opened)) {
              broadcastNote(presenceChannel, { type: "gone", tab });
              presenceChannel.close();
            }
          })
      );

      const post = (note: TabNote) =>
        Effect.sync(() => {
          for (const presenceChannel of Option.toArray(channel)) {
            broadcastNote(presenceChannel, note);
          }
        });

      const postOwn = Effect.flatMap(Ref.get(own), (shared) =>
        Option.match(shared, {
          onNone: () => Effect.void,
          onSome: (presence) => post({ type: "presence", tab, ...presence }),
        })
      );

      const heard = (note: TabNote): Effect.Effect<void> => {
        if (note.type === "presence") {
          return Ref.update(others, (known) =>
            new Map(known).set(note.tab, {
              brainId: note.brainId,
              visible: note.visible,
              threadId: note.threadId,
              chimes: note.chimes,
            })
          );
        }

        if (note.type === "gone") {
          return Ref.update(others, (known) => {
            const left = new Map(known);

            left.delete(note.tab);

            return left;
          });
        }

        return postOwn;
      };

      for (const shared of Option.toArray(channel)) {
        yield* Stream.fromEventListener<MessageEvent>(shared, "message").pipe(
          Stream.runForEach((event) =>
            Option.match(decodeTabNote(event.data), {
              onNone: () => Effect.void,
              onSome: heard,
            })
          ),
          Effect.forkScoped
        );
      }

      if (hasDocument()) {
        yield* Stream.fromEventListener(globalThis, "pagehide").pipe(
          Stream.runForEach(() => post({ type: "gone", tab })),
          Effect.forkScoped
        );
        yield* Stream.fromEventListener(globalThis, "pageshow").pipe(
          Stream.runForEach(() => postOwn),
          Effect.forkScoped
        );

        yield* Effect.acquireRelease(
          Effect.sync(() => {
            for (const type of GESTURE_EVENTS) {
              globalThis.document.addEventListener(type, resumeSuspended, {
                capture: true,
                passive: true,
              });
            }
          }),
          () =>
            Effect.sync(() => {
              for (const type of GESTURE_EVENTS) {
                globalThis.document.removeEventListener(type, resumeSuspended, {
                  capture: true,
                });
              }
            })
        );
      }

      yield* post({ type: "hello", tab });

      const showIcon = Effect.fn("BrowserSignals.showIcon")(function* (
        href: string
      ) {
        if (!hasDocument()) {
          return;
        }

        yield* Effect.sync(() => {
          const link = globalThis.document.querySelector(`#${ICON_LINK_ID}`);

          if (
            link instanceof HTMLLinkElement &&
            link.getAttribute("href") !== href
          ) {
            link.setAttribute("href", href);
          }
        });
      });

      const showBadge = Effect.fn("BrowserSignals.showBadge")(
        function* (count: number) {
          if (!hasBadge()) {
            return;
          }

          yield* Effect.tryPromise({
            try: async () => {
              await (count > 0
                ? globalThis.navigator.setAppBadge(count)
                : globalThis.navigator.clearAppBadge());
            },
            catch: (cause) =>
              new BrowserSignalFailed({ operation: "showBadge", cause }),
          });
        },
        Effect.catchTag("BrowserSignalFailed", logFailure)
      );

      const closeNotifications = Effect.fn("BrowserSignals.closeNotifications")(
        function* (tag: ThreadId) {
          if (!hasServiceWorker()) {
            return;
          }

          yield* Effect.tryPromise({
            try: async () => {
              const registration =
                await globalThis.navigator.serviceWorker.getRegistration();
              const shown =
                registration === undefined
                  ? []
                  : await registration.getNotifications({ tag });

              for (const notification of shown) {
                notification.close();
              }
            },
            catch: (cause) =>
              new BrowserSignalFailed({
                operation: "closeNotifications",
                cause,
              }),
          });
        },
        Effect.catchTag("BrowserSignalFailed", logFailure)
      );

      const sharePresence = Effect.fn("BrowserSignals.sharePresence")(
        function* (presence: TabPresence) {
          yield* Ref.set(own, Option.some(presence));
          yield* postOwn;
        }
      );

      const otherTabs = Effect.map(Ref.get(others), (known) => [
        ...known.values(),
      ]);

      const armChime = Effect.fn("BrowserSignals.armChime")(
        function* (on: boolean) {
          const current = yield* Ref.get(audio);

          if (!on) {
            yield* Ref.set(audio, Option.none());

            for (const context of Option.toArray(current)) {
              yield* Effect.tryPromise({
                try: async () => {
                  await context.close();
                },
                catch: (cause) =>
                  new BrowserSignalFailed({ operation: "armChime", cause }),
              });
            }

            return;
          }

          if (Option.isSome(current) || !hasAudio()) {
            return;
          }

          const context = yield* Effect.try({
            try: () => new AudioContext(),
            catch: (cause) =>
              new BrowserSignalFailed({ operation: "armChime", cause }),
          });

          yield* Ref.set(audio, Option.some(context));
          yield* Effect.sync(resumeSuspended);
        },
        Effect.catchTag("BrowserSignalFailed", logFailure)
      );

      const playChime = Effect.fn("BrowserSignals.playChime")(
        function* (kind: ChimeKind) {
          const context = yield* Ref.get(audio);

          if (Option.isNone(context) || context.value.state !== "running") {
            return;
          }

          yield* Effect.try({
            try: () => {
              chimeOn(context.value, kind);
            },
            catch: (cause) =>
              new BrowserSignalFailed({ operation: "playChime", cause }),
          });
        },
        Effect.catchTag("BrowserSignalFailed", logFailure)
      );

      return BrowserSignals.of({
        showIcon,
        showBadge,
        closeNotifications,
        sharePresence,
        otherTabs,
        armChime,
        playChime,
      });
    })
  );
}
