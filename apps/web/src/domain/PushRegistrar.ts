import { ThreadId } from "@cairn/domain/Ids";
import { Context, Effect, Layer, Option, Schema, Stream } from "effect";

import { PushSubscription } from "../queries/BrainWire.ts";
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

export const openPathOf = (data: unknown): Option.Option<string> =>
  Option.filter(
    Option.map(decodeOpenRequest(data), (request) => request.url),
    (url) => url.startsWith("/") && !url.startsWith("//")
  );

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

export class PushRegistrar extends Context.Service<
  PushRegistrar,
  {
    subscribe(
      publicKey: string
    ): Effect.Effect<PushSubscription, PushUnavailable>;
    readonly register: Effect.Effect<void, PushUnavailable>;
    readonly openRequests: Stream.Stream<string>;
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
      openRequests: Stream.suspend(() =>
        hasServiceWorker()
          ? Stream.fromEventListener<MessageEvent>(
              globalThis.navigator.serviceWorker,
              "message"
            ).pipe(
              Stream.flatMap((event) =>
                Stream.fromIterable(Option.toArray(openPathOf(event.data)))
              )
            )
          : Stream.empty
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
