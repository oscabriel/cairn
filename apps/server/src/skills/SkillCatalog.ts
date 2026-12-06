import { existsSync, readdirSync, realpathSync, statSync } from "node:fs";
import path from "node:path";

import type * as PiCodingAgent from "@earendil-works/pi-coding-agent";
import { Context, Effect, Layer, Option, Order, Schema } from "effect";

import { errorText } from "../brain/Durable.ts";
import { homeDirectory } from "../Config.ts";
import { PiConfig } from "../models/PiConfig.ts";
import type { PiSnapshot } from "../models/PiConfig.ts";
import { gitRootOf } from "./GitRoot.ts";
import { isRefused } from "./PromptSafety.ts";

export class SkillCatalogError extends Schema.TaggedError<SkillCatalogError>()(
  "SkillCatalogError",
  {
    message: Schema.String,
    cause: Schema.Defect(),
  }
) {}

export type SkillHidden = "user_invoked" | "unsendable";

export interface CatalogSkill {
  readonly name: string;
  readonly description: string;
  readonly filePath: string;
  readonly baseDir: string;
  readonly source: "project" | "user";
  readonly hidden: Option.Option<SkillHidden>;
}

export interface SkillView {
  readonly cwd: Option.Option<string>;
  readonly skills: ReadonlyArray<CatalogSkill>;
  readonly prompt: string;
  readonly problems: ReadonlyArray<string>;
}

type PiSkills = Pick<
  typeof PiCodingAgent,
  "loadSkills" | "formatSkillsForPrompt"
>;

type PiSkill = PiCodingAgent.Skill;

interface UserSkillSource {
  current(): Option.Option<PiSnapshot>;
  readonly refresh: Effect.Effect<void>;
  readonly reload: Effect.Effect<void>;
}

interface CatalogOptions {
  readonly pi: PiSkills;
  readonly user: UserSkillSource;
  readonly home: string;
}

const MAX_VIEWS = 256;

const realpathOf = (file: string): string => {
  try {
    return realpathSync(file);
  } catch {
    return file;
  }
};

const stamp = (file: string): string => {
  const stat = statSync(file, { throwIfNoEntry: false });

  return stat === undefined
    ? "-"
    : `${String(stat.mtimeMs)}:${String(stat.size)}`;
};

export const projectSkillRoots = (
  cwd: string,
  home: string
): ReadonlyArray<string> => {
  const start = path.resolve(cwd);
  const stop = gitRootOf(start);
  const userRoot = path.resolve(home, ".agents", "skills");
  const roots: Array<string> = [];
  let dir = start;

  for (;;) {
    const root = path.join(dir, ".agents", "skills");

    if (root !== userRoot) {
      roots.push(root);
    }

    const parent = path.dirname(dir);

    if (Option.contains(stop, dir) || parent === dir) {
      return roots;
    }

    dir = parent;
  }
};

const skillDirsUnder = (root: string): ReadonlyArray<string> => {
  if (!existsSync(root)) {
    return [];
  }

  return readdirSync(root, { withFileTypes: true })
    .filter(
      (entry) =>
        !entry.name.startsWith(".") &&
        entry.name !== "node_modules" &&
        (entry.isDirectory() ||
          (entry.isSymbolicLink() &&
            statSync(path.join(root, entry.name), {
              throwIfNoEntry: false,
            })?.isDirectory() === true))
    )
    .map((entry) => path.join(root, entry.name))
    .toSorted();
};

const projectInputs = (cwd: Option.Option<string>, home: string) => {
  const roots = Option.match(cwd, {
    onNone: () => [],
    onSome: (dir) => projectSkillRoots(dir, home),
  });

  return { roots, dirs: roots.flatMap(skillDirsUnder) };
};

interface Loaded {
  readonly skill: PiSkill;
  readonly source: "project" | "user";
}

const byName = Order.mapInput(
  Order.String,
  (loaded: Loaded) => loaded.skill.name
);

const diagnosticText = (
  diagnostic: PiCodingAgent.LoadSkillsResult["diagnostics"][number]
) =>
  `skill ${diagnostic.type}: ${diagnostic.message}${diagnostic.path === undefined ? "" : ` (${diagnostic.path})`}`;

interface Cached {
  readonly view: SkillView;
  readonly fingerprint: string;
}

interface UserPart {
  readonly snapshot: Option.Option<PiSnapshot>;
  readonly fingerprint: string;
  readonly loaded: ReadonlyArray<Loaded>;
  readonly problems: ReadonlyArray<string>;
}

