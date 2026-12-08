import { once } from "node:events";
import { createServer } from "node:http";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { text } from "node:stream/consumers";

import { assert, describe, it } from "@effect/vitest";
import {
  Context,
  DateTime,
  Duration,
  Effect,
  Exit,
  Function,
  Layer,
  Option,
  Predicate,
  Redacted,
  Schema,
} from "effect";
import { FetchHttpClient } from "effect/http";
import { TestClock } from "effect/testing";

import {
  durableToolName,
  EXECUTOR_TOOL_PREFIX,
  executorToolRegistrations,
  INTERRUPTED_TEXT,
  runExecutorTool,
} from "../src/mcp/ExecutorDurableTools.ts";
import type { EffectRunner } from "../src/mcp/ExecutorDurableTools.ts";
import { ExecutorEndpoint, ExecutorMcp } from "../src/mcp/ExecutorMcp.ts";
import type { JsonObject } from "../src/mcp/ExecutorMcp.ts";
import { CredentialVault } from "../src/vault/CredentialVault.ts";

const GOOD_TOKEN = "executor-test-token-good";

const WRONG_TOKEN = "executor-test-token-wrong";

interface FakeState {
  readonly resumed: Set<string>;
  readonly calls: Array<string>;
  readonly cancelled: Array<unknown>;
  deletes: number;
  initializes: number;
  malformed: boolean;
  failStatus: Option.Option<number>;
  onSlow: () => void;
}

const JsonRpcRequest = Schema.Struct({
  id: Schema.optional(Schema.Union([Schema.Finite, Schema.String])),
  method: Schema.String,
  params: Schema.optional(
    Schema.Struct({
      name: Schema.optional(Schema.String),
      arguments: Schema.optional(
        Schema.Struct({
          query: Schema.optional(Schema.String),
          requestId: Schema.optional(Schema.String),
        })
      ),
      requestId: Schema.optional(Schema.Unknown),
    })
  ),
});

type JsonRpcRequest = typeof JsonRpcRequest.Type;

const decodeRequest = Schema.decodeUnknownSync(
  Schema.fromJsonString(JsonRpcRequest)
);

const TOOLS = [
  {
    name: "search",
    description: "Search Executor",
    inputSchema: {
      type: "object",
      properties: { query: { type: "string" } },
    },
  },
  { name: "resume", inputSchema: { type: "object" } },
  { name: "explode", inputSchema: { type: "object" } },
  { name: "refuse", inputSchema: { type: "object" } },
  { name: "slow", inputSchema: { type: "object" } },
  { name: "lagged", inputSchema: { type: "object" } },
  { name: "odd.name/with spaces", inputSchema: { type: "object" } },
];

const LAGGED_MILLIS = 300;

const reply = (
  res: ServerResponse,
  status: number,
  body: unknown,
  raw = false
) => {
  res.writeHead(status, {
    "content-type": "application/json",
    "mcp-session-id": "fake-session",
  });
  res.end(raw ? String(body) : JSON.stringify(body));
};

const resumeOutcome = (state: FakeState, requestId: string) => {
  if (requestId === "rid-expired") {
    return { status: "unavailable", reason: "expired" };
  }

  if (requestId === "rid-odd") {
    return { status: "waiting" };
  }

  if (state.resumed.has(requestId)) {
    return { status: "unavailable", reason: "not-found" };
  }

  state.resumed.add(requestId);

  return { status: "completed" };
};

const callResult = (state: FakeState, request: JsonRpcRequest) => {
  const name = request.params?.name ?? "";
  const args = request.params?.arguments ?? {};

  if (name === "search") {
    return {
      result: {
        content: [
          { type: "text", text: `found ${String(args.query)}` },
          { type: "image", data: "aGk=", mimeType: "image/png" },
        ],
        structuredContent: { hits: 1 },
      },
    };
  }

  if (name === "resume") {
    const structured = resumeOutcome(state, String(args.requestId));

    return {
      result: {
        content: [{ type: "text", text: JSON.stringify(structured) }],
        structuredContent: structured,
      },
    };
  }

  if (name === "explode") {
    return { error: { code: -32_001, message: "exploded" } };
  }

  if (name === "refuse") {
    return {
      result: { content: [{ type: "text", text: "nope" }], isError: true },
    };
  }

  return {
    result: { content: [{ type: "text", text: `ran ${name}` }] },
  };
};

