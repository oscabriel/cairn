import { isIP } from "node:net";
import path from "node:path";

import { BrainId } from "@cairn/domain/Ids";
import { HandName, isHttpUrl, isOrigin, Title } from "@cairn/domain/Types";
import {
  Array as Arr,
  Config,
  Context,
  Effect,
  FileSystem,
  Layer,
  Option,
  Schema,
} from "effect";
import { SecureRandom } from "effect/crypto";

import { isLoopbackHost, normalizePeerAddress } from "./Loopback.ts";

export const PROTOCOL_VERSION = 1;

export const BRAIN_FILE = "brain.json";

export const DEFAULT_LISTEN_HOST = "127.0.0.1";

export const DEFAULT_PORT = 3774;

export const DEFAULT_BRAIN_NAME = "Cairn";

export const DEFAULT_VERSION = "dev";

export const AuthMode = Schema.Literals([
  "token",
  "proxy",
  "tailscale",
  "local",
]);

export type AuthMode = typeof AuthMode.Type;

const AbsolutePath = Schema.String.check(Schema.isPattern(/^\/[^\0\n\r]*$/u));

export const DEFAULT_HAND_HOME = ".cairn-hand";

export const HandConfig = Schema.Struct({
  host: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9][\w.@-]{0,127}$/u)),
  runtime: AbsolutePath,
  agent: AbsolutePath,
  home: Schema.String.check(Schema.isPattern(/^[\w./-]{1,512}$/u)).pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(DEFAULT_HAND_HOME))
  ),
});

export type HandConfig = typeof HandConfig.Type;

export const HandConfigs = Schema.Record(HandName, HandConfig);

export type HandConfigs = typeof HandConfigs.Type;

export const BrainSettingsPatch = Schema.Struct({
  name: Schema.OptionFromOptionalKey(Title),
  listenHost: Schema.OptionFromOptionalKey(Schema.String),
  port: Schema.OptionFromOptionalKey(Schema.Int),
  authMode: Schema.OptionFromOptionalKey(AuthMode),
  publicUrl: Schema.OptionFromOptionalKey(Schema.String),
  allowedOrigins: Schema.OptionFromOptionalKey(Schema.Array(Schema.String)),
  trustedProxyHeader: Schema.OptionFromOptionalKey(Schema.String),
  trustedProxyUser: Schema.OptionFromOptionalKey(Schema.String),
  trustedProxyIps: Schema.OptionFromOptionalKey(Schema.Array(Schema.String)),
  owner: Schema.OptionFromOptionalKey(Schema.String),
  backupCopyDir: Schema.OptionFromOptionalKey(Schema.String),
  webRoot: Schema.OptionFromOptionalKey(Schema.String),
  chromiumPath: Schema.OptionFromOptionalKey(Schema.String),
  mdns: Schema.OptionFromOptionalKey(Schema.Boolean),
  allowInsecureLocal: Schema.OptionFromOptionalKey(Schema.Boolean),
  idleCompaction: Schema.OptionFromOptionalKey(Schema.Boolean),
  autoResumeLimited: Schema.OptionFromOptionalKey(Schema.Boolean),
  hands: Schema.OptionFromOptionalKey(HandConfigs),
});

export type BrainSettingsPatch = typeof BrainSettingsPatch.Type;

export const EMPTY_PATCH: BrainSettingsPatch = {
  name: Option.none(),
  listenHost: Option.none(),
  port: Option.none(),
  authMode: Option.none(),
  publicUrl: Option.none(),
  allowedOrigins: Option.none(),
  trustedProxyHeader: Option.none(),
  trustedProxyUser: Option.none(),
  trustedProxyIps: Option.none(),
  owner: Option.none(),
  backupCopyDir: Option.none(),
  webRoot: Option.none(),
  chromiumPath: Option.none(),
  mdns: Option.none(),
  allowInsecureLocal: Option.none(),
  idleCompaction: Option.none(),
  autoResumeLimited: Option.none(),
  hands: Option.none(),
};