const userFingerprint = (snapshot: Option.Option<PiSnapshot>) =>
  Option.match(snapshot, {
    onNone: () => "none",
    onSome: (resolved) =>
      [
        resolved.fingerprint,
        ...resolved.skills.map((skill) => `${skill.path}=${stamp(skill.path)}`),
      ].join("\n"),
  });

const keyOf = (cwd: Option.Option<string>) =>
  Option.match(cwd, { onNone: () => "", onSome: (dir) => path.resolve(dir) });

const hiddenOf = (
  skill: PiSkill,
  refused: boolean
): Option.Option<SkillHidden> => {
  if (skill.disableModelInvocation) {
    return Option.some("user_invoked");
  }

  return refused ? Option.some("unsendable") : Option.none();
};

const makeCatalog = (options: CatalogOptions) => {
  const { pi, user, home } = options;
  const views = new Map<string, Cached>();
  let userPart: UserPart | undefined;

  const loadUser = (): UserPart => {
    const snapshot = user.current();
    const fingerprint = userFingerprint(snapshot);

    if (userPart?.fingerprint === fingerprint) {
      return userPart;
    }

    const loaded = Option.match(snapshot, {
      onNone: () => ({ skills: [], diagnostics: [] }),
      onSome: (resolved) =>
        pi.loadSkills({
          cwd: resolved.agentDir,
          agentDir: resolved.agentDir,
          skillPaths: resolved.skills.map((skill) => skill.path),
          includeDefaults: false,
        }),
    });

    userPart = {
      snapshot,
      fingerprint,
      loaded: loaded.skills.map((skill) => ({ skill, source: "user" })),
      problems: loaded.diagnostics.map(diagnosticText),
    };

    return userPart;
  };

  const projectFingerprint = (cwd: Option.Option<string>) => {
    const { roots, dirs } = projectInputs(cwd, home);

    return [
      ...roots.map((root) => `${root}=${stamp(root)}`),
      ...dirs.flatMap((dir) => [
        `${dir}=${stamp(dir)}`,
        `${dir}/SKILL.md=${stamp(path.join(dir, "SKILL.md"))}`,
      ]),
    ].join("\n");
  };

  const build = (cwd: Option.Option<string>): SkillView => {
    const users = loadUser();
    const { dirs } = projectInputs(cwd, home);

    const project =
      dirs.length === 0
        ? { skills: [], diagnostics: [] }
        : pi.loadSkills({
            cwd: Option.getOrElse(cwd, () => home),
            agentDir: Option.getOrElse(cwd, () => home),
            skillPaths: [...dirs],
            includeDefaults: false,
          });

    const problems = [
      ...project.diagnostics.map(diagnosticText),
      ...users.problems,
    ];

    const winners = new Map<string, Loaded>();
    const seen = new Set<string>();

    const candidates: ReadonlyArray<Loaded> = [
      ...project.skills.map((skill): Loaded => ({ skill, source: "project" })),
      ...users.loaded,
    ];

    for (const candidate of candidates) {
      const real = realpathOf(candidate.skill.filePath);

      if (seen.has(real)) {
        continue;
      }

      const winner = winners.get(candidate.skill.name);

      if (winner !== undefined) {
        if (winner.source !== candidate.source) {
          problems.push(
            `skill ${candidate.skill.name}: the ${winner.source} skill ${winner.skill.filePath} is used, not ${candidate.skill.filePath}`
          );
        }

        continue;
      }

      seen.add(real);
      winners.set(candidate.skill.name, candidate);
    }

    const sorted = [...winners.values()].toSorted(byName);

    const listed = sorted.map(({ skill, source }) => {
      const refused = isRefused(skill.name, skill.description, skill.filePath);

      if (refused) {
        problems.push(
          `skill ${skill.name} is left out of the prompt: its name, description or path carries text the Claude bridge refuses`
        );
      }

      const hidden = hiddenOf(skill, refused);

      const entry: CatalogSkill = {
        name: skill.name,
        description: skill.description,
        filePath: skill.filePath,
        baseDir: skill.baseDir,
        source,
        hidden,
      };

      return { skill, entry };
    });

    const visible = listed.flatMap(({ skill, entry }) =>
      Option.isNone(entry.hidden) ? [skill] : []
    );

    return {
      cwd,
      skills: listed.map(({ entry }) => entry),
      prompt: pi.formatSkillsForPrompt(visible, "read").trim(),
      problems,
    };
  };

  const fingerprintOf = (cwd: Option.Option<string>) =>
    `${userFingerprint(user.current())}\n--\n${projectFingerprint(cwd)}`;

  const store = (key: string, cached: Cached) => {
    views.delete(key);
    views.set(key, cached);

    if (views.size > MAX_VIEWS) {
      const [oldest] = views.keys();

      if (oldest !== undefined) {
        views.delete(oldest);
      }
    }

    return cached.view;
  };

  const rebuild = (cwd: Option.Option<string>) => {
    const fingerprint = fingerprintOf(cwd);

    return store(keyOf(cwd), { view: build(cwd), fingerprint });
  };

  const view = (cwd: Option.Option<string>): SkillView =>
    views.get(keyOf(cwd))?.view ?? rebuild(cwd);

  const refresh = (cwd: Option.Option<string>): SkillView => {
    const cached = views.get(keyOf(cwd));

    if (cached !== undefined && cached.fingerprint === fingerprintOf(cwd)) {
      return cached.view;
    }

    return rebuild(cwd);
  };

  const forget = () => {
    views.clear();
    userPart = undefined;
  };

  return { view, refresh, forget };
};

