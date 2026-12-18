import { homedir } from "node:os";
import path from "node:path";

import { isReadOnlyMode } from "@cairn/domain/Types";
import type { Context as ChordContext } from "@earendil-works/chord/context";
import type { Extension, PromptInput } from "@earendil-works/pi-durable";
import { defineExtension, LiveDoc, section } from "@earendil-works/pi-durable";
import { Context, Effect, FileSystem, Option } from "effect";

import { durableRunner } from "../pi/Durable.ts";
import { readThreadBinding } from "../pi/ThreadDoc.ts";
import { isProjectThread } from "../tools/RoleGate.ts";
import {
  makePiResources,
  NO_RESOURCES,
  PROJECT_CONFIG_DIR,
} from "./PiResources.ts";
import { refusedPhrases } from "./PromptSafety.ts";
import {
  READ_ONLY_SECTION,
  readOnlyPromptText,
  ROLE_SECTION,
  rolePromptOf,
} from "./RolePrompt.ts";

export const CONTEXT_EXTENSION = "cairn.context";

export const PROJECT_CONTEXT_SECTION = "project_context";

export const ADDENDUM_SECTION = "addendum";

export const PREAMBLE_SECTION = "preamble";

export const SKILLS_SECTION = "skills";

export const CWD_SECTION = "cwd";

export const INSTRUCTION_FILE_NAMES = [
  "AGENTS.override.md",
  "AGENTS.md",
  "AGENTS.MD",
  "CLAUDE.md",
  "CLAUDE.MD",
] as const;

export const APPEND_FILE_NAME = "APPEND_SYSTEM.md";

export const SYSTEM_FILE_NAME = "SYSTEM.md";

export const MAX_INSTRUCTION_CHARS = 64_000;

const MAX_INSTRUCTION_BYTES = BigInt(MAX_INSTRUCTION_CHARS * 4);

const MAX_PINS = 1024;

const GIT_DIR_PREFIX = "gitdir: ";

export const AGENT_DIR_ENV = "PI_CODING_AGENT_DIR";

export const agentDirOf = (
  env: Readonly<Record<string, string | undefined>>
): string => {
  const named = env[AGENT_DIR_ENV];

  if (named === undefined || named === "") {
    return path.join(homedir(), ".pi", "agent");
  }

  if (named === "~") {
    return homedir();
  }

  return named.startsWith("~/") ? path.join(homedir(), named.slice(2)) : named;
};

export class AgentDir extends Context.Reference<Option.Option<string>>(
  "cairn/harness/context/ContextSections/AgentDir",
  { defaultValue: () => Option.none() }
) {}

export type InstructionSource = "system" | "agent" | "workspace" | "append";

export interface InstructionFile {
  readonly source: InstructionSource;
  readonly path: string;
  readonly text: Option.Option<string>;
  readonly reason: Option.Option<string>;
}

export interface ContextRead {
  readonly files: ReadonlyArray<InstructionFile>;
  readonly preamble: string;
  readonly projectContext: string;
  readonly addendum: string;
  readonly skills: string;
  readonly problems: ReadonlyArray<string>;
}

export const projectContextText = (
  files: ReadonlyArray<InstructionFile>
): string => {
  const added = files.flatMap((file) =>
    Option.match(file.text, {
      onNone: () => [],
      onSome: (text) => [{ path: file.path, text }],
    })
  );

  if (added.length === 0) {
    return "";
  }

  return [
    "Project-specific instructions and guidelines:",
    ...added.map(
      ({ path: file, text }) =>
        `<project_instructions path="${file}">\n${text}\n</project_instructions>`
    ),
  ].join("\n\n");
};

const textOfFiles = (files: ReadonlyArray<InstructionFile>): string =>
  files.flatMap((file) => Option.toArray(file.text)).join("");

const isWithin = (parent: string, child: string): boolean => {
  const rel = path.relative(parent, child);

  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
};

const ancestorsOf = (start: string): ReadonlyArray<string> => {
  const dirs = [start];
  let dir = start;

  while (path.dirname(dir) !== dir) {
    dir = path.dirname(dir);
    dirs.unshift(dir);
  }

  return dirs;
};

