import path from "node:path";

import {
  DefaultPackageManager,
  formatSkillsForPrompt,
  loadSkills,
  SettingsManager,
} from "@earendil-works/pi-coding-agent";
import type {
  LoadSkillsResult,
  ResolvedResource,
  Skill,
} from "@earendil-works/pi-coding-agent";
import { Effect, FileSystem, Option } from "effect";

import { errorText } from "../pi/Durable.ts";
import { refusedPhrases } from "./PromptSafety.ts";

export const PROJECT_CONFIG_DIR = ".pi";

export const SETTINGS_FILE_NAME = "settings.json";

export const SKILL_FILE_NAME = "SKILL.md";

export type SkillHidden = "user_invoked" | "unsendable";

export interface CatalogSkill {
  readonly name: string;
  readonly description: string;
  readonly filePath: string;
  readonly hidden: Option.Option<SkillHidden>;
}

export interface SkillRead {
  readonly skills: ReadonlyArray<CatalogSkill>;
  readonly prompt: string;
  readonly problems: ReadonlyArray<string>;
}

export const NO_SKILLS: SkillRead = { skills: [], prompt: "", problems: [] };

export interface SkillCatalog {
  read(agentDir: string, cwd: string): Effect.Effect<SkillRead>;
}

type SettingsStorage = Parameters<typeof SettingsManager.fromStorage>[0];

const heldSettings = (
  global: Option.Option<string>,
  project: Option.Option<string>
): SettingsStorage => ({
  withLock: (scope, fn) => {
    fn(Option.getOrUndefined(scope === "global" ? global : project));
  },
});

const PACKAGE_MANAGER_COMMANDS = [
  "spawnCommand",
  "spawnCaptureCommand",
  "runCommand",
  "runCommandCapture",
  "runCommandSync",
] as const;

const withoutCommands = (packages: DefaultPackageManager): void => {
  for (const name of PACKAGE_MANAGER_COMMANDS) {
    Reflect.set(packages, name, (command: string) => {
      throw new Error(
        `The brain runs no command for pi's package manager (it asked for ${command}).`
      );
    });
  }
};

const skipMissing = async (): Promise<"skip"> => await Promise.resolve("skip");

const hiddenOf = (skill: Skill): Option.Option<SkillHidden> => {
  if (skill.disableModelInvocation) {
    return Option.some("user_invoked");
  }

  return refusedPhrases(
    [skill.name, skill.description, skill.filePath].join("\n")
  ).length > 0
    ? Option.some("unsendable")
    : Option.none();
};

const diagnosticText = (
  diagnostic: LoadSkillsResult["diagnostics"][number]
): string =>
  `skill ${diagnostic.type}: ${diagnostic.message}${diagnostic.path === undefined ? "" : ` (${diagnostic.path})`}`;

const isAutoOrPackaged = (resource: ResolvedResource): boolean =>
  resource.metadata.source === "auto" || resource.metadata.origin === "package";

export const makeSkillCatalog = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;

  const textOf = (target: string) => Effect.option(fs.readFileString(target));

  const exists = (target: string) =>
    Effect.map(Effect.option(fs.stat(target)), Option.isSome);

  const skillPathOf = Effect.fnUntraced(function* (resource: ResolvedResource) {
    const skillFile = path.join(resource.path, SKILL_FILE_NAME);

    return isAutoOrPackaged(resource) && (yield* exists(skillFile))
      ? skillFile
      : resource.path;
  });

  const resolved = Effect.fnUntraced(function* (agentDir: string, cwd: string) {
    const settings = SettingsManager.fromStorage(
      heldSettings(
        yield* textOf(path.join(agentDir, SETTINGS_FILE_NAME)),
        yield* textOf(path.join(cwd, PROJECT_CONFIG_DIR, SETTINGS_FILE_NAME))
      ),
      { projectTrusted: true }
    );

    const unread = settings
      .drainErrors()
      .map(
        (error) =>
          `pi's ${error.scope} ${SETTINGS_FILE_NAME} could not be read, so its skill settings are not applied`
      );

    const packages = new DefaultPackageManager({
      cwd,
      agentDir,
      settingsManager: settings,
    });

    withoutCommands(packages);

    const paths = yield* Effect.tryPromise({
      try: async () => await packages.resolve(skipMissing),
      catch: errorText,
    });

    const skillPaths = yield* Effect.forEach(
      paths.skills.filter((resource) => resource.enabled),
      skillPathOf
    );

    const loaded = yield* Effect.try({
      try: () =>
        loadSkills({ cwd, agentDir, skillPaths, includeDefaults: false }),
      catch: errorText,
    });

    return { loaded, unread };
  });

  const read = Effect.fn("SkillCatalog.read")(function* (
    agentDir: string,
    cwd: string
  ) {
    return yield* resolved(agentDir, path.resolve(cwd)).pipe(
      Effect.match({
        onFailure: (message): SkillRead => ({
          skills: [],
          prompt: "",
          problems: [`the skills could not be resolved: ${message}`],
        }),
        onSuccess: ({ loaded, unread }): SkillRead => {
          const skills = loaded.skills.map((skill) => ({
            name: skill.name,
            description: skill.description,
            filePath: skill.filePath,
            hidden: hiddenOf(skill),
          }));

          return {
            skills,
            prompt: formatSkillsForPrompt(
              loaded.skills.filter((skill) => Option.isNone(hiddenOf(skill))),
              "bash"
            ).trim(),
            problems: [
              ...unread,
              ...loaded.diagnostics.map(diagnosticText),
              ...skills
                .filter((skill) => Option.contains(skill.hidden, "unsendable"))
                .map(
                  (skill) =>
                    `skill ${skill.name} is left out of the prompt: its name, description or path carries text the Claude bridge refuses (${skill.filePath})`
                ),
            ],
          };
        },
      })
    );
  });

  return { read } satisfies SkillCatalog;
});