const handle = async (
  state: FakeState,
  req: IncomingMessage,
  res: ServerResponse
) => {
  if (req.headers.authorization !== `Bearer ${GOOD_TOKEN}`) {
    reply(res, 401, { error: "unauthorized" });
    return;
  }

  if (req.method === "DELETE") {
    state.deletes += 1;
    reply(res, 200, {});
    return;
  }

  if (req.method !== "POST") {
    reply(res, 405, {});
    return;
  }

  const request = decodeRequest(await text(req));

  if (request.id === undefined) {
    if (request.method === "notifications/cancelled") {
      state.cancelled.push(request.params?.requestId);
    }

    res.writeHead(202);
    res.end();
    return;
  }

  if (request.method === "initialize") {
    state.initializes += 1;
    reply(res, 200, {
      jsonrpc: "2.0",
      id: request.id,
      result: {
        protocolVersion: "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: "fake-executor", version: "0.0.0" },
      },
    });
    return;
  }

  if (request.method === "tools/list") {
    reply(res, 200, {
      jsonrpc: "2.0",
      id: request.id,
      result: { tools: TOOLS },
    });
    return;
  }

  if (request.method === "tools/call") {
    state.calls.push(request.params?.name ?? "");

    if (Option.isSome(state.failStatus)) {
      reply(res, state.failStatus.value, { error: "failing" });
      return;
    }

    if (state.malformed) {
      reply(res, 200, "this is not json {", true);
      return;
    }

    if (request.params?.name === "slow") {
      state.onSlow();
      return;
    }

    if (request.params?.name === "lagged") {
      const { id } = request;

      setTimeout(() => {
        reply(res, 200, {
          jsonrpc: "2.0",
          id,
          result: { content: [{ type: "text", text: "lagged answer" }] },
        });
      }, LAGGED_MILLIS);
      return;
    }

    reply(res, 200, {
      jsonrpc: "2.0",
      id: request.id,
      ...callResult(state, request),
    });
    return;
  }

  reply(res, 200, {
    jsonrpc: "2.0",
    id: request.id,
    error: { code: -32_601, message: "method not found" },
  });
};

const freshState = (): FakeState => ({
  resumed: new Set(),
  calls: [],
  cancelled: [],
  deletes: 0,
  initializes: 0,
  malformed: false,
  failStatus: Option.none(),
  onSlow: Function.constVoid,
});

const listen = async (server: Server) => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");

  const address = server.address();
  const port =
    address === null || Predicate.isString(address) ? 0 : address.port;

  return `http://127.0.0.1:${port}/mcp`;
};

const shutdown = async (server: Server) => {
  server.closeAllConnections();
  server.close();
  await once(server, "close");
};

const fakeExecutor = Effect.acquireRelease(
  Effect.promise(async () => {
    const state = freshState();
    const server = createServer((req, res) => {
      handle(state, req, res).catch(() => {
        reply(res, 500, {});
      });
    });
    const url = await listen(server);

    return { state, server, url };
  }),
  ({ server }) =>
    Effect.promise(async () => {
      await shutdown(server);
    })
);

const closedUrl = Effect.promise(async () => {
  const server = createServer();
  const url = await listen(server);

  await shutdown(server);

  return url;
});

const openMcp = (url: string, token: string = GOOD_TOKEN) =>
  Effect.map(
    Layer.build(
      ExecutorMcp.layerNoDeps.pipe(
        Layer.provide(
          ExecutorEndpoint.layerStatic({ url, token: Redacted.make(token) })
        ),
        Layer.provide(FetchHttpClient.layer)
      )
    ),
    (context) => Context.get(context, ExecutorMcp)
  );

const controllerOf = () => new AbortController();

const testRunner: EffectRunner = {
  run: async (effect, signal) =>
    await Effect.runPromiseExit(effect, { signal }),
};

