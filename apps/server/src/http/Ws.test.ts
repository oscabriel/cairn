import { mkdtempSync } from "node:fs";
import http from "node:http";
import os from "node:os";

import { Internal, NotFound, Unavailable } from "@cairn/protocol/Errors";
import { ProjectId } from "@cairn/protocol/Ids";
import { CairnRpcs, PROTOCOL_VERSION } from "@cairn/protocol/Rpc";
import { NodeServices, NodeWS } from "@effect/platform-node";
import { assert, layer } from "@effect/vitest";
import {
  Cause,
  Duration,
  Effect,
  Exit,
  Layer,
  Option,
  Predicate,
  Ref,
  Schedule,
  Schema,
} from "effect";
import { HttpServer } from "effect/http";
import { Rpc, RpcClient, RpcGroup, RpcSerialization } from "effect/rpc";
import { Socket } from "effect/socket";

import { AppLayer } from "../AppLayer.ts";
import { ServerConfig } from "../Config.ts";
import { ScriptedBrain } from "../DevLayer.ts";
import { slackened, testLimit } from "../EventuallyTestKit.ts";
import { ExecutorLink } from "../executor/ExecutorLink.ts";
import {
  Identity,
  IdentityRefused,
  PEER_HEADER,
  USER_HEADER,
} from "./Identity.ts";
import { IdentityRecheckInterval } from "./Ws.ts";

const OWNER = "oscabriel@github";

const HOST = "code.gneiss.run";

const ORIGIN = "https://code.gneiss.run";

const admitted = Ref.makeUnsafe(true);

const TestIdentity = Layer.succeed(
  Identity,
  Identity.of({
    admit: (peer) =>
      peer === "100.84.155.69"
        ? Effect.succeed(OWNER)
        : Effect.fail(
            new IdentityRefused({
              message: "not the owner",
              reason: "not_the_owner",
            })
          ),
    viewerOf: (request) =>
      request.headers[USER_HEADER] === OWNER
        ? Option.some(OWNER)
        : Option.none(),
    stillAdmitted: () => Ref.get(admitted),
  })
);

const TestServer = AppLayer.pipe(
  Layer.provide(ScriptedBrain),
  Layer.provide(ExecutorLink.layerDisabled),
  Layer.provide(TestIdentity),
  Layer.provide(
    ServerConfig.layerWith({
      host: HOST,
      origin: ORIGIN,
      owner: OWNER,
      webRoot: "/nonexistent/cairn-web",
      dataDir: mkdtempSync(`${os.tmpdir()}/cairn-ws-test-`),
    })
  ),
  Layer.provide(NodeServices.layer),
  Layer.provide(Layer.succeed(IdentityRecheckInterval, Duration.millis(200)))
);

const decodeReady = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Struct({ ready: Schema.Boolean }))
);

const caddyHeaders = {
  host: HOST,
  origin: ORIGIN,
  [USER_HEADER]: OWNER,
};

const boundPort = Effect.gen(function* () {
  const server = yield* HttpServer.HttpServer;
  const { address } = server;

  return "port" in address ? address.port : 0;
});

const RetiredSettle = Schema.TaggedStruct("ThreadSettle", {
  commandId: Schema.String,
  threadId: Schema.String,
});

const RetiredShellRpcs = RpcGroup.make(
  Rpc.make("shell.dispatch", { payload: RetiredSettle }),
  Rpc.make("session.hello", {
    success: Schema.Struct({ protocol: Schema.Int }),
  })
);

const socketProtocol = (headers: Record<string, string>) =>
  Effect.gen(function* () {
    const port = yield* boundPort;

    return yield* Layer.build(
      RpcClient.layerProtocolSocket({
        retryTransientErrors: false,
        retryPolicy: Schedule.recurs(0),
      }).pipe(
        Layer.provide(
          Socket.layerWebSocket(
            `ws://127.0.0.1:${port}/ws?protocol=${PROTOCOL_VERSION}`,
            { headers }
          ).pipe(Layer.provide(NodeWS.layerWebSocketConstructor))
        ),
        Layer.provide(RpcSerialization.layerJson)
      )
    );
  });

const connect = Effect.fnUntraced(function* (headers: Record<string, string>) {
  const context = yield* socketProtocol(headers);

  return yield* RpcClient.make(CairnRpcs).pipe(Effect.provideContext(context));
});

const connectRetired = Effect.fnUntraced(function* (
  headers: Record<string, string>
) {
  const context = yield* socketProtocol(headers);

  return yield* RpcClient.make(RetiredShellRpcs).pipe(
    Effect.provideContext(context)
  );
});

const upgradeStatus = (pathname: string, headers: Record<string, string>) =>
  Effect.gen(function* () {
    const port = yield* boundPort;

    return yield* Effect.callback<number>((resume) => {
      const request = http.request({
        host: "127.0.0.1",
        port,
        path: pathname,
        headers: {
          connection: "Upgrade",
          upgrade: "websocket",
          "sec-websocket-version": "13",
          "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
          ...headers,
        },
      });

      request.on("upgrade", (_response, socket) => {
        socket.destroy();
        resume(Effect.succeed(101));
      });
      request.on("response", (response) => {
        response.resume();
        resume(Effect.succeed(response.statusCode ?? 0));
      });
      request.on("error", (cause) => {
        resume(Effect.die(cause));
      });
      request.end();
    });
  });

