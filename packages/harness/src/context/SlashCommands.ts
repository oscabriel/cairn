import {
  mayHoldSkillMention,
  skillMentionsOf,
} from "@cairn/domain/SkillMentions";
import { Array, Context, Effect, Layer, Option, Order, Schema } from "effect";

import { AgentDir } from "./ContextSections.ts";
import { makePiResources } from "./PiResources.ts";
import type { CatalogSkill, PromptTemplate } from "./PiResources.ts";

export const COMMAND_PREFIX = "/";

export const SKILL_COMMAND = "/skill:";

const TEMPLATE_COMMAND = /^\/(?<name>\S+)(?:\s+(?<args>[\s\S]*))?$/u;

const PLACEHOLDER =
  /\$\{(?<target>\d+|ARGUMENTS|@):-(?<fallback>[^}]*)\}|\$\{@:(?<start>\d+)(?::(?<length>\d+))?\}|\$(?<simple>ARGUMENTS|@|\d+)/gu;

const WHITESPACE = /\s/u;

const QUOTES = new Set(['"', "'"]);

export const parseCommandArgs = (text: string): ReadonlyArray<string> => {
  const args: Array<string> = [];
  let current = "";
  let started = false;
  let quote = "";
  let quoteStart = 0;
  let index = 0;

  while (index < text.length) {
    const char = text.charAt(index);

    if (quote !== "") {
      if (char === "\\" && text.charAt(index + 1) === quote) {
        current += quote;
        index += 1;
      } else if (char === quote) {
        quote = "";
      } else {
        current += char;
      }
    } else if (QUOTES.has(char) && !started) {
      quote = char;
      quoteStart = index;
      started = true;
    } else if (!WHITESPACE.test(char)) {
      current += char;
      started = true;
    } else if (started) {
      args.push(current);
      current = "";
      started = false;
    }

    if (quote !== "" && index === text.length - 1) {
      quote = "";
      current = text.charAt(quoteStart);
      index = quoteStart;
    }

    index += 1;
  }

  return started ? [...args, current] : args;
};

const argAt = (args: ReadonlyArray<string>, position: string) =>
  args[Number(position) - 1];

const placeholderValue = (
  groups: Readonly<Record<string, string | undefined>>,
  args: ReadonlyArray<string>
): string => {
  const { target, fallback, start, length, simple } = groups;
  const all = args.join(" ");

  if (target !== undefined) {
    const value =
      target === "@" || target === "ARGUMENTS" ? all : argAt(args, target);

    return value === undefined || value === "" ? (fallback ?? "") : value;
  }

  if (start !== undefined) {
    const from = Math.max(Number(start) - 1, 0);

    return args
      .slice(from, length === undefined ? undefined : from + Number(length))
      .join(" ");
  }

  if (simple === "ARGUMENTS" || simple === "@") {
    return all;
  }

  return argAt(args, simple ?? "") ?? "";
};

export const substituteArgs = (
  content: string,
  args: ReadonlyArray<string>
): string => {
  const parts: Array<string> = [];
  let end = 0;

  for (const match of content.matchAll(PLACEHOLDER)) {
    parts.push(
      content.slice(end, match.index),
      placeholderValue(match.groups ?? {}, args)
    );
    end = match.index + match[0].length;
  }

  return [...parts, content.slice(end)].join("");
};

export const expandTemplate = (
  text: string,
  templates: ReadonlyArray<PromptTemplate>
): string => {
  const groups = TEMPLATE_COMMAND.exec(text)?.groups;
  const template = templates.find((each) => each.name === groups?.name);

  return template === undefined
    ? text
    : substituteArgs(template.content, parseCommandArgs(groups?.args ?? ""));
};

export interface SkillCommand {
  readonly name: string;
  readonly args: string;
}

export const skillCommandOf = (text: string): Option.Option<SkillCommand> => {
  if (!text.startsWith(SKILL_COMMAND)) {
    return Option.none();
  }

  const space = text.indexOf(" ");
  const end = space === -1 ? text.length : space;

  return Option.some({
    name: text.slice(SKILL_COMMAND.length, end),
    args: text.slice(end).trim(),
  });
};

const SKILL_REFERENCE = /(?<=^|\s)\/skill:(?<name>[a-z0-9-]+)/gu;

export const skillReferencesOf = (text: string): ReadonlyArray<string> => [
  ...new Set(
    [
      ...[...text.matchAll(SKILL_REFERENCE)].flatMap((match) =>
        Option.toArray(
          Option.map(Option.fromNullishOr(match.groups?.name), (name) => ({
            name,
            start: match.index,
          }))
        )
      ),
      ...skillMentionsOf(text),
    ]
      .toSorted((left, right) => left.start - right.start)
      .map(({ name }) => name)
  ),
];

export const mayHoldCommand = (text: string): boolean =>
  text.startsWith(COMMAND_PREFIX) ||
  text.includes(SKILL_COMMAND) ||
  mayHoldSkillMention(text);

