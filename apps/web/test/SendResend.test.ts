import { ThreadId } from "@cairn/domain/Ids";
import { RequestId } from "@cairn/domain/Ports";
import { shellSidebarOf } from "@cairn/domain/views/ShellSidebarView";
import { assert, describe, it } from "@effect/vitest";
import {
  DateTime,
  Duration,
  Effect,
  Fiber,
  Layer,
  Option,
  Predicate,
  Queue,
  Redacted,
  Ref,
  Schema,
  Stream,
} from "effect";
import { HttpClient, HttpClientError } from "effect/http";
import { TestClock } from "effect/testing";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";

import { BrainCatalog } from "../src/domain/BrainCatalog.ts";
import { DEFAULT_SETTINGS } from "../src/domain/ClientSettings.ts";
import { Route } from "../src/domain/Route.ts";
import {
  callFailureText,
  REQUEST_TIMEOUT_TEXT,
  SEND_TIMEOUT_TEXT,
} from "../src/features/Describe.ts";
import { ShellFrameNoDeps } from "../src/features/shell/ShellFrame.ts";
import {
  SLOW_REQUESTS_SUBSCRIPTION,
  SlowRequests,
  SlowRequestsMessage,
} from "../src/features/shell/SlowRequests.ts";
import { BrainAccess } from "../src/queries/BrainAccess.ts";
import { BrainClock } from "../src/queries/BrainClock.ts";
import { SubmitTurn } from "../src/queries/BrainCommands.ts";
import type { SubmitFailed } from "../src/queries/BrainCommands.ts";
import {
  BrainHttp,
  SLOW_REQUEST_AFTER,
  SUBMIT_DEADLINE,
} from "../src/queries/BrainHttp.ts";
import type { BrainTarget, SlowRequest } from "../src/queries/BrainHttp.ts";
import {
  ConnectionSupervisor,
  ConnectionWake,
  reconnectDelay,
} from "../src/queries/ConnectionSupervisor.ts";
import { SocketDialer } from "../src/queries/TicketWebSocket.ts";
import type { Dial, FakeServer, SeenRequest } from "./FakeBrain.ts";
import {
  fakeDialer,
  fakeHttpClient,
  holdReply,
  jsonRoute,
  pairAll,
  serverOf,
  urlOf,
} from "./FakeBrain.ts";
import { BRAIN_A, viewOf } from "./Fixtures.ts";

const THREAD = ThreadId.make("thread-heron");

const MESSAGES_PATH = `/api/threads/${THREAD}/messages`;

const SentMessage = Schema.fromJsonString(
  Schema.Struct({ text: Schema.String, requestId: Schema.String })
);

const decodeSentMessage = Schema.decodeUnknownOption(SentMessage);

interface LostReplies {
  left: number;
}

const losingReplies = (
  inner: HttpClient.HttpClient,
  lost: LostReplies
): HttpClient.HttpClient =>
  HttpClient.make((request, url) => {
    if (request.method !== "POST" || url.pathname !== MESSAGES_PATH) {
      return inner.execute(request);
    }

    if (lost.left === 0) {
      return inner.execute(request);
    }

    lost.left -= 1;

    return Effect.andThen(
      inner.execute(request),
      Effect.fail(
        new HttpClientError.HttpClientError({
          reason: new HttpClientError.TransportError({
            request,
            description: "connection reset before the reply",
          }),
        })
      )
    );
  });

interface Sending {
  readonly attic: FakeServer;
  readonly seen: Array<SeenRequest>;
  readonly lost: LostReplies;
}

const sending = <A, E>(
  body: (
    sending: Sending
  ) => Effect.Effect<
    A,
    E,
    SubmitTurn | BrainHttp | ConnectionSupervisor | BrainCatalog
  >
) =>
  Effect.gen(function* () {
    const attic = serverOf("attic.example.test", "Attic", "attic-token");
    const seen: Array<SeenRequest> = [];
    const lost: LostReplies = { left: 0 };
    const dials = yield* Queue.unbounded<Dial>();
    const wakes = yield* Queue.unbounded<true>();
    const brainLayer = Layer.mergeAll(
      BrainHttp.layerNoDeps,
      BrainCatalog.layerTest
    ).pipe(
      Layer.provideMerge(
        Layer.succeed(
          HttpClient.HttpClient,
          losingReplies(fakeHttpClient([attic], seen), lost)
        )
      ),
      Layer.provideMerge(Layer.succeed(SocketDialer, fakeDialer(dials, false)))
    );
    const layer = SubmitTurn.layer.pipe(
      Layer.provideMerge(BrainAccess.layer),
      Layer.provideMerge(ConnectionSupervisor.layerNoDeps),
      Layer.provideMerge(BrainClock.layerTest),
      Layer.provideMerge(brainLayer),
      Layer.provide(Layer.succeed(ConnectionWake, Stream.fromQueue(wakes)))
    );

    attic.routes.push(
      jsonRoute(
        attic,
        "POST",
        MESSAGES_PATH,
        (request) => ({
          accepted: true,
          requestId: Option.match(
            Option.flatMap(request.body, decodeSentMessage),
            {
              onNone: () => "req-unknown",
              onSome: (sent) => sent.requestId,
            }
          ),
        }),
        202
      )
    );

    return yield* Effect.gen(function* () {
      yield* pairAll([attic]);
      yield* (yield* ConnectionSupervisor).connectAll;

      return yield* body({ attic, seen, lost });
    }).pipe(Effect.provide(layer));
  });