const plainGet = (pathname: string, headers: Record<string, string>) =>
  Effect.gen(function* () {
    const port = yield* boundPort;

    return yield* Effect.callback<{
      readonly status: number;
      readonly user: string | undefined;
      readonly body: string;
    }>((resume) => {
      const request = http.get(
        { host: "127.0.0.1", port, path: pathname, headers },
        (response) => {
          const chunks: Array<Buffer> = [];

          response.on("data", (chunk: Buffer) => {
            chunks.push(chunk);
          });
          response.on("end", () => {
            const user = response.headers[USER_HEADER];

            resume(
              Effect.succeed({
                status: response.statusCode ?? 0,
                user: Array.isArray(user) ? user[0] : user,
                body: Buffer.concat(chunks).toString("utf-8"),
              })
            );
          });
        }
      );

      request.on("error", (cause) => {
        resume(Effect.die(cause));
      });
    });
  });

layer(TestServer, { excludeTestServices: true })("the /ws socket", (it) => {
  it.effect("answers Caddy's auth subrequest and the local health check", () =>
    Effect.gen(function* () {
      const admittedPeer = yield* plainGet("/_cairn/auth", {
        [PEER_HEADER]: "100.84.155.69",
      });

      const refusedPeer = yield* plainGet("/_cairn/auth", {
        [PEER_HEADER]: "100.101.1.4",
      });

      const noPeer = yield* plainGet("/_cairn/auth", {});
      const health = yield* plainGet("/_cairn/health", {});
      const page = yield* plainGet("/", { host: HOST });

      assert.strictEqual(admittedPeer.status, 200);
      assert.strictEqual(admittedPeer.user, OWNER);
      assert.strictEqual(refusedPeer.status, 403);
      assert.isUndefined(refusedPeer.user);
      assert.notInclude(refusedPeer.body, "not_the_owner");
      assert.strictEqual(noPeer.status, 403);
      assert.strictEqual(health.status, 200);
      assert.isTrue(decodeReady(health.body).ready);
      assert.strictEqual(page.status, 403);
    })
  );

  it.effect("answers session.hello to a client with Cairn's Origin", () =>
    Effect.gen(function* () {
      const client = yield* connect(caddyHeaders);
      const hello = yield* client["session.hello"]();

      assert.strictEqual(hello.protocol, PROTOCOL_VERSION);
      assert.strictEqual(hello.viewer, OWNER);
      assert.strictEqual(hello.build, "dev");
      assert.isTrue(Option.isSome(hello.vapidPublicKey));
    })
  );

  it.effect("sends typed errors across the socket", () =>
    Effect.gen(function* () {
      const client = yield* connect(caddyHeaders);

      const error = yield* Effect.flip(
        client["skills.list"]({ projectId: ProjectId.make("prj_test") })
      );

      assert.instanceOf(error, NotFound);
      assert.include(error.message, "prj_test");
      assert.notInstanceOf(error, Unavailable);
      assert.notInstanceOf(error, Internal);
    })
  );

  it.effect(
    "refuses a shelf command an older build queued, and keeps the socket serving",
    () =>
      Effect.gen(function* () {
        const client = yield* connectRetired(caddyHeaders);

        const refused = yield* Effect.exit(
          client["shell.dispatch"](
            RetiredSettle.make({
              commandId: "01890a5d-ac96-774b-bcce-b302099a0000",
              threadId: "01890a5d-ac96-774b-bcce-b302099a8057",
            })
          )
        );

        assert.isTrue(Exit.isFailure(refused));
        assert.strictEqual(
          (yield* client["session.hello"]()).protocol,
          PROTOCOL_VERSION
        );
      })
  );

  it.effect(
    "refuses a foreign Origin, a forged identity and an old protocol before upgrading",
    () =>
      Effect.gen(function* () {
        const path = `/ws?protocol=${PROTOCOL_VERSION}`;

        assert.strictEqual(yield* upgradeStatus(path, caddyHeaders), 101);
        assert.strictEqual(
          yield* upgradeStatus(path, {
            ...caddyHeaders,
            origin: "https://evil.example",
          }),
          403
        );
        assert.strictEqual(
          yield* upgradeStatus(path, { host: HOST, [USER_HEADER]: OWNER }),
          403
        );
        assert.strictEqual(
          yield* upgradeStatus(path, {
            ...caddyHeaders,
            [USER_HEADER]: "oscabriel@githubx",
          }),
          403
        );
        assert.strictEqual(
          yield* upgradeStatus("/ws?protocol=0", caddyHeaders),
          426
        );
        assert.strictEqual(yield* upgradeStatus("/ws", caddyHeaders), 426);
        assert.strictEqual(
          yield* upgradeStatus(path, { ...caddyHeaders, host: "127.0.0.1" }),
          421
        );
      })
  );

  it.effect("closes the socket once its identity is no longer admitted", () =>
    Effect.gen(function* () {
      const client = yield* connect(caddyHeaders);

      yield* client["session.hello"]();
      yield* Ref.set(admitted, false);
      yield* Effect.sleep("700 millis");

      const [elapsed, after] = yield* client["session.hello"]().pipe(
        Effect.timeout(slackened("2 seconds")),
        Effect.exit,
        Effect.timed
      );

      yield* Ref.set(admitted, true);
      assert.isTrue(Exit.isFailure(after));
      assert.isFalse(
        Exit.isFailure(after) &&
          Predicate.isTagged(Cause.squash(after.cause), "TimeoutError")
      );
      assert.isBelow(Duration.toMillis(elapsed), testLimit(1000));
    })
  );
});