export const BrainFile = Schema.Struct({
  brainId: BrainId,
  ...BrainSettingsPatch.fields,
});

export type BrainFile = typeof BrainFile.Type;

const BrainFileJson = Schema.fromJsonString(BrainFile);

const decodeBrainFile = Schema.decodeEffect(BrainFileJson);

const encodeBrainFile = Schema.encodeEffect(BrainFileJson);

export const ConfigFailure = Schema.Literals([
  "insecure_local_bind",
  "proxy_without_header",
  "proxy_without_user",
  "proxy_open_bind",
  "tailscale_without_owner",
  "tailscale_open_bind",
  "invalid_value",
  "unreadable_brain_file",
  "io",
]);

export type ConfigFailure = typeof ConfigFailure.Type;

export class ConfigError extends Schema.TaggedError<ConfigError>()(
  "ConfigError",
  {
    message: Schema.String,
    reason: ConfigFailure,
    setting: Schema.String,
  }
) {}

export interface BrainPaths {
  readonly brainFile: string;
  readonly domain: string;
  readonly workflows: string;
  readonly brain: string;
  readonly backups: string;
  readonly worktrees: string;
  readonly scratch: string;
  readonly placements: string;
  readonly attachments: string;
  readonly signingKey: string;
}

export const brainPathsOf = (dataDir: string): BrainPaths => ({
  brainFile: path.join(dataDir, BRAIN_FILE),
  domain: path.join(dataDir, "domain.sqlite"),
  workflows: path.join(dataDir, "workflows.sqlite"),
  brain: path.join(dataDir, "brain.sqlite"),
  backups: path.join(dataDir, "backups"),
  worktrees: path.join(dataDir, "worktrees"),
  scratch: path.join(dataDir, "scratch"),
  placements: path.join(dataDir, "placements.json"),
  attachments: path.join(dataDir, "attachments"),
  signingKey: path.join(dataDir, "asset-signing.key"),
});

export interface ResolvedBrainConfig {
  readonly dataDir: string;
  readonly brainId: BrainId;
  readonly name: Title;
  readonly version: string;
  readonly listenHost: string;
  readonly port: number;
  readonly authMode: AuthMode;
  readonly publicUrl: Option.Option<string>;
  readonly allowedOrigins: ReadonlyArray<string>;
  readonly trustedProxyHeader: Option.Option<string>;
  readonly trustedProxyUser: Option.Option<string>;
  readonly trustedProxyIps: ReadonlyArray<string>;
  readonly owner: Option.Option<string>;
  readonly backupCopyDir: Option.Option<string>;
  readonly webRoot: Option.Option<string>;
  readonly chromiumPath: Option.Option<string>;
  readonly mdns: boolean;
  readonly allowInsecureLocal: boolean;
  readonly idleCompaction: boolean;
  readonly autoResumeLimited: boolean;
  readonly hands: HandConfigs;
  readonly paths: BrainPaths;
}

export interface BrainConfigInput {
  readonly dataDir: string;
  readonly version: Option.Option<string>;
  readonly patch: BrainSettingsPatch;
}

const firstSome = <A>(
  ...options: ReadonlyArray<Option.Option<A>>
): Option.Option<A> =>
  options.find((option) => Option.isSome(option)) ?? Option.none();

const merge = (
  under: BrainSettingsPatch,
  over: BrainSettingsPatch
): BrainSettingsPatch => ({
  name: firstSome(over.name, under.name),
  listenHost: firstSome(over.listenHost, under.listenHost),
  port: firstSome(over.port, under.port),
  authMode: firstSome(over.authMode, under.authMode),
  publicUrl: firstSome(over.publicUrl, under.publicUrl),
  allowedOrigins: firstSome(over.allowedOrigins, under.allowedOrigins),
  trustedProxyHeader: firstSome(
    over.trustedProxyHeader,
    under.trustedProxyHeader
  ),
  trustedProxyUser: firstSome(over.trustedProxyUser, under.trustedProxyUser),
  trustedProxyIps: firstSome(over.trustedProxyIps, under.trustedProxyIps),
  owner: firstSome(over.owner, under.owner),
  backupCopyDir: firstSome(over.backupCopyDir, under.backupCopyDir),
  webRoot: firstSome(over.webRoot, under.webRoot),
  chromiumPath: firstSome(over.chromiumPath, under.chromiumPath),
  mdns: firstSome(over.mdns, under.mdns),
  allowInsecureLocal: firstSome(
    over.allowInsecureLocal,
    under.allowInsecureLocal
  ),
  idleCompaction: firstSome(over.idleCompaction, under.idleCompaction),
  autoResumeLimited: firstSome(over.autoResumeLimited, under.autoResumeLimited),
  hands: firstSome(over.hands, under.hands),
});

