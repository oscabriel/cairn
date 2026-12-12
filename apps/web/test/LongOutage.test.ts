import { BRAIN_KEY, BrainId, ProjectId, ThreadId } from "@cairn/domain/Ids";
import {
  ShellSidebar,
  shellSidebarOf,
} from "@cairn/domain/views/ShellSidebarView";
import { assert, describe, it } from "@effect/vitest";
import {
  Array as Arr,
  Context,
  Duration,
  Effect,
  Exit,
  Layer,
  Option,
  Queue,
  Schema,
  Stream,
  SubscriptionRef,
} from "effect";
import type { Scope } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Socket } from "effect/socket";
import { TestClock } from "effect/testing";
import { Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";

import type { BrainCatalog } from "../src/domain/BrainCatalog.ts";
import { BrainAccess } from "../src/queries/BrainAccess.ts";
import { BrainClock } from "../src/queries/BrainClock.ts";
import { brainLayer } from "../src/queries/BrainScope.ts";
import { CairnUi } from "../src/queries/CairnUi.ts";
import {
  ConnectionSupervisor,
  ConnectionWake,
  HEALTH_INTERVAL,
  reconnectDelay,
} from "../src/queries/ConnectionSupervisor.ts";
import { HeldWebSocket } from "../src/queries/HeldWebSocket.ts";
import { REDIAL_CAP, TranscriptQuery } from "../src/queries/TranscriptQuery.ts";
import type { TranscriptItem } from "../src/queries/TranscriptWire.ts";
import type { Dial, FakeServer, SeenRequest } from "./FakeBrain.ts";
import { FakeSocket, fakeBrainsLayer, pairAll, serverOf } from "./FakeBrain.ts";

const DOMAIN_PATH = "/api/domain/";

const DOMAIN_SOCKET = "/api/domain";

const LIVE_READ_PARAM = "read";

const OUTAGE = Duration.seconds(60);

const GARDEN = ProjectId.make("project-garden");

const sidebarTitled = (title: string): ShellSidebar =>
  shellSidebarOf({
    projects: [
      {
        projectId: GARDEN,
        title,
        root: "/home/garden",
        isScratch: false,
        projectThreadId: Option.none(),
        earlierThreadIds: [],
      },
    ],
    threads: [],
    requests: [],
    goals: [],
    visits: [],
  });

const SidebarState = Schema.toCodecJson(
  Schema.Struct({
    state: Schema.NullOr(ShellSidebar),
    cursor: Schema.Finite,
    position: Schema.Null,
  })
);

const encodeSidebarState = Schema.encodeEffect(SidebarState);

const encodeSidebarExit = Schema.encodeEffect(
  Schema.toCodecJson(Schema.Exit(SidebarState, Schema.Never, Schema.Defect()))
);

const RequestLine = Schema.fromJsonString(
  Schema.Struct({
    id: Schema.Union([Schema.String, Schema.Finite]),
    tag: Schema.String,
  })
);

const decodeRequest = Schema.decodeUnknownOption(RequestLine);

const LiveRead = Schema.fromJsonString(
  Schema.Struct({
    id: Schema.Union([Schema.String, Schema.Finite]),
    tag: Schema.String,
    cursor: Schema.optional(Schema.Finite),
  })
);

const decodeLiveRead = Schema.decodeUnknownSync(LiveRead);

const liveReadOf = (dial: Dial) =>
  decodeLiveRead(dial.url.searchParams.get(LIVE_READ_PARAM) ?? "");

const snapshotRoute =
  (exit: unknown) =>
  (request: SeenRequest): Option.Option<Response> => {
    if (request.method !== "POST" || request.path !== DOMAIN_PATH) {
      return Option.none();
    }

    return Option.flatMap(
      Option.flatMap(request.body, decodeRequest),
      ({ id, tag }) =>
        tag === "ShellSidebarView.snapshot"
          ? Option.some(
              new Response(
                `${JSON.stringify({ _tag: "Exit", requestId: id, exit })}\n`,
                { headers: { "content-type": "application/x-ndjson" } }
              )
            )
          : Option.none()
    );
  };

const ProbeMessage = UiSchema.TaggedEnum({ Noted: {} });

const Probe = Html.component({
  name: "OutageProbe",
  props: Schema.Struct({}),
  model: Schema.Struct({}),
  message: ProbeMessage,
  queries: {
    sidebar: {
      query: CairnUi.ShellSidebarView,
      args: () => ({ key: BRAIN_KEY }),
    },
  },
}).make({
  init: () => ({}),
  update: { Noted: ($) => $.model },
  view: (h) =>
    h.p.attr("data-shown", "sidebar").children(
      AsyncResult.match(h.queries.sidebar, {
        onInitial: () => "Loading projects",
        onFailure: () => "The projects could not be read.",
        onSuccess: ({ value }) =>
          Option.match(value.state, {
            onNone: () => "No projects yet.",
            onSome: (sidebar) =>
              sidebar.rows.map((row) => row.title).join(", "),
          }),
      })
    ),
});

const shownSidebar = Locator.attr("data-shown", "sidebar");

const THREAD = ThreadId.make("thread-beds");

const TRANSCRIPT_SOCKET = `/api/threads/${THREAD}/transcript`;

const transcriptItem = (offset: number, text: string): TranscriptItem => ({
  offset,
  entryId: offset,
  kind: "cairn.user",
  role: "user",
  from: "user",
  content: [{ role: "user", content: text, timestamp: 1_765_000_000_000 }],
  data: null,
  truncated: false,
});

const TranscriptProbe = Html.component({
  name: "OutageTranscriptProbe",
  props: Schema.Struct({ brainId: BrainId }),
  model: Schema.Struct({}),
  message: ProbeMessage,
  queries: {
    transcript: {
      query: TranscriptQuery,
      args: ({ props }) => ({ brainId: props.brainId, threadId: THREAD }),
    },
  },
}).make({
  init: () => ({}),
  update: { Noted: ($) => $.model },
  view: (h) =>
    h.p.attr("data-shown", "transcript").children(
      AsyncResult.match(h.queries.transcript, {
        onInitial: () => "Loading the transcript",
        onFailure: () => "This thread could not be read.",
        onSuccess: ({ value }) => `${String(value.items.length)} entries`,
      })
    ),
});

const shownTranscript = Locator.attr("data-shown", "transcript");

const ATTIC = BrainId.make("brain-attic");

const ShellMessage = UiSchema.TaggedEnum({ Opened: {}, FailedScope: {} });

const OpeningShell = Html.component({
  name: "OutageShell",
  props: Schema.Struct({}),
  model: Schema.Struct({ open: Schema.Boolean }),
  message: ShellMessage,
}).make({
  init: () => ({ open: false }),
  update: {
    Opened: () => ({ open: true }),
    FailedScope: ($) => $.model,
  },
  view: (h, model) =>
    h.div.children(
      h.button.on("click", ShellMessage.Opened()).children("Open"),
      ...(model.open
        ? [
            Probe(h, { key: "sidebar", props: {} }),
            TranscriptProbe(h, {
              key: "transcript",
              props: { brainId: ATTIC },
            }),
          ]
        : [])
    ),
});

const BrainShell = Component.provide(
  OpeningShell,
  { key: () => ATTIC, layer: brainLayer },
  { onFailure: () => ShellMessage.FailedScope() }
);

const openButton = HtmlLocator.role("button", { name: "Open" });

const transcriptSnapshot = (dial: Dial, texts: ReadonlyArray<string>) =>
  Effect.sync(() => {
    dial.socket.message({
      _tag: "Snapshot",
      window: {
        entriesOffset: 0,
        activeEntries: texts.length,
        items: texts.map((text, offset) => transcriptItem(offset, text)),
      },
    });
  });

const nextDialTo = (dials: Queue.Queue<Dial>, path: string) =>
  Effect.map(Queue.clear(dials), (taken) =>
    Arr.findLast(taken, (dial) => dial.url.pathname === path)
  );

interface Brain {
  readonly attic: FakeServer;
  readonly dials: Queue.Queue<Dial>;
  readonly wakes: Queue.Queue<true>;
}

const settle = Effect.repeat(Effect.yieldNow, { times: 50 });

const advance = (duration: Duration.Duration) =>
  Effect.andThen(TestClock.adjust(duration), settle);

const throughOutage = Effect.gen(function* () {
  yield* advance(HEALTH_INTERVAL);

  let waited = HEALTH_INTERVAL;
  let attempt = 0;

  while (Duration.isLessThan(waited, OUTAGE)) {
    const delay = reconnectDelay(attempt);

    yield* advance(delay);
    waited = Duration.sum(waited, delay);
    attempt += 1;
  }
});

const withBrain = <A, E>(
  body: (
    brain: Brain
  ) => Effect.Effect<
    A,
    E,
    | ConnectionSupervisor
    | BrainCatalog
    | TranscriptQuery
    | TestHost.TestHost
    | Scope.Scope
  >
) =>
  Effect.gen(function* () {
    const attic = serverOf("attic.example.test", "Attic", "attic-token");
    const seen: Array<SeenRequest> = [];
    const dials = yield* Queue.unbounded<Dial>();
    const wakes = yield* Queue.unbounded<true>();

    attic.routes.push(
      snapshotRoute(
        yield* encodeSidebarExit(
          Exit.succeed({
            state: sidebarTitled("Garden"),
            cursor: 1,
            position: null,
          })
        )
      )
    );

    const layer = TranscriptQuery.layer.pipe(
      Layer.provideMerge(BrainAccess.layer),
      Layer.provideMerge(ConnectionSupervisor.layerNoDeps),
      Layer.provideMerge(BrainClock.layerTest),
      Layer.provideMerge(fakeBrainsLayer([attic], seen, dials, true)),
      Layer.provide(Layer.succeed(ConnectionWake, Stream.fromQueue(wakes))),
      Layer.provideMerge(TestHost.layer())
    );

    return yield* Effect.gen(function* () {
      yield* pairAll([attic]);

      return yield* body({ attic, dials, wakes });
    }).pipe(Effect.provide(layer), Effect.scoped);
  });

const connectionOf = (brainId: BrainId) =>
  Effect.flatMap(ConnectionSupervisor, (supervisor) =>
    Effect.map(supervisor.get(brainId), Option.getOrThrow)
  );

const sidebarFrame = (dial: Dial, title: string, cursor: number) =>
  Effect.gen(function* () {
    const value = yield* encodeSidebarState({
      state: sidebarTitled(title),
      cursor,
      position: null,
    });

    dial.socket.message({
      _tag: "Chunk",
      requestId: liveReadOf(dial).id,
      values: [value],
      cursor,
    });
  });

describe("a long outage", () => {
  it.effect(
    "keeps the brain's services and mount through a minute without the brain and goes live on them again",
    () =>
      withBrain(({ attic, wakes }) =>
        Effect.gen(function* () {
          const supervisor = yield* ConnectionSupervisor;

          yield* supervisor.connectAll;

          const before = yield* connectionOf(attic.brainId);

          attic.reachable = false;
          yield* throughOutage;

          const during = yield* connectionOf(attic.brainId);

          attic.reachable = true;
          yield* Queue.offer(wakes, true);
          yield* settle;

          const back = yield* connectionOf(attic.brainId);
          const kept = (services: typeof before.services) =>
            Option.isSome(services) &&
            Option.isSome(before.services) &&
            services.value === before.services.value;

          assert.deepStrictEqual(
            {
              during: [
                during.state,
                during.problem,
                kept(during.services),
                during.mount === before.mount,
              ],
              back: [
                back.state,
                kept(back.services),
                back.mount === before.mount,
              ],
            },
            {
              during: ["reconnecting", Option.some("unreachable"), true, true],
              back: ["live", true, true],
            }
          );
        })
      )
  );

  it.effect(
    "keeps the sidebar on screen through a minute without the brain and follows the brain once it answers",
    () =>
      withBrain(({ attic, dials, wakes }) =>
        Effect.gen(function* () {
          const supervisor = yield* ConnectionSupervisor;

          yield* supervisor.connectAll;

          const outcome = yield* Effect.gen(function* () {
            const play = yield* HtmlPlay.make(Probe, {});

            yield* play.expect(shownSidebar).toHaveText("Garden");

            const first = yield* Queue.take(dials);

            yield* sidebarFrame(first, "Garden shed", 2);
            yield* play.expect(shownSidebar).toHaveText("Garden shed");

            attic.reachable = false;
            first.socket.drop();
            yield* throughOutage;

            const held = yield* play
              .expect(shownSidebar)
              .toHaveText("Garden shed")
              .pipe(Effect.exit);

            attic.reachable = true;
            yield* Queue.offer(wakes, true);
            yield* settle;

            const resumed = yield* Queue.poll(dials);

            yield* Option.match(resumed, {
              onNone: () => Effect.void,
              onSome: (dial) => sidebarFrame(dial, "Garden beds", 3),
            });
            yield* settle;

            const followed = yield* play
              .expect(shownSidebar)
              .toHaveText("Garden beds")
              .pipe(Effect.exit);

            return {
              held: Exit.isSuccess(held),
              resumedFrom: Option.map(resumed, (dial) => [
                dial.url.pathname,
                liveReadOf(dial).tag,
                liveReadOf(dial).cursor,
              ]),
              followed: Exit.isSuccess(followed),
            };
          }).pipe(Effect.provide(brainLayer(attic.brainId)));

          assert.deepStrictEqual(outcome, {
            held: true,
            resumedFrom: Option.some([
              DOMAIN_SOCKET,
              "ShellSidebarView.watch",
              2,
            ]),
            followed: true,
          });
        })
      )
  );

  it.effect(
    "reads a view again once the brain answers after its live read gave up",
    () =>
      withBrain(({ attic, dials, wakes }) =>
        Effect.gen(function* () {
          const supervisor = yield* ConnectionSupervisor;

          yield* supervisor.connectAll;

          const play = yield* HtmlPlay.make(BrainShell, {});

          yield* play.click(openButton);
          yield* TestHost.settle;

          let drops = 0;
          let gaveUp = false;

          while (!gaveUp && drops < 20) {
            const dial = yield* nextDialTo(dials, DOMAIN_SOCKET);

            yield* Option.match(dial, {
              onNone: () => Effect.void,
              onSome: (found) =>
                Effect.sync(() => {
                  found.socket.drop();
                }),
            });
            yield* advance(Duration.seconds(5));
            yield* TestHost.settle;
            drops += 1;
            gaveUp = Exit.isSuccess(
              yield* play
                .expect(shownSidebar)
                .toHaveText("The projects could not be read.")
                .pipe(Effect.exit)
            );
          }

          attic.reachable = false;
          yield* advance(HEALTH_INTERVAL);
          attic.reachable = true;
          yield* Queue.offer(wakes, true);
          yield* settle;
          yield* TestHost.settle;

          const back = yield* play
            .expect(shownSidebar)
            .toHaveText("Garden")
            .pipe(Effect.exit);

          assert.deepStrictEqual(
            { gaveUp, back: Exit.isSuccess(back) },
            { gaveUp: true, back: true }
          );
        })
      )
  );

  it.effect(
    "reads a view first opened while the brain is away once the brain answers",
    () =>
      withBrain(({ attic, wakes }) =>
        Effect.gen(function* () {
          const supervisor = yield* ConnectionSupervisor;

          yield* supervisor.connectAll;

          const play = yield* HtmlPlay.make(BrainShell, {});

          attic.reachable = false;
          yield* throughOutage;
          yield* play.click(openButton);

          const away = yield* play
            .expect(shownSidebar)
            .toHaveText("The projects could not be read.")
            .pipe(Effect.exit);

          attic.reachable = true;
          yield* Queue.offer(wakes, true);
          yield* settle;

          const back = yield* play
            .expect(shownSidebar)
            .toHaveText("Garden")
            .pipe(Effect.exit);

          assert.deepStrictEqual(
            { away: Exit.isSuccess(away), back: Exit.isSuccess(back) },
            { away: true, back: true }
          );
        })
      )
  );

  it.effect(
    "reads a thread first opened while the brain is away once the brain answers",
    () =>
      withBrain(({ attic, dials, wakes }) =>
        Effect.gen(function* () {
          const supervisor = yield* ConnectionSupervisor;

          yield* supervisor.connectAll;

          const play = yield* HtmlPlay.make(BrainShell, {});

          attic.reachable = false;
          yield* throughOutage;
          yield* play.click(openButton);

          const away = yield* play
            .expect(shownTranscript)
            .toHaveText("This thread could not be read.")
            .pipe(Effect.exit);

          attic.reachable = true;
          yield* Queue.offer(wakes, true);
          yield* settle;
          yield* TestHost.settle;

          const dial = yield* nextDialTo(dials, TRANSCRIPT_SOCKET);

          yield* Option.match(dial, {
            onNone: () => Effect.void,
            onSome: (found) => transcriptSnapshot(found, ["Water the beds"]),
          });

          const back = yield* play
            .expect(shownTranscript)
            .toHaveText("1 entries")
            .pipe(Effect.exit);

          assert.deepStrictEqual(
            {
              away: Exit.isSuccess(away),
              dialed: Option.isSome(dial),
              back: Exit.isSuccess(back),
            },
            { away: true, dialed: true, back: true }
          );
        })
      )
  );

  it.effect(
    "keeps a thread's transcript on screen through a minute without the brain and follows it once it answers",
    () =>
      withBrain(({ attic, dials, wakes }) =>
        Effect.gen(function* () {
          const supervisor = yield* ConnectionSupervisor;

          yield* supervisor.connectAll;

          const play = yield* HtmlPlay.make(BrainShell, {});

          yield* play.click(openButton);

          const first = yield* Effect.flatMap(
            nextDialTo(dials, TRANSCRIPT_SOCKET),
            Option.match({
              onNone: () => Effect.die("the transcript never dialed"),
              onSome: Effect.succeed,
            })
          );

          yield* transcriptSnapshot(first, ["Plan the raised beds"]);
          yield* play.expect(shownTranscript).toHaveText("1 entries");

          attic.reachable = false;
          first.socket.drop();
          yield* throughOutage;

          const held = yield* play
            .expect(shownTranscript)
            .toHaveText("1 entries")
            .pipe(Effect.exit);

          attic.reachable = true;
          yield* Queue.offer(wakes, true);
          yield* advance(REDIAL_CAP);
          yield* TestHost.settle;

          const resumed = yield* nextDialTo(dials, TRANSCRIPT_SOCKET);

          yield* Option.match(resumed, {
            onNone: () => Effect.void,
            onSome: (dial) =>
              transcriptSnapshot(dial, [
                "Plan the raised beds",
                "Water the beds",
              ]),
          });

          const followed = yield* play
            .expect(shownTranscript)
            .toHaveText("2 entries")
            .pipe(Effect.exit);

          assert.deepStrictEqual(
            {
              held: Exit.isSuccess(held),
              resumed: Option.isSome(resumed),
              followed: Exit.isSuccess(followed),
            },
            { held: true, resumed: true, followed: true }
          );
        })
      )
  );
});

const heldSockets = Effect.gen(function* () {
  const answering = yield* SubscriptionRef.make(false);
  const dialed: Array<FakeSocket> = [];
  const construct = yield* Layer.build(
    HeldWebSocket({
      isOpen: () => SubscriptionRef.getUnsafe(answering),
      opened: SubscriptionRef.changes(answering).pipe(
        Stream.filter(Boolean),
        Stream.take(1),
        Stream.runDrain
      ),
    }).pipe(
      Layer.provide(
        Layer.succeed(Socket.WebSocketConstructor, () => {
          const socket = new FakeSocket();

          dialed.push(socket);

          return socket;
        })
      )
    )
  ).pipe(Effect.map(Context.get(Socket.WebSocketConstructor)));

  return { answering, dialed, construct };
});

const heard = (socket: Socket.WebSocketLike) => {
  const events: Array<string> = [];

  for (const type of ["open", "message", "error", "close"] as const) {
    socket.addEventListener(type, (event) => {
      events.push(type === "message" ? `message ${String(event.data)}` : type);
    });
  }

  return events;
};

describe("a socket held while the brain is away", () => {
  it.effect(
    "reads as open, dials once the brain answers and passes its frames on",
    () =>
      Effect.gen(function* () {
        const { answering, dialed, construct } = yield* heldSockets;
        const socket = construct("ws://attic.example.test/api/domain");
        const events = heard(socket);
        const before = { readyState: socket.readyState, dials: dialed.length };

        yield* SubscriptionRef.set(answering, true);
        yield* settle;

        const [inner] = dialed;

        inner?.open();
        inner?.message({ _tag: "Chunk" });
        inner?.drop();

        assert.deepStrictEqual(
          { before, dials: dialed.length, events },
          {
            before: { readyState: 1, dials: 0 },
            dials: 1,
            events: ['message {"_tag":"Chunk"}', "close"],
          }
        );
      }).pipe(Effect.scoped)
  );

  it.effect("never dials once it is closed while held", () =>
    Effect.gen(function* () {
      const { answering, dialed, construct } = yield* heldSockets;
      const socket = construct("ws://attic.example.test/api/domain");
      const events = heard(socket);

      socket.close(1000, "done");
      yield* settle;
      yield* SubscriptionRef.set(answering, true);
      yield* settle;

      assert.deepStrictEqual(
        { readyState: socket.readyState, dials: dialed.length, events },
        { readyState: 3, dials: 0, events: ["close"] }
      );
    }).pipe(Effect.scoped)
  );

  it.effect("dials at once while the brain answers", () =>
    Effect.gen(function* () {
      const { answering, dialed, construct } = yield* heldSockets;

      yield* SubscriptionRef.set(answering, true);

      const socket = construct("ws://attic.example.test/api/domain");

      assert.deepStrictEqual(
        { same: socket === dialed[0], readyState: socket.readyState },
        { same: true, readyState: 0 }
      );
    }).pipe(Effect.scoped)
  );
});
