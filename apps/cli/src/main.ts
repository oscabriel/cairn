#!/usr/bin/env node
import { NodeRuntime } from "@effect/platform-node";
import { Effect, Exit, Predicate, Runtime } from "effect";

import { cliLayer, run } from "./Cli.ts";

const teardown: Runtime.Teardown = (exit, onExit) => {
  if (Exit.isSuccess(exit) && Predicate.isNumber(exit.value)) {
    onExit(exit.value);

    return;
  }

  Runtime.defaultTeardown(exit, onExit);
};

NodeRuntime.runMain(run(process.argv.slice(2)).pipe(Effect.provide(cliLayer)), {
  teardown,
});
