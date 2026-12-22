import { ThreadId } from "@cairn/domain/Ids";
import { PushSubscription } from "@cairn/domain/wire/Push";
import { Context, Effect, Layer, Option, Queue, Schema, Stream } from "effect";

import { Navigation } from "./Navigation.ts";
import type { Route } from "./Route.ts";

export const PushProblem = Schema.Literals(["unsupported", "denied", "failed"]);

export type PushProblem = typeof PushProblem.Type;

export class PushUnavailable extends Schema.TaggedError<PushUnavailable>()(
  "PushUnavailable",
  { reason: PushProblem }
) {}

const decodeSubscription = Schema.decodeUnknownOption(PushSubscription);

export const SERVICE_WORKER_URL = "/sw.js";

export const OpenRequest = Schema.Struct({
  type: Schema.Literal("open"),
  url: Schema.String,
});

const decodeOpenRequest = Schema.decodeUnknownOption(OpenRequest);

const ANY_ORIGIN = "https://cairn.invalid";

const resolvedPath = Option.liftThrowable(
  (path: string) => new URL(path, ANY_ORIGIN)
);

export const openPathOf = (data: unknown): Option.Option<string> =>
  decodeOpenRequest(data).pipe(
    Option.map((request) => request.url),
    Option.filter((url) => url.startsWith("/") && !url.startsWith("//")),
    Option.flatMap(resolvedPath),
    Option.filter(
      (url) => url.origin === ANY_ORIGIN && !url.pathname.startsWith("//")
    ),
    Option.map((url) => `${url.pathname}${url.search}`)
  );

export const OpenAnswer = Schema.Struct({
  type: Schema.Literal("opened"),
});

export type OpenAnswer = typeof OpenAnswer.Encoded;

const encodeOpenAnswer = Schema.encodeSync(OpenAnswer);

export const ShownQuestion = Schema.Struct({
  type: Schema.Literal("shown"),
});

const decodeShownQuestion = Schema.decodeUnknownOption(ShownQuestion);

export const ShownAnswer = Schema.Struct({
  type: Schema.Literal("shown"),
  threadId: Schema.OptionFromOptionalKey(ThreadId),
});

export type ShownAnswer = typeof ShownAnswer.Encoded;

const encodeShownAnswer = Schema.encodeSync(ShownAnswer);

export const shownAnswerOf = (
  question: unknown,
  route: Route
): Option.Option<ShownAnswer> =>
  Option.map(decodeShownQuestion(question), () =>
    encodeShownAnswer({
      type: "shown",
      threadId:
        route._tag === "Thread" ? Option.some(route.threadId) : Option.none(),
    })
  );

const hasServiceWorker = (): boolean =>
  "navigator" in globalThis && "serviceWorker" in globalThis.navigator;

interface Tap {
  readonly path: string;
  readonly ports: ReadonlyArray<MessagePort>;
}

export interface OpenRequests {
  readonly taps: Queue.Dequeue<Tap>;
  readonly unloading: Effect.Effect<boolean>;
}

export const listenForOpenRequests = Effect.fnUntraced(function* () {
  const taps = yield* Queue.sliding<Tap>(1);
  const page = yield* Effect.acquireRelease(
    Effect.sync(() => new AbortController()),
    (listening) =>
      Effect.sync(() => {
        listening.abort();
      })
  );
  const { signal } = page;
  let unloading = false;

  if (hasServiceWorker()) {
    globalThis.navigator.serviceWorker.addEventListener(
      "message",
      ({ data, ports }) => {
        for (const path of Option.toArray(openPathOf(data))) {
          Queue.offerUnsafe(taps, { path, ports });
        }
      },
      { signal }
    );
    globalThis.addEventListener(
      "beforeunload",
      () => {
        unloading = true;
      },
      { signal }
    );
  }

  return {
    taps,
    unloading: Effect.sync(() => unloading),
  } satisfies OpenRequests;
});

export const openRequested = Effect.fnUntraced(function* ({
  taps,
  unloading,
}: OpenRequests) {
  const navigation = yield* Navigation;

  const open = Effect.fnUntraced(function* ({ path, ports }: Tap) {
    if (yield* unloading) {
      yield* navigation.load(path);

      return;
    }

    yield* navigation.open(path);

    for (const port of ports) {
      port.postMessage(encodeOpenAnswer({ type: "opened" }));
      port.close();
    }
  });

  yield* Stream.runForEach(Stream.fromQueue(taps), (tap) =>
    open(tap).pipe(
      Effect.ignoreCause({
        log: "Warn",
        message: "a tapped notification's address did not open",
      })
    )
  );
});

export class PushRegistrar extends Context.Service<
  PushRegistrar,
  {
    subscribe(
      publicKey: string
    ): Effect.Effect<PushSubscription, PushUnavailable>;
    readonly register: Effect.Effect<void, PushUnavailable>;
    answerShownThread(route: Effect.Effect<Route>): Effect.Effect<void>;
  }
>()("cairn/web/domain/PushRegistrar") {
  static readonly layerBrowser = Layer.succeed(
    PushRegistrar,
    PushRegistrar.of({
      register: Effect.suspend(() =>
        hasServiceWorker()
          ? Effect.tryPromise({
              try: async () =>
                await globalThis.navigator.serviceWorker.register(
                  SERVICE_WORKER_URL
                ),
              catch: () => new PushUnavailable({ reason: "failed" }),
            }).pipe(Effect.asVoid)
          : Effect.fail(new PushUnavailable({ reason: "unsupported" }))
      ),
      answerShownThread: (route) =>
        Stream.suspend(() =>
          hasServiceWorker()
            ? Stream.fromEventListener<MessageEvent>(
                globalThis.navigator.serviceWorker,
                "message"
              )
            : Stream.empty
        ).pipe(
          Stream.runForEach((event) =>
            Effect.flatMap(route, (current) =>
              Effect.sync(() => {
                for (const answer of Option.toArray(
                  shownAnswerOf(event.data, current)
                )) {
                  for (const port of event.ports) {
                    port.postMessage(answer);
                    port.close();
                  }
                }
              })
            )
          )
        ),
      subscribe: Effect.fn("PushRegistrar.subscribe")(function* (
        publicKey: string
      ) {
        if (
          !("serviceWorker" in globalThis.navigator) ||
          !("PushManager" in globalThis)
        ) {
          return yield* new PushUnavailable({ reason: "unsupported" });
        }

        const permission = yield* Effect.tryPromise({
          try: async () => await globalThis.Notification.requestPermission(),
          catch: () => new PushUnavailable({ reason: "failed" }),
        });

        if (permission !== "granted") {
          return yield* new PushUnavailable({ reason: "denied" });
        }

        const registration = yield* Effect.tryPromise({
          try: async () =>
            (await globalThis.navigator.serviceWorker.getRegistration()) ??
            (await globalThis.navigator.serviceWorker.register(
              SERVICE_WORKER_URL
            )),
          catch: () => new PushUnavailable({ reason: "failed" }),
        });
        const subscription = yield* Effect.tryPromise({
          try: async () =>
            await registration.pushManager.subscribe({
              userVisibleOnly: true,
              applicationServerKey: publicKey,
            }),
          catch: () => new PushUnavailable({ reason: "failed" }),
        });

        return yield* Effect.fromOption(
          decodeSubscription(subscription.toJSON())
        ).pipe(
          Effect.mapError(() => new PushUnavailable({ reason: "failed" }))
        );
      }),
    })
  );
}
