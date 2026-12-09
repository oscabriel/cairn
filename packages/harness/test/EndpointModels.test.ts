import { once } from "node:events";
import { createServer } from "node:http";
import type { Server } from "node:http";

import { ModelSpec } from "@cairn/domain/Types";
import type { ThinkingLevel } from "@cairn/domain/Types";
import { createModels } from "@earendil-works/pi-ai";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Option, Predicate, Redacted, Schema } from "effect";
import { FetchHttpClient } from "effect/http";

import {
  endpointProblemText,
  listEndpointModels,
} from "../src/providers/EndpointModels.ts";
import { endpointProvider } from "../src/providers/ProviderRegistry.ts";

interface Answer {
  readonly status: number;
  readonly body: string;
}

const listOf = (ids: ReadonlyArray<string>): Answer => ({
  status: 200,
  body: JSON.stringify({
    object: "list",
    data: ids.map((id) => ({ id, object: "model", owned_by: "shed" })),
  }),
});

const listen = async (server: Server) => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");

  const address = server.address();
  const port =
    address === null || Predicate.isString(address) ? 0 : address.port;

  return `http://127.0.0.1:${String(port)}/v1`;
};

const shutdown = async (server: Server) => {
  server.closeAllConnections();
  server.close();
  await once(server, "close");
};

const fakeEndpoint = (answer: Answer) =>
  Effect.acquireRelease(
    Effect.promise(async () => {
      const asked: Array<ReadonlyArray<string | undefined>> = [];
      const server = createServer((req, res) => {
        asked.push([req.method, req.url, req.headers.authorization]);
        res.writeHead(answer.status, { "content-type": "application/json" });
        res.end(answer.body);
      });
      const baseUrl = await listen(server);

      return { asked, server, baseUrl };
    }),
    ({ server }) =>
      Effect.promise(async () => {
        await shutdown(server);
      })
  );

const ChatRequest = Schema.fromJsonString(
  Schema.Struct({
    model: Schema.String,
    reasoning_effort: Schema.optionalKey(Schema.String),
  })
);

const decodeChatRequest = Schema.decodeUnknownSync(ChatRequest);

const chunkOf = (fields: object): string =>
  `data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", created: 1, model: "shed-small", ...fields })}\n\n`;

const ANSWER = [
  chunkOf({
    choices: [{ index: 0, delta: { role: "assistant", content: "Mulched." } }],
  }),
  chunkOf({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }),
  "data: [DONE]\n\n",
].join("");

const chatEndpoint = Effect.acquireRelease(
  Effect.promise(async () => {
    const asked: Array<ReadonlyArray<string | undefined>> = [];
    const server = createServer((req, res) => {
      const parts: Array<Buffer> = [];

      req.on("data", (part: Buffer) => {
        parts.push(part);
      });
      req.on("end", () => {
        const body = decodeChatRequest(Buffer.concat(parts).toString("utf-8"));

        asked.push([body.model, body.reasoning_effort]);
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.end(ANSWER);
      });
    });
    const baseUrl = await listen(server);

    return { asked, server, baseUrl };
  }),
  ({ server }) =>
    Effect.promise(async () => {
      await shutdown(server);
    })
);

const closedEndpoint = Effect.promise(async () => {
  const server = createServer();
  const baseUrl = await listen(server);

  await shutdown(server);

  return baseUrl;
});

const list = (baseUrl: string, key: Option.Option<string> = Option.none()) =>
  listEndpointModels(
    "openai-compatible",
    baseUrl,
    Option.map(key, Redacted.make)
  ).pipe(Effect.provide(FetchHttpClient.layer));

const problemOf = (baseUrl: string) =>
  list(baseUrl).pipe(
    Effect.flip,
    Effect.map((unlisted) => unlisted.problem)
  );

describe("an endpoint's model list", () => {
  it.live("names each listed model once, as a spec of its provider", () =>
    Effect.gen(function* () {
      const endpoint = yield* fakeEndpoint(
        listOf([
          "shed-small",
          "team/shed-tuned:8b",
          "shed-small",
          "not a model id",
        ])
      );

      assert.deepStrictEqual(yield* list(`${endpoint.baseUrl}/`), [
        ModelSpec.make("openai-compatible/shed-small"),
        ModelSpec.make("openai-compatible/team/shed-tuned:8b"),
      ]);
      assert.deepStrictEqual(endpoint.asked, [
        ["GET", "/v1/models", undefined],
      ]);
    }).pipe(Effect.scoped)
  );

  it.live("sends the endpoint's key as a bearer token", () =>
    Effect.gen(function* () {
      const endpoint = yield* fakeEndpoint(listOf(["shed-small"]));

      yield* list(endpoint.baseUrl, Option.some("shed-key"));

      assert.deepStrictEqual(endpoint.asked, [
        ["GET", "/v1/models", "Bearer shed-key"],
      ]);
    }).pipe(Effect.scoped)
  );

  it.live("tells a refused key, a missing list and silence apart", () =>
    Effect.gen(function* () {
      const refusing = yield* fakeEndpoint({ status: 401, body: "{}" });
      const listless = yield* fakeEndpoint({ status: 404, body: "{}" });
      const empty = yield* fakeEndpoint(listOf([]));
      const garbled = yield* fakeEndpoint({ status: 200, body: "<html>" });
      const closed = yield* closedEndpoint;

      assert.deepStrictEqual(
        [
          yield* problemOf(refusing.baseUrl),
          yield* problemOf(listless.baseUrl),
          yield* problemOf(empty.baseUrl),
          yield* problemOf(garbled.baseUrl),
          yield* problemOf(closed),
        ],
        ["unauthorized", "no_models", "no_models", "no_models", "unreachable"]
      );
      assert.strictEqual(
        endpointProblemText(closed, "unreachable"),
        `The endpoint at ${closed} did not answer. Check the address and that it is running.`
      );
    }).pipe(Effect.scoped)
  );

  it.live(
    "sends a chosen thinking level as an effort every endpoint knows, and none when it is off",
    () =>
      Effect.gen(function* () {
        const endpoint = yield* chatEndpoint;
        const provider = endpointProvider(
          "openai-compatible",
          endpoint.baseUrl,
          ["shed-small"]
        );
        const models = createModels();

        models.setProvider(provider);

        const [model] = provider.getModels();
        const levels: ReadonlyArray<
          Option.Option<Exclude<ThinkingLevel, "off">>
        > = [
          Option.none(),
          Option.some("minimal"),
          Option.some("medium"),
          Option.some("max"),
        ];
        const answers = yield* Effect.forEach(levels, (level) =>
          Effect.promise(async () =>
            model === undefined
              ? undefined
              : await models.completeSimple(
                  model,
                  { messages: [{ role: "user", content: "hi", timestamp: 0 }] },
                  Option.match(level, {
                    onNone: () => ({}),
                    onSome: (reasoning) => ({ reasoning }),
                  })
                )
          )
        );

        assert.deepStrictEqual(
          answers.map((answer) => answer?.stopReason),
          ["stop", "stop", "stop", "stop"]
        );
        assert.deepStrictEqual(endpoint.asked, [
          ["shed-small", undefined],
          ["shed-small", "low"],
          ["shed-small", "medium"],
          ["shed-small", "high"],
        ]);
      }).pipe(Effect.scoped)
  );
});