const invalid = (setting: string, message: string) =>
  new ConfigError({ message, reason: "invalid_value", setting });

const withoutTrailingSlash = (url: string): string => url.replace(/\/+$/u, "");

const originOfUrl = (url: string): string => new URL(url).origin;

const trustedProxyIpsOf = (
  listed: Option.Option<ReadonlyArray<string>>
): Effect.Effect<ReadonlyArray<string>, ConfigError> => {
  const addresses = [
    ...new Set(
      Option.getOrElse(listed, (): ReadonlyArray<string> => []).map(
        normalizePeerAddress
      )
    ),
  ];
  const bad = Arr.findFirst(
    addresses,
    (address: string): boolean => isIP(address) === 0
  );

  return Option.isSome(bad)
    ? Effect.fail(
        invalid(
          "trustedProxyIps",
          `BrainConfig refused the trusted proxy address ${bad.value}: list the proxy's IP addresses, not host names.`
        )
      )
    : Effect.succeed(addresses);
};

const refuseOpenAmbientBind = (
  authMode: AuthMode,
  listenHost: string,
  trustedProxyIps: ReadonlyArray<string>
): Effect.Effect<void, ConfigError> => {
  if (isLoopbackHost(listenHost)) {
    return Effect.void;
  }

  if (authMode === "proxy" && trustedProxyIps.length === 0) {
    return Effect.fail(
      new ConfigError({
        message: `BrainConfig refused proxy auth on ${listenHost}: on a non-loopback address anyone who reaches the port could forge the identity header. Bind to 127.0.0.1 behind the proxy, or set CAIRN_TRUSTED_PROXY_IPS to the proxy's addresses.`,
        reason: "proxy_open_bind",
        setting: "trustedProxyIps",
      })
    );
  }

  return authMode === "tailscale"
    ? Effect.fail(
        new ConfigError({
          message: `BrainConfig refused tailscale auth on ${listenHost}: tailscale serve forwards over loopback, and a non-loopback bind would let anyone on the network forge the login header. Bind to 127.0.0.1.`,
          reason: "tailscale_open_bind",
          setting: "listenHost",
        })
      )
    : Effect.void;
};

export const defaultAuthModeFor = (listenHost: string): AuthMode =>
  isLoopbackHost(listenHost) ? "local" : "token";