describe("Executor MCP client", () => {
  it.effect("lists Executor's tools", () =>
    Effect.gen(function* () {
      const { url } = yield* fakeExecutor;
      const mcp = yield* openMcp(url);
      const tools = yield* mcp.listTools;

      assert.deepStrictEqual(
        tools.map((tool) => tool.name),
        TOOLS.map((tool) => tool.name)
      );
      assert.deepStrictEqual(
        tools[0]?.description,
        Option.some("Search Executor")
      );
      assert.deepStrictEqual(tools[0]?.inputSchema, TOOLS[0]?.inputSchema);
      assert.deepStrictEqual(yield* mcp.healthCheck, {
        status: "connected",
        toolCount: Option.some(TOOLS.length),
      });
    }).pipe(Effect.scoped)
  );

  it.effect("calls a tool and keeps text, images and structured content", () =>
    Effect.gen(function* () {
      const { url, state } = yield* fakeExecutor;
      const mcp = yield* openMcp(url);
      const result = yield* mcp.callTool("search", { query: "cairn" });

      assert.deepStrictEqual(result, {
        text: "found cairn",
        images: [{ data: "aGk=", mimeType: "image/png" }],
        structured: Option.some({ hits: 1 }),
        isError: false,
      });

      const refused = yield* mcp.callTool("refuse", {});

      assert.isTrue(refused.isError);
      assert.strictEqual(refused.text, "nope");
      assert.deepStrictEqual(state.calls, ["search", "refuse"]);
    }).pipe(Effect.scoped)
  );

  it.effect(
    "reports a refused grant as needing sign-in without echoing it",
    () =>
      Effect.gen(function* () {
        const { url } = yield* fakeExecutor;
        const mcp = yield* openMcp(url, WRONG_TOKEN);
        const error = yield* Effect.flip(mcp.listTools);

        assert.strictEqual(error.reason._tag, "Unauthorized");
        assert.notInclude(error.message, WRONG_TOKEN);
        assert.notInclude(JSON.stringify(error), WRONG_TOKEN);
        assert.deepStrictEqual(yield* mcp.healthCheck, {
          status: "needs-sign-in",
          toolCount: Option.none(),
        });
      }).pipe(Effect.scoped)
  );

  it.effect("calls an unreachable Executor unreachable", () =>
    Effect.gen(function* () {
      const url = yield* closedUrl;
      const mcp = yield* openMcp(url);
      const error = yield* Effect.flip(mcp.callTool("search", {}));

      assert.strictEqual(error.reason._tag, "Unreachable");
      assert.strictEqual(error.operation, "connect");
      assert.deepStrictEqual(yield* mcp.healthCheck, {
        status: "unreachable",
        toolCount: Option.none(),
      });
    }).pipe(Effect.scoped)
  );

  it.effect("tells a malformed reply from a failing server", () =>
    Effect.gen(function* () {
      const { url, state } = yield* fakeExecutor;
      const mcp = yield* openMcp(url);

      yield* mcp.listTools;
      state.malformed = true;

      const malformed = yield* Effect.flip(mcp.callTool("search", {}));

      assert.strictEqual(malformed.reason._tag, "ProtocolError");

      state.malformed = false;
      state.failStatus = Option.some(503);

      const down = yield* Effect.flip(mcp.callTool("search", {}));

      assert.strictEqual(down.reason._tag, "Unreachable");

      state.failStatus = Option.some(400);

      const notMcp = yield* Effect.flip(mcp.callTool("search", {}));

      assert.strictEqual(notMcp.reason._tag, "ProtocolError");

      state.failStatus = Option.some(404);

      const expired = yield* Effect.flip(mcp.callTool("search", {}));

      assert.strictEqual(expired.reason._tag, "Unreachable");

      state.failStatus = Option.none();

      const reconnected = yield* mcp.callTool("search", { query: "again" });

      assert.strictEqual(reconnected.text, "found again");
    }).pipe(Effect.scoped)
  );

  it.effect(
    "reports unknown tools and coded tool failures as tool errors",
    () =>
      Effect.gen(function* () {
        const { url, state } = yield* fakeExecutor;
        const mcp = yield* openMcp(url);

        const unknown = yield* Effect.flip(mcp.callTool("missing", {}));

        assert.strictEqual(unknown.reason._tag, "ToolError");
        assert.isFalse(state.calls.includes("missing"));

        const exploded = yield* Effect.flip(mcp.callTool("explode", {}));

        assert.strictEqual(exploded.reason._tag, "ToolError");
        assert.isTrue(
          exploded.reason._tag === "ToolError" &&
            Option.getOrUndefined(exploded.reason.code) === -32_001
        );
      }).pipe(Effect.scoped)
  );

  it.live(
    "times out one call without dropping the session under a concurrent call",
    () =>
      Effect.gen(function* () {
        const { url, state } = yield* fakeExecutor;
        const mcp = yield* openMcp(url);

        yield* mcp.listTools;

        const [timedOut, lagged] = yield* Effect.all(
          [
            Effect.flip(
              mcp.callTool("slow", {}, { timeout: Duration.millis(50) })
            ),
            mcp.callTool("lagged", {}),
          ],
          { concurrency: "unbounded" }
        );

        assert.strictEqual(timedOut.reason._tag, "TimedOut");
        assert.include(timedOut.message, "slow");
        assert.strictEqual(lagged.text, "lagged answer");
        assert.strictEqual(state.deletes, 0);

        const after = yield* mcp.callTool("search", { query: "still" });

        assert.strictEqual(after.text, "found still");
        assert.strictEqual(state.initializes, 1);
        assert.strictEqual(state.deletes, 0);
      }).pipe(Effect.scoped)
  );

  it.effect("stops a call when its signal aborts", () =>
    Effect.gen(function* () {
      const { url, state } = yield* fakeExecutor;
      const mcp = yield* openMcp(url);
      const controller = controllerOf();

      state.onSlow = () => {
        controller.abort();
      };

      const exit = yield* Effect.exit(
        mcp.callTool("slow", {}, { signal: controller.signal })
      );

      assert.isTrue(Exit.hasInterrupts(exit));

      const before = state.calls.length;
      const already = yield* Effect.exit(
        mcp.callTool("search", {}, { signal: AbortSignal.abort() })
      );

      assert.isTrue(Exit.hasInterrupts(already));
      assert.strictEqual(state.calls.length, before);
    }).pipe(Effect.scoped)
  );

  it.effect("declines pending approvals once and is safe to repeat", () =>
    Effect.gen(function* () {
      const { url, state } = yield* fakeExecutor;
      const mcp = yield* openMcp(url);

      const first = yield* mcp.bootSweep([
        "rid-a",
        "rid-b",
        "rid-a",
        "rid-expired",
      ]);

      assert.deepStrictEqual(first, {
        found: 3,
        declined: 2,
        notRun: 1,
        unsettled: [],
      });

      const second = yield* mcp.bootSweep(["rid-a", "rid-b", "rid-odd"]);

      assert.deepStrictEqual(second, {
        found: 3,
        declined: 0,
        notRun: 2,
        unsettled: [{ requestId: "rid-odd", outcome: "unknown" }],
      });
      assert.deepStrictEqual(yield* mcp.bootSweep([]), {
        found: 0,
        declined: 0,
        notRun: 0,
        unsettled: [],
      });
      assert.deepStrictEqual([...state.resumed].toSorted(), ["rid-a", "rid-b"]);
    }).pipe(Effect.scoped)
  );

  it.effect("marks every approval failed when Executor is down", () =>
    Effect.gen(function* () {
      const url = yield* closedUrl;
      const mcp = yield* openMcp(url);

      assert.deepStrictEqual(yield* mcp.bootSweep(["rid-a"]), {
        found: 1,
        declined: 0,
        notRun: 0,
        unsettled: [{ requestId: "rid-a", outcome: "failed" }],
      });
    }).pipe(Effect.scoped)
  );
});

