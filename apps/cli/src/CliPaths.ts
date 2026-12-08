import path from "node:path";

import { defaultDataDir } from "@cairn/server/config/BrainConfig";
import { Config, Effect, Option } from "effect";

import { UsageError } from "./Args.ts";

export const CONFIG_DIR_NAME = "cairn";

const optionalString = (name: string) =>
  Config.option(Config.String(name)).pipe(
    Config.map(Option.filter((value: string) => value.trim().length > 0))
  );

const environment = Config.all({
  configDir: optionalString("CAIRN_CONFIG_DIR"),
  dataDir: optionalString("CAIRN_DATA_DIR"),
  xdgConfigHome: optionalString("XDG_CONFIG_HOME"),
  home: optionalString("HOME"),
});

const readEnvironment = (command: string) =>
  environment.pipe(
    Effect.mapError(
      (failure) =>
        new UsageError({
          message: `cairn ${command} could not read the environment: ${failure.message}.`,
          command,
        })
    )
  );

export const configDirOf = Effect.fn("CliPaths.configDirOf")(function* (
  command: string,
  flag: Option.Option<string>
) {
  if (Option.isSome(flag)) {
    return path.resolve(flag.value);
  }

  const env = yield* readEnvironment(command);
  const found = Option.firstSomeOf([
    env.configDir,
    Option.map(env.xdgConfigHome, (dir) => path.join(dir, CONFIG_DIR_NAME)),
    Option.map(env.home, (home) => path.join(home, ".config", CONFIG_DIR_NAME)),
  ]);

  if (Option.isNone(found)) {
    return yield* new UsageError({
      message: `cairn ${command} found no HOME or XDG_CONFIG_HOME. Pass --config-dir <dir>.`,
      command,
    });
  }

  return found.value;
});

export const dataDirOf = Effect.fn("CliPaths.dataDirOf")(function* (
  command: string,
  flag: Option.Option<string>
) {
  if (Option.isSome(flag)) {
    return path.resolve(flag.value);
  }

  const env = yield* readEnvironment(command);
  const found = Option.orElse(env.dataDir, () =>
    Option.map(env.home, defaultDataDir)
  );

  if (Option.isNone(found)) {
    return yield* new UsageError({
      message: `cairn ${command} found no HOME or CAIRN_DATA_DIR. Pass --data-dir <dir>.`,
      command,
    });
  }

  return found.value;
});
