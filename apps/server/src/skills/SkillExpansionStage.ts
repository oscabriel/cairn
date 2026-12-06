import { readFileSync } from "node:fs";

import type { ThreadId } from "@cairn/protocol/Ids";
import { Effect, Option, Result } from "effect";

import { errorText } from "../brain/Durable.ts";
import { Projects } from "../projects/Projects.ts";
import { ThreadRows } from "../shell/ThreadRows.ts";
import { TurnContentError } from "../threads/TurnContent.ts";
import type { TurnContentStage, TurnDraft } from "../threads/TurnContent.ts";
import type { CatalogSkill } from "./SkillCatalog.ts";
import { SkillCatalog } from "./SkillCatalog.ts";

export const SKILL_COMMAND = "/skill:";

export const skillBlock = (skill: CatalogSkill, body: string): string =>
  `<skill name="${skill.name}" location="${skill.filePath}">\nReferences are relative to ${skill.baseDir}.\n\n${body}\n</skill>`;

const leadingCommand = (text: string) => {
  if (!text.startsWith(SKILL_COMMAND)) {
    return Option.none();
  }

  const space = text.indexOf(" ");

  return Option.some({
    name:
      space === -1
        ? text.slice(SKILL_COMMAND.length)
        : text.slice(SKILL_COMMAND.length, space),
    args: space === -1 ? "" : text.slice(space + 1).trim(),
  });
};

export interface Expansion {
  readonly text: string;
  readonly expanded: ReadonlyArray<string>;
  readonly skipped: ReadonlyArray<{
    readonly name: string;
    readonly reason: string;
  }>;
}

export const expandSkills = (
  text: string,
  refs: ReadonlyArray<string>,
  find: (name: string) => Option.Option<CatalogSkill>,
  body: (skill: CatalogSkill) => Result.Result<string, string>
): Expansion => {
  const command = leadingCommand(text);
  const names = [...Option.toArray(Option.map(command, ({ name }) => name))];

  for (const ref of refs) {
    if (!names.includes(ref)) {
      names.push(ref);
    }
  }

  const blocks: Array<string> = [];
  const expanded: Array<string> = [];
  const skipped: Array<{ name: string; reason: string }> = [];

  for (const name of names) {
    const skill = find(name);

    if (Option.isNone(skill)) {
      skipped.push({ name, reason: "no skill has this name" });
      continue;
    }

    const read = body(skill.value);

    if (Result.isFailure(read)) {
      skipped.push({ name, reason: read.failure });
      continue;
    }

    blocks.push(skillBlock(skill.value, read.success));
    expanded.push(name);
  }

  if (blocks.length === 0) {
    return { text, expanded, skipped };
  }

  const rest = Option.match(command, {
    onNone: () => text,
    onSome: ({ name, args }) => (expanded[0] === name ? args : text),
  });

  if (rest !== "") {
    blocks.push(rest);
  }

  return {
    text: blocks.join("\n\n"),
    expanded,
    skipped,
  };
};

const loadStripFrontmatter = Effect.tryPromise({
  try: async () => {
    const pi = await import("@earendil-works/pi-coding-agent");

    return pi.stripFrontmatter;
  },
  catch: (cause) =>
    new TurnContentError({
      message: `Skill expansion could not load @earendil-works/pi-coding-agent: ${errorText(cause)}. Reinstall the brain's dependencies, then send again.`,
      stage: "skillExpansion",
      reason: "unavailable",
      field: Option.none(),
      cause,
    }),
});

const unavailable = (failure: { readonly message: string }) =>
  new TurnContentError({
    message: `Skill expansion could not read the thread's workspace: ${failure.message}. Nothing was sent; send again.`,
    stage: "skillExpansion",
    reason: "unavailable",
    field: Option.none(),
  });

const cwdOfThread = Effect.fnUntraced(function* (threadId: ThreadId) {
  const stores = Option.all({
    rows: yield* Effect.serviceOption(ThreadRows),
    projects: yield* Effect.serviceOption(Projects),
  });

  if (Option.isNone(stores)) {
    return Option.none<string>();
  }

  const { rows, projects } = stores.value;
  const row = yield* rows.get(threadId).pipe(Effect.mapError(unavailable));

  if (Option.isNone(row)) {
    return Option.none<string>();
  }

  if (Option.isSome(row.value.shell.worktreePath)) {
    return row.value.shell.worktreePath;
  }

  const project = yield* projects
    .get(row.value.shell.projectId)
    .pipe(Effect.mapError(unavailable));

  return Option.map(project, (found) => found.shell.workspaceRoot);
});

const withText = (draft: TurnDraft, text: string): TurnDraft => {
  const index = draft.content.findIndex(
    (block) => block.type === "text" && block.text === draft.input.text
  );

  if (index === -1) {
    return { ...draft, content: [{ type: "text", text }, ...draft.content] };
  }

  return {
    ...draft,
    content: draft.content.map((block, at) =>
      at === index ? { type: "text", text } : block
    ),
  };
};

export const skillExpansionStage: TurnContentStage<never> = {
  name: "skillExpansion",
  run: Effect.fn("SkillExpansionStage.run")(function* (draft: TurnDraft) {
    if (draft.check) {
      return draft;
    }

    const catalog = yield* SkillCatalog;
    const cwd = yield* cwdOfThread(draft.threadId);
    const view = yield* catalog.refreshForTurn(cwd);
    const { text, skillRefs } = draft.input;

    if (skillRefs.length === 0 && !text.startsWith(SKILL_COMMAND)) {
      return draft;
    }

    const strip = yield* loadStripFrontmatter;

    const find = (name: string) =>
      Option.fromNullishOr(view.skills.find((skill) => skill.name === name));

    const body = (skill: CatalogSkill): Result.Result<string, string> => {
      try {
        return Result.succeed(
          strip(readFileSync(skill.filePath, "utf-8")).trim()
        );
      } catch (error) {
        return Result.fail(`its file could not be read: ${errorText(error)}`);
      }
    };

    const expansion = expandSkills(text, skillRefs, find, body);

    for (const { name, reason } of expansion.skipped) {
      yield* Effect.logWarning("skill not expanded").pipe(
        Effect.annotateLogs({
          event: "skill_not_expanded",
          skill: name,
          reason,
        })
      );
    }

    if (expansion.expanded.length === 0) {
      return draft;
    }

    yield* Effect.logInfo("skills expanded").pipe(
      Effect.annotateLogs({
        event: "skill_expanded",
        skills: expansion.expanded.join(" "),
      })
    );

    return withText(draft, expansion.text);
  }),
};