const settle = Effect.repeat(Effect.yieldNow, { times: 50 });

const advance = (duration: Duration.Duration) =>
  Effect.andThen(TestClock.adjust(duration), settle);

const sentRequestIds = (seen: ReadonlyArray<SeenRequest>) =>
  seen
    .filter(
      (request) => request.method === "POST" && request.path === MESSAGES_PATH
    )
    .flatMap((request) =>
      Option.toArray(Option.flatMap(request.body, decodeSentMessage))
    )
    .map((sent) => sent.requestId);

const send = (requestId: string) =>
  SubmitTurn.make({
    brainId: serverOf("attic.example.test", "Attic", "attic-token").brainId,
    threadId: THREAD,
    text: "Water the heron's reeds",
    requestId: RequestId.make(requestId),
  }).effect;

const failureOf = (failed: SubmitFailed) =>
  failed._tag === "BrainRequestFailed"
    ? { operation: failed.operation, reason: failed.reason }
    : { operation: "none", reason: failed._tag };

const slowAt = (id: number, operation: SlowRequest["operation"]) => ({
  id,
  operation,
  startedAt: DateTime.makeUnsafe("2026-12-11T09:30:05Z"),
});

const notice = HtmlLocator.role("status");

const list = Locator.attr("data-slot", "slow-request-list");

describe("sends that lose their reply", () => {
  it.effect(
    "sends a message again with the same request id once the brain is live after a lost reply",
    () =>
      sending(({ seen, lost }) =>
        Effect.gen(function* () {
          lost.left = 1;

          const fiber = yield* Effect.forkChild(send("req-resend-once"));

          yield* settle;

          const beforeLive = sentRequestIds(seen);

          yield* advance(reconnectDelay(0));

          const accepted = yield* Fiber.join(fiber);

          assert.deepStrictEqual(
            {
              beforeLive,
              sent: sentRequestIds(seen),
              accepted: accepted.requestId,
            },
            {
              beforeLive: ["req-resend-once"],
              sent: ["req-resend-once", "req-resend-once"],
              accepted: "req-resend-once",
            }
          );
        })
      )
  );

  it.effect(
    "stops after two resends when every reply is lost and fails as unreachable",
    () =>
      sending(({ seen, lost }) =>
        Effect.gen(function* () {
          lost.left = 10;

          const fiber = yield* Effect.forkChild(
            Effect.flip(send("req-resend-cap"))
          );

          yield* settle;
          yield* advance(reconnectDelay(0));
          yield* advance(reconnectDelay(0));
          yield* advance(reconnectDelay(0));

          const failed = yield* Fiber.join(fiber);

          assert.deepStrictEqual(
            { sent: sentRequestIds(seen), failure: failureOf(failed) },
            {
              sent: ["req-resend-cap", "req-resend-cap", "req-resend-cap"],
              failure: { operation: "submitTurn", reason: "unreachable" },
            }
          );
        })
      )
  );

  it.effect(
    "fails a send the brain never answers after 60 seconds, says so, and does not send it again",
    () =>
      sending(({ attic, seen }) =>
        Effect.gen(function* () {
          const held = yield* holdReply(attic, "POST", MESSAGES_PATH);
          const fiber = yield* Effect.forkChild(
            Effect.flip(send("req-unanswered"))
          );

          yield* held.arrived;
          yield* advance(
            Duration.subtract(SUBMIT_DEADLINE, Duration.seconds(1))
          );

          const waitingAt59 = fiber.pollUnsafe() === undefined;

          yield* advance(Duration.seconds(1));

          const failed = yield* Fiber.join(fiber);

          yield* held.release;

          assert.deepStrictEqual(
            {
              waitingAt59,
              sent: sentRequestIds(seen),
              failure: failureOf(failed),
              text:
                failed._tag === "BrainRequestFailed"
                  ? callFailureText(failed)
                  : "",
            },
            {
              waitingAt59: true,
              sent: ["req-unanswered"],
              failure: { operation: "submitTurn", reason: "timeout" },
              text: SEND_TIMEOUT_TEXT,
            }
          );
        })
      )
  );

  it.effect(
    "fails any other request the brain never answers after 30 seconds",
    () =>
      sending(({ attic }) =>
        Effect.gen(function* () {
          const http = yield* BrainHttp;
          const target: BrainTarget = {
            baseUrl: urlOf(`http://${attic.host}`),
            token: Option.some(Redacted.make(attic.token)),
          };
          const held = yield* holdReply(attic, "GET", "/api/executor/status");
          const fiber = yield* Effect.forkChild(
            Effect.flip(http.executorStatus(target))
          );

          yield* held.arrived;
          yield* advance(Duration.seconds(30));

          const failed = yield* Fiber.join(fiber);

          yield* held.release;

          assert.deepStrictEqual(
            {
              operation: failed.operation,
              reason: failed.reason,
              text: callFailureText(failed),
            },
            {
              operation: "executorStatus",
              reason: "timeout",
              text: REQUEST_TIMEOUT_TEXT,
            }
          );
        })
      )
  );
});

