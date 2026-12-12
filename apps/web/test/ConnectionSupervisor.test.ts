import type { BrainId } from "@cairn/domain/Ids";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Fiber, Layer, Option, Queue, Stream } from "effect";
import type { Duration } from "effect";
import { Socket } from "effect/socket";
import { TestClock } from "effect/testing";

import { BrainCatalog } from "../src/domain/BrainCatalog.ts";
import { BrainClock } from "../src/queries/BrainClock.ts";
import {
  ConnectionSupervisor,
  ConnectionWake,
  HEALTH_INTERVAL,
  PROBE_LIMIT,
  reconnectDelay,
} from "../src/queries/ConnectionSupervisor.ts";
import { TICKET_PARAM } from "../src/queries/TicketWebSocket.ts";
import type { Dial, FakeServer, SeenRequest } from "./FakeBrain.ts";
import { fakeBrainsLayer, holdReply, pairAll, serverOf } from "./FakeBrain.ts";

const DOMAIN_SOCKET = "/api/domain";

interface Fleet {
  readonly attic: FakeServer;
  readonly studio: FakeServer;
  readonly seen: Array<SeenRequest>;
  readonly dials: Queue.Queue<Dial>;
  readonly wakes: Queue.Queue<true>;
}

const supervised = <A, E>(
  body: (
    fleet: Fleet
  ) => Effect.Effect<A, E, ConnectionSupervisor | BrainCatalog>
) =>
  Effect.gen(function* () {
    const attic = serverOf("attic.example.test", "Attic", "attic-token");
    const studio = serverOf(
      "studio.example.test:3774",
      "Studio",
      "studio-token"
    );
    const seen: Array<SeenRequest> = [];
    const dials = yield* Queue.unbounded<Dial>();
    const wakes = yield* Queue.unbounded<true>();
    const layer = ConnectionSupervisor.layerNoDeps.pipe(
      Layer.provideMerge(BrainClock.layerTest),
      Layer.provideMerge(fakeBrainsLayer([attic, studio], seen, dials, false)),
      Layer.provide(Layer.succeed(ConnectionWake, Stream.fromQueue(wakes)))
    );

    return yield* Effect.gen(function* () {
      yield* pairAll([attic, studio]);

      return yield* body({ attic, studio, seen, dials, wakes });
    }).pipe(Effect.provide(layer));
  });

const stateOf = (brainId: BrainId) =>
  Effect.flatMap(ConnectionSupervisor, (supervisor) =>
    Effect.map(supervisor.get(brainId), (connection) =>
      Option.map(connection, (found) => found.state)
    )
  );

const dialThrough = (
  brainId: BrainId,
  server: FakeServer,
  dials: Queue.Queue<Dial>
) =>
  Effect.gen(function* () {
    const supervisor = yield* ConnectionSupervisor;
    const construct = yield* supervisor.run(
      brainId,
      Effect.service(Socket.WebSocketConstructor)
    );

    construct(`ws://${server.host}${DOMAIN_SOCKET}`);

    return yield* Queue.take(dials);
  });

const settle = Effect.repeat(Effect.yieldNow, { times: 50 });

const advance = (duration: Duration.Duration) =>
  Effect.andThen(TestClock.adjust(duration), settle);

const connectionOf = (brainId: BrainId) =>
  Effect.flatMap(ConnectionSupervisor, (supervisor) =>
    Effect.map(supervisor.get(brainId), Option.getOrThrow)
  );

const pathCount = (
  seen: ReadonlyArray<SeenRequest>,
  server: FakeServer,
  path: string
) =>
  seen.filter(
    (request) => request.host === server.host && request.path === path
  ).length;

const requestsTo = (seen: ReadonlyArray<SeenRequest>, server: FakeServer) =>
  seen.filter((request) => request.host === server.host);

