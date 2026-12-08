import { Option } from "effect";
import type { Renderer } from "effect/ui";
import type { Html } from "effect/ui/html";

import { classNames, FEEDBACK_MOTION, TYPE } from "../../kit/Classes.ts";
import type { SlashCommand } from "../../queries/BrainWire.ts";

export const SKILL_TRIGGER = "/skill";

export type SlashTriggerKind = "commands" | "skills";

export interface SlashTrigger {
  readonly kind: SlashTriggerKind;
  readonly start: number;
  readonly end: number;
  readonly query: string;
}

const LAST_TOKEN = /\S+$/u;

export const slashTriggerOf = (
  text: string,
  caret: number
): Option.Option<SlashTrigger> => {
  const before = text.slice(0, caret);
  const start = before.search(LAST_TOKEN);
  const token = start === -1 ? "" : before.slice(start);

  if (!token.startsWith("/")) {
    return Option.none();
  }

  if (before.slice(0, start).trim() === "") {
    return Option.some({
      kind: "commands",
      start,
      end: caret,
      query: token.slice(1).toLowerCase(),
    });
  }

  return token.startsWith(SKILL_TRIGGER)
    ? Option.some({
        kind: "skills",
        start,
        end: caret,
        query: token
          .slice(SKILL_TRIGGER.length)
          .replace(/^:/u, "")
          .toLowerCase(),
      })
    : Option.none();
};

export const mayTrigger = (text: string): boolean =>
  text.trimStart().startsWith("/") || text.includes(SKILL_TRIGGER);

export const commandLabel = (command: SlashCommand): string =>
  command.kind === "skill" ? `/skill:${command.name}` : `/${command.name}`;

const rankIn = (
  names: ReadonlyArray<string>,
  description: string,
  query: string
): Option.Option<number> => {
  if (names.some((name) => name.startsWith(query))) {
    return Option.some(0);
  }

  if (names.some((name) => name.includes(query))) {
    return Option.some(1);
  }

  return description.includes(query) ? Option.some(2) : Option.none();
};

const rankOf = (
  command: SlashCommand,
  trigger: SlashTrigger
): Option.Option<number> => {
  const name = command.name.toLowerCase();
  const description = command.description.toLowerCase();

  if (trigger.kind === "skills") {
    return command.kind === "skill"
      ? rankIn([name], description, trigger.query)
      : Option.none();
  }

  return rankIn(
    [commandLabel(command).slice(1).toLowerCase(), name],
    description,
    trigger.query
  );
};

export const matchingCommands = (
  commands: ReadonlyArray<SlashCommand>,
  trigger: SlashTrigger
): ReadonlyArray<SlashCommand> =>
  commands
    .flatMap((command) =>
      Option.match(rankOf(command, trigger), {
        onNone: () => [],
        onSome: (rank) => [{ command, rank }],
      })
    )
    .toSorted((left, right) => left.rank - right.rank)
    .map(({ command }) => command);

export interface AppliedCommand {
  readonly text: string;
  readonly caret: number;
}

export const withCommand = (
  text: string,
  trigger: SlashTrigger,
  command: SlashCommand
): AppliedCommand => {
  const head = `${text.slice(0, trigger.start)}${commandLabel(command)} `;

  return {
    text: `${head}${text.slice(trigger.end).replace(/^ /u, "")}`,
    caret: head.length,
  };
};

export const wrappedIndex = (index: number, count: number): number =>
  count === 0 ? 0 : ((index % count) + count) % count;

export interface SlashMenuConfig<Msg> {
  readonly id: string;
  readonly commands: ReadonlyArray<SlashCommand>;
  readonly highlighted: number;
  readonly highlightedRef: Renderer.Ref<HTMLButtonElement>;
  readonly onPick: (index: number) => Msg;
}

export const slashOptionId = (id: string, index: number): string =>
  `${id}-option-${String(index)}`;

export const SlashMenu = <Msg>(h: Html.H<Msg>, config: SlashMenuConfig<Msg>) =>
  h.div
    .attrs({
      id: config.id,
      role: "listbox",
      "aria-label": "Commands",
      "data-slot": "slash-menu",
    })
    .class(
      "cairn-popover absolute inset-x-0 bottom-[calc(100%+8px)] z-(--layer-popover) flex max-h-[min(22rem,50vh)] origin-bottom flex-col overflow-y-auto rounded-(--radius-large) bg-surface-overlay p-1 text-ink-1 shadow-(--elevation-3)"
    )
    .children(
      config.commands.map((command, index) => {
        const active = index === config.highlighted;
        const label = commandLabel(command);

        const row = h.button
          .key(label)
          .attrs({
            type: "button",
            role: "option",
            id: slashOptionId(config.id, index),
            tabindex: "-1",
            "aria-selected": active ? "true" : "false",
            "data-command": label,
          })
          .class(
            classNames(
              "flex min-h-9 w-full shrink-0 cursor-pointer scroll-my-1 items-baseline gap-3 rounded-(--radius-small) px-2.5 py-1.5 text-start outline-none hover:bg-select-1 pointer-coarse:min-h-(--hit-target) pointer-coarse:items-center",
              TYPE.ui,
              FEEDBACK_MOTION,
              active && "bg-select-2"
            )
          )
          .on("click", config.onPick(index))
          .children(
            h.span
              .class("shrink-0 font-(family-name:--font-code) text-ink-1")
              .children(
                label,
                Option.match(command.argumentHint, {
                  onNone: () => false,
                  onSome: (hint) =>
                    h.span.class("ps-1.5 text-ink-3").children(hint),
                })
              ),
            h.span
              .class("min-w-0 flex-1 truncate text-ink-3")
              .children(command.description)
          );

        return active ? row.ref(config.highlightedRef) : row;
      })
    );
