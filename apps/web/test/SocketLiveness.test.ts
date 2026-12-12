import { BrainId, ThreadId } from "@cairn/domain/Ids";
import { assert, describe, it } from "@effect/vitest";
import {
  Duration,
  Effect,
  Layer,
  Option,
  Queue,
  Redacted,
  Ref,
  Stream,
} from "effect";
import { TestClock } from "effect/testing";
import { Query } from "effect/ui";

import type { BrainCatalog } from "../src/domain/BrainCatalog.ts";
import { BrainAccess } from "../src/queries/BrainAccess.ts";
import { BrainClock } from "../src/queries/BrainClock.ts";
import type { BrainTarget } from "../src/queries/BrainHttp.ts";
import {
  ConnectionSupervisor,
  ConnectionWake,
  DeviceNetwork,
  HEALTH_INTERVAL,
  reconnectDelay,
} from "../src/queries/ConnectionSupervisor.ts";
import { TICKET_PARAM } from "../src/queries/TicketWebSocket.ts";
import {
  PROBE_FRAME,
  PROBE_WINDOW,
  SILENCE_LIMIT,
  TranscriptQuery,
} from "../src/queries/TranscriptQuery.ts";
import type {
  TranscriptKey,
  TranscriptState,
} from "../src/queries/TranscriptState.ts";
import type { Dial, FakeServer, SeenRequest } from "./FakeBrain.ts";
import { fakeBrainsLayer, pairAll, serverOf, urlOf } from "./FakeBrain.ts";

const KEY: TranscriptKey = {
  brainId: BrainId.make("brain-attic"),
  threadId: ThreadId.make("thread-1"),
};

const HEARTBEAT_EVERY = Duration.seconds(15);

const settle = Effect.repeat(Effect.yieldNow, { times: 50 });

const advance = (duration: Duration.Duration) =>
  Effect.andThen(TestClock.adjust(duration), settle);

interface Followed {
  readonly attic: FakeServer;
  readonly seen: Array<SeenRequest>;
  readonly dials: Queue.Queue<Dial>;
  readonly wakes: Queue.Queue<true>;
  readonly first: Dial;
}

const awaitState = (
  states: Queue.Queue<TranscriptState>,
  done: (state: TranscriptState) => boolean
): Effect.Effect<TranscriptState> =>
  Queue.take(states).pipe(
    Effect.filterOrElse(done, () => awaitState(states, done))
  );

const following = <A, E>(body: (followed: Followed) => Effect.Effect<A, E>) =>
  Effect.gen(function* () {
    const attic = serverOf("attic.example.test", "Attic", "attic-token");
    const seen: Array<SeenRequest> = [];
    const dials = yield* Queue.unbounded<Dial>();
    const wakes = yield* Queue.unbounded<true>();
    const states = yield* Queue.unbounded<TranscriptState>();
    const target: BrainTarget = {
      baseUrl: urlOf(`http://${attic.host}`),
      token: Option.some(Redacted.make("attic-token")),
    };
    const access = Layer.succeed(
      BrainAccess,
      BrainAccess.of({
        targetOf: () => Effect.succeed(target),
        report: () => Effect.void,
      })
    );
    const layer = TranscriptQuery.layer.pipe(
      Layer.provideMerge(Query.layer()),
      Layer.provideMerge(access),
      Layer.provideMerge(fakeBrainsLayer([attic], seen, dials, true)),
      Layer.provide(Layer.succeed(ConnectionWake, Stream.fromQueue(wakes)))
    );

    return yield* Effect.gen(function* () {
      yield* TranscriptQuery.changes(KEY).pipe(
        Stream.runForEach((result) =>
          result._tag === "Success"
            ? Queue.offer(states, result.value)
            : Effect.void
        ),
        Effect.forkScoped
      );

      const first = yield* Queue.take(dials);

      yield* Effect.sync(() => {
        first.socket.message({
          _tag: "Snapshot",
          window: { entriesOffset: 0, activeEntries: 0, items: [] },
        });
      });
      yield* awaitState(states, (state) => state.activeEntries === 0);
      yield* settle;

      return yield* body({ attic, seen, dials, wakes, first });
    }).pipe(Effect.provide(layer), Effect.scoped);
  });

const nextDial = (dials: Queue.Queue<Dial>) =>
  Effect.map(Queue.poll(dials), (dial) =>
    Option.map(dial, (found) => found.url.searchParams.get(TICKET_PARAM))
  );