describe(ConnectionSupervisor, () => {
  it.effect(
    "holds two brains in their own states: one live, one unauthenticated",
    () =>
      supervised(({ attic, studio, seen }) =>
        Effect.gen(function* () {
          const supervisor = yield* ConnectionSupervisor;

          studio.token = "studio-token-rotated";

          const connections = yield* supervisor.connectAll;

          assert.deepStrictEqual(
            connections.map((connection) => connection.state),
            ["live", "unauthenticated"]
          );
          assert.deepStrictEqual(
            yield* stateOf(attic.brainId),
            Option.some("live")
          );

          const held = Option.getOrThrow(yield* supervisor.get(studio.brainId));

          assert.deepStrictEqual(held.problem, Option.some("unauthenticated"));
          assert.isTrue(Option.isSome(held.descriptor));
          assert.isTrue(Option.isNone(held.services));

          const refused = yield* Effect.flip(
            supervisor.run(studio.brainId, Effect.void)
          );

          assert.strictEqual(refused._tag, "BrainNotLive");
          assert.deepStrictEqual(refused.state, Option.some("unauthenticated"));

          assert.isAbove(requestsTo(seen, attic).length, 0);
          assert.isAbove(requestsTo(seen, studio).length, 0);

          for (const request of requestsTo(seen, attic)) {
            assert.deepStrictEqual(
              request.authorization,
              Option.some("Bearer attic-token")
            );
          }

          for (const request of requestsTo(seen, studio)) {
            assert.deepStrictEqual(
              request.authorization,
              Option.some("Bearer studio-token")
            );
          }
        })
      )
  );

  it.effect("takes a brain that cannot be reached offline", () =>
    supervised(({ attic, studio }) =>
      Effect.gen(function* () {
        const supervisor = yield* ConnectionSupervisor;

        studio.reachable = false;

        yield* supervisor.connectAll;

        const held = Option.getOrThrow(yield* supervisor.get(studio.brainId));

        assert.strictEqual(held.state, "offline");
        assert.deepStrictEqual(held.problem, Option.some("unreachable"));
        assert.deepStrictEqual(
          yield* stateOf(attic.brainId),
          Option.some("live")
        );
      })
    )
  );

  it.effect("refuses a brain that answers as another brain", () =>
    supervised(({ attic, studio }) =>
      Effect.gen(function* () {
        const supervisor = yield* ConnectionSupervisor;

        studio.servedBrainId = attic.brainId;

        yield* supervisor.connectAll;

        const held = Option.getOrThrow(yield* supervisor.get(studio.brainId));

        assert.strictEqual(held.state, "offline");
        assert.deepStrictEqual(held.problem, Option.some("brain_mismatch"));
      })
    )
  );

  it.effect(
    "dials each brain's socket with a fresh single-use ticket and no headers",
    () =>
      supervised(({ attic, studio, seen, dials }) =>
        Effect.gen(function* () {
          const supervisor = yield* ConnectionSupervisor;

          yield* supervisor.connectAll;

          const first = yield* dialThrough(attic.brainId, attic, dials);
          const second = yield* dialThrough(attic.brainId, attic, dials);
          const other = yield* dialThrough(studio.brainId, studio, dials);

          assert.deepStrictEqual(
            [first, second, other].map((dial) => [
              dial.url.host,
              dial.url.pathname,
              dial.url.searchParams.get(TICKET_PARAM),
              dial.argumentCount,
            ]),
            [
              ["attic.example.test", DOMAIN_SOCKET, "attic-ticket-1", 1],
              ["attic.example.test", DOMAIN_SOCKET, "attic-ticket-2", 1],
              ["studio.example.test:3774", DOMAIN_SOCKET, "studio-ticket-1", 1],
            ]
          );

          for (const dial of [first, second, other]) {
            assert.notInclude(dial.url.toString(), "token");
          }

          assert.deepStrictEqual(
            seen
              .filter((request) => request.path === "/api/auth/ws-ticket")
              .map((request) => [
                request.host,
                request.method,
                request.authorization,
              ]),
            [
              ["attic.example.test", "POST", Option.some("Bearer attic-token")],
              ["attic.example.test", "POST", Option.some("Bearer attic-token")],
              [
                "studio.example.test:3774",
                "POST",
                Option.some("Bearer studio-token"),
              ],
            ]
          );

          const construct = yield* supervisor.run(
            attic.brainId,
            Effect.service(Socket.WebSocketConstructor)
          );

          assert.throws(() => {
            construct(`ws://${attic.host}${DOMAIN_SOCKET}`, {
              headers: { authorization: "Bearer attic-token" },
            });
          });
          assert.throws(() => {
            construct(`ws://${attic.host}${DOMAIN_SOCKET}`, ["cairn"]);
          });
        })
      )
  );

  it.effect(
    "reconnects a brain on the services it holds and dials it with a new ticket",
    () =>
      supervised(({ attic, studio, dials }) =>
        Effect.gen(function* () {
          const supervisor = yield* ConnectionSupervisor;

          yield* supervisor.connectAll;

          const held = yield* connectionOf(attic.brainId);
          const before = yield* dialThrough(attic.brainId, attic, dials);
          const reconnected = yield* supervisor.reconnect(attic.brainId);

          assert.deepStrictEqual(
            Option.map(reconnected, (connection) => [
              connection.state,
              connection.mount === held.mount,
              Option.isSome(connection.services) &&
                Option.isSome(held.services) &&
                connection.services.value === held.services.value,
            ]),
            Option.some(["live", true, true])
          );

          const after = yield* dialThrough(attic.brainId, attic, dials);

          assert.strictEqual(
            before.url.searchParams.get(TICKET_PARAM),
            "attic-ticket-1"
          );
          assert.strictEqual(
            after.url.searchParams.get(TICKET_PARAM),
            "attic-ticket-2"
          );
          assert.deepStrictEqual(
            yield* stateOf(studio.brainId),
            Option.some("live")
          );

          studio.reachable = false;
          yield* supervisor.reconnect(studio.brainId);
          assert.deepStrictEqual(
            yield* stateOf(studio.brainId),
            Option.some("offline")
          );
          assert.deepStrictEqual(
            yield* stateOf(attic.brainId),
            Option.some("live")
          );

          studio.reachable = true;
          yield* supervisor.reconnect(studio.brainId);
          assert.deepStrictEqual(
            yield* stateOf(studio.brainId),
            Option.some("live")
          );

          const studioDial = yield* dialThrough(studio.brainId, studio, dials);

          assert.strictEqual(
            studioDial.url.searchParams.get(TICKET_PARAM),
            "studio-ticket-1"
          );
        })
      )
  );

  it.effect(
    "takes a live brain that stops answering as reconnecting, and keeps its services",
    () =>
      supervised(({ attic }) =>
        Effect.gen(function* () {
          const supervisor = yield* ConnectionSupervisor;

          yield* supervisor.connectAll;

          const held = yield* holdReply(attic, "GET", "/api/auth/whoami");

          yield* advance(HEALTH_INTERVAL);
          yield* held.arrived;

          const asked = yield* connectionOf(attic.brainId);

          yield* advance(PROBE_LIMIT);

          const silent = yield* connectionOf(attic.brainId);

          yield* held.release;

          assert.deepStrictEqual(
            {
              asked: asked.state,
              silent: [silent.state, Option.isSome(silent.services)],
            },
            { asked: "live", silent: ["reconnecting", true] }
          );
        })
      )
  );

  it.effect(
    "leaves a brain removed while a Reconnect is asking it removed",
    () =>
      supervised(({ attic }) =>
        Effect.gen(function* () {
          const supervisor = yield* ConnectionSupervisor;

          yield* supervisor.connectAll;

          const held = yield* holdReply(attic, "GET", "/api/auth/whoami");
          const asking = yield* Effect.forkChild(
            supervisor.reconnect(attic.brainId)
          );

          yield* held.arrived;
          yield* supervisor.disconnect(attic.brainId);
          yield* held.release;
          yield* Fiber.join(asking);

          assert.isTrue(Option.isNone(yield* supervisor.get(attic.brainId)));
        })
      )
  );

  it.effect(
    "drops a brain's services when a Reconnect finds the device refused",
    () =>
      supervised(({ attic }) =>
        Effect.gen(function* () {
          const supervisor = yield* ConnectionSupervisor;

          yield* supervisor.connectAll;

          attic.token = "attic-token-revoked";
          yield* supervisor.reconnect(attic.brainId);

          const refused = yield* connectionOf(attic.brainId);

          assert.deepStrictEqual(
            [refused.state, refused.problem, Option.isSome(refused.services)],
            ["unauthenticated", Option.some("unauthenticated"), false]
          );
        })
      )
  );

  it.effect(
    "drops a brain's services when a Reconnect is answered by another brain",
    () =>
      supervised(({ attic, studio }) =>
        Effect.gen(function* () {
          const supervisor = yield* ConnectionSupervisor;

          yield* supervisor.connectAll;

          attic.servedBrainId = studio.brainId;
          yield* supervisor.reconnect(attic.brainId);

          const mismatched = yield* connectionOf(attic.brainId);

          assert.deepStrictEqual(
            [
              mismatched.state,
              mismatched.problem,
              Option.isSome(mismatched.services),
            ],
            ["offline", Option.some("brain_mismatch"), false]
          );
        })
      )
  );

  it.effect(
    "drops a reconnecting brain's services when another brain answers at its address",
    () =>
      supervised(({ attic, studio }) =>
        Effect.gen(function* () {
          const supervisor = yield* ConnectionSupervisor;

          yield* supervisor.connectAll;

          attic.reachable = false;
          yield* advance(HEALTH_INTERVAL);

          const dropped = yield* connectionOf(attic.brainId);

          attic.servedBrainId = studio.brainId;
          attic.reachable = true;
          yield* advance(reconnectDelay(0));

          const mismatched = yield* connectionOf(attic.brainId);

          assert.deepStrictEqual(
            {
              dropped: [dropped.state, Option.isSome(dropped.services)],
              mismatched: [
                mismatched.state,
                mismatched.problem,
                Option.isSome(mismatched.services),
              ],
            },
            {
              dropped: ["reconnecting", true],
              mismatched: ["offline", Option.some("brain_mismatch"), false],
            }
          );
        })
      )
  );

  it.effect("disconnecting one brain leaves the other live", () =>
    supervised(({ attic, studio, dials }) =>
      Effect.gen(function* () {
        const supervisor = yield* ConnectionSupervisor;

        yield* supervisor.connectAll;
        yield* supervisor.disconnect(attic.brainId);

        assert.isTrue(Option.isNone(yield* supervisor.get(attic.brainId)));
        assert.deepStrictEqual(
          (yield* supervisor.list).map(
            (connection) => connection.entry.brainId
          ),
          [studio.brainId]
        );

        const refused = yield* Effect.flip(
          supervisor.run(attic.brainId, Effect.void)
        );

        assert.strictEqual(refused._tag, "BrainNotLive");
        assert.isTrue(Option.isNone(refused.state));
        assert.deepStrictEqual(
          yield* stateOf(studio.brainId),
          Option.some("live")
        );

        const dial = yield* dialThrough(studio.brainId, studio, dials);

        assert.strictEqual(dial.url.host, "studio.example.test:3774");
        assert.strictEqual(
          dial.url.searchParams.get(TICKET_PARAM),
          "studio-ticket-1"
        );
      })
    )
  );

  it.effect(
    "forgets a brain that is no longer in the catalog on reconnect",
    () =>
      supervised(({ attic }) =>
        Effect.gen(function* () {
          const supervisor = yield* ConnectionSupervisor;
          const catalog = yield* BrainCatalog;

          yield* catalog.remove(attic.brainId);

          assert.isTrue(
            Option.isNone(yield* supervisor.reconnect(attic.brainId))
          );
        })
      )
  );

  it.effect(
    "shows a dropped brain reconnecting and brings it back on the same services",
    () =>
      supervised(({ attic, studio }) =>
        Effect.gen(function* () {
          const supervisor = yield* ConnectionSupervisor;

          yield* supervisor.connectAll;

          const before = yield* connectionOf(attic.brainId);

          attic.reachable = false;
          yield* advance(HEALTH_INTERVAL);

          const dropped = yield* connectionOf(attic.brainId);

          attic.reachable = true;
          yield* advance(reconnectDelay(0));

          const back = yield* connectionOf(attic.brainId);

          assert.deepStrictEqual(
            {
              before: [before.state, before.mount > 0],
              dropped: [
                dropped.state,
                dropped.problem,
                Option.isSome(dropped.services),
              ],
              back: [back.state, back.mount === before.mount],
              studio: yield* stateOf(studio.brainId),
            },
            {
              before: ["live", true],
              dropped: ["reconnecting", Option.some("unreachable"), true],
              back: ["live", true],
              studio: Option.some("live"),
            }
          );
        })
      )
  );

  it.effect(
    "holds a long outage as reconnecting on the same services, then goes live on them when the browser wakes",
    () =>
      supervised(({ attic, wakes }) =>
        Effect.gen(function* () {
          const supervisor = yield* ConnectionSupervisor;

          yield* supervisor.connectAll;

          const before = yield* connectionOf(attic.brainId);

          attic.reachable = false;
          yield* advance(HEALTH_INTERVAL);

          for (const attempt of [0, 1, 2, 3, 4]) {
            yield* advance(reconnectDelay(attempt));
          }

          const down = yield* connectionOf(attic.brainId);

          attic.reachable = true;
          yield* Queue.offer(wakes, true);
          yield* settle;

          const back = yield* connectionOf(attic.brainId);

          assert.deepStrictEqual(
            {
              down: [down.state, Option.isSome(down.services)],
              back: [back.state, back.mount === before.mount],
              running: Option.isSome(back.services),
            },
            {
              down: ["reconnecting", true],
              back: ["live", true],
              running: true,
            }
          );
        })
      )
  );

  it.effect(
    "moves a revoked device to unauthenticated and stops asking for tickets",
    () =>
      supervised(({ attic, studio, seen, dials }) =>
        Effect.gen(function* () {
          const supervisor = yield* ConnectionSupervisor;

          yield* supervisor.connectAll;

          attic.token = "attic-token-revoked";

          const construct = yield* supervisor.run(
            attic.brainId,
            Effect.service(Socket.WebSocketConstructor)
          );

          construct(`ws://${attic.host}${DOMAIN_SOCKET}`);
          yield* settle;

          const revoked = yield* connectionOf(attic.brainId);
          const ticketsAfterRevoke = pathCount(
            seen,
            attic,
            "/api/auth/ws-ticket"
          );
          const whoamiAfterRevoke = pathCount(seen, attic, "/api/auth/whoami");

          studio.token = "studio-token-revoked";

          for (const _ of [1, 2, 3, 4, 5]) {
            yield* advance(HEALTH_INTERVAL);
          }

          const refused = yield* Effect.flip(
            supervisor.run(attic.brainId, Effect.void)
          );

          assert.deepStrictEqual(
            {
              revoked: [
                revoked.state,
                revoked.problem,
                Option.isSome(revoked.services),
              ],
              studio: yield* stateOf(studio.brainId),
              ticketsAfterRevoke,
              tickets: pathCount(seen, attic, "/api/auth/ws-ticket"),
              whoami: pathCount(seen, attic, "/api/auth/whoami"),
              dials: yield* Queue.size(dials),
              refused: refused.state,
            },
            {
              revoked: [
                "unauthenticated",
                Option.some("unauthenticated"),
                false,
              ],
              studio: Option.some("unauthenticated"),
              ticketsAfterRevoke: 1,
              tickets: 1,
              whoami: whoamiAfterRevoke,
              dials: 0,
              refused: Option.some("unauthenticated"),
            }
          );
        })
      )
  );
});
