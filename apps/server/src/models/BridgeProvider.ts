import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { Claude } from "@cairn/bridge/Claude";
import { ClaudeSdk } from "@cairn/bridge/ClaudeSdk";
import type { ClaudeSdkScripts } from "@cairn/bridge/ClaudeSdk";
import { ClaudeUsage } from "@cairn/bridge/ClaudeUsage";
import { NodeServices } from "@effect/platform-node";
import {
  Config,
  Context,
  Duration,
  Effect,
  FileSystem,
  Layer,
  Option,
  Schema,
  Stream,
} from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import { shutdownHook } from "../Shutdown.ts";
import { ExtraProviders } from "./PiModelSource.ts";

const VERSION_TIMEOUT = Duration.seconds(5);

const SdkManifest = Schema.Struct({ version: Schema.String });

const decodeSdkManifest = Schema.decodeUnknownOption(
  Schema.fromJsonString(SdkManifest)
);

interface ProcessStat {
  readonly pid: number;
  readonly command: string;
  readonly parent: number;
}

export const parseProcessStat = (text: string): Option.Option<ProcessStat> => {
  const open = text.indexOf("(");
  const close = text.lastIndexOf(")");

  if (open === -1 || close < open) {
    return Option.none();
  }

  const pid = Number(text.slice(0, open).trim());

  const rest = text
    .slice(close + 1)
    .trim()
    .split(" ");

  const parent = Number(rest[1]);

  return Number.isSafeInteger(pid) && Number.isSafeInteger(parent)
    ? Option.some({ pid, command: text.slice(open + 1, close), parent })
    : Option.none();
};

export const orphanClaudes = (
  processes: ReadonlyArray<ProcessStat>
): ReadonlyArray<number> => {
  const commands = new Map(
    processes.map((entry) => [entry.pid, entry.command])
  );

  return processes.flatMap((entry) =>
    entry.command === "claude" &&
    (entry.parent === 1 || commands.get(entry.parent) === "systemd")
      ? [entry.pid]
      : []
  );
};

const readProcesses = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const names = yield* fs.readDirectory("/proc");

  const stats = yield* Effect.forEach(
    names.filter((name) => /^\d+$/u.test(name)),
    (name) =>
      fs.readFileString(`/proc/${name}/stat`).pipe(
        Effect.map(parseProcessStat),
        Effect.orElseSucceed(() => Option.none<ProcessStat>())
      ),
    { concurrency: 16 }
  );

  return stats.flatMap((stat) => (Option.isSome(stat) ? [stat.value] : []));
});

const bundledClaudeVersion = Effect.tryPromise(async () => {
  const bridge = fileURLToPath(import.meta.resolve("@cairn/bridge/ClaudeSdk"));
  const sdk = createRequire(bridge).resolve("@anthropic-ai/claude-agent-sdk");

  return await readFile(path.join(path.dirname(sdk), "manifest.json"), "utf-8");
}).pipe(
  Effect.map((text) =>
    Option.match(decodeSdkManifest(text), {
      onNone: () => "unknown",
      onSome: ({ version }) => version,
    })
  ),
  Effect.orElseSucceed(() => "unknown")
);

const pathClaudeVersion = Effect.gen(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;

  return yield* Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* spawner.spawn(
        ChildProcess.make("claude", ["--version"], { stdin: "ignore" })
      );

      const text = yield* Stream.mkString(Stream.decodeText(handle.stdout));

      yield* handle.exitCode;

      return text.trim().split(/\s/u)[0] ?? "unknown";
    })
  );
}).pipe(
  Effect.timeoutOption(VERSION_TIMEOUT),
  Effect.map(Option.getOrElse(() => "unknown")),
  Effect.orElseSucceed(() => "missing")
);

const BridgeBootLog = Layer.effectDiscard(
  Effect.gen(function* () {
    const claude = yield* Claude;

    const versions = Effect.gen(function* () {
      const [bundled, onPath] = yield* Effect.all(
        [bundledClaudeVersion, pathClaudeVersion],
        { concurrency: 2 }
      );

      yield* Effect.logInfo("claude versions").pipe(
        Effect.annotateLogs({
          event: "claude_versions",
          sdk: claude.sdkVersion,
          bundled,
          path: onPath,
        })
      );
    });

    const orphans = Effect.gen(function* () {
      const found = orphanClaudes(yield* readProcesses);

      const line =
        found.length > 0
          ? Effect.logWarning("orphaned claude processes")
          : Effect.logInfo("no orphaned claude processes");

      yield* line.pipe(
        Effect.annotateLogs({
          event: "claude_orphans",
          count: found.length,
          pids: found.join(" "),
        })
      );
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("could not list processes").pipe(
          Effect.annotateLogs({ event: "claude_orphans", cause: String(cause) })
        )
      )
    );

    yield* Effect.forkScoped(Effect.andThen(versions, orphans));
  })
);

export interface BridgeServices {
  readonly claude: Option.Option<Claude["Service"]>;
  readonly usage: Option.Option<ClaudeUsage["Service"]>;
}

const OFF: BridgeServices = { claude: Option.none(), usage: Option.none() };

export class BridgeProvider extends Context.Reference<BridgeServices>(
  "cairn/server/models/BridgeProvider",
  { defaultValue: () => OFF }
) {
  static readonly layerNoDeps = Layer.effect(
    BridgeProvider,
    Effect.gen(function* () {
      const claude = yield* Claude;
      const usage = yield* ClaudeUsage;

      return { claude: Option.some(claude), usage: Option.some(usage) };
    })
  );

  static readonly layerOff = Layer.succeed(BridgeProvider, OFF);

  static readonly layerTest: Layer.Layer<never, never, ClaudeSdkScripts> =
    BridgeProvider.layerNoDeps.pipe(
      Layer.provide(ClaudeUsage.layerBridgeNoDeps),
      Layer.provide(ClaudeSdk.layerTest)
    );

  static readonly layer: Layer.Layer<never> = Layer.unwrap(
    Effect.gen(function* () {
      const enabled = yield* Config.Boolean("CAIRN_BRIDGE").pipe(
        Config.withDefault(true),
        Effect.catch((error) =>
          Effect.logWarning(
            "CAIRN_BRIDGE is not a boolean (true/false, on/off, yes/no, 1/0); the claude bridge stays off"
          ).pipe(
            Effect.annotateLogs({
              event: "claude_bridge_flag_invalid",
              detail: error.message,
            }),
            Effect.as(false)
          )
        )
      );

      if (!enabled) {
        yield* Effect.logInfo("claude bridge off").pipe(
          Effect.annotateLogs({ event: "claude_bridge_off" })
        );

        return BridgeProvider.layerOff;
      }

      return Layer.merge(
        BridgeProvider.layerNoDeps,
        BridgeBootLog.pipe(Layer.provide(NodeServices.layer))
      ).pipe(Layer.provide(ClaudeUsage.layerBridge));
    })
  );
}

export const BridgeExtraProviders = Layer.effect(
  ExtraProviders,
  BridgeProvider.useSync((bridge) =>
    Option.match(bridge.claude, {
      onNone: () => [],
      onSome: (claude) => [claude.provider],
    })
  )
);

export const bridgeClosingHook = shutdownHook(
  "claude-bridge begin closing",
  BridgeProvider.use((bridge) =>
    Option.match(bridge.claude, {
      onNone: () => Effect.void,
      onSome: (claude) => claude.beginClosing,
    })
  ),
  "1 second"
);
