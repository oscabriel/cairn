import { agentDirOf } from "@cairn/harness/context/ContextSections";
import { NodeRuntime } from "@effect/platform-node";
import { Console, Effect, Option } from "effect";

import {
  BrainServer,
  brainServer,
  DEFAULT_BRAIN_SERVER_OPTIONS,
} from "./BrainServer.ts";

const program = Effect.gen(function* () {
  const server = yield* BrainServer;

  yield* Console.log(
    JSON.stringify({
      event: "listening",
      brainId: server.brainId,
      name: server.config.name,
      version: server.config.version,
      baseUrl: server.baseUrl,
      wsUrl: server.wsUrl,
      authMode: server.config.authMode,
    })
  );

  return yield* Effect.never;
}).pipe(
  Effect.provide(
    brainServer({
      ...DEFAULT_BRAIN_SERVER_OPTIONS,
      bridge: true,
      agentDir: Option.some(agentDirOf(process.env)),
    })
  )
);

NodeRuntime.runMain(program);
