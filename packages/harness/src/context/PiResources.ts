import path from "node:path";

import {
  DefaultPackageManager,
  formatSkillsForPrompt,
  loadSkills,
  parseFrontmatter,
  SettingsManager,
  stripFrontmatter,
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

export const TEMPLATE_FILE_SUFFIX = ".md";

export type SkillHidden = "user_invoked" | "unsendable";

export interface CatalogSkill {
  readonly name: string;
  readonly description: string;
  readonly filePath: string;
  readonly baseDir: string;
  readonly hidden: Option.Option<SkillHidden>;
}

export interface PromptTemplate {
  readonly name: string;
  readonly description: string;
  readonly argumentHint: Option.Option<string>;
  readonly content: string;
  readonly filePath: string;
}

export const TEMPLATE_DESCRIPTION_CHARS = 60;

const stringOf = (value: unknown): Option.Option<string> =>
  typeof value === "string" && value !== ""
    ? Option.some(value)
    : Option.none();

const firstLineOf = (body: string): string => {
  const line = body.split("\n").find((each) => each.trim() !== "") ?? "";

  return line.length > TEMPLATE_DESCRIPTION_CHARS
    ? `${line.slice(0, TEMPLATE_DESCRIPTION_CHARS)}...`
    : line;
};

export interface ResourceRead {
  readonly skills: ReadonlyArray<CatalogSkill>;
  skillsPromptWithout(disabledSkills: ReadonlyArray<string>): string;
  readonly templates: ReadonlyArray<PromptTemplate>;
  readonly problems: ReadonlyArray<string>;
}

export const NO_RESOURCES: ResourceRead = {
  skills: [],
  skillsPromptWithout: () => "",
  templates: [],
  problems: [],
};

export interface PiResources {
  read(agentDir: string, cwd: string): Effect.Effect<ResourceRead>;
  skillBody(skill: CatalogSkill): Effect.Effect<Option.Option<string>>;
}

interface TemplateRead {
  readonly templates: ReadonlyArray<PromptTemplate>;
  readonly problems: ReadonlyArray<string>;
}

const NO_TEMPLATES: TemplateRead = { templates: [], problems: [] };

const mergedTemplates = (reads: ReadonlyArray<TemplateRead>): TemplateRead => {
  const named = new Map<string, PromptTemplate>();
  const problems = reads.flatMap((read) => read.problems);

  for (const template of reads.flatMap((read) => read.templates)) {
    const winner = named.get(template.name);

    if (winner === undefined) {
      named.set(template.name, template);
    } else {
      problems.push(
        `prompt template /${template.name}: ${winner.filePath} is used, not ${template.filePath}`
      );
    }
  }

  return { templates: [...named.values()], problems };
};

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

export const makePiResources = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;

  const textOf = (target: string) => Effect.option(fs.readFileString(target));

  const typeOf = (target: string) =>
    Effect.map(
      Effect.option(fs.stat(target)),
      Option.map((info) => info.type)
    );

  const exists = (target: string) => Effect.map(typeOf(target), Option.isSome);

  const templateOf = Effect.fnUntraced(function* (file: string) {
    const out = (reason: string): TemplateRead => ({
      templates: [],
      problems: [`prompt template ${file} ${reason}`],
    });

    const raw = yield* textOf(file);

    if (Option.isNone(raw)) {
      return out("could not be read");
    }

    return yield* Effect.try({
      try: () => parseFrontmatter(raw.value),
      catch: errorText,
    }).pipe(
      Effect.match({
        onFailure: (message) => out(`could not be parsed: ${message}`),
        onSuccess: ({ frontmatter, body }): TemplateRead => ({
          templates: [
            {
              name: path.basename(file, TEMPLATE_FILE_SUFFIX),
              description: Option.getOrElse(
                stringOf(frontmatter.description),
                () => firstLineOf(body)
              ),
              argumentHint: stringOf(frontmatter["argument-hint"]),
              content: body,
              filePath: file,
            },
          ],
          problems: [],
        }),
      })
    );
  });

  const templateFileOf = Effect.fnUntraced(function* (file: string) {
    return file.endsWith(TEMPLATE_FILE_SUFFIX) &&
      Option.contains(yield* typeOf(file), "File")
      ? yield* templateOf(file)
      : NO_TEMPLATES;
  });

  const templatesAt = Effect.fnUntraced(function* (target: string) {
    if (!Option.contains(yield* typeOf(target), "Directory")) {
      return yield* templateFileOf(target);
    }

    const names = yield* fs
      .readDirectory(target)
      .pipe(Effect.orElseSucceed((): Array<string> => []));

    return mergedTemplates(
      yield* Effect.forEach(names, (name) =>
        templateFileOf(path.join(target, name))
      )
    );
  });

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
          `pi's ${error.scope} ${SETTINGS_FILE_NAME} could not be read, so its skill and prompt settings are not applied`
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

    const templates = mergedTemplates(
      yield* Effect.forEach(
        paths.prompts.filter((resource) => resource.enabled),
        (resource) => templatesAt(path.resolve(cwd, resource.path))
      )
    );

    return { loaded, unread, templates };
  });

  const read = Effect.fn("PiResources.read")(function* (
    agentDir: string,
    cwd: string
  ) {
    return yield* resolved(agentDir, path.resolve(cwd)).pipe(
      Effect.match({
        onFailure: (message): ResourceRead => ({
          ...NO_RESOURCES,
          problems: [
            `pi's skills and prompt templates could not be resolved: ${message}`,
          ],
        }),
        onSuccess: ({ loaded, unread, templates }): ResourceRead => {
          const skills = loaded.skills.map((skill) => ({
            name: skill.name,
            description: skill.description,
            filePath: skill.filePath,
            baseDir: skill.baseDir,
            hidden: hiddenOf(skill),
          }));

          return {
            skills,
            skillsPromptWithout: (disabledSkills) =>
              formatSkillsForPrompt(
                loaded.skills.filter(
                  (skill) =>
                    Option.isNone(hiddenOf(skill)) &&
                    !disabledSkills.includes(skill.name)
                ),
                "bash"
              ).trim(),
            templates: templates.templates,
            problems: [
              ...unread,
              ...loaded.diagnostics.map(diagnosticText),
              ...templates.problems,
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

  const skillBody = Effect.fn("PiResources.skillBody")(function* (
    skill: CatalogSkill
  ) {
    return Option.map(yield* textOf(skill.filePath), (raw) =>
      stripFrontmatter(raw).trim()
    );
  });

  return { read, skillBody } satisfies PiResources;
});
