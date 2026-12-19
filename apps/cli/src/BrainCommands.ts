import path from "node:path";

import { BrainId } from "@cairn/domain/Ids";
import { Title } from "@cairn/domain/Types";
import { agentDirOf } from "@cairn/harness/context/ContextSections";
import {
  CredentialVault,
  VAULT_KEY_FILE,
} from "@cairn/harness/vault/CredentialVault";
import {
  BrainServer,
  brainServer,
  DEFAULT_BRAIN_SERVER_OPTIONS,
} from "@cairn/server/BrainServer";
import {
  AuthMode,
  brainConfigInputFromEnv,
  brainPathsOf,
  DEFAULT_VERSION,
  EMPTY_PATCH,
  initBrainDataDir,
  readBrainFile,
  resolveBrainConfig,
  writeBrainFile,
} from "@cairn/server/config/BrainConfig";
import type {
  BrainConfigInput,
  BrainFile,
  BrainSettingsPatch,
} from "@cairn/server/config/BrainConfig";
import { Context, Effect, FileSystem, Layer, Option, Schema } from "effect";

import {
  decodeOption,
  hasSwitch,
  optionOf,
  parseArgs,
  PortNumber,
} from "./Args.ts";
import type { ArgSpec, ParsedArgs } from "./Args.ts";
import { CliOutput } from "./CliOutput.ts";
import { dataDirOf } from "./CliPaths.ts";
import { CliProcess } from "./CliProcess.ts";
import {
  installHintFor,
  LAUNCHD_PLIST_NAME,
  renderLaunchdPlist,
  renderSystemdUnit,
  ServiceTarget,
  SYSTEMD_UNIT_NAME,
} from "./ServiceTemplates.ts";

export class ServiceFileUnwritable extends Schema.TaggedError<ServiceFileUnwritable>()(
  "ServiceFileUnwritable",
  {
    message: Schema.String,
    file: Schema.String,
  }
) {}

export class BrainStartFailed extends Schema.TaggedError<BrainStartFailed>()(
  "BrainStartFailed",
  {
    message: Schema.String,
    dataDir: Schema.String,
  }
) {}

export const PENDING_BRAIN = BrainId.make("brain-pending");

export const INIT_SPEC: ArgSpec = {
  command: "init",
  options: [
    "data-dir",
    "name",
    "auth-mode",
    "host",
    "port",
    "public-url",
    "owner",
    "proxy-header",
    "proxy-user",
    "proxy-ips",
  ],
  switches: [],
};

export const UP_SPEC: ArgSpec = {
  command: "up",
  options: ["data-dir", "host", "port", "auth-mode", "public-url"],
  switches: ["mdns", "no-bridge"],
};

export const SERVER_INSTALL_SPEC: ArgSpec = {
  command: "server install",
  options: [
    "target",
    "data-dir",
    "out",
    "node",
    "entrypoint",
    "env-file",
    "log-dir",
  ],
  switches: [],
};

const settingsPatchOf = Effect.fn("BrainCommands.settingsPatchOf")(function* (
  parsed: ParsedArgs
) {
  return {
    ...EMPTY_PATCH,
    name: yield* decodeOption(
      parsed,
      "name",
      Title,
      "a name of 1 to 200 characters"
    ),
    listenHost: optionOf(parsed, "host"),
    port: yield* decodeOption(
      parsed,
      "port",
      PortNumber,
      "a port from 0 to 65535"
    ),
    authMode: yield* decodeOption(
      parsed,
      "auth-mode",
      AuthMode,
      "one of token, proxy, tailscale or local"
    ),
    publicUrl: optionOf(parsed, "public-url"),
    owner: optionOf(parsed, "owner"),
    trustedProxyHeader: optionOf(parsed, "proxy-header"),
    trustedProxyUser: optionOf(parsed, "proxy-user"),
    trustedProxyIps: Option.map(optionOf(parsed, "proxy-ips"), (listed) =>
      listed
        .split(",")
        .map((part) => part.trim())
        .filter((part) => part.length > 0)
    ),
  } satisfies BrainSettingsPatch;
});