export const resolveBrainConfig = (
  dataDir: string,
  file: BrainFile,
  version: string,
  patch: BrainSettingsPatch
): Effect.Effect<ResolvedBrainConfig, ConfigError> =>
  Effect.gen(function* () {
    const settings = merge(file, patch);
    const listenHost = Option.getOrElse(
      settings.listenHost,
      () => DEFAULT_LISTEN_HOST
    );
    const port = Option.getOrElse(settings.port, () => DEFAULT_PORT);

    if (port < 0 || port > 65_535) {
      return yield* invalid(
        "port",
        `BrainConfig refused port ${String(port)}: a port is 0 to 65535. Set CAIRN_PORT to a valid port.`
      );
    }

    const authMode = Option.getOrElse(settings.authMode, () =>
      defaultAuthModeFor(listenHost)
    );
    const allowInsecureLocal = Option.getOrElse(
      settings.allowInsecureLocal,
      () => false
    );

    if (
      authMode === "local" &&
      !isLoopbackHost(listenHost) &&
      !allowInsecureLocal
    ) {
      return yield* new ConfigError({
        message: `BrainConfig refused local auth on ${listenHost}: local mode admits every request without a login, so it binds to loopback only. Bind to 127.0.0.1, pick token auth, or set CAIRN_ALLOW_INSECURE_LOCAL=true if a firewall guards this address.`,
        reason: "insecure_local_bind",
        setting: "authMode",
      });
    }

    const trustedProxyHeader = Option.map(settings.trustedProxyHeader, (name) =>
      name.trim().toLowerCase()
    ).pipe(Option.filter((name) => name.length > 0));

    if (authMode === "proxy" && Option.isNone(trustedProxyHeader)) {
      return yield* new ConfigError({
        message:
          "BrainConfig refused proxy auth without an identity header. Set CAIRN_TRUSTED_PROXY_HEADER to the header your proxy sets (for example Remote-User).",
        reason: "proxy_without_header",
        setting: "trustedProxyHeader",
      });
    }

    if (
      authMode === "proxy" &&
      Option.isNone(settings.trustedProxyUser) &&
      Option.isNone(settings.owner)
    ) {
      return yield* new ConfigError({
        message:
          "BrainConfig refused proxy auth without a user to admit. Set CAIRN_TRUSTED_PROXY_USER or CAIRN_OWNER to the login your proxy reports.",
        reason: "proxy_without_user",
        setting: "trustedProxyUser",
      });
    }

    const trustedProxyIps = yield* trustedProxyIpsOf(settings.trustedProxyIps);

    yield* refuseOpenAmbientBind(authMode, listenHost, trustedProxyIps);

    if (authMode === "tailscale" && Option.isNone(settings.owner)) {
      return yield* new ConfigError({
        message:
          "BrainConfig refused tailscale auth without an owner. Set CAIRN_OWNER to the tailnet login this brain admits.",
        reason: "tailscale_without_owner",
        setting: "owner",
      });
    }

    const publicUrl = Option.map(settings.publicUrl, withoutTrailingSlash);

    if (Option.exists(publicUrl, (url) => !isHttpUrl(url))) {
      return yield* invalid(
        "publicUrl",
        "BrainConfig refused CAIRN_PUBLIC_URL: it must be an http or https URL with no query or fragment."
      );
    }

    const listed: ReadonlyArray<string> = Option.getOrElse(
      settings.allowedOrigins,
      (): ReadonlyArray<string> => []
    );
    const origins: ReadonlyArray<string> = listed.map((origin) =>
      withoutTrailingSlash(origin.trim())
    );
    const badOrigin = Arr.findFirst(
      origins,
      (origin: string): boolean => !isOrigin(origin)
    );

    if (Option.isSome(badOrigin)) {
      return yield* invalid(
        "allowedOrigins",
        `BrainConfig refused the allowed origin ${badOrigin.value}: an origin is scheme://host[:port] with no path.`
      );
    }

    const allowedOrigins = [
      ...new Set([
        ...origins,
        ...Option.toArray(Option.map(publicUrl, originOfUrl)),
      ]),
    ];

    return {
      dataDir,
      brainId: file.brainId,
      name: Option.getOrElse(settings.name, () =>
        Title.make(DEFAULT_BRAIN_NAME)
      ),
      version,
      listenHost,
      port,
      authMode,
      publicUrl,
      allowedOrigins,
      trustedProxyHeader,
      trustedProxyUser: settings.trustedProxyUser,
      trustedProxyIps,
      owner: settings.owner,
      backupCopyDir: settings.backupCopyDir,
      webRoot: settings.webRoot,
      chromiumPath: settings.chromiumPath,
      mdns: Option.getOrElse(settings.mdns, () => false),
      allowInsecureLocal,
      idleCompaction: Option.getOrElse(settings.idleCompaction, () => false),
      autoResumeLimited: Option.getOrElse(
        settings.autoResumeLimited,
        () => false
      ),
      hands: Option.getOrElse(settings.hands, (): HandConfigs => ({})),
      paths: brainPathsOf(dataDir),
    };
  });

