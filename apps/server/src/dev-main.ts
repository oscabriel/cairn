import { parseArgs } from "node:util";

import { agentDirOf } from "@cairn/harness/context/ContextSections";
import { NodeRuntime } from "@effect/platform-node";
import { Console, Effect, Option } from "effect";

import {
  BrainServer,
  brainServer,
  DEFAULT_BRAIN_SERVER_OPTIONS,
} from "./BrainServer.ts";

export type DevModels = "real" | "scripted";

export const devModelsOf = (argv: ReadonlyArray<string>): DevModels => {
  const { values } = parseArgs({
    args: [...argv],
    options: { models: { type: "string", default: "scripted" } },
    strict: false,
  });

  return values.models === "real" ? "real" : "scripted";
};

const models = devModelsOf(process.argv.slice(2));

const program = Effect.gen(function* () {
  const server = yield* BrainServer;

  if (models === "scripted") {
    yield* Effect.logWarning(
      "scripted models are not wired in this brain; threads use connected providers only. Pass --models real to say so explicitly."
    );
  }

  yield* Console.log(
    `cairn dev brain listening on ${server.baseUrl} (brain ${server.brainId}, models ${models})`
  );

  return yield* Effect.never;
}).pipe(
  Effect.provide(
    brainServer({
      ...DEFAULT_BRAIN_SERVER_OPTIONS,
      bridge: models === "real",
      agentDir: Option.some(agentDirOf(process.env)),
    })
  )
);

NodeRuntime.runMain(program);