const overlay = (file: BrainFile, patch: BrainSettingsPatch): BrainFile => ({
  brainId: file.brainId,
  name: Option.orElse(patch.name, () => file.name),
  listenHost: Option.orElse(patch.listenHost, () => file.listenHost),
  port: Option.orElse(patch.port, () => file.port),
  authMode: Option.orElse(patch.authMode, () => file.authMode),
  publicUrl: Option.orElse(patch.publicUrl, () => file.publicUrl),
  allowedOrigins: Option.orElse(
    patch.allowedOrigins,
    () => file.allowedOrigins
  ),
  trustedProxyHeader: Option.orElse(
    patch.trustedProxyHeader,
    () => file.trustedProxyHeader
  ),
  trustedProxyUser: Option.orElse(
    patch.trustedProxyUser,
    () => file.trustedProxyUser
  ),
  trustedProxyIps: Option.orElse(
    patch.trustedProxyIps,
    () => file.trustedProxyIps
  ),
  owner: Option.orElse(patch.owner, () => file.owner),
  backupCopyDir: Option.orElse(patch.backupCopyDir, () => file.backupCopyDir),
  webRoot: Option.orElse(patch.webRoot, () => file.webRoot),
  chromiumPath: Option.orElse(patch.chromiumPath, () => file.chromiumPath),
  mdns: Option.orElse(patch.mdns, () => file.mdns),
  allowInsecureLocal: Option.orElse(
    patch.allowInsecureLocal,
    () => file.allowInsecureLocal
  ),
  idleCompaction: Option.orElse(
    patch.idleCompaction,
    () => file.idleCompaction
  ),
  autoResumeLimited: Option.orElse(
    patch.autoResumeLimited,
    () => file.autoResumeLimited
  ),
  hands: Option.orElse(patch.hands, () => file.hands),
});

const hasAnySetting = (patch: BrainSettingsPatch): boolean =>
  Object.values(patch).some((value: Option.Option<unknown>) =>
    Option.isSome(value)
  );

export const runInit = Effect.fn("BrainCommands.runInit")(function* (
  argv: ReadonlyArray<string>
) {
  const parsed = yield* parseArgs(argv, INIT_SPEC);
  const output = yield* CliOutput;
  const dataDir = yield* dataDirOf("init", optionOf(parsed, "data-dir"));
  const patch = yield* settingsPatchOf(parsed);
  const existing = yield* readBrainFile(dataDir);
  const planned = overlay(
    Option.getOrElse(existing, () => ({
      brainId: PENDING_BRAIN,
      ...EMPTY_PATCH,
    })),
    patch
  );

  yield* resolveBrainConfig(dataDir, planned, DEFAULT_VERSION, EMPTY_PATCH);

  const file = yield* initBrainDataDir({ dataDir, patch });

  if (Option.isSome(existing) && hasAnySetting(patch)) {
    yield* writeBrainFile(dataDir, overlay(file, patch));
  }

  yield* Effect.scoped(Layer.build(CredentialVault.layerFile({ dataDir })));

  const paths = brainPathsOf(dataDir);

  yield* output.out(
    Option.isSome(existing)
      ? `brain already initialised${hasAnySetting(patch) ? "; settings updated" : ""}`
      : "initialised a new brain"
  );
  yield* output.out(`brainId: ${file.brainId}`);
  yield* output.out(`dataDir: ${dataDir}`);
  yield* output.out(`config: ${paths.brainFile}`);
  yield* output.out(`vault: ${path.join(dataDir, VAULT_KEY_FILE)}`);
  yield* output.out(`next: cairn up --data-dir ${dataDir}`);
});