const endpointWith = (
  grant: Option.Option<
    Parameters<CredentialVault["Service"]["setExecutorGrant"]>[0]
  >
) =>
  Effect.gen(function* () {
    const context = yield* Layer.build(
      ExecutorEndpoint.layerVault().pipe(
        Layer.provideMerge(CredentialVault.layerMemory)
      )
    );
    const vault = Context.get(context, CredentialVault);

    if (Option.isSome(grant)) {
      yield* vault.setExecutorGrant(grant.value);
    }

    return Context.get(context, ExecutorEndpoint);
  });

describe("ExecutorEndpoint.layerVault", () => {
  it.effect("needs sign-in without a grant", () =>
    Effect.gen(function* () {
      const endpoint = yield* endpointWith(Option.none());
      const error = yield* Effect.flip(endpoint.connection);

      assert.strictEqual(error.reason._tag, "Unauthorized");
    }).pipe(Effect.scoped)
  );

  it.effect("builds the MCP URL and refuses an expired grant", () =>
    Effect.gen(function* () {
      const endpoint = yield* endpointWith(
        Option.some({
          accessToken: Redacted.make(GOOD_TOKEN),
          refreshToken: Option.none(),
          expiresAt: Option.some(DateTime.makeUnsafe(1000)),
          clientId: "cairn-brain",
          baseUrl: "http://127.0.0.1:4400",
        })
      );

      const connection = yield* endpoint.connection;

      assert.strictEqual(connection.url, "http://127.0.0.1:4400/mcp");
      assert.strictEqual(Redacted.value(connection.token), GOOD_TOKEN);

      yield* TestClock.adjust("2 seconds");

      const error = yield* Effect.flip(endpoint.connection);

      assert.strictEqual(error.reason._tag, "Unauthorized");
      assert.include(error.message, "expired");
    }).pipe(Effect.scoped)
  );
});

