import os from "node:os";
import path from "node:path";

import {
  Config,
  Context,
  Effect,
  FileSystem,
  Layer,
  Option,
  Schema,
} from "effect";

const CairnFile = Schema.Struct({
  owner: Schema.optionalKey(Schema.String),
  host: Schema.optionalKey(Schema.String),
  origin: Schema.optionalKey(Schema.String),
  port: Schema.optionalKey(Schema.Int),
  dataDir: Schema.optionalKey(Schema.String),
});

type CairnFile = typeof CairnFile.Type;

const decodeCairnFile = Schema.decodeUnknownEffect(
  Schema.fromJsonString(CairnFile)
);

const isListenPort = Schema.is(
  Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 65_535 }))
);

export class ServerConfigError extends Schema.TaggedError<ServerConfigError>()(
  "ServerConfigError",
  {
    message: Schema.String,
    setting: Schema.String,
  }
) {}

export interface ServerSettings {
  readonly host: string;
  readonly origin: string;
  readonly owner: string;
  readonly listenHost: string;
  readonly port: number;
  readonly dataDir: string;
  readonly backupCopyDir: Option.Option<string>;
  readonly configDir: string;
  readonly stateDir: string;
  readonly webRoot: string;
  readonly tailscaleSocket: string;
  readonly tailscaleCli: string;
}

const home = os.homedir();

const defaultConfigDir = path.join(home, ".config", "cairn");

const defaultWebRoot = path.join(
  import.meta.dirname,
  "..",
  "..",
  "web",
  "dist"
);

interface Defaults {
  readonly readFile: boolean;
  readonly owner: Option.Option<string>;
  readonly origin: string;
  readonly port: number;
  readonly dataDir: string;
}

const deployed: Defaults = {
  readFile: true,
  owner: Option.none(),
  origin: "https://code.gneiss.run",
  port: 3774,
  dataDir: path.join(home, ".local", "share", "cairn"),
};

const local: Defaults = {
  readFile: false,
  owner: Option.some("owner@loopback"),
  origin: "http://127.0.0.1",
  port: 0,
  dataDir: path.join(home, ".local", "share", "cairn-dev"),
};

const optionalString = (name: string) => Config.option(Config.String(name));

export const homeDirectory: Effect.Effect<string> = Effect.gen(function* () {
  const fromEnv = yield* optionalString("HOME");

  return Option.getOrElse(
    Option.filter(fromEnv, (dir) => dir !== ""),
    () => home
  );
}).pipe(Effect.orElseSucceed(() => home));

const stateDirectory = Effect.gen(function* () {
  const fromEnv = (yield* optionalString("XDG_STATE_HOME")).pipe(
    Option.filter((dir) => dir !== "")
  );

  if (Option.isSome(fromEnv)) {
    return fromEnv.value;
  }

  return path.join(yield* homeDirectory, ".local", "state");
});

const readCairnFile = Effect.fn("ServerConfig.readCairnFile")(function* (
  file: string
) {
  const fs = yield* FileSystem.FileSystem;
  const exists = yield* fs.exists(file).pipe(Effect.orElseSucceed(() => false));

  if (!exists) {
    return Option.none<CairnFile>();
  }

  const text = yield* fs.readFileString(file).pipe(
    Effect.mapError(
      () =>
        new ServerConfigError({
          message: `ServerConfig could not read ${file}. Check its permissions, or remove it to use the defaults and CAIRN_* variables.`,
          setting: file,
        })
    )
  );

  return Option.some(
    yield* decodeCairnFile(text).pipe(
      Effect.mapError(
        () =>
          new ServerConfigError({
            message: `ServerConfig found ${file} but it is not a JSON object with string host, origin, owner and dataDir and an integer port. Fix the file and restart.`,
            setting: file,
          })
      )
    )
  );
});

const hostOf = (origin: string) => {
  const parsed = URL.parse(origin);

  return parsed === null ? Option.none<string>() : Option.some(parsed.host);
};