const ioFailure = (setting: string, what: string) => (cause: unknown) =>
  new ConfigError({
    message: `BrainConfig could not ${what}: ${String(cause)}. Check that the data directory exists and the brain's user owns it.`,
    reason: "io",
    setting,
  });

const freshBrainId = Effect.gen(function* () {
  const random = yield* SecureRandom.SecureRandom;
  const bytes = yield* random.randomBytes(12);

  return BrainId.make(`brain-${Buffer.from(bytes).toString("hex")}`);
});

export interface InitBrainOptions {
  readonly dataDir: string;
  readonly patch: BrainSettingsPatch;
}

export const readBrainFile = Effect.fn("BrainConfig.readBrainFile")(function* (
  dataDir: string
) {
  const fs = yield* FileSystem.FileSystem;
  const { brainFile } = brainPathsOf(dataDir);
  const exists = yield* fs
    .exists(brainFile)
    .pipe(Effect.mapError(ioFailure("brainFile", `look for ${brainFile}`)));

  if (!exists) {
    return Option.none<BrainFile>();
  }

  const text = yield* fs
    .readFileString(brainFile)
    .pipe(Effect.mapError(ioFailure("brainFile", `read ${brainFile}`)));

  return Option.some(
    yield* decodeBrainFile(text).pipe(
      Effect.mapError(
        () =>
          new ConfigError({
            message: `BrainConfig could not read ${brainFile}: it is not a valid brain file. Fix it or move it aside; a fresh one gets a new brain id.`,
            reason: "unreadable_brain_file",
            setting: "brainFile",
          })
      )
    )
  );
});

export const writeBrainFile = Effect.fn("BrainConfig.writeBrainFile")(
  function* (dataDir: string, file: BrainFile) {
    const fs = yield* FileSystem.FileSystem;
    const { brainFile } = brainPathsOf(dataDir);
    const staged = `${brainFile}.next`;
    const text = yield* encodeBrainFile(file).pipe(
      Effect.mapError(() =>
        invalid("brainFile", "BrainConfig could not encode the brain file.")
      )
    );

    yield* fs
      .writeFileString(staged, `${text}\n`, { mode: 0o600 })
      .pipe(Effect.mapError(ioFailure("brainFile", `write ${staged}`)));
    yield* fs
      .rename(staged, brainFile)
      .pipe(Effect.mapError(ioFailure("brainFile", `replace ${brainFile}`)));
  }
);

export const initBrainDataDir = Effect.fn("BrainConfig.initBrainDataDir")(
  function* (options: InitBrainOptions) {
    const fs = yield* FileSystem.FileSystem;

    yield* fs
      .makeDirectory(options.dataDir, { recursive: true, mode: 0o700 })
      .pipe(Effect.mapError(ioFailure("dataDir", `create ${options.dataDir}`)));
    yield* fs
      .chmod(options.dataDir, 0o700)
      .pipe(
        Effect.mapError(
          ioFailure("dataDir", `make ${options.dataDir} owner-only`)
        )
      );

    const existing = yield* readBrainFile(options.dataDir);

    if (Option.isSome(existing)) {
      return existing.value;
    }

    const file: BrainFile = {
      brainId: yield* freshBrainId,
      ...options.patch,
    };

    yield* writeBrainFile(options.dataDir, file);
    yield* Effect.logInfo("initialised a brain data directory").pipe(
      Effect.annotateLogs({
        event: "brain_initialised",
        brainId: file.brainId,
        dataDir: options.dataDir,
      })
    );

    return file;
  }
);

const optionalString = (name: string) =>
  Config.option(Config.String(name)).pipe(
    Config.map(Option.filter((value: string) => value.trim().length > 0))
  );

const optionalBoolean = (name: string) => Config.option(Config.Boolean(name));