describe("Executor tools as durable tools", () => {
  it("names tools safely for the model", () => {
    assert.strictEqual(
      durableToolName(EXECUTOR_TOOL_PREFIX, "odd.name/with spaces"),
      "executor_odd_name_with_spaces"
    );
    assert.strictEqual(
      durableToolName(EXECUTOR_TOOL_PREFIX, "x".repeat(300)).length,
      128
    );
  });

  it.effect("registers every Executor tool as an unsafe durable tool", () =>
    Effect.gen(function* () {
      const { url } = yield* fakeExecutor;
      const mcp = yield* openMcp(url);
      const tools = yield* mcp.listTools;
      const registrations = executorToolRegistrations({
        tools,
        runner: testRunner,
        call: (name, args) => mcp.callTool(name, args),
      });

      assert.deepStrictEqual(
        registrations.map((registration) => registration.name),
        [
          "executor_search",
          "executor_resume",
          "executor_explode",
          "executor_refuse",
          "executor_slow",
          "executor_lagged",
          "executor_odd_name_with_spaces",
        ]
      );
      assert.isTrue(
        registrations.every((registration) => registration.replay === "unsafe")
      );
      assert.strictEqual(registrations[0]?.description, "Search Executor");
      assert.strictEqual(
        registrations[1]?.description,
        "Executor tool resume."
      );

      const bridge = {
        tools,
        runner: testRunner,
        call: (name: string, args: JsonObject) => mcp.callTool(name, args),
      };

      const run = (name: string, args: unknown, signal?: AbortSignal) =>
        Effect.promise(
          async () => await runExecutorTool(bridge, name, args, signal)
        );

      assert.deepStrictEqual(yield* run("search", { query: "x" }), {
        output: [
          { type: "text", text: "found x" },
          { type: "image", data: "aGk=", mimeType: "image/png" },
        ],
        isError: false,
        details: { hits: 1 },
      });

      const exploded = yield* run("explode", {});

      assert.isTrue("isError" in exploded && exploded.isError);

      const badArgs = yield* run("search", "not an object");

      assert.deepStrictEqual(badArgs, {
        output: [
          { type: "text", text: "The search arguments must be a JSON object." },
        ],
        isError: true,
      });

      assert.deepStrictEqual(yield* run("slow", {}, AbortSignal.abort()), {
        output: [{ type: "text", text: INTERRUPTED_TEXT }],
        isError: true,
      });
    }).pipe(Effect.scoped)
  );
});
