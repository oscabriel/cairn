import { Cause, Match, Option } from "effect";
import { AsyncResult } from "effect/reactivity";
import type { Renderer } from "effect/ui";
import type { Html } from "effect/ui/html";

import { classNames, FEEDBACK_MOTION, TYPE } from "../../kit/Classes.ts";
import { Icon } from "../../kit/Icons.ts";
import type { BrainCallFailed } from "../../queries/BrainCommands.ts";
import type { PathEntry, SlashCommand } from "../../queries/BrainWire.ts";
import type { PathSearch } from "../../queries/FileQueries.ts";
import { callFailureText } from "../Describe.ts";
import {
  fileMentionOf,
  skillMentionOf,
  withReplacement,
} from "./ComposerTrigger.ts";
import type {
  AppliedText,
  ComposerTrigger,
  ComposerTriggerKind,
} from "./ComposerTrigger.ts";

export type PathMenuStatus = "ready" | "searching" | "failed";

export type ComposerMenu =
  | { readonly _tag: "Closed" }
  | {
      readonly _tag: "Commands";
      readonly trigger: ComposerTrigger;
      readonly commands: ReadonlyArray<SlashCommand>;
    }
  | {
      readonly _tag: "Paths";
      readonly trigger: ComposerTrigger;
      readonly entries: ReadonlyArray<PathEntry>;
      readonly status: PathMenuStatus;
      readonly notice: Option.Option<string>;
    };

export const CLOSED_MENU: ComposerMenu = { _tag: "Closed" };

const COMPACT_REQUEST = /^\/compact(?:\s[\s\S]*)?$/iu;

export const asksCompaction = (text: string, attachments: number): boolean =>
  attachments === 0 && COMPACT_REQUEST.test(text.trim());

export const commandLabel = (command: SlashCommand): string =>
  command.kind === "skill" ? `/skill:${command.name}` : `/${command.name}`;

