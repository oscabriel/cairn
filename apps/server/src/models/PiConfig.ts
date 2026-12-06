import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import path from "node:path";

import type { ThinkingLevel } from "@cairn/protocol/Models";
import { ThinkingLevel as ThinkingLevelSchema } from "@cairn/protocol/Models";
import type * as PiCodingAgent from "@earendil-works/pi-coding-agent";
import {
  Context,
  DateTime,
  Effect,
  Layer,
  Option,
  Predicate,
  Schema,
  Semaphore,
} from "effect";

import { errorText } from "../brain/Durable.ts";
import { homeDirectory, ServerConfig } from "../Config.ts";

export class PiConfigError extends Schema.TaggedError<PiConfigError>()(
  "PiConfigError",
  {
    message: Schema.String,
    cause: Schema.Defect(),
  }
) {}

export interface PiSkill {
  readonly path: string;
  readonly root: string;
}

export interface PiContextFile {
  readonly source: "agent" | "append";
  readonly path: string;
}

export type PiQueueMode = "all" | "one-at-a-time";

export type PiTransport = "auto" | "sse" | "websocket" | "websocket-cached";

export interface PiCompactionOverride {
  readonly reserveTokens: Option.Option<number>;
  readonly keepRecentTokens: Option.Option<number>;
}

export interface PiRunSettings {
  readonly compaction: {
    readonly enabled: boolean;
    readonly reserveTokens: number;
    readonly keepRecentTokens: number;
    readonly modelOverrides: ReadonlyMap<string, PiCompactionOverride>;
  };
  readonly retry: {
    readonly enabled: boolean;
    readonly maxRetries: number;
    readonly baseDelayMs: number;
    readonly maxAgentDelayMs: number;
  };
  readonly providerRetry: {
    readonly timeoutMs: Option.Option<number>;
    readonly maxRetries: Option.Option<number>;
    readonly maxRetryDelayMs: number;
  };
  readonly steeringMode: PiQueueMode;
  readonly followUpMode: PiQueueMode;
  readonly transport: PiTransport;
}

export interface PiDefaults {
  readonly provider: Option.Option<string>;
  readonly model: Option.Option<string>;
  readonly thinkingLevel: Option.Option<ThinkingLevel>;
}

export interface PiExtensionEntry {
  readonly path: string;
  readonly source: string;
  readonly packageRoot: Option.Option<string>;
  readonly packageName: Option.Option<string>;
  readonly packageVersion: Option.Option<string>;
}

export interface PiSnapshot {
  readonly agentDir: string;
  readonly loaded: boolean;
  readonly loadedAt: DateTime.Utc;
  readonly skills: ReadonlyArray<PiSkill>;
  readonly skillRoots: ReadonlyArray<string>;
  readonly extensions: ReadonlyArray<PiExtensionEntry>;
  readonly missing: ReadonlyArray<string>;
  readonly defaults: PiDefaults;
  readonly run: PiRunSettings;
  readonly contextFiles: ReadonlyArray<PiContextFile>;
  readonly errors: ReadonlyArray<string>;
  readonly fingerprint: string;
}

export interface PiConfigOptions {
  readonly agentDir: string;
  readonly cwd: string;
  readonly home: string;
}

export const CONTEXT_FILE_NAMES = [
  "AGENTS.override.md",
  "AGENTS.md",
  "AGENTS.MD",
  "CLAUDE.md",
  "CLAUDE.MD",
] as const;

export const contextFileIn = (dir: string): Option.Option<string> =>
  Option.fromNullishOr(
    CONTEXT_FILE_NAMES.map((name) => path.join(dir, name)).find((file) => {
      const stat = lstatSync(file, { throwIfNoEntry: false });

      return stat !== undefined && (stat.isFile() || stat.isSymbolicLink());
    })
  );

const isUnder = (file: string, dir: string): boolean => {
  const rel = path.relative(dir, file);

  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
};

const mtimeOf = (file: string): string => {
  const stat = statSync(file, { throwIfNoEntry: false });

  return stat === undefined
    ? "-"
    : `${String(stat.mtimeMs)}:${String(stat.size)}`;
};

