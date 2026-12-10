import { assert, describe, it } from "@effect/vitest";
import { Effect, Fiber, Queue } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";

import type { Dial, FakeServer, SeenRequest } from "./FakeBrain.ts";
import {
  fakeBrainsLayer,
  holdReply,
  jsonRoute,
  serverOf,
} from "./FakeBrain.ts";

const QUEUE_PATH = "/api/threads/thread-1/queue";
const HISTORY_PATH = "/api/threads/thread-1/history";

const withBrain = <A, E>(
  body: (attic: FakeServer) => Effect.Effect<A, E, HttpClient.HttpClient>
) =>
  Effect.gen(function* () {
    const attic = serverOf("attic.example.test", "Attic", "attic-token");
    const seen: Array<SeenRequest> = [];
    const dials = yield* Queue.unbounded<Dial>();

    return yield* body(attic).pipe(
      Effect.provide(fakeBrainsLayer([attic], seen, dials, false))
    );
  });

const fetchJson = (method: "GET" | "POST", path: string, token: string) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const request = HttpClientRequest.make(method)(
      `http://attic.example.test${path}`
    ).pipe(HttpClientRequest.bearerToken(token));
    const response = yield* client.execute(request);
    const body = yield* response.json;

    return { status: response.status, body };
  });

describe("FakeBrain routes", () => {
  it.effect(
    "answers a registered route while the built-in history route still answers",
    () =>
      withBrain((attic) =>
        Effect.gen(function* () {
          attic.routes.push(
            jsonRoute(attic, "GET", QUEUE_PATH, (request) => ({
              queued: [request.search],
            }))
          );
          attic.history.push({ entries: ["first page"] });

          const queue = yield* fetchJson(
            "GET",
            `${QUEUE_PATH}?limit=5`,
            "attic-token"
          );
          const history = yield* fetchJson("GET", HISTORY_PATH, "attic-token");
          const unregistered = yield* fetchJson(
            "POST",
            QUEUE_PATH,
            "attic-token"
          );

          assert.deepStrictEqual(queue, {
            status: 200,
            body: { queued: ["?limit=5"] },
          });
          assert.deepStrictEqual(history, {
            status: 200,
            body: { entries: ["first page"] },
          });
          assert.deepStrictEqual(unregistered, {
            status: 404,
            body: { code: "not_found" },
          });
        })
      )
  );

  it.effect("refuses a registered JSON route without the brain's token", () =>
    withBrain((attic) =>
      Effect.gen(function* () {
        attic.routes.push(
          jsonRoute(attic, "GET", QUEUE_PATH, () => ({ queued: [] }))
        );

        const refused = yield* fetchJson("GET", QUEUE_PATH, "stale-token");

        assert.deepStrictEqual(refused, {
          status: 401,
          body: { code: "unauthenticated" },
        });
      })
    )
  );

  it.effect("keeps a held reply pending until the test releases it", () =>
    withBrain((attic) =>
      Effect.gen(function* () {
        attic.routes.push(
          jsonRoute(attic, "POST", QUEUE_PATH, () => ({ accepted: true }))
        );

        const held = yield* holdReply(attic, "POST", QUEUE_PATH);
        const reply = yield* Effect.forkChild(
          fetchJson("POST", QUEUE_PATH, "attic-token")
        );
        const arrived = yield* held.arrived;
        const otherMethod = yield* fetchJson("GET", QUEUE_PATH, "attic-token");
        const otherPath = yield* fetchJson("POST", HISTORY_PATH, "attic-token");

        yield* Effect.repeat(Effect.yieldNow, { times: 50 });

        assert.strictEqual(arrived.path, QUEUE_PATH);
        assert.deepStrictEqual(otherMethod, {
          status: 404,
          body: { code: "not_found" },
        });
        assert.deepStrictEqual(otherPath, {
          status: 404,
          body: { code: "not_found" },
        });
        assert.isUndefined(reply.pollUnsafe());

        yield* held.release;

        assert.deepStrictEqual(yield* Fiber.join(reply), {
          status: 200,
          body: { accepted: true },
        });

        const after = yield* fetchJson("POST", QUEUE_PATH, "attic-token");

        assert.deepStrictEqual(after, {
          status: 200,
          body: { accepted: true },
        });
      })
    )
  );
});