export const runUp = Effect.fn("BrainCommands.runUp")(function* (
  argv: ReadonlyArray<string>
) {
  const parsed = yield* parseArgs(argv, UP_SPEC);
  const output = yield* CliOutput;
  const fromEnv = yield* brainConfigInputFromEnv;
  const dataDir = Option.isSome(optionOf(parsed, "data-dir"))
    ? yield* dataDirOf("up", optionOf(parsed, "data-dir"))
    : fromEnv.dataDir;
  const flags = yield* settingsPatchOf(parsed);
  const input: BrainConfigInput = {
    dataDir,
    version: fromEnv.version,
    patch: {
      ...fromEnv.patch,
      listenHost: Option.orElse(
        flags.listenHost,
        () => fromEnv.patch.listenHost
      ),
      port: Option.orElse(flags.port, () => fromEnv.patch.port),
      authMode: Option.orElse(flags.authMode, () => fromEnv.patch.authMode),
      publicUrl: Option.orElse(flags.publicUrl, () => fromEnv.patch.publicUrl),
      mdns: hasSwitch(parsed, "mdns") ? Option.some(true) : fromEnv.patch.mdns,
    },
  };

  return yield* Effect.scoped(
    Effect.gen(function* () {
      const context = yield* Layer.build(
        brainServer({
          ...DEFAULT_BRAIN_SERVER_OPTIONS,
          config: Option.some(input),
          bridge: !hasSwitch(parsed, "no-bridge"),
          agentDir: Option.some(agentDirOf(process.env)),
        })
      );
      const server = Context.get(context, BrainServer);

      yield* output.out(
        JSON.stringify({
          event: "listening",
          brainId: server.brainId,
          name: server.config.name,
          version: server.config.version,
          baseUrl: server.baseUrl,
          authMode: server.config.authMode,
        })
      );

      return yield* Effect.never;
    })
  ).pipe(
    Effect.catchTags({
      PiDurableError: (failure) =>
        new BrainStartFailed({
          message: `cairn up could not open the thread store: ${failure.message}. Check ${dataDir} is writable and no other brain holds it.`,
          dataDir,
        }),
      ServeError: () =>
        new BrainStartFailed({
          message:
            "cairn up could not listen on its address. Check the port is free, or pick another with --port.",
          dataDir,
        }),
    })
  );
});

export const runServerInstall = Effect.fn("BrainCommands.runServerInstall")(
  function* (argv: ReadonlyArray<string>) {
    const parsed = yield* parseArgs(argv, SERVER_INSTALL_SPEC);
    const output = yield* CliOutput;
    const facts = yield* CliProcess;
    const fs = yield* FileSystem.FileSystem;
    const target = Option.getOrElse(
      yield* decodeOption(
        parsed,
        "target",
        ServiceTarget,
        "systemd or launchd"
      ),
      (): ServiceTarget => (facts.platform === "darwin" ? "launchd" : "systemd")
    );
    const dataDir = yield* dataDirOf(
      "server install",
      optionOf(parsed, "data-dir")
    );
    const nodePath = Option.getOrElse(
      optionOf(parsed, "node"),
      () => facts.nodePath
    );
    const entrypoint = Option.getOrElse(
      Option.map(optionOf(parsed, "entrypoint"), (file) => path.resolve(file)),
      () => facts.entrypoint
    );
    const logDir = Option.getOrElse(
      Option.map(optionOf(parsed, "log-dir"), (dir) => path.resolve(dir)),
      () => path.join(dataDir, "logs")
    );
    const text =
      target === "systemd"
        ? renderSystemdUnit({
            nodePath,
            entrypoint,
            dataDir,
            envFile: Option.map(optionOf(parsed, "env-file"), (file) =>
              path.resolve(file)
            ),
          })
        : renderLaunchdPlist({
            nodePath,
            entrypoint,
            dataDir,
            logDir,
          });
    const out = optionOf(parsed, "out");

    if (Option.isNone(out)) {
      yield* output.out(text);

      return;
    }

    const file = path.resolve(out.value);
    const unwritable = () =>
      new ServiceFileUnwritable({
        message: `cairn server install could not write ${file}. Check the directory exists and you may write there, or leave out --out to print the ${target === "systemd" ? SYSTEMD_UNIT_NAME : LAUNCHD_PLIST_NAME} file.`,
        file,
      });

    yield* fs
      .makeDirectory(path.dirname(file), { recursive: true })
      .pipe(Effect.mapError(unwritable));
    yield* fs.writeFileString(file, text).pipe(Effect.mapError(unwritable));

    if (target === "launchd") {
      yield* fs.makeDirectory(logDir, { recursive: true }).pipe(
        Effect.mapError(
          () =>
            new ServiceFileUnwritable({
              message: `cairn server install could not make the log directory ${logDir}. Check you may write there, or pass --log-dir with one you may.`,
              file: logDir,
            })
        )
      );
    }

    yield* output.out(`wrote ${file}`);
    yield* output.out(installHintFor(target, file));
  }
);
