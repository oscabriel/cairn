import { createServer } from "node:http";
import type { Duplex } from "node:stream";

import { NodeHttpServer } from "@effect/platform-node";
import { Effect, Layer } from "effect";
import { HttpRouter, HttpServer } from "effect/http";

import { ServerConfig } from "../Config.ts";
import { Shutdown } from "../Shutdown.ts";
import { Routes } from "./Routes.ts";

const Listener = Layer.unwrap(
  Effect.gen(function* () {
    const config = yield* ServerConfig;
    const server = createServer();
    const upgraded = new Set<Duplex>();

    server.on("upgrade", (_request, socket) => {
      upgraded.add(socket);
      socket.once("close", () => {
        upgraded.delete(socket);
      });
    });

    const ForceClose = Layer.effectDiscard(
      Effect.addFinalizer(() =>
        Effect.sync(() => {
          for (const socket of upgraded) {
            socket.destroy();
          }

          server.closeAllConnections();
        })
      )
    );

    return ForceClose.pipe(
      Layer.provideMerge(
        NodeHttpServer.layer(() => server, {
          host: config.listenHost,
          port: config.port,
          gracefulShutdownTimeout: "2 seconds",
          websocket: { perMessageDeflate: true },
        })
      )
    );
  })
);

const Served = HttpRouter.serve(Routes, {
  disableLogger: true,
  disableListenLog: true,
});

const Listening = Layer.effectDiscard(
  Effect.gen(function* () {
    const server = yield* HttpServer.HttpServer;
    const shutdown = yield* Shutdown;
    const { address } = server;
    const port = "port" in address ? address.port : 0;

    yield* Effect.logInfo(
      `listening on ${HttpServer.formatAddress(address)}`
    ).pipe(Effect.annotateLogs({ event: "listening", port, pid: process.pid }));
    yield* Effect.addFinalizer(() => shutdown.begin);
  })
);

export const HttpLive = Listening.pipe(
  Layer.provide(Served),
  Layer.provideMerge(Listener)
);