interface GitPaths {
  readonly repoDir: string;
  readonly commonGitDir: string;
}

export interface ContextReader {
  read(
    cwd: Option.Option<string>,
    disabledSkills: ReadonlyArray<string>
  ): Effect.Effect<ContextRead>;
}

export const makeContextReader = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const agentDir = yield* AgentDir;
  const resources = yield* makePiResources;

  const typeOf = (target: string) =>
    Effect.map(
      Effect.option(fs.stat(target)),
      Option.map((info) => info.type)
    );

  const isFile = (target: string) =>
    Effect.map(typeOf(target), (kind) => Option.contains(kind, "File"));

  const exists = (target: string) => Effect.map(typeOf(target), Option.isSome);

  const textOf = (target: string) => Effect.option(fs.readFileString(target));

  const realOf = (target: string) =>
    fs.realPath(target).pipe(Effect.orElseSucceed(() => target));

  const firstOf = Effect.fnUntraced(function* (
    candidates: ReadonlyArray<string>
  ) {
    for (const file of candidates) {
      if (yield* exists(file)) {
        return Option.some(file);
      }
    }

    return Option.none<string>();
  });

  const configFileOf = (cwd: Option.Option<string>, name: string) =>
    firstOf([
      ...Option.toArray(
        Option.map(cwd, (dir) => path.join(dir, PROJECT_CONFIG_DIR, name))
      ),
      ...Option.toArray(Option.map(agentDir, (dir) => path.join(dir, name))),
    ]);

  const fileIn = Effect.fnUntraced(function* (dir: string) {
    for (const name of INSTRUCTION_FILE_NAMES) {
      const file = path.join(dir, name);

      if (yield* isFile(file)) {
        return Option.some(file);
      }
    }

    return Option.none<string>();
  });

  const linkedGitPaths = Effect.fnUntraced(function* (
    dir: string,
    gitFile: string
  ) {
    const content = Option.getOrElse(yield* textOf(gitFile), () => "").trim();

    if (!content.startsWith(GIT_DIR_PREFIX)) {
      return Option.none<Option.Option<GitPaths>>();
    }

    const gitDir = path.resolve(dir, content.slice(GIT_DIR_PREFIX.length));

    if (!(yield* exists(path.join(gitDir, "HEAD")))) {
      return Option.some(Option.none<GitPaths>());
    }

    const common = yield* textOf(path.join(gitDir, "commondir"));

    return Option.some(
      Option.some<GitPaths>({
        repoDir: dir,
        commonGitDir: Option.match(common, {
          onNone: () => gitDir,
          onSome: (named) => path.resolve(gitDir, named.trim()),
        }),
      })
    );
  });

  const gitPathsIn = Effect.fnUntraced(function* (dir: string) {
    const gitPath = path.join(dir, ".git");
    const kind = yield* typeOf(gitPath);

    if (Option.contains(kind, "File")) {
      return yield* linkedGitPaths(dir, gitPath);
    }

    if (!Option.contains(kind, "Directory")) {
      return Option.none<Option.Option<GitPaths>>();
    }

    return Option.some(
      (yield* exists(path.join(gitPath, "HEAD")))
        ? Option.some<GitPaths>({ repoDir: dir, commonGitDir: gitPath })
        : Option.none<GitPaths>()
    );
  });

  const gitPathsOf = Effect.fnUntraced(function* (cwd: string) {
    for (const dir of ancestorsOf(cwd).toReversed()) {
      const found = yield* gitPathsIn(dir);

      if (Option.isSome(found)) {
        return found.value;
      }
    }

    return Option.none<GitPaths>();
  });

  const shadowedFileOf = Effect.fnUntraced(function* (cwd: string) {
    const git = yield* gitPathsOf(cwd);

    if (Option.isNone(git)) {
      return Option.none<string>();
    }

    const commonGitDir = yield* realOf(git.value.commonGitDir);
    const worktreeRoot = yield* realOf(git.value.repoDir);
    const mainRepoRoot = path.dirname(commonGitDir);

    if (
      !isWithin(mainRepoRoot, worktreeRoot) ||
      worktreeRoot === mainRepoRoot ||
      (yield* realOf(path.join(mainRepoRoot, ".git"))) !== commonGitDir
    ) {
      return Option.none<string>();
    }

    return Option.map(yield* fileIn(worktreeRoot), (file) =>
      path.join(mainRepoRoot, path.basename(file))
    );
  });

  const workspaceFiles = Effect.fnUntraced(function* (cwd: string) {
    const start = path.resolve(cwd);
    const shadowed = yield* shadowedFileOf(start);
    const found: Array<string> = [];

    for (const dir of ancestorsOf(start)) {
      const file = yield* fileIn(dir);

      if (Option.isNone(file)) {
        continue;
      }

      const placed = path.join(yield* realOf(dir), path.basename(file.value));

      if (!Option.contains(shadowed, placed)) {
        found.push(file.value);
      }
    }

    return found;
  });

  const decide = Effect.fnUntraced(function* (
    source: InstructionSource,
    file: string
  ) {
    const out = (reason: string): InstructionFile => ({
      source,
      path: file,
      text: Option.none(),
      reason: Option.some(reason),
    });

    const tooLong = `it is over ${String(MAX_INSTRUCTION_CHARS)} characters`;
    const info = yield* Effect.option(fs.stat(file));

    if (Option.isNone(info) || info.value.type !== "File") {
      return out("it is not a regular file");
    }

    if (info.value.size > MAX_INSTRUCTION_BYTES) {
      return out(tooLong);
    }

    const read = yield* textOf(file);

    if (Option.isNone(read)) {
      return out("it could not be read");
    }

    const text = read.value.replace(/^﻿/u, "");
    const refused = refusedPhrases(text);

    if (refused.length > 0) {
      return out(
        `it carries text the Claude bridge refuses (${refused.join(", ")})`
      );
    }

    if (text.length > MAX_INSTRUCTION_CHARS) {
      return out(tooLong);
    }

    if (text.trim() === "") {
      return out("it is empty");
    }

    return {
      source,
      path: file,
      text: Option.some(text),
      reason: Option.none(),
    } satisfies InstructionFile;
  });

  const read = Effect.fn("ContextSections.read")(function* (
    cwd: Option.Option<string>,
    disabledSkills: ReadonlyArray<string>
  ) {
    const agentFile = Option.isSome(agentDir)
      ? yield* fileIn(agentDir.value)
      : Option.none<string>();

    const systemFile = yield* configFileOf(cwd, SYSTEM_FILE_NAME);
    const appendFile = yield* configFileOf(cwd, APPEND_FILE_NAME);

    const inWorkspace = Option.isSome(cwd)
      ? yield* workspaceFiles(cwd.value)
      : [];

    const system = yield* Effect.forEach(Option.toArray(systemFile), (file) =>
      decide("system", file)
    );

    const agent = yield* Effect.forEach(Option.toArray(agentFile), (file) =>
      decide("agent", file)
    );

    const workspace = yield* Effect.forEach(
      inWorkspace.filter((file) => !Option.contains(agentFile, file)),
      (file) => decide("workspace", file)
    );

    const append = yield* Effect.forEach(Option.toArray(appendFile), (file) =>
      decide("append", file)
    );

    const skills =
      Option.isSome(agentDir) && Option.isSome(cwd)
        ? yield* resources.read(agentDir.value, cwd.value)
        : NO_RESOURCES;

    return {
      files: [...system, ...agent, ...workspace, ...append],
      preamble: textOfFiles(system),
      projectContext: projectContextText([...agent, ...workspace]),
      addendum: textOfFiles(append),
      skills: skills.skillsPromptWithout(disabledSkills),
      problems: skills.problems,
    } satisfies ContextRead;
  });

  return { read } satisfies ContextReader;
});