describe("transcript socket liveness", () => {
  it.effect(
    "replaces a socket that stays silent after a wake while the brain answers",
    () =>
      following(({ dials, wakes, first }) =>
        Effect.gen(function* () {
          yield* Queue.offer(wakes, true);
          yield* settle;

          const probed = [...first.socket.sent];

          yield* advance(PROBE_WINDOW);

          assert.deepStrictEqual(
            {
              probed,
              closed: first.socket.readyState === 3,
              replacement: yield* nextDial(dials),
            },
            {
              probed: [PROBE_FRAME],
              closed: true,
              replacement: Option.some("attic-ticket-2"),
            }
          );
        })
      )
  );

  it.effect("keeps a socket that answers the probe", () =>
    following(({ dials, wakes, first }) =>
      Effect.gen(function* () {
        yield* Queue.offer(wakes, true);
        yield* settle;
        yield* Effect.sync(() => {
          first.socket.message({ _tag: "Heartbeat" });
        });
        yield* advance(PROBE_WINDOW);
        yield* advance(PROBE_WINDOW);

        assert.deepStrictEqual(
          {
            open: first.socket.readyState === 1,
            replacement: yield* nextDial(dials),
          },
          { open: true, replacement: Option.none() }
        );
      })
    )
  );

  it.effect("leaves a silent socket alone while the brain is unreachable", () =>
    following(({ attic, dials, wakes, first }) =>
      Effect.gen(function* () {
        attic.reachable = false;

        yield* Queue.offer(wakes, true);
        yield* settle;
        yield* advance(PROBE_WINDOW);
        yield* advance(PROBE_WINDOW);

        assert.deepStrictEqual(
          {
            open: first.socket.readyState === 1,
            replacement: yield* nextDial(dials),
          },
          { open: true, replacement: Option.none() }
        );
      })
    )
  );

  it.effect(
    "keeps a quiet socket while heartbeats arrive and redials one gone silent",
    () =>
      following(({ dials, first }) =>
        Effect.gen(function* () {
          for (const _ of [1, 2, 3, 4, 5]) {
            yield* advance(HEARTBEAT_EVERY);
            yield* Effect.sync(() => {
              first.socket.message({ _tag: "Heartbeat" });
            });
            yield* settle;
          }

          const kept = yield* nextDial(dials);

          yield* advance(Duration.subtract(SILENCE_LIMIT, Duration.seconds(1)));

          const stillKept = yield* nextDial(dials);

          yield* advance(Duration.seconds(1));

          assert.deepStrictEqual(
            {
              kept,
              stillKept,
              closed: first.socket.readyState === 3,
              replacement: yield* nextDial(dials),
            },
            {
              kept: Option.none(),
              stillKept: Option.none(),
              closed: true,
              replacement: Option.some("attic-ticket-2"),
            }
          );
        })
      )
  );
});

interface Offline {
  readonly attic: FakeServer;
  readonly local: FakeServer;
  readonly seen: Array<SeenRequest>;
  readonly online: Ref.Ref<boolean>;
  readonly reports: Queue.Queue<boolean>;
}

const offlineDevice = <A, E>(
  body: (
    device: Offline
  ) => Effect.Effect<A, E, ConnectionSupervisor | BrainCatalog>
) =>
  Effect.gen(function* () {
    const attic = serverOf("attic.example.test", "Attic", "attic-token");
    const local = serverOf("127.0.0.1:3774", "Local", "local-token");
    const seen: Array<SeenRequest> = [];
    const dials = yield* Queue.unbounded<Dial>();
    const online = yield* Ref.make(false);
    const reports = yield* Queue.unbounded<boolean>();
    const layer = ConnectionSupervisor.layerNoDeps.pipe(
      Layer.provideMerge(BrainClock.layerTest),
      Layer.provideMerge(fakeBrainsLayer([attic, local], seen, dials, false)),
      Layer.provide(Layer.succeed(ConnectionWake, Stream.never)),
      Layer.provide(
        Layer.succeed(DeviceNetwork, {
          online: Ref.get(online),
          changes: Stream.fromQueue(reports),
        })
      )
    );

    return yield* Effect.gen(function* () {
      yield* pairAll([attic, local]);

      return yield* body({ attic, local, seen, online, reports });
    }).pipe(Effect.provide(layer));
  });

const requestsTo = (seen: ReadonlyArray<SeenRequest>, server: FakeServer) =>
  seen.filter((request) => request.host === server.host).length;

const lineOf = (brainId: BrainId) =>
  Effect.flatMap(ConnectionSupervisor, (supervisor) =>
    Effect.map(supervisor.get(brainId), (connection) => {
      const found = Option.getOrThrow(connection);

      return [found.state, found.problem, Option.isSome(found.services)];
    })
  );

const mountOf = (brainId: BrainId) =>
  Effect.flatMap(ConnectionSupervisor, (supervisor) =>
    Effect.map(
      supervisor.get(brainId),
      (connection) => Option.getOrThrow(connection).mount
    )
  );

const reportNetwork = (device: Offline, online: boolean) =>
  Effect.andThen(
    Ref.set(device.online, online),
    Queue.offer(device.reports, online)
  );

