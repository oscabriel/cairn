import { BrainId, ThreadId } from "@cairn/domain/Ids";
import type { ProjectId } from "@cairn/domain/Ids";
import type { EarlierThread } from "@cairn/domain/views/EarlierThreadsQuery";
import type {
  ProjectRow,
  ShellSidebar,
  ThreadRow,
} from "@cairn/domain/views/ShellSidebarView";
import { Option, Schema } from "effect";
import { UiSchema } from "effect/ui";

import type { Theme } from "../../domain/ClientSettings.ts";
import type { Route } from "../../domain/Route.ts";
import type { IconName } from "../../kit/Icons.ts";
import type { BrainLine } from "../brains/BrainSwitcher.ts";
import { describeThreadRow, relationWord, titleOr } from "../Describe.ts";
import { orderedManaged } from "../shell/ProjectThreads.ts";
import { keyTextOf } from "../shell/ThreadKeys.ts";
import {
  EXACT_MATCH_SCORE,
  normalizedSearchText,
  scoreSearchTokens,
  searchTokensOf,
} from "../TokenSearch.ts";

export const PaletteTarget = UiSchema.TaggedEnum({
  OpenThread: { threadId: ThreadId },
  OpenThreadAt: {
    threadId: ThreadId,
    query: Schema.String,
    entryId: Schema.Finite,
    offset: Schema.Finite,
  },
  OpenSettings: {},
  OpenUsage: {},
  ShowScratch: {},
  AddProject: {},
  ToggleTheme: {},
  FindInThread: {},
  CopyThreadLink: { threadId: ThreadId },
  ShowFiles: {},
  SearchContents: {},
  OpenFile: { path: Schema.String, line: Schema.Option(Schema.Int) },
  SwitchBrain: { brainId: BrainId },
});

export type PaletteTarget = typeof PaletteTarget.Type;

export type PaletteGroup = "threads" | "actions";

export interface PaletteItem {
  readonly key: string;
  readonly group: PaletteGroup;
  readonly label: string;
  readonly detail: string;
  readonly icon: IconName;
  readonly hint: Option.Option<string>;
  readonly terms: ReadonlyArray<string>;
  readonly target: PaletteTarget;
}

export interface PaletteSection {
  readonly group: PaletteGroup;
  readonly label: string;
  readonly items: ReadonlyArray<PaletteItem>;
}

export interface PaletteSource {
  readonly brainId: BrainId;
  readonly brains: ReadonlyArray<BrainLine>;
  readonly sidebar: Option.Option<ShellSidebar>;
  readonly earlier: ReadonlyArray<EarlierThread>;
  readonly activeProject: Option.Option<ProjectId>;
  readonly openThread: Option.Option<ThreadId>;
  readonly theme: Theme;
  readonly apple: boolean;
}

export const shownThreadOf = (
  route: Route,
  active: Option.Option<ProjectRow>,
  launching: Option.Option<ProjectId>
): Option.Option<ThreadId> => {
  if (route._tag === "Thread") {
    return Option.some(route.threadId);
  }

  if (route._tag !== "BrainHome") {
    return Option.none();
  }

  return Option.flatMap(
    Option.filter(active, (row) => !Option.contains(launching, row.projectId)),
    (row) => Option.map(row.projectThread, (thread) => thread.threadId)
  );
};

export const UNSEARCHED_THREAD_LIMIT = 8;

export const MATCH_LIMIT = 50;

const GROUP_LABEL: Readonly<Record<PaletteGroup, string>> = {
  threads: "Threads",
  actions: "Actions",
};

const kindOf = (row: ThreadRow): string =>
  Option.match(row.relation, {
    onNone: () => "Thread",
    onSome: relationWord,
  });

const stateWordOf = (row: ThreadRow): string => describeThreadRow(row).word;

const threadItem = (
  threadId: ThreadId,
  label: string,
  detail: ReadonlyArray<string>,
  icon: IconName
): PaletteItem => ({
  key: `thread:${threadId}`,
  group: "threads",
  label,
  detail: detail.join(" · "),
  icon,
  hint: Option.none(),
  terms: detail,
  target: PaletteTarget.OpenThread({ threadId }),
});

