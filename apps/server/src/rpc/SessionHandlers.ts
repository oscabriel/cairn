import { createHash } from "node:crypto";
import path from "node:path";

import type { ModelDefaults } from "@cairn/protocol/Models";
import type { VapidKey } from "@cairn/protocol/Push";
import type { Hello } from "@cairn/protocol/Rpc";
import { CairnRpcs, PROTOCOL_VERSION, Viewer } from "@cairn/protocol/Rpc";
import { Context, DateTime, Effect, FileSystem, Layer, Option } from "effect";

import { ServerConfig } from "../Config.ts";

export const DEV_BUILD = "dev";

export const FALLBACK_DEFAULTS: ModelDefaults = {
  model: { provider: "claude-bridge", modelId: "claude-opus-5-5" },
  thinkingLevel: "medium",
};

export class SessionHello extends Context.Service<
  SessionHello,
  {
    readonly build: string;
    readonly defaults: Effect.Effect<ModelDefaults>;
    readonly vapidPublicKey: Effect.Effect<Option.Option<VapidKey>>;
  }
>()("cairn/server/rpc/SessionHandlers/SessionHello") {
  static readonly layer = Layer.effect(
    SessionHello,
    Effect.gen(function* () {
      const config = yield* ServerConfig;
      const fs = yield* FileSystem.FileSystem;

      const index = yield* fs
        .readFile(path.join(config.webRoot, "index.html"))
        .pipe(Effect.option);

      const build = Option.match(index, {
        onNone: () => DEV_BUILD,
        onSome: (bytes) =>
          createHash("sha256").update(bytes).digest("hex").slice(0, 12),
      });

      return SessionHello.of({
        build,
        defaults: Effect.succeed(FALLBACK_DEFAULTS),
        vapidPublicKey: Effect.succeedNone,
      });
    })
  );
}

export const SessionHandlers = CairnRpcs.toLayerHandler(
  "session.hello",
  Effect.gen(function* () {
    const hello = yield* SessionHello;

    return () =>
      Effect.gen(function* () {
        const viewer = yield* Viewer;

        const answer: Hello = {
          protocol: PROTOCOL_VERSION,
          build: hello.build,
          serverTime: yield* DateTime.now,
          viewer: viewer.login,
          defaults: yield* hello.defaults,
          vapidPublicKey: yield* hello.vapidPublicKey,
        };

        return answer;
      });
  })
);