describe("the device's own network", () => {
  it.effect(
    "waits while the device is offline and connects at once when the network returns",
    () =>
      offlineDevice((device) =>
        Effect.gen(function* () {
          const supervisor = yield* ConnectionSupervisor;

          yield* supervisor.connectAll;

          const parked = yield* lineOf(device.attic.brainId);

          for (const _ of [1, 2, 3]) {
            yield* advance(HEALTH_INTERVAL);
          }

          const asked = requestsTo(device.seen, device.attic);

          yield* reportNetwork(device, true);
          yield* settle;

          assert.deepStrictEqual(
            {
              parked,
              asked,
              back: yield* lineOf(device.attic.brainId),
              local: yield* lineOf(device.local.brainId),
            },
            {
              parked: ["offline", Option.some("no_network"), false],
              asked: 0,
              back: ["live", Option.none(), true],
              local: ["live", Option.none(), true],
            }
          );
        })
      )
  );

  it.effect(
    "asks a live brain once when the device loses its network, then parks it without asking again",
    () =>
      offlineDevice((device) =>
        Effect.gen(function* () {
          const supervisor = yield* ConnectionSupervisor;

          yield* Ref.set(device.online, true);
          yield* supervisor.connectAll;

          const live = yield* lineOf(device.attic.brainId);
          const askedLive = requestsTo(device.seen, device.attic);

          device.attic.reachable = false;

          yield* reportNetwork(device, false);
          yield* settle;

          const dropped = yield* lineOf(device.attic.brainId);

          yield* advance(reconnectDelay(0));

          const parked = yield* lineOf(device.attic.brainId);
          const asked = requestsTo(device.seen, device.attic);

          for (const _ of [1, 2, 3]) {
            yield* advance(HEALTH_INTERVAL);
          }

          assert.deepStrictEqual(
            {
              live,
              dropped,
              parked,
              askedAtLoss: asked - askedLive,
              released: yield* lineOf(device.attic.brainId),
              askedSince: requestsTo(device.seen, device.attic) - asked,
            },
            {
              live: ["live", Option.none(), true],
              dropped: ["offline", Option.some("no_network"), true],
              parked: ["offline", Option.some("no_network"), true],
              askedAtLoss: 1,
              released: ["offline", Option.some("no_network"), true],
              askedSince: 0,
            }
          );
        })
      )
  );

  it.effect(
    "keeps the brain's services through a short loss of the device's network",
    () =>
      offlineDevice((device) =>
        Effect.gen(function* () {
          const supervisor = yield* ConnectionSupervisor;

          yield* Ref.set(device.online, true);
          yield* supervisor.connectAll;

          const before = yield* mountOf(device.attic.brainId);

          device.attic.reachable = false;

          yield* reportNetwork(device, false);
          yield* settle;
          yield* advance(Duration.seconds(2));

          const parked = yield* lineOf(device.attic.brainId);

          device.attic.reachable = true;

          yield* reportNetwork(device, true);
          yield* settle;

          assert.deepStrictEqual(
            {
              parked,
              back: yield* lineOf(device.attic.brainId),
              sameMount: (yield* mountOf(device.attic.brainId)) === before,
            },
            {
              parked: ["offline", Option.some("no_network"), true],
              back: ["live", Option.none(), true],
              sameMount: true,
            }
          );
        })
      )
  );

  it.effect(
    "keeps the brain's services through a long loss of the device's network, however often the device wakes",
    () =>
      offlineDevice((device) =>
        Effect.gen(function* () {
          const supervisor = yield* ConnectionSupervisor;

          yield* Ref.set(device.online, true);
          yield* supervisor.connectAll;

          const before = yield* mountOf(device.attic.brainId);

          device.attic.reachable = false;

          yield* reportNetwork(device, false);
          yield* settle;

          for (const _ of [1, 2, 3, 4]) {
            yield* advance(Duration.seconds(10));
            yield* reportNetwork(device, false);
            yield* settle;
          }

          const parked = yield* lineOf(device.attic.brainId);

          device.attic.reachable = true;

          yield* reportNetwork(device, true);
          yield* settle;

          assert.deepStrictEqual(
            {
              parked,
              back: yield* lineOf(device.attic.brainId),
              sameMount: (yield* mountOf(device.attic.brainId)) === before,
            },
            {
              parked: ["offline", Option.some("no_network"), true],
              back: ["live", Option.none(), true],
              sameMount: true,
            }
          );
        })
      )
  );

  it.effect(
    "tries the brain when asked to reconnect while the device reports offline",
    () =>
      offlineDevice((device) =>
        Effect.gen(function* () {
          const supervisor = yield* ConnectionSupervisor;

          yield* supervisor.connectAll;
          yield* supervisor.reconnect(device.attic.brainId);

          const answered = yield* lineOf(device.attic.brainId);

          device.attic.reachable = false;
          yield* supervisor.reconnect(device.attic.brainId);

          assert.deepStrictEqual(
            {
              answered,
              unanswered: yield* lineOf(device.attic.brainId),
            },
            {
              answered: ["live", Option.none(), true],
              unanswered: ["offline", Option.some("no_network"), true],
            }
          );
        })
      )
  );
});