const envPatchConfig = Config.all({
  name: optionalString("CAIRN_BRAIN_NAME"),
  listenHost: optionalString("CAIRN_LISTEN_HOST"),
  port: Config.option(Config.Int("CAIRN_PORT")),
  authMode: Config.option(
    Config.Literals(AuthMode.literals, "CAIRN_AUTH_MODE")
  ),
  publicUrl: optionalString("CAIRN_PUBLIC_URL"),
  allowedOrigins: optionalString("CAIRN_ALLOWED_ORIGINS"),
  devOrigin: optionalString("CAIRN_ORIGIN"),
  trustedProxyHeader: optionalString("CAIRN_TRUSTED_PROXY_HEADER"),
  trustedProxyUser: optionalString("CAIRN_TRUSTED_PROXY_USER"),
  trustedProxyIps: optionalString("CAIRN_TRUSTED_PROXY_IPS"),
  owner: optionalString("CAIRN_OWNER"),
  backupCopyDir: optionalString("CAIRN_BACKUP_COPY_DIR"),
  webRoot: optionalString("CAIRN_WEB_ROOT"),
  chromiumPath: optionalString("CAIRN_CHROMIUM_PATH"),
  mdns: optionalBoolean("CAIRN_MDNS"),
  allowInsecureLocal: optionalBoolean("CAIRN_ALLOW_INSECURE_LOCAL"),
  idleCompaction: optionalBoolean("CAIRN_IDLE_COMPACTION"),
  autoResumeLimited: optionalBoolean("CAIRN_AUTO_RESUME_LIMITED"),
  dataDir: optionalString("CAIRN_DATA_DIR"),
  version: optionalString("CAIRN_VERSION"),
  home: optionalString("HOME"),
});

const listOf = (text: string): ReadonlyArray<string> =>
  text
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);

export const defaultDataDir = (home: string): string =>
  path.join(home, ".local", "share", "cairn");

export const brainConfigInputFromEnv = Effect.gen(function* () {
  const env = yield* envPatchConfig;
  const origins = [
    ...Option.match(env.allowedOrigins, { onNone: () => [], onSome: listOf }),
    ...Option.toArray(env.devOrigin),
  ];

  return {
    dataDir: Option.getOrElse(env.dataDir, () =>
      defaultDataDir(Option.getOrElse(env.home, () => "."))
    ),
    version: env.version,
    patch: {
      name: env.name.pipe(Option.filter(Schema.is(Title))),
      listenHost: env.listenHost,
      port: env.port,
      authMode: env.authMode,
      publicUrl: env.publicUrl,
      allowedOrigins:
        origins.length === 0 ? Option.none() : Option.some(origins),
      trustedProxyHeader: env.trustedProxyHeader,
      trustedProxyUser: env.trustedProxyUser,
      trustedProxyIps: Option.map(env.trustedProxyIps, listOf),
      owner: env.owner,
      backupCopyDir: env.backupCopyDir,
      webRoot: env.webRoot,
      chromiumPath: env.chromiumPath,
      mdns: env.mdns,
      allowInsecureLocal: env.allowInsecureLocal,
      idleCompaction: env.idleCompaction,
      autoResumeLimited: env.autoResumeLimited,
      hands: Option.none(),
    },
  } satisfies BrainConfigInput;
}).pipe(
  Effect.mapError(
    (failure) =>
      new ConfigError({
        message: `BrainConfig could not read the environment: ${failure.message}. Fix the CAIRN_* variable it names.`,
        reason: "invalid_value",
        setting: "environment",
      })
  )
);

export class BrainConfig extends Context.Service<
  BrainConfig,
  ResolvedBrainConfig
>()("cairn/server/config/BrainConfig") {
  static readonly layerFrom = (input: BrainConfigInput) =>
    Layer.effect(
      BrainConfig,
      Effect.gen(function* () {
        const file = yield* initBrainDataDir({
          dataDir: input.dataDir,
          patch: EMPTY_PATCH,
        });

        return BrainConfig.of(
          yield* resolveBrainConfig(
            input.dataDir,
            file,
            Option.getOrElse(input.version, () => DEFAULT_VERSION),
            input.patch
          )
        );
      })
    );

  static readonly layer = Layer.unwrap(
    Effect.map(brainConfigInputFromEnv, BrainConfig.layerFrom)
  );
}