const roleTextOf = async (
  input: PromptInput,
  context: ChordContext
): Promise<string | undefined> =>
  Option.getOrUndefined(
    rolePromptOf(
      await readThreadBinding(input.read, input.conversationId, context)
    )
  );

const readOnlyTextOf = async (
  input: PromptInput,
  context: ChordContext
): Promise<string | undefined> => {
  const binding = await readThreadBinding(
    input.read,
    input.conversationId,
    context
  );

  return isReadOnlyMode(binding.permissions.mode)
    ? readOnlyPromptText(binding.role)
    : undefined;
};

const runKeyOf = async (
  input: PromptInput,
  context: ChordContext
): Promise<string> => {
  const live = await input.read.snapshot(
    LiveDoc,
    input.conversationId,
    context
  );

  const run = live?.run === undefined ? "idle" : String(live.run.taskId);

  return `${run}\0${input.agent.cwd ?? ""}`;
};

export const contextExtension: Effect.Effect<
  Extension,
  never,
  FileSystem.FileSystem
> = Effect.gen(function* () {
  const reader = yield* makeContextReader;
  const runner = yield* durableRunner;
  const pins = new Map<number, { key: string; value: ContextRead }>();
  const logged = new Set<string>();

  const report = Effect.fnUntraced(function* (
    cwd: Option.Option<string>,
    disabledSkills: ReadonlyArray<string>
  ) {
    const context = yield* reader.read(cwd, disabledSkills);

    for (const file of context.files) {
      const key = `${file.path}\0${Option.getOrElse(file.reason, () => "")}`;

      if (Option.isNone(file.reason) || logged.has(key)) {
        continue;
      }

      logged.add(key);

      yield* Effect.logWarning("an instruction file was left out").pipe(
        Effect.annotateLogs({ path: file.path, reason: file.reason.value })
      );
    }

    for (const problem of context.problems) {
      if (logged.has(problem)) {
        continue;
      }

      logged.add(problem);

      yield* Effect.logWarning("a skill has a problem").pipe(
        Effect.annotateLogs({ problem })
      );
    }

    return context;
  });

  const pinned = async (
    input: PromptInput,
    chord: ChordContext
  ): Promise<ContextRead> => {
    const key = await runKeyOf(input, chord);
    const held = pins.get(input.conversationId);

    if (held?.key === key) {
      return held.value;
    }

    const { disabledSkills } = await readThreadBinding(
      input.read,
      input.conversationId,
      chord
    );
    const value = await runner.run(
      report(Option.fromNullishOr(input.agent.cwd), disabledSkills),
      chord
    );

    pins.delete(input.conversationId);
    pins.set(input.conversationId, { key, value });

    for (const oldest of pins.keys()) {
      if (pins.size <= MAX_PINS) {
        break;
      }

      pins.delete(oldest);
    }

    return value;
  };

  const skillsFor = async (
    input: PromptInput,
    chord: ChordContext
  ): Promise<string> => {
    const { role } = await readThreadBinding(
      input.read,
      input.conversationId,
      chord
    );

    if (isProjectThread(role)) {
      return "";
    }

    const { skills } = await pinned(input, chord);

    return skills;
  };

  const sectionOf = (
    key: string,
    pick: (context: ContextRead) => string,
    tag = true
  ) =>
    section(
      key,
      async (input, chord) => {
        const text = pick(await pinned(input, chord));

        return text === "" ? undefined : text;
      },
      { tag }
    );

  return defineExtension({
    name: CONTEXT_EXTENSION,
    sections: [
      sectionOf(PREAMBLE_SECTION, (context) => context.preamble, false),
      section(ROLE_SECTION, roleTextOf),
      section(READ_ONLY_SECTION, readOnlyTextOf),
      sectionOf(ADDENDUM_SECTION, (context) => context.addendum),
      sectionOf(PROJECT_CONTEXT_SECTION, (context) => context.projectContext),
      section(
        SKILLS_SECTION,
        async (input, chord) => {
          const skills = await skillsFor(input, chord);

          return skills === "" ? undefined : skills;
        },
        { tag: true }
      ),
      section(CWD_SECTION, (input) => input.agent.cwd?.replaceAll("\\", "/")),
    ],
  });
});