export const skillBlock = (skill: CatalogSkill, body: string): string =>
  `<skill name="${skill.name}" location="${skill.filePath}">\nReferences are relative to ${skill.baseDir}.\n\n${body}\n</skill>`;

export const SlashCommandKind = Schema.Literals([
  "builtin",
  "template",
  "skill",
]);

export const SlashCommand = Schema.Struct({
  kind: SlashCommandKind,
  name: Schema.String,
  description: Schema.String,
  argumentHint: Schema.OptionFromNullOr(Schema.String),
});

export type SlashCommand = typeof SlashCommand.Type;

export const SlashCommandList = Schema.Struct({
  commands: Schema.Array(SlashCommand),
});

export type SlashCommandList = typeof SlashCommandList.Type;

export const COMPACT_COMMAND_NAME = "compact";

export const COMPACT_COMMAND: SlashCommand = {
  kind: "builtin",
  name: COMPACT_COMMAND_NAME,
  description: "Summarize the conversation so far to free its context",
  argumentHint: Option.some("[instructions]"),
};

export const BUILTIN_COMMANDS: ReadonlyArray<SlashCommand> = [COMPACT_COMMAND];

const COMPACT_REQUEST = /^\/compact(?:\s+(?<instructions>[\s\S]*))?$/iu;

export const compactRequestOf = (
  text: string
): Option.Option<Option.Option<string>> => {
  const match = COMPACT_REQUEST.exec(text.trim());

  return match === null
    ? Option.none()
    : Option.some(
        Option.filter(
          Option.fromNullishOr(match.groups?.instructions?.trim()),
          (instructions) => instructions.length > 0
        )
      );
};

export const withBuiltins = (
  listed: ReadonlyArray<SlashCommand>
): ReadonlyArray<SlashCommand> => [
  ...BUILTIN_COMMANDS,
  ...listed.filter(
    (command) =>
      command.kind === "skill" ||
      !BUILTIN_COMMANDS.some((builtin) => builtin.name === command.name)
  ),
];

const byName = Order.mapInput(
  Order.String,
  (command: SlashCommand) => command.name
);

export class SlashCommands extends Context.Service<
  SlashCommands,
  {
    expand(
      cwd: Option.Option<string>,
      text: string,
      disabledSkills: ReadonlyArray<string>
    ): Effect.Effect<string>;
    list(
      cwd: Option.Option<string>
    ): Effect.Effect<ReadonlyArray<SlashCommand>>;
  }
>()("cairn/harness/context/SlashCommands") {
  static readonly layerNoDeps = Layer.effect(
    SlashCommands,
    Effect.gen(function* () {
      const agentDir = yield* AgentDir;
      const resources = yield* makePiResources;

      const blockOf = Effect.fnUntraced(function* (skill: CatalogSkill) {
        const body = yield* resources.skillBody(skill);

        if (Option.isNone(body)) {
          yield* Effect.logWarning("a skill command was not expanded").pipe(
            Effect.annotateLogs({
              skill: skill.name,
              reason: `${skill.filePath} could not be read`,
            })
          );
        }

        return Option.map(body, (text) => ({
          name: skill.name,
          block: skillBlock(skill, text),
        }));
      });

      const expand = Effect.fn("SlashCommands.expand")(function* (
        cwd: Option.Option<string>,
        text: string,
        disabledSkills: ReadonlyArray<string>
      ) {
        if (
          !mayHoldCommand(text) ||
          Option.isNone(agentDir) ||
          Option.isNone(cwd)
        ) {
          return text;
        }

        const read = yield* resources.read(agentDir.value, cwd.value);
        const leading = skillCommandOf(text);

        const expanded = yield* Effect.forEach(
          skillReferencesOf(text).flatMap((name) =>
            read.skills
              .filter(
                (skill) =>
                  skill.name === name && !disabledSkills.includes(skill.name)
              )
              .slice(0, 1)
          ),
          blockOf
        ).pipe(Effect.map((blocks) => blocks.flatMap(Option.toArray)));

        const rest = Option.match(
          Option.filter(leading, ({ name }) =>
            expanded.some((each) => each.name === name)
          ),
          {
            onNone: () => expandTemplate(text, read.templates),
            onSome: ({ args }) => args,
          }
        );

        return [
          ...expanded.map((each) => each.block),
          ...(rest === "" ? [] : [rest]),
        ].join("\n\n");
      });

      const list = Effect.fn("SlashCommands.list")(function* (
        cwd: Option.Option<string>
      ) {
        if (Option.isNone(agentDir) || Option.isNone(cwd)) {
          return [];
        }

        const read = yield* resources.read(agentDir.value, cwd.value);

        return [
          ...Array.sort(
            read.templates.map((template): SlashCommand => ({
              kind: "template",
              name: template.name,
              description: template.description,
              argumentHint: template.argumentHint,
            })),
            byName
          ),
          ...Array.sort(
            read.skills.map((skill): SlashCommand => ({
              kind: "skill",
              name: skill.name,
              description: skill.description,
              argumentHint: Option.none(),
            })),
            byName
          ),
        ];
      });

      return SlashCommands.of({ expand, list });
    })
  );
}
