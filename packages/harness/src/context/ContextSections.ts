import { homedir } from "node:os";
import path from "node:path";

import {
  THIRD_PARTY_DOC_PATHS,
  unsendableFindings,
} from "@cairn/bridge/ClaudeGuards";
import type { Context as ChordContext } from "@earendil-works/chord/context";
import type { Extension, PromptInput } from "@earendil-works/pi-durable";
import { defineExtension, LiveDoc, section } from "@earendil-works/pi-durable";
import { Context, Effect, FileSystem, Option } from "effect";

import { durableRunner } from "../pi/Durable.ts";

export const CONTEXT_EXTENSION = "cairn.context";

export const PROJECT_CONTEXT_SECTION = "project_context";

export const ADDENDUM_SECTION = "addendum";

export const INSTRUCTION_FILE_NAMES = [
  "AGENTS.override.md",
  "AGENTS.md",
  "AGENTS.MD",
  "CLAUDE.md",
  "CLAUDE.MD",
] as const;

export const APPEND_FILE_NAME = "APPEND_SYSTEM.md";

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

export type InstructionSource = "agent" | "workspace" | "append";

export interface InstructionFile {
  readonly source: InstructionSource;
  readonly path: string;
  readonly text: Option.Option<string>;
  readonly reason: Option.Option<string>;
}

export interface ContextRead {
  readonly files: ReadonlyArray<InstructionFile>;
  readonly projectContext: string;
  readonly addendum: string;
}

export const refusedPhrases = (text: string): ReadonlyArray<string> => [
  ...unsendableFindings(text),
  ...THIRD_PARTY_DOC_PATHS.filter(
    (docPath) =>
      text.includes(docPath) &&
      !THIRD_PARTY_DOC_PATHS.every((each) => text.includes(each))
  ),
];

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
  read(cwd: Option.Option<string>): Effect.Effect<ContextRead>;
}

export const makeContextReader = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const agentDir = yield* AgentDir;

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
    cwd: Option.Option<string>
  ) {
    const agentFile = Option.isSome(agentDir)
      ? yield* fileIn(agentDir.value)
      : Option.none<string>();

    const appendFile = Option.map(agentDir, (dir) =>
      path.join(dir, APPEND_FILE_NAME)
    );

    const hasAppend =
      Option.isSome(appendFile) && (yield* isFile(appendFile.value));

    const inWorkspace = Option.isSome(cwd)
      ? yield* workspaceFiles(cwd.value)
      : [];

    const agent = yield* Effect.forEach(Option.toArray(agentFile), (file) =>
      decide("agent", file)
    );

    const workspace = yield* Effect.forEach(
      inWorkspace.filter((file) => !Option.contains(agentFile, file)),
      (file) => decide("workspace", file)
    );

    const append = yield* Effect.forEach(
      hasAppend ? Option.toArray(appendFile) : [],
      (file) => decide("append", file)
    );

    return {
      files: [...agent, ...workspace, ...append],
      projectContext: projectContextText([...agent, ...workspace]),
      addendum: append.flatMap((row) => Option.toArray(row.text)).join(""),
    } satisfies ContextRead;
  });

  return { read } satisfies ContextReader;
});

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

  const report = Effect.fnUntraced(function* (cwd: Option.Option<string>) {
    const context = yield* reader.read(cwd);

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

    const value = await runner.run(
      report(Option.fromNullishOr(input.agent.cwd)),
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

  const sectionOf = (key: string, pick: (context: ContextRead) => string) =>
    section(key, async (input, chord) => {
      const text = pick(await pinned(input, chord));

      return text === "" ? undefined : text;
    });

  return defineExtension({
    name: CONTEXT_EXTENSION,
    sections: [
      sectionOf(ADDENDUM_SECTION, (context) => context.addendum),
      sectionOf(PROJECT_CONTEXT_SECTION, (context) => context.projectContext),
    ],
  });
});
