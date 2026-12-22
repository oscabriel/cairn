import type { ProjectId, ThreadId } from "@cairn/domain/Ids";
import type { SidebarFacts } from "@cairn/domain/views/ShellSidebarView";
import { lastActivityOf } from "@cairn/domain/views/ShellSidebarView";
import type { PathEntry } from "@cairn/domain/wire/Files";
import type { SlashCommand } from "@cairn/domain/wire/ThreadRequests";
import { Cause, DateTime, Match, Option } from "effect";
import { AsyncResult } from "effect/reactivity";
import type { Renderer } from "effect/ui";
import type { Html } from "effect/ui/html";

import { classNames, FEEDBACK_MOTION, TYPE } from "../../kit/Classes.ts";
import { Icon } from "../../kit/Icons.ts";
import type { BrainCallFailed } from "../../queries/BrainCommands.ts";
import type { PathSearch } from "../../queries/FileQueries.ts";
import { callFailureText } from "../Describe.ts";
import { scoreSearchTokens, searchTokensOf } from "../TokenSearch.ts";
import { appCommandLabel } from "./AppCommands.ts";
import type { AppCommand } from "./AppCommands.ts";
import {
  fileMentionOf,
  projectMentionOf,
  skillMentionOf,
  threadMentionOf,
  withReplacement,
} from "./ComposerTrigger.ts";
import type {
  AppliedText,
  ComposerTrigger,
  ComposerTriggerKind,
} from "./ComposerTrigger.ts";

export type PathMenuStatus = "ready" | "searching" | "failed";

export type CommandItem =
  | { readonly _tag: "App"; readonly command: AppCommand }
  | { readonly _tag: "Listed"; readonly command: SlashCommand };

export interface ThreadMention {
  readonly threadId: ThreadId;
  readonly label: string;
  readonly detail: string;
}

export interface ProjectMention {
  readonly projectId: ProjectId;
  readonly title: string;
  readonly root: string;
}

export interface Mentions {
  readonly threads: ReadonlyArray<ThreadMention>;
  readonly projects: ReadonlyArray<ProjectMention>;
}

export const NO_MENTIONS: Mentions = { threads: [], projects: [] };