export const commandLabelFor = (
  kind: ComposerTriggerKind,
  command: SlashCommand
): string =>
  Match.value(kind).pipe(
    Match.when("mentions", () => skillMentionOf(command.name)),
    Match.when("skills", () => `/skill:${command.name}`),
    Match.orElse(() => commandLabel(command))
  );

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
  trigger: ComposerTrigger
): Option.Option<number> => {
  const name = command.name.toLowerCase();
  const description = command.description.toLowerCase();

  if (trigger.kind === "skills" || trigger.kind === "mentions") {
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
  trigger: ComposerTrigger
): ReadonlyArray<SlashCommand> =>
  trigger.kind === "paths"
    ? []
    : commands
        .flatMap((command) =>
          Option.match(rankOf(command, trigger), {
            onNone: () => [],
            onSome: (rank) => [{ command, rank }],
          })
        )
        .toSorted((left, right) => left.rank - right.rank)
        .map(({ command }) => command);

const SEARCH_REFUSALS: Readonly<Record<string, string>> = {
  no_folder: "This thread has no folder to search.",
  not_found: "This thread's folder is missing.",
  unreadable: "This thread's folder could not be read.",
};

const searchFailureText = (failure: BrainCallFailed): string =>
  Option.match(
    failure._tag === "BrainRequestFailed" ? failure.code : Option.none(),
    {
      onNone: () => callFailureText(failure),
      onSome: (code) => SEARCH_REFUSALS[code] ?? callFailureText(failure),
    }
  );

export const currentEntries = (
  result: AsyncResult.AsyncResult<PathSearch, BrainCallFailed>,
  trigger: ComposerTrigger
): Option.Option<ReadonlyArray<PathEntry>> =>
  Option.flatMap(AsyncResult.value(result), (found) =>
    AsyncResult.isSuccess(result) && found.query === trigger.query
      ? Option.some(found.entries)
      : Option.none()
  );

export const pathMenuOf = (
  trigger: ComposerTrigger,
  result: AsyncResult.AsyncResult<PathSearch, BrainCallFailed>
): ComposerMenu => {
  const current = currentEntries(result, trigger);

  if (Option.isSome(current)) {
    return {
      _tag: "Paths",
      trigger,
      entries: current.value,
      status: "ready",
      notice:
        current.value.length === 0
          ? Option.some("No matching files or folders.")
          : Option.none(),
    };
  }

  const failure =
    AsyncResult.isFailure(result) && !result.waiting
      ? Cause.findErrorOption(result.cause)
      : Option.none();

  if (Option.isSome(failure)) {
    return {
      _tag: "Paths",
      trigger,
      entries: [],
      status: "failed",
      notice: Option.some(searchFailureText(failure.value)),
    };
  }

  return {
    _tag: "Paths",
    trigger,
    entries: Option.match(AsyncResult.value(result), {
      onNone: () => [],
      onSome: (found) => found.entries,
    }),
    status: "searching",
    notice: Option.some("Searching files…"),
  };
};

export const menuRowCount = (menu: ComposerMenu): number =>
  Match.valueTags(menu, {
    Closed: () => 0,
    Commands: ({ commands }) => commands.length,
    Paths: ({ entries }) => entries.length,
  });

export const menuTakesPick = (menu: ComposerMenu): boolean =>
  Match.valueTags(menu, {
    Closed: () => false,
    Commands: () => true,
    Paths: ({ entries, status }) =>
      status === "searching" || (status === "ready" && entries.length > 0),
  });

export const appliedPick = (
  text: string,
  menu: ComposerMenu,
  index: number
): Option.Option<AppliedText> =>
  Match.valueTags(menu, {
    Closed: () => Option.none(),
    Commands: ({ commands, trigger }) =>
      Option.map(Option.fromUndefinedOr(commands[index]), (command) =>
        withReplacement(text, trigger, commandLabelFor(trigger.kind, command))
      ),
    Paths: ({ entries, status, trigger }) =>
      status === "ready"
        ? Option.map(Option.fromUndefinedOr(entries[index]), (entry) =>
            withReplacement(text, trigger, fileMentionOf(entry))
          )
        : Option.none(),
  });

export const wrappedIndex = (index: number, count: number): number =>
  count === 0 ? 0 : ((index % count) + count) % count;

export const menuOptionId = (id: string, index: number): string =>
  `${id}-option-${String(index)}`;

const LISTBOX_LABEL: Readonly<Record<ComposerTriggerKind, string>> = {
  commands: "Commands",
  skills: "Commands",
  mentions: "Skills",
  paths: "Files and folders",
};

export interface ComposerMenuConfig<Msg> {
  readonly id: string;
  readonly menu: ComposerMenu;
  readonly highlighted: number;
  readonly highlightedRef: Renderer.Ref<HTMLButtonElement>;
  readonly onPick: (index: number) => Msg;
}

const ROW_CLASS = classNames(
  "flex min-h-9 w-full shrink-0 cursor-pointer scroll-my-1 rounded-(--radius-small) px-2.5 py-1.5 text-start outline-none hover:bg-select-1 pointer-coarse:min-h-(--hit-target) pointer-coarse:items-center",
  TYPE.ui,
  FEEDBACK_MOTION
);

const optionAttrs = (id: string, index: number, active: boolean) =>
  ({
    type: "button",
    role: "option",
    id: menuOptionId(id, index),
    tabindex: "-1",
    "aria-selected": active ? "true" : "false",
  }) as const;

const commandRow = <Msg>(
  h: Html.H<Msg>,
  config: ComposerMenuConfig<Msg>,
  kind: ComposerTriggerKind,
  command: SlashCommand,
  index: number
) => {
  const active = index === config.highlighted;
  const label = commandLabelFor(kind, command);
  const row = h.button
    .key(label)
    .attrs({
      ...optionAttrs(config.id, index, active),
      "data-command": label,
      "data-command-kind": command.kind,
    })
    .class(
      classNames(ROW_CLASS, "items-baseline gap-3", active && "bg-select-2")
    )
    .on("click", config.onPick(index))
    .children(
      h.span
        .class("shrink-0 font-(family-name:--font-code) text-ink-1")
        .children(
          label,
          kind === "commands" &&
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
};

const pathRow = <Msg>(
  h: Html.H<Msg>,
  config: ComposerMenuConfig<Msg>,
  entry: PathEntry,
  index: number
) => {
  const active = index === config.highlighted;
  const at = entry.path.lastIndexOf("/");
  const parent = at === -1 ? "" : entry.path.slice(0, at);
  const row = h.button
    .key(`${entry.kind}:${entry.path}`)
    .attrs({
      ...optionAttrs(config.id, index, active),
      title: entry.path,
      "data-path": entry.path,
      "data-kind": entry.kind,
    })
    .class(classNames(ROW_CLASS, "items-center gap-2", active && "bg-select-2"))
    .on("click", config.onPick(index))
    .children(
      h.span
        .class("inline-flex shrink-0 text-ink-3")
        .children(
          Icon(h, entry.kind === "directory" ? "Folder" : "File", "small")
        ),
      h.span
        .class("min-w-0 shrink truncate text-ink-1")
        .children(entry.path.slice(at + 1)),
      parent !== "" &&
        h.span
          .class(
            "min-w-0 flex-1 truncate font-(family-name:--font-code) text-ink-3",
            TYPE.small
          )
          .children(parent)
    );

  return active ? row.ref(config.highlightedRef) : row;
};

const rowsOf = <Msg>(h: Html.H<Msg>, config: ComposerMenuConfig<Msg>) =>
  Match.valueTags(config.menu, {
    Closed: () => [],
    Commands: ({ commands, trigger }) =>
      commands.map((command, index) =>
        commandRow(h, config, trigger.kind, command, index)
      ),
    Paths: ({ entries }) =>
      entries.map((entry, index) => pathRow(h, config, entry, index)),
  });

export const ComposerMenuView = <Msg>(
  h: Html.H<Msg>,
  config: ComposerMenuConfig<Msg>
) => {
  const { menu } = config;
  const kind = menu._tag === "Closed" ? "commands" : menu.trigger.kind;
  const notice = menu._tag === "Paths" ? menu.notice : Option.none<string>();
  const searching = menu._tag === "Paths" && menu.status === "searching";
  const rows = rowsOf(h, config);

  return h.div
    .attrs({ "data-slot": "composer-menu", "data-kind": kind })
    .class(
      "cairn-popover absolute inset-x-0 bottom-[calc(100%+8px)] z-(--layer-popover) flex max-h-[min(22rem,50vh)] origin-bottom flex-col overflow-y-auto rounded-(--radius-large) bg-surface-overlay p-1 text-ink-1 shadow-(--elevation-3)"
    )
    .children(
      Option.isSome(notice) &&
        h.p
          .attrs({ role: "status", "data-slot": "composer-menu-notice" })
          .class(
            "px-2.5 py-1.5",
            menu._tag === "Paths" && menu.status === "failed"
              ? "text-tone-failed"
              : "text-ink-3",
            TYPE.small
          )
          .children(notice.value),
      rows.length > 0 &&
        h.div
          .attrs({
            id: config.id,
            role: "listbox",
            "aria-label": LISTBOX_LABEL[kind],
            "aria-busy": searching ? "true" : "false",
          })
          .class(
            classNames(
              "flex flex-col",
              searching && "opacity-60",
              FEEDBACK_MOTION
            )
          )
          .children(rows)
    );
};
