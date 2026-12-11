import { NodeServices } from "@effect/platform-node";
import { Effect, Layer } from "effect";
import { SecureRandom } from "effect/crypto";
import { FetchHttpClient } from "effect/http";

import { HELP_SWITCH, UsageError } from "./Args.ts";
import { runAuth } from "./AuthCommands.ts";
import { runInit, runServerInstall, runUp } from "./BrainCommands.ts";
import { CliOutput } from "./CliOutput.ts";
import { runHosts, runPair } from "./HostCommands.ts";
import { runThread } from "./ThreadCommands.ts";
import { runWorkflow } from "./WorkflowCommands.ts";

export const EXIT_OK = 0;

export const EXIT_FAILED = 1;

export const EXIT_USAGE = 2;

export const USAGE: ReadonlyArray<string> = [
  "Usage: cairn <command> [options]",
  "",
  "  init [--data-dir <dir>] [--name <name>] [--auth-mode <token|proxy|tailscale|local>]",
  "       [--host <host>] [--port <n>] [--public-url <url>] [--owner <login>]",
  "       [--proxy-header <header>] [--proxy-user <login>] [--proxy-ips <ip,ip>]",
  "  up [--data-dir <dir>] [--host <host>] [--port <n>] [--auth-mode <mode>]",
  "     [--public-url <url>] [--mdns] [--no-bridge]",
  "  pair [--url <url> | --host <name>] [--code <code>] [--label <label>] [--name <name>] [--uri]",
  "  hosts [list | add <name> <url> | remove <name> | use <name> | test [name]]",
  "  auth [providers | login <provider> [--key <key> | --key-env <ENV>] [--probe] | status",
  "       | executor <url> [<token> | --token <token> | --token-env <ENV>] [--client-id <id>]",
  "           [--refresh-token-env <ENV>] [--expires-at <epoch millis>] [--connection <id>]]",
  "  server install [--target <systemd|launchd>] [--data-dir <dir>] [--out <path>]",
  "                 [--node <path>] [--entrypoint <path>] [--env-file <path>] [--log-dir <dir>]",
  "  thread [list | show <id> [--messages <n>] | send <id> <message | ->] [--json]",
  "  workflow [list | show <id> | stop <id>] [--json]",
  "",
  "pair, hosts, auth, thread and workflow also take --config-dir <dir>;",
  "auth, thread and workflow take --url or --host to pick a brain.",
];

const printUsage = Effect.gen(function* () {
  const output = yield* CliOutput;

  for (const line of USAGE) {
    yield* output.out(line);
  }
});

const dispatch = Effect.fn("Cli.dispatch")(function* (
  argv: ReadonlyArray<string>
) {
  const [command = "help", ...rest] = argv;

  if (
    rest.includes("--help") ||
    rest.includes("-h") ||
    command === "help" ||
    command === `--${HELP_SWITCH}` ||
    command === "-h"
  ) {
    return yield* printUsage;
  }

  switch (command) {
    case "init": {
      return yield* runInit(rest);
    }
    case "up": {
      return yield* runUp(rest);
    }
    case "pair": {
      return yield* Effect.asVoid(runPair(rest));
    }
    case "hosts": {
      return yield* Effect.asVoid(runHosts(rest));
    }
    case "auth": {
      return yield* runAuth(rest);
    }
    case "thread": {
      return yield* runThread(rest);
    }
    case "workflow": {
      return yield* runWorkflow(rest);
    }
    case "server": {
      const [action = "", ...options] = rest;

      if (action !== "install") {
        return yield* new UsageError({
          message: "cairn server has one action: cairn server install.",
          command: "server",
        });
      }

      return yield* runServerInstall(options);
    }
    default: {
      return yield* new UsageError({
        message: `cairn has no ${command} command. Run cairn help for the commands.`,
        command,
      });
    }
  }
});

const report = (code: number) => (failure: { readonly message: string }) =>
  Effect.gen(function* () {
    const output = yield* CliOutput;

    yield* output.err(`cairn: ${failure.message}`);

    return code;
  });

export const run = (argv: ReadonlyArray<string>) =>
  dispatch(argv).pipe(
    Effect.as(EXIT_OK),
    Effect.catchTags({
      UsageError: report(EXIT_USAGE),
      ConfigError: report(EXIT_FAILED),
      VaultError: report(EXIT_FAILED),
      HostsStoreError: report(EXIT_FAILED),
      BrainRequestFailed: report(EXIT_FAILED),
      ServiceFileUnwritable: report(EXIT_FAILED),
      BrainStartFailed: report(EXIT_FAILED),
      MessageUnreadable: report(EXIT_FAILED),
    })
  );

export const cliLayer = Layer.mergeAll(
  CliOutput.layerConsole,
  NodeServices.layer,
  FetchHttpClient.layer,
  SecureRandom.layerWebCrypto
);