const childDirs = (dir: string): ReadonlyArray<string> => {
  if (!existsSync(dir)) {
    return [];
  }

  return readdirSync(dir, { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isDirectory() &&
        !entry.name.startsWith(".") &&
        entry.name !== "node_modules"
    )
    .map((entry) => path.join(dir, entry.name));
};

export const fingerprintOf = (options: PiConfigOptions): string => {
  const { agentDir, home } = options;

  const skillDirs = [
    path.join(agentDir, "skills"),
    path.join(home, ".agents", "skills"),
  ];

  const files = [
    path.join(agentDir, "settings.json"),
    path.join(agentDir, "APPEND_SYSTEM.md"),
    ...CONTEXT_FILE_NAMES.map((name) => path.join(agentDir, name)),
    path.join(agentDir, "npm", "node_modules"),
    path.join(agentDir, "git"),
    ...skillDirs,
    ...skillDirs.flatMap(childDirs),
  ];

  return files.map((file) => `${file}=${mtimeOf(file)}`).join("\n");
};

type SettingsStorage = Parameters<
  typeof PiCodingAgent.SettingsManager.fromStorage
>[0];

type SettingsScope = Parameters<SettingsStorage["withLock"]>[0];

class ReadOnlySettingsStorage implements SettingsStorage {
  readonly settingsPath: string;

  constructor(settingsPath: string) {
    this.settingsPath = settingsPath;
  }

  withLock(
    scope: SettingsScope,
    fn: (current: string | undefined) => string | undefined
  ): void {
    const current =
      scope === "global" && existsSync(this.settingsPath)
        ? readFileSync(this.settingsPath, "utf-8")
        : undefined;

    if (fn(current) !== undefined) {
      throw new Error(
        "PiConfig refused a write to pi's settings.json: Cairn reads pi's settings read-only."
      );
    }
  }
}

const PACKAGE_MANAGER_SPAWNS = [
  "spawnCommand",
  "spawnCaptureCommand",
  "runCommand",
  "runCommandCapture",
  "runCommandSync",
] as const;

const fencePackageManager = (
  packages: PiCodingAgent.DefaultPackageManager
): ReadonlyArray<string> => {
  const absent = PACKAGE_MANAGER_SPAWNS.filter(
    (name) =>
      !(
        Predicate.hasProperty(packages, name) &&
        Predicate.isFunction(packages[name])
      )
  );

  for (const name of PACKAGE_MANAGER_SPAWNS) {
    Reflect.set(packages, name, (command: string) => {
      throw new Error(
        `PiConfig runs no command for pi's package manager (it asked for ${command}).`
      );
    });
  }

  return absent;
};

const isThinkingLevel = Schema.is(ThinkingLevelSchema);

const optionalNumber = (value: number | undefined): Option.Option<number> =>
  Option.fromNullishOr(value);

const runSettingsOf = (
  settings: PiCodingAgent.SettingsManager
): PiRunSettings => {
  const compaction = settings.getCompactionSettings();

  const overrides =
    settings.getGlobalSettings().compaction?.modelOverrides ?? {};

  const retry = settings.getRetrySettings();
  const providerRetry = settings.getProviderRetrySettings();

  return {
    compaction: {
      enabled: compaction.enabled,
      reserveTokens: compaction.reserveTokens,
      keepRecentTokens: compaction.keepRecentTokens,
      modelOverrides: new Map(
        Object.entries(overrides).map(([key, override]) => [
          key,
          {
            reserveTokens: optionalNumber(override.reserveTokens),
            keepRecentTokens: optionalNumber(override.keepRecentTokens),
          },
        ])
      ),
    },
    retry,
    providerRetry: {
      timeoutMs: optionalNumber(providerRetry.timeoutMs),
      maxRetries: optionalNumber(providerRetry.maxRetries),
      maxRetryDelayMs: providerRetry.maxRetryDelayMs,
    },
    steeringMode: settings.getSteeringMode(),
    followUpMode: settings.getFollowUpMode(),
    transport: settings.getTransport(),
  };
};

const ownRootOf = (
  file: string,
  fileIsDir: boolean,
  packageRoot: string | undefined
): string => {
  if (packageRoot !== undefined) {
    return packageRoot;
  }

  if (fileIsDir) {
    return file;
  }

  return path.basename(file) === "SKILL.md"
    ? path.dirname(path.dirname(file))
    : path.dirname(file);
};

interface ResolvedSkills {
  readonly skills: ReadonlyArray<PiSkill>;
  readonly roots: ReadonlyArray<string>;
}

const skillsOf = (
  resolved: ReadonlyArray<PiCodingAgent.ResolvedResource>,
  options: PiConfigOptions
): ResolvedSkills => {
  const agentsSkills = path.join(options.home, ".agents", "skills");
  const agentSkills = path.join(options.agentDir, "skills");
  const candidates: Array<PiSkill> = [];

  for (const resource of resolved) {
    const stat = resource.enabled
      ? statSync(resource.path, { throwIfNoEntry: false })
      : undefined;

    if (stat === undefined) {
      continue;
    }

    const isDir = stat.isDirectory();

    const asSkillFile =
      isDir &&
      existsSync(path.join(resource.path, "SKILL.md")) &&
      (resource.metadata.source === "auto" ||
        resource.metadata.origin === "package");

    const file = asSkillFile
      ? path.join(resource.path, "SKILL.md")
      : resource.path;

    const fileIsDir = isDir && !asSkillFile;

    const userDir = [agentsSkills, agentSkills].find((dir) =>
      isUnder(file, dir)
    );

    const root =
      userDir ?? ownRootOf(file, fileIsDir, resource.metadata.packageRoot);

    candidates.push({ path: file, root: path.resolve(root) });
  }

  const distinct = [...new Set(candidates.map((candidate) => candidate.root))];

  const roots = distinct.filter(
    (root) => !distinct.some((other) => other !== root && isUnder(root, other))
  );

  return {
    skills: candidates.map((candidate) => ({
      path: candidate.path,
      root:
        roots.find((root) => isUnder(candidate.path, root)) ?? candidate.root,
    })),
    roots,
  };
};

const PackageManifest = Schema.Struct({
  name: Schema.String,
  version: Schema.String,
});

const decodeManifest = Schema.decodeUnknownOption(
  Schema.fromJsonString(PackageManifest)
);

const manifestOf = (root: string) => {
  const file = path.join(root, "package.json");

  return existsSync(file)
    ? decodeManifest(readFileSync(file, "utf-8"))
    : Option.none();
};

const extensionsOf = (
  resolved: ReadonlyArray<PiCodingAgent.ResolvedResource>
): ReadonlyArray<PiExtensionEntry> =>
  resolved.flatMap((resource) => {
    if (!resource.enabled) {
      return [];
    }

    const packageRoot = Option.fromNullishOr(resource.metadata.packageRoot);
    const manifest = Option.flatMap(packageRoot, manifestOf);

    return [
      {
        path: resource.path,
        source: resource.metadata.source,
        packageRoot,
        packageName: Option.map(manifest, (found) => found.name),
        packageVersion: Option.map(manifest, (found) => found.version),
      },
    ];
  });

const contextFilesOf = (agentDir: string): ReadonlyArray<PiContextFile> => {
  const agent = contextFileIn(agentDir).pipe(
    Option.map((file): PiContextFile => ({ source: "agent", path: file }))
  );

  const appendPath = path.join(agentDir, "APPEND_SYSTEM.md");

  const append =
    lstatSync(appendPath, { throwIfNoEntry: false }) === undefined
      ? Option.none<PiContextFile>()
      : Option.some<PiContextFile>({ source: "append", path: appendPath });

  return [agent, append].flatMap((file) => Option.toArray(file));
};

const loadPi = Effect.tryPromise({
  try: async () => await import("@earendil-works/pi-coding-agent"),
  catch: (cause) =>
    new PiConfigError({
      message: `PiConfig could not load @earendil-works/pi-coding-agent: ${errorText(cause)}. Reinstall the brain's dependencies (pnpm install --frozen-lockfile).`,
      cause,
    }),
});

const SETTINGS_ERROR_LIMIT = 200;

export const settingsErrorText = (message: string) =>
  message.replaceAll(/".*"/gsu, '"..."').slice(0, SETTINGS_ERROR_LIMIT);

const resolvePiConfig = Effect.fn("PiConfig.resolve")(function* (
  pi: typeof PiCodingAgent,
  options: PiConfigOptions
) {
  const { agentDir, cwd } = options;
  const fingerprint = fingerprintOf(options);
  const errors: Array<string> = [];
  const settingsPath = path.join(agentDir, "settings.json");

  const settings = pi.SettingsManager.fromStorage(
    new ReadOnlySettingsStorage(settingsPath),
    { projectTrusted: false }
  );

  const settingsErrors = settings
    .drainErrors()
    .filter((error) => error.scope === "global");

  for (const error of settingsErrors) {
    errors.push(`${settingsPath}: ${settingsErrorText(error.error.message)}`);
  }

  Reflect.set(settings, "getNpmCommand", () => ["npm"]);

  const packages = new pi.DefaultPackageManager({
    cwd,
    agentDir,
    settingsManager: settings,
  });

  const unfenced = fencePackageManager(packages);

  if (unfenced.length > 0) {
    errors.push(
      `pi's package manager has no ${unfenced.join(", ")}: check PiConfig's fence against this pi version.`
    );
  }

  const missing = new Set<string>();

  const resolved = yield* Effect.tryPromise({
    try: async () =>
      await packages.resolve(async (source) => {
        missing.add(source);

        return await Promise.resolve("skip" as const);
      }),
    catch: (cause) =>
      new PiConfigError({
        message: `Resolving pi's packages failed: ${errorText(cause)}`,
        cause,
      }),
  }).pipe(
    Effect.asSome,
    Effect.catchTag("PiConfigError", (failure) =>
      Effect.sync(() => {
        errors.push(failure.message);

        return Option.none<PiCodingAgent.ResolvedPaths>();
      })
    )
  );

  for (const configured of packages.listConfiguredPackages()) {
    const local =
      configured.source.startsWith(".") || configured.source.startsWith("/");

    if (
      configured.scope === "user" &&
      !local &&
      (configured.installedPath === undefined ||
        !existsSync(configured.installedPath))
    ) {
      missing.add(configured.source);
    }
  }

  const { skills, roots } = skillsOf(
    Option.match(resolved, {
      onNone: () => [],
      onSome: (paths) => paths.skills,
    }),
    options
  );

  const thinking = settings.getDefaultThinkingLevel();

  const snapshot: PiSnapshot = {
    agentDir,
    loaded: settingsErrors.length === 0,
    loadedAt: yield* DateTime.now,
    skills,
    skillRoots: roots,
    extensions: Option.match(resolved, {
      onNone: () => [],
      onSome: (paths) => extensionsOf(paths.extensions),
    }),
    missing: [...missing],
    defaults: {
      provider: Option.fromNullishOr(settings.getDefaultProvider()),
      model: Option.fromNullishOr(settings.getDefaultModel()),
      thinkingLevel: isThinkingLevel(thinking)
        ? Option.some(thinking)
        : Option.none(),
    },
    run: runSettingsOf(settings),
    contextFiles: contextFilesOf(agentDir),
    errors,
    fingerprint,
  };

  return snapshot;
});

export class PiConfig extends Context.Service<
  PiConfig,
  {
    readonly agentDir: string;
    current(): PiSnapshot;
    readonly refresh: Effect.Effect<PiSnapshot>;
    readonly reload: Effect.Effect<PiSnapshot>;
  }
>()("cairn/server/models/PiConfig") {
  static readonly layerWith = (options: PiConfigOptions) =>
    Layer.effect(
      PiConfig,
      Effect.gen(function* () {
        const pi = yield* loadPi;

        const resolveNow = resolvePiConfig(pi, options).pipe(
          Effect.tap((snapshot) =>
            Effect.logInfo("pi config read").pipe(
              Effect.annotateLogs({
                event: "pi_config_read",
                agentDir: snapshot.agentDir,
                skills: snapshot.skills.length,
                missing: snapshot.missing.join(" "),
                errors: snapshot.errors.length,
              })
            )
          ),
          Effect.tap((snapshot) =>
            Effect.forEach(
              snapshot.errors,
              (error) =>
                Effect.logWarning("pi config").pipe(
                  Effect.annotateLogs({ event: "pi_config_problem", error })
                ),
              { discard: true }
            )
          )
        );

        let latest = yield* resolveNow;
        const lock = yield* Semaphore.make(1);

        const publish = (snapshot: PiSnapshot) =>
          Effect.sync(() => {
            latest = snapshot;

            return snapshot;
          });

        const reload = lock
          .withPermits(1)(Effect.flatMap(resolveNow, publish))
          .pipe(Effect.withSpan("PiConfig.reload"));

        const refresh = lock
          .withPermits(1)(
            Effect.suspend(() =>
              fingerprintOf(options) === latest.fingerprint
                ? Effect.succeed(latest)
                : Effect.flatMap(resolveNow, publish)
            )
          )
          .pipe(Effect.withSpan("PiConfig.refresh"));

        return PiConfig.of({
          agentDir: options.agentDir,
          current: () => latest,
          refresh,
          reload,
        });
      })
    );

  static readonly layer = Layer.unwrap(
    Effect.gen(function* () {
      const config = yield* ServerConfig;
      const pi = yield* loadPi;
      const cwd = path.join(config.dataDir, "pi-cwd");

      yield* Effect.sync(() => {
        rmSync(cwd, { recursive: true, force: true });
        mkdirSync(cwd, { recursive: true, mode: 0o700 });
      });

      return PiConfig.layerWith({
        agentDir: path.resolve(pi.getAgentDir()),
        cwd,
        home: yield* homeDirectory,
      });
    })
  );
}