const readSettings = Effect.fn("ServerConfig.readSettings")(
  function* (
    defaults: Defaults
  ): Effect.fn.Return<
    ServerSettings,
    ServerConfigError | Config.ConfigError,
    FileSystem.FileSystem
  > {
    const configDir = yield* Config.String("CAIRN_CONFIG_DIR").pipe(
      Config.withDefault(defaultConfigDir)
    );

    const file: CairnFile = defaults.readFile
      ? Option.getOrElse(
          yield* readCairnFile(path.join(configDir, "cairn.json")),
          () => ({})
        )
      : {};

    const owner = (yield* optionalString("CAIRN_OWNER")).pipe(
      Option.orElse(() => Option.fromNullishOr(file.owner)),
      Option.orElse(() => defaults.owner),
      Option.filter((login) => login.trim() !== "")
    );

    if (Option.isNone(owner)) {
      return yield* new ServerConfigError({
        message:
          "ServerConfig has no owner login. Set `owner` in ~/.config/cairn/cairn.json (ops/cairn/install.sh writes it from `tailscale whois`) or CAIRN_OWNER, then restart.",
        setting: "owner",
      });
    }

    const port = Option.getOrElse(
      yield* Config.option(Config.Int("CAIRN_PORT")),
      () => file.port ?? defaults.port
    );

    const portText = String(port);

    if (!isListenPort(port)) {
      return yield* new ServerConfigError({
        message: `ServerConfig port ${portText} is not between 0 and 65535. Fix CAIRN_PORT or the port in cairn.json.`,
        setting: "port",
      });
    }

    const origin = Option.getOrElse(
      yield* optionalString("CAIRN_ORIGIN"),
      () => file.origin ?? defaults.origin
    );

    const host = (yield* optionalString("CAIRN_HOST")).pipe(
      Option.orElse(() => Option.fromNullishOr(file.host)),
      Option.orElse(() => hostOf(origin))
    );

    if (Option.isNone(host)) {
      return yield* new ServerConfigError({
        message: `ServerConfig origin ${origin} is not a URL, so no host follows from it. Fix CAIRN_ORIGIN or set CAIRN_HOST.`,
        setting: "origin",
      });
    }

    return {
      host: host.value,
      origin,
      owner: owner.value,
      listenHost: Option.getOrElse(
        yield* optionalString("CAIRN_LISTEN_HOST"),
        () => "127.0.0.1"
      ),
      port,
      dataDir: Option.getOrElse(
        yield* optionalString("CAIRN_DATA_DIR"),
        () => file.dataDir ?? defaults.dataDir
      ),
      backupCopyDir: (yield* optionalString("CAIRN_BACKUP_COPY_DIR")).pipe(
        Option.filter((dir) => dir.trim() !== "")
      ),
      configDir,
      stateDir: yield* stateDirectory,
      webRoot: Option.getOrElse(
        yield* optionalString("CAIRN_WEB_ROOT"),
        () => defaultWebRoot
      ),
      tailscaleSocket: "/var/run/tailscale/tailscaled.sock",
      tailscaleCli: "tailscale",
    };
  },
  Effect.catchTag("ConfigError", (configError) =>
    Effect.fail(
      new ServerConfigError({
        message: `ServerConfig could not read a CAIRN_* variable: ${configError.message}. Fix the variable and restart.`,
        setting: "environment",
      })
    )
  )
);

export class ServerConfig extends Context.Service<
  ServerConfig,
  ServerSettings
>()("cairn/server/Config/ServerConfig") {
  static readonly layer = Layer.effect(ServerConfig, readSettings(deployed));

  static readonly layerLocal = Layer.effect(ServerConfig, readSettings(local));

  static readonly layerWith = (overrides: Partial<ServerSettings>) =>
    Layer.succeed(
      ServerConfig,
      ServerConfig.of({
        host: "code.gneiss.run",
        origin: "https://code.gneiss.run",
        owner: "oscabriel@github",
        listenHost: "127.0.0.1",
        port: 0,
        dataDir: path.join(os.tmpdir(), "cairn-test"),
        backupCopyDir: Option.none(),
        configDir: path.join(os.tmpdir(), "cairn-test-config"),
        stateDir: path.join(os.tmpdir(), "cairn-test-state"),
        webRoot: defaultWebRoot,
        tailscaleSocket: "/var/run/tailscale/tailscaled.sock",
        tailscaleCli: "tailscale",
        ...overrides,
      })
    );
}