describe("slow requests", () => {
  it.effect(
    "lists a request once it has waited 15 seconds and drops it when it is answered",
    () =>
      sending(({ attic }) =>
        Effect.gen(function* () {
          const http = yield* BrainHttp;
          const latest = yield* Ref.make<ReadonlyArray<SlowRequest>>([]);

          yield* Effect.forkChild(
            Stream.runForEach(http.slowRequests, (requests) =>
              Ref.set(latest, requests)
            )
          );

          const held = yield* holdReply(attic, "POST", MESSAGES_PATH);
          const fiber = yield* Effect.forkChild(send("req-slow"));
          const operations = Effect.map(Ref.get(latest), (requests) =>
            requests.map((request) => request.operation)
          );

          yield* held.arrived;
          yield* advance(
            Duration.subtract(SLOW_REQUEST_AFTER, Duration.seconds(1))
          );

          const before = yield* operations;

          yield* advance(Duration.seconds(1));

          const after = yield* operations;
          const startedAt = Option.map(
            Option.fromUndefinedOr((yield* Ref.get(latest))[0]),
            (request) => DateTime.toEpochMillis(request.startedAt)
          );

          yield* held.release;
          yield* Fiber.join(fiber);
          yield* settle;

          assert.deepStrictEqual(
            { before, after, startedAt, answered: yield* operations },
            {
              before: [],
              after: ["submitTurn"],
              startedAt: Option.some(0),
              answered: [],
            }
          );
        })
      )
  );

  it.effect(
    "shows one notice naming the slow requests and hides it when none are left",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(SlowRequests, {});

        s.expect(notice)
          .toBeAbsent()
          .subscription(
            SLOW_REQUESTS_SUBSCRIPTION,
            SlowRequestsMessage.ChangedSlow({
              requests: [slowAt(1, "submitTurn"), slowAt(2, "fetchChanges")],
            })
          )
          .expect(notice)
          .toHaveText(
            "Some requests are slow 2 requests waiting longer than 15 seconds."
          )
          .expect(list)
          .toHaveText(
            /^Sending a message, started \d\d:\d\d:05Loading changes, started \d\d:\d\d:05$/u
          )
          .subscription(
            SLOW_REQUESTS_SUBSCRIPTION,
            SlowRequestsMessage.ChangedSlow({
              requests: [slowAt(2, "fetchChanges")],
            })
          )
          .expect(notice)
          .toHaveText(
            "Some requests are slow 1 request waiting longer than 15 seconds."
          )
          .subscription(
            SLOW_REQUESTS_SUBSCRIPTION,
            SlowRequestsMessage.ChangedSlow({ requests: [] })
          )
          .expect(notice)
          .toBeAbsent();
      })
  );
});

const placedProps = (
  node: Locator.Node,
  key: string
): ReadonlyArray<unknown> => [
  ...(node.tag === undefined &&
  Predicate.hasProperty(node, "key") &&
  node.key === key
    ? [node.props]
    : []),
  ...(node.children ?? []).flatMap((child) => placedProps(child, key)),
];

describe("the shell", () => {
  it.effect("places the slow request notice in the shell", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ShellFrameNoDeps, {
        brainId: BRAIN_A,
        brains: [
          {
            brainId: BRAIN_A,
            name: "Attic",
            url: "https://attic.example",
            state: "live",
            problem: Option.none(),
            generation: 1,
          },
        ],
        route: Route.BrainHome({ brainId: BRAIN_A }),
        panel: "none",
        overlay: "none",
        clientSettings: DEFAULT_SETTINGS,
        brainUrl: "https://attic.example",
      });

      s.loaded(
        "sidebar",
        viewOf(
          shellSidebarOf({
            projects: [],
            threads: [],
            requests: [],
            goals: [],
            visits: [],
          })
        )
      );

      assert.deepStrictEqual(placedProps(s.root, "slow-requests"), [{}]);
    })
  );
});