const makeProblemLog = () => {
  const logged = new Set<string>();

  return (view: SkillView) =>
    Effect.forEach(
      view.problems.filter((problem) => !logged.has(problem)),
      (problem) =>
        Effect.sync(() => logged.add(problem)).pipe(
          Effect.andThen(
            Effect.logWarning("skill catalog").pipe(
              Effect.annotateLogs({ event: "skill_problem", problem })
            )
          )
        ),
      { discard: true }
    );
};

const loadPiSkills = Effect.tryPromise({
  try: async (): Promise<PiSkills> => {
    const pi = await import("@earendil-works/pi-coding-agent");

    return {
      loadSkills: pi.loadSkills,
      formatSkillsForPrompt: pi.formatSkillsForPrompt,
    };
  },
  catch: (cause) =>
    new SkillCatalogError({
      message: `SkillCatalog could not load @earendil-works/pi-coding-agent: ${errorText(cause)}. Reinstall the brain's dependencies (pnpm install --frozen-lockfile).`,
      cause,
    }),
});

export interface SkillViews {
  view(cwd: Option.Option<string>): SkillView;
  refresh(cwd: Option.Option<string>): SkillView;
  refreshForTurn(cwd: Option.Option<string>): Effect.Effect<SkillView>;
  reload(cwd: Option.Option<string>): Effect.Effect<SkillView>;
}

const emptyView = (cwd: Option.Option<string>): SkillView => ({
  cwd,
  skills: [],
  prompt: "",
  problems: [],
});

export class SkillCatalog extends Context.Reference<SkillViews>(
  "cairn/server/skills/SkillCatalog",
  {
    defaultValue: () => ({
      view: emptyView,
      refresh: emptyView,
      refreshForTurn: (cwd) => Effect.succeed(emptyView(cwd)),
      reload: (cwd) => Effect.succeed(emptyView(cwd)),
    }),
  }
) {
  private static readonly make = (user: UserSkillSource, home: string) =>
    Effect.gen(function* () {
      const pi = yield* loadPiSkills;
      const catalog = makeCatalog({ pi, user, home });
      const logProblems = makeProblemLog();

      const refreshForTurn = Effect.fn("SkillCatalog.refreshForTurn")(
        function* (cwd: Option.Option<string>) {
          yield* user.refresh;
          const view = catalog.refresh(cwd);
          yield* logProblems(view);

          return view;
        }
      );

      const reload = Effect.fn("SkillCatalog.reload")(function* (
        cwd: Option.Option<string>
      ) {
        yield* user.reload;
        catalog.forget();
        const view = catalog.view(cwd);
        yield* logProblems(view);

        return view;
      });

      return SkillCatalog.of({
        view: catalog.view,
        refresh: catalog.refresh,
        refreshForTurn,
        reload,
      });
    });

  static readonly layerNoDeps = Layer.effect(
    SkillCatalog,
    Effect.gen(function* () {
      const pi = yield* PiConfig;

      return yield* SkillCatalog.make(
        {
          current: () => Option.some(pi.current()),
          refresh: Effect.asVoid(pi.refresh),
          reload: Effect.asVoid(pi.reload),
        },
        yield* homeDirectory
      );
    })
  );

  static readonly layer = SkillCatalog.layerNoDeps.pipe(
    Layer.provide(PiConfig.layer)
  );

  static readonly layerProjectOnly = (home: string) =>
    Layer.effect(
      SkillCatalog,
      SkillCatalog.make(
        {
          current: () => Option.none(),
          refresh: Effect.void,
          reload: Effect.void,
        },
        home
      )
    );
}