export type ComposerMenu =
  | { readonly _tag: "Closed" }
  | {
      readonly _tag: "Commands";
      readonly trigger: ComposerTrigger;
      readonly items: ReadonlyArray<CommandItem>;
    }
  | {
      readonly _tag: "Paths";
      readonly trigger: ComposerTrigger;
      readonly threads: ReadonlyArray<ThreadMention>;
      readonly projects: ReadonlyArray<ProjectMention>;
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

const ranked = <A>(
  scored: ReadonlyArray<{
    readonly item: A;
    readonly rank: Option.Option<number>;
  }>
): ReadonlyArray<A> =>
  scored
    .flatMap(({ item, rank }) =>
      Option.match(rank, {
        onNone: () => [],
        onSome: (value) => [{ item, value }],
      })
    )
    .toSorted((left, right) => left.value - right.value)
    .map(({ item }) => item);

export const matchingItems = (
  apps: ReadonlyArray<AppCommand>,
  commands: ReadonlyArray<SlashCommand>,
  trigger: ComposerTrigger
): ReadonlyArray<CommandItem> => {
  const offered = trigger.kind === "commands" ? apps : [];
  const shadowed = new Set<string>(offered.map((app) => app.name));
  const listed = commands.filter(
    (command) => command.kind === "skill" || !shadowed.has(command.name)
  );

  return ranked<CommandItem>([
    ...offered.map((command) => ({
      item: { _tag: "App" as const, command },
      rank: rankIn(
        [command.name],
        command.description.toLowerCase(),
        trigger.query
      ),
    })),
    ...listed.map((command) => ({
      item: { _tag: "Listed" as const, command },
      rank: rankOf(command, trigger),
    })),
  ]);
};

export const MENTION_LIMIT = 5;

const recencyOf = (facts: SidebarFacts, threadId: ThreadId): number =>
  Option.match(
    Option.fromUndefinedOr(
      facts.threads.find((thread) => thread.threadId === threadId)
    ),
    {
      onNone: () => 0,
      onSome: (thread) => DateTime.toEpochMillis(lastActivityOf(thread)),
    }
  );

const bestFirst = <A>(
  scored: ReadonlyArray<{
    readonly item: A;
    readonly score: Option.Option<number>;
    readonly recency: number;
  }>
): ReadonlyArray<A> =>
  scored
    .flatMap(({ item, recency, score }) =>
      Option.match(score, {
        onNone: () => [],
        onSome: (value) => [{ item, value, recency }],
      })
    )
    .toSorted(
      (left, right) => left.value - right.value || right.recency - left.recency
    )
    .slice(0, MENTION_LIMIT)
    .map(({ item }) => item);

const basenameOfRoot = (root: string): string => {
  const trimmed = root.replace(/\/+$/u, "");

  return trimmed.slice(trimmed.lastIndexOf("/") + 1);
};

export const mentionsOf = (
  facts: SidebarFacts,
  query: string,
  current: Option.Option<ThreadId>
): Mentions => {
  const tokens = searchTokensOf(query);

  if (tokens.length === 0) {
    return NO_MENTIONS;
  }

  const threads = facts.threads.flatMap((thread) => {
    const project = facts.projects.find(
      (candidate) => candidate.projectId === thread.projectId
    );

    if (
      project === undefined ||
      Option.isSome(thread.lineage) ||
      Option.contains(current, thread.threadId)
    ) {
      return [];
    }

    const isProjectThread = Option.contains(
      project.projectThreadId,
      thread.threadId
    );
    const label = isProjectThread
      ? project.title
      : Option.getOrElse(thread.title, () => "Untitled thread");
    const mention: ThreadMention = {
      threadId: thread.threadId,
      label,
      detail: isProjectThread ? "Project thread" : project.title,
    };

    return [
      {
        item: mention,
        score: scoreSearchTokens(
          [label, project.title],
          tokens,
          "within-token-length"
        ),
        recency: recencyOf(facts, thread.threadId),
      },
    ];
  });
  const projects = facts.projects
    .filter((project) => !project.isScratch)
    .map((project) => ({
      item: {
        projectId: project.projectId,
        title: project.title,
        root: project.root,
      },
      score: scoreSearchTokens(
        [project.title, basenameOfRoot(project.root)],
        tokens,
        "within-token-length"
      ),
      recency: 0,
    }));

  return { threads: bestFirst(threads), projects: bestFirst(projects) };
};

const SEARCH_REFUSALS: Readonly<Record<string, string>> = {
  no_folder: "This thread has no folder to search.",
  not_found: "This thread's folder is missing.",
  not_a_directory: "This thread's folder is now a file.",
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
      ...NO_MENTIONS,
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
      ...NO_MENTIONS,
      entries: [],
      status: "failed",
      notice: Option.some(searchFailureText(failure.value)),
    };
  }

  return {
    _tag: "Paths",
    trigger,
    ...NO_MENTIONS,
    entries: Option.match(AsyncResult.value(result), {
      onNone: () => [],
      onSome: (found) => found.entries,
    }),
    status: "searching",
    notice: Option.some("Searching files…"),
  };
};

export const mentionMenuOf = (
  trigger: ComposerTrigger,
  result: AsyncResult.AsyncResult<PathSearch, BrainCallFailed>,
  mentions: Mentions
): ComposerMenu => {
  const menu = pathMenuOf(trigger, result);

  return menu._tag === "Paths" ? { ...menu, ...mentions } : menu;
};

const mentionCount = (mentions: Mentions): number =>
  mentions.threads.length + mentions.projects.length;

export const menuRowCount = (menu: ComposerMenu): number =>
  Match.valueTags(menu, {
    Closed: () => 0,
    Commands: ({ items }) => items.length,
    Paths: (paths) => mentionCount(paths) + paths.entries.length,
  });

export const menuTakesPick = (menu: ComposerMenu): boolean =>
  Match.valueTags(menu, {
    Closed: () => false,
    Commands: () => true,
    Paths: (paths) =>
      mentionCount(paths) > 0 ||
      paths.status === "searching" ||
      (paths.status === "ready" && paths.entries.length > 0),
  });

export const pickedAppCommand = (
  menu: ComposerMenu,
  index: number
): Option.Option<AppCommand> =>
  menu._tag === "Commands"
    ? Option.flatMap(Option.fromUndefinedOr(menu.items[index]), (item) =>
        item._tag === "App" ? Option.some(item.command) : Option.none()
      )
    : Option.none();

