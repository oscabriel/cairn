import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  realpathSync,
  statSync,
} from "node:fs";
import path from "node:path";

import { Context, Effect, Layer, Option } from "effect";

import { errorText } from "../brain/Durable.ts";
import { contextFileIn, PiConfig } from "../models/PiConfig.ts";
import { gitRootOf } from "./GitRoot.ts";
import { refusedPhrases } from "./PromptSafety.ts";

export const MAX_CONTEXT_CHARS = 64_000;

const MAX_CONTEXT_BYTES = MAX_CONTEXT_CHARS * 4;

export type ContextSource = "agent" | "workspace" | "append";

export interface ContextFileRow {
  readonly source: ContextSource;
  readonly path: string;
  readonly text: Option.Option<string>;
  readonly reason: Option.Option<string>;
}

export interface ContextRead {
  readonly files: ReadonlyArray<ContextFileRow>;
  readonly projectContext: string;
  readonly addendum: string;
}

const inside = (file: string, dir: string) => {
  const rel = path.relative(dir, file);

  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
};

type ReadResult =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "left_out"; readonly reason: string };

const leftOut = (reason: string): ReadResult => ({ kind: "left_out", reason });

export const readContextFile = (file: string, root: string): ReadResult => {
  try {
    const link = lstatSync(file);
    const real = realpathSync(file);
    const realRoot = realpathSync(root);

    if (!inside(real, realRoot)) {
      return leftOut(`its real path ${real} is outside ${realRoot}`);
    }

    if (link.isSymbolicLink() && path.extname(real).toLowerCase() !== ".md") {
      return leftOut("it links to a file that is not markdown");
    }

    const stat = statSync(real);

    if (!stat.isFile()) {
      return leftOut("it is not a regular file");
    }

    if (stat.nlink > 1) {
      return leftOut("it has more than one name (a hard link)");
    }

    if (stat.size > MAX_CONTEXT_BYTES) {
      return leftOut(`it is over ${String(MAX_CONTEXT_CHARS)} characters`);
    }

    // oxlint-disable-next-line eslint/no-bitwise
    const fd = openSync(real, constants.O_RDONLY | constants.O_NOFOLLOW);

    try {
      const opened = fstatSync(fd);

      if (
        !opened.isFile() ||
        opened.ino !== stat.ino ||
        opened.dev !== stat.dev ||
        opened.nlink > 1
      ) {
        return leftOut("it changed while it was read");
      }

      return {
        kind: "text",
        text: readFileSync(fd, "utf-8").replace(/^﻿/u, ""),
      };
    } finally {
      closeSync(fd);
    }
  } catch (error) {
    return leftOut(`it could not be read: ${errorText(error)}`);
  }
};

const decide = (
  source: ContextSource,
  file: string,
  root: string
): ContextFileRow => {
  const read = readContextFile(file, root);

  const out = (reason: string): ContextFileRow => ({
    source,
    path: file,
    text: Option.none(),
    reason: Option.some(reason),
  });

  if (read.kind === "left_out") {
    return out(read.reason);
  }

  const refused = refusedPhrases(read.text);

  if (refused.length > 0) {
    return out(
      `it carries text the Claude bridge refuses (${refused.join(", ")})`
    );
  }

  if (read.text.length > MAX_CONTEXT_CHARS) {
    return out(`it is over ${String(MAX_CONTEXT_CHARS)} characters`);
  }

  if (read.text.trim() === "") {
    return out("it is empty");
  }

  return {
    source,
    path: file,
    text: Option.some(read.text),
    reason: Option.none(),
  };
};

export const workspaceDirs = (cwd: string): ReadonlyArray<string> => {
  const start = path.resolve(cwd);
  const root = Option.getOrElse(gitRootOf(start), () => start);
  const dirs = [start];
  let dir = start;

  while (dir !== root) {
    dir = path.dirname(dir);
    dirs.unshift(dir);
  }

  return dirs;
};

export const projectContextText = (
  files: ReadonlyArray<ContextFileRow>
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

export const readProjectContext = (
  agentDir: Option.Option<string>,
  cwd: Option.Option<string>
): ContextRead => {
  const agentFile = Option.flatMap(agentDir, (dir) =>
    Option.map(contextFileIn(dir), (file) => ({ dir, file }))
  );

  const agent = Option.match(agentFile, {
    onNone: () => [],
    onSome: ({ dir, file }) => [decide("agent", file, dir)],
  });

  const workspace = Option.match(cwd, {
    onNone: () => [],
    onSome: (dir) =>
      workspaceDirs(dir).flatMap((each) =>
        Option.match(contextFileIn(each), {
          onNone: () => [],
          onSome: (file) =>
            Option.contains(
              Option.map(agentFile, ({ file: own }) => own),
              file
            )
              ? []
              : [decide("workspace", file, each)],
        })
      ),
  });

  const append = Option.match(agentDir, {
    onNone: () => [],
    onSome: (dir) => {
      const file = path.join(dir, "APPEND_SYSTEM.md");

      return lstatSync(file, { throwIfNoEntry: false }) === undefined
        ? []
        : [decide("append", file, dir)];
    },
  });

  return {
    files: [...agent, ...workspace, ...append],
    projectContext: projectContextText([...agent, ...workspace]),
    addendum: append.flatMap((row) => Option.toArray(row.text)).join(""),
  };
};

export interface ContextReader {
  read(cwd: Option.Option<string>): ContextRead;
  report(cwd: Option.Option<string>): Effect.Effect<ContextRead>;
}

const nothingRead: ContextRead = {
  files: [],
  projectContext: "",
  addendum: "",
};

export class ProjectContext extends Context.Reference<ContextReader>(
  "cairn/server/skills/ProjectContext",
  {
    defaultValue: () => ({
      read: () => nothingRead,
      report: () => Effect.succeed(nothingRead),
    }),
  }
) {
  private static readonly make = (agentDir: Option.Option<string>) => {
    const read = (cwd: Option.Option<string>) =>
      readProjectContext(agentDir, cwd);

    return Effect.sync(() => {
      const logged = new Set<string>();

      const report = Effect.fn("ProjectContext.report")(function* (
        cwd: Option.Option<string>
      ) {
        const context = read(cwd);

        for (const file of context.files) {
          if (Option.isNone(file.reason)) {
            continue;
          }

          const key = `${file.path}\0${file.reason.value}`;

          if (logged.has(key)) {
            continue;
          }

          logged.add(key);

          yield* Effect.logWarning("context file left out").pipe(
            Effect.annotateLogs({
              event: "context_file_left_out",
              path: file.path,
              reason: file.reason.value,
            })
          );
        }

        return context;
      });

      return ProjectContext.of({ read, report });
    });
  };

  static readonly layerNoDeps = Layer.effect(
    ProjectContext,
    Effect.gen(function* () {
      const pi = yield* PiConfig;

      return yield* ProjectContext.make(Option.some(pi.agentDir));
    })
  );

  static readonly layer = ProjectContext.layerNoDeps.pipe(
    Layer.provide(PiConfig.layer)
  );

  static readonly layerWorkspaceOnly = Layer.effect(
    ProjectContext,
    ProjectContext.make(Option.none())
  );
}