const projectItems = (
  row: ProjectRow,
  earlier: ReadonlyArray<EarlierThread>
): ReadonlyArray<PaletteItem> => {
  const { awake, resting } = orderedManaged(row.managed);
  const projectThread = Option.match(row.projectThread, {
    onNone: (): ReadonlyArray<PaletteItem> => [],
    onSome: (thread) => [
      threadItem(
        thread.threadId,
        titleOr(thread.title, row.title),
        [row.title, "Project thread"],
        "MessageCircle"
      ),
    ],
  });
  const managed = [...awake, ...resting].map((thread) =>
    threadItem(
      thread.threadId,
      titleOr(thread.title, kindOf(thread)),
      [row.title, kindOf(thread), stateWordOf(thread)],
      Option.isSome(thread.relation) ? "Bot" : "MessageCircle"
    )
  );
  const topLevel = row.topLevel.map((thread) =>
    threadItem(
      thread.threadId,
      titleOr(thread.title, "Thread"),
      [row.title, "Thread", stateWordOf(thread)],
      "MessageCircle"
    )
  );
  const previous = earlier
    .filter((thread) => thread.projectId === row.projectId)
    .map((thread) =>
      threadItem(
        thread.threadId,
        titleOr(thread.title, "Earlier thread"),
        [row.title, "Earlier project thread"],
        "Clock"
      )
    );

  return [...projectThread, ...managed, ...topLevel, ...previous];
};

export const threadItemsOf = (
  sidebar: ShellSidebar,
  earlier: ReadonlyArray<EarlierThread>,
  activeProject: Option.Option<ProjectId>
): ReadonlyArray<PaletteItem> => {
  const folders = sidebar.rows.filter((row) => !row.isScratch);
  const isActive = (row: ProjectRow): boolean =>
    Option.contains(activeProject, row.projectId);

  return [
    ...folders.filter(isActive),
    ...folders.filter((row) => !isActive(row)),
  ].flatMap((row) => projectItems(row, earlier));
};

const action = (
  key: string,
  label: string,
  icon: IconName,
  terms: ReadonlyArray<string>,
  target: PaletteTarget,
  hint: Option.Option<string> = Option.none()
): PaletteItem => ({
  key: `action:${key}`,
  group: "actions",
  label,
  detail: "",
  icon,
  hint,
  terms,
  target,
});

export const otherTheme = (theme: Theme): Theme =>
  theme === "dark" ? "light" : "dark";

export const actionItemsOf = (
  source: PaletteSource
): ReadonlyArray<PaletteItem> => {
  const thread = source.openThread;
  const brains = source.brains.filter(
    (line) => line.brainId !== source.brainId
  );

  return [
    ...Option.match(thread, {
      onNone: (): ReadonlyArray<PaletteItem> => [],
      onSome: (threadId) => [
        action(
          "find",
          "Find in this thread",
          "Search",
          ["search", "text"],
          PaletteTarget.FindInThread()
        ),
        action(
          "copy-link",
          "Copy link to this thread",
          "Copy",
          ["url", "address", "share"],
          PaletteTarget.CopyThreadLink({ threadId })
        ),
        action(
          "files",
          "Go to file",
          "File",
          ["open file", "file picker", "find file"],
          PaletteTarget.ShowFiles(),
          Option.some(keyTextOf("file-picker", source.apple))
        ),
        action(
          "contents",
          "Search file contents",
          "Search",
          ["find in files", "grep", "text search", "search project"],
          PaletteTarget.SearchContents(),
          Option.some(keyTextOf("content-search", source.apple))
        ),
      ],
    }),
    action(
      "scratch",
      "Show the scratch thread",
      "SquareTerminal",
      ["scratch", "quick question"],
      PaletteTarget.ShowScratch(),
      Option.some(keyTextOf("scratch", source.apple))
    ),
    action(
      "add-project",
      "Add a project",
      "FolderPlus",
      ["new project", "folder"],
      PaletteTarget.AddProject()
    ),
    action(
      "theme",
      `Switch to the ${otherTheme(source.theme)} theme`,
      source.theme === "dark" ? "Lightbulb" : "Eye",
      ["toggle theme", "dark", "light", "appearance"],
      PaletteTarget.ToggleTheme()
    ),
    action(
      "settings",
      "Open settings",
      "Settings",
      ["preferences", "providers", "keyboard"],
      PaletteTarget.OpenSettings()
    ),
    action(
      "usage",
      "Open usage",
      "Gauge",
      ["spend", "cost", "limits"],
      PaletteTarget.OpenUsage()
    ),
    ...brains.map((line) =>
      action(
        `brain:${line.brainId}`,
        `Switch to ${line.name}`,
        "Brain",
        ["brain", "switch brain"],
        PaletteTarget.SwitchBrain({ brainId: line.brainId })
      )
    ),
  ];
};