const mentionPick = (
  paths: Extract<ComposerMenu, { readonly _tag: "Paths" }>,
  index: number
): Option.Option<string> => {
  const thread = paths.threads[index];

  if (thread !== undefined) {
    return Option.some(threadMentionOf(thread.threadId, thread.label));
  }

  const projectAt = index - paths.threads.length;
  const project = paths.projects[projectAt];

  if (project !== undefined) {
    return Option.some(projectMentionOf(project.title, project.root));
  }

  return paths.status === "ready"
    ? Option.map(
        Option.fromUndefinedOr(
          paths.entries[projectAt - paths.projects.length]
        ),
        fileMentionOf
      )
    : Option.none();
};

export const appliedPick = (
  text: string,
  menu: ComposerMenu,
  index: number
): Option.Option<AppliedText> =>
  Match.valueTags(menu, {
    Closed: () => Option.none(),
    Commands: ({ items, trigger }) =>
      Option.flatMap(Option.fromUndefinedOr(items[index]), (item) =>
        item._tag === "Listed"
          ? Option.some(
              withReplacement(
                text,
                trigger,
                commandLabelFor(trigger.kind, item.command)
              )
            )
          : Option.none()
      ),
    Paths: (paths) =>
      Option.map(mentionPick(paths, index), (mention) =>
        withReplacement(text, paths.trigger, mention)
      ),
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

const appCommandRow = <Msg>(
  h: Html.H<Msg>,
  config: ComposerMenuConfig<Msg>,
  command: AppCommand,
  index: number
) => {
  const active = index === config.highlighted;
  const label = appCommandLabel(command);
  const row = h.button
    .key(`app:${label}`)
    .attrs({
      ...optionAttrs(config.id, index, active),
      "data-command": label,
      "data-command-kind": "app",
    })
    .class(
      classNames(ROW_CLASS, "items-baseline gap-3", active && "bg-select-2")
    )
    .on("click", config.onPick(index))
    .children(
      h.span
        .class("shrink-0 font-(family-name:--font-code) text-ink-1")
        .children(label),
      h.span
        .class("min-w-0 flex-1 truncate text-ink-3")
        .children(command.description)
    );

  return active ? row.ref(config.highlightedRef) : row;
};

const mentionRow = <Msg>(
  h: Html.H<Msg>,
  config: ComposerMenuConfig<Msg>,
  mention: {
    readonly key: string;
    readonly attrs: Readonly<Record<string, string>>;
    readonly icon: "MessageCircle" | "Folder";
    readonly label: string;
    readonly detail: string;
  },
  index: number
) => {
  const active = index === config.highlighted;
  const row = h.button
    .key(mention.key)
    .attrs({
      ...optionAttrs(config.id, index, active),
      ...mention.attrs,
      title: mention.label,
    })
    .class(classNames(ROW_CLASS, "items-center gap-2", active && "bg-select-2"))
    .on("click", config.onPick(index))
    .children(
      h.span
        .class("inline-flex shrink-0 text-ink-3")
        .children(Icon(h, mention.icon, "small")),
      h.span
        .class("min-w-0 shrink truncate text-ink-1")
        .children(mention.label),
      h.span
        .class("min-w-0 flex-1 truncate text-ink-3", TYPE.small)
        .children(mention.detail)
    );

  return active ? row.ref(config.highlightedRef) : row;
};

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
    Commands: ({ items, trigger }) =>
      items.map((item, index) =>
        item._tag === "App"
          ? appCommandRow(h, config, item.command, index)
          : commandRow(h, config, trigger.kind, item.command, index)
      ),
    Paths: ({ entries, projects, threads }) => [
      ...threads.map((thread, index) =>
        mentionRow(
          h,
          config,
          {
            key: `thread:${thread.threadId}`,
            attrs: { "data-thread": thread.threadId },
            icon: "MessageCircle",
            label: thread.label,
            detail: thread.detail,
          },
          index
        )
      ),
      ...projects.map((project, index) =>
        mentionRow(
          h,
          config,
          {
            key: `project:${project.projectId}`,
            attrs: { "data-project": project.projectId },
            icon: "Folder",
            label: project.title,
            detail: project.root,
          },
          threads.length + index
        )
      ),
      ...entries.map((entry, index) =>
        pathRow(h, config, entry, threads.length + projects.length + index)
      ),
    ],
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
  const label =
    menu._tag === "Paths" && mentionCount(menu) > 0
      ? "Threads, projects and files"
      : LISTBOX_LABEL[kind];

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
            "aria-label": label,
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