export const scorePaletteItem = (
  item: PaletteItem,
  query: string
): Option.Option<number> => {
  const tokens = searchTokensOf(query);

  if (tokens.length === 0) {
    return Option.some(0);
  }

  if (tokens.join(" ") === normalizedSearchText(item.label)) {
    return Option.some(EXACT_MATCH_SCORE);
  }

  return scoreSearchTokens(
    [item.label, ...item.terms],
    tokens,
    "within-token-length"
  );
};

interface Ranked {
  readonly item: PaletteItem;
  readonly score: number;
  readonly order: number;
}

const rankedOf = (
  items: ReadonlyArray<PaletteItem>,
  query: string
): ReadonlyArray<Ranked> =>
  items
    .flatMap((item, order) =>
      Option.toArray(
        Option.map(scorePaletteItem(item, query), (score) => ({
          item,
          score,
          order,
        }))
      )
    )
    .toSorted(
      (left, right) => left.score - right.score || left.order - right.order
    )
    .slice(0, MATCH_LIMIT);

const sectionOf = (
  group: PaletteGroup,
  ranked: ReadonlyArray<Ranked>
): ReadonlyArray<PaletteSection> =>
  ranked.length === 0
    ? []
    : [
        {
          group,
          label: GROUP_LABEL[group],
          items: ranked.map((entry) => entry.item),
        },
      ];

const bestOf = (ranked: ReadonlyArray<Ranked>): number =>
  Option.match(Option.fromUndefinedOr(ranked[0]), {
    onNone: () => Number.POSITIVE_INFINITY,
    onSome: (entry) => entry.score,
  });

export const paletteSectionsOf = (
  source: PaletteSource,
  query: string
): ReadonlyArray<PaletteSection> => {
  const threads = Option.match(source.sidebar, {
    onNone: (): ReadonlyArray<PaletteItem> => [],
    onSome: (sidebar) =>
      threadItemsOf(sidebar, source.earlier, source.activeProject),
  });
  const actions = actionItemsOf(source);

  if (searchTokensOf(query).length === 0) {
    return [
      ...sectionOf(
        "threads",
        threads
          .slice(0, UNSEARCHED_THREAD_LIMIT)
          .map((item, order) => ({ item, score: 0, order }))
      ),
      ...sectionOf(
        "actions",
        actions.map((item, order) => ({ item, score: 0, order }))
      ),
    ];
  }

  const rankedThreads = rankedOf(threads, query);
  const rankedActions = rankedOf(actions, query);
  const threadSection = sectionOf("threads", rankedThreads);
  const actionSection = sectionOf("actions", rankedActions);

  return bestOf(rankedActions) < bestOf(rankedThreads)
    ? [...actionSection, ...threadSection]
    : [...threadSection, ...actionSection];
};

export const optionsOf = (
  sections: ReadonlyArray<PaletteSection>
): ReadonlyArray<PaletteItem> => sections.flatMap((section) => section.items);

export const wrappedIndex = (index: number, count: number): number =>
  count === 0 ? 0 : ((index % count) + count) % count;
