import { managedGroupsOf } from "@cairn/client-logic/Sidebar";
import { lineageWindow } from "@cairn/client-logic/ThreadLineage";
import type { LineageWindow } from "@cairn/client-logic/ThreadLineage";
import { formatSidebarAge } from "@cairn/client-logic/Time";
import { Array, Option, Predicate, Record } from "effect";
import type { Html } from "effect/ui/html";

import { buttonDefaults, button } from "../ui/Button.ts";
import { TYPE } from "../ui/Classes.ts";
import { classNames } from "../ui/ClassNames.ts";
import {
  managedAgeOf,
  managedMetaOf,
  managedThreadsFor,
  openEarlierThreadOf,
  openThreadOf,
  projectMarkOf,
  projectOfThread,
  projectThreadAgeOf,
  projectThreadFor,
  railProjectsOf,
  requestsOf,
  rowStatusOf,
  selectedProjectOf,
  threadRoleOf,
} from "./Derived.ts";
import { headerActions, headerLead } from "./Header.ts";
import type { HeaderContent } from "./Header.ts";
import type { ManageNames } from "./ManageDialog.ts";
import { Message } from "./Message.ts";
import { ManageAction, MenuTarget } from "./Model.ts";
import type { Model } from "./Model.ts";
import { projectFaviconUrl, rail } from "./Rail.ts";
import type { RailBubble, RailDirection } from "./Rail.ts";
import { scratchHeadExtras } from "./Scratch.ts";
import { sidebarList } from "./Sidebar.ts";
import type {
  ManagedContent,
  ManagedRow,
  PreviousContent,
  SidebarContent,
} from "./Sidebar.ts";

type H = Html.H<Message>;

export const railBubblesOf = (model: Model): ReadonlyArray<RailBubble> => {
  const requests = requestsOf(model);
  const selected = selectedProjectOf(model);

  return railProjectsOf(model).map((project) => ({
    project,
    isSelected: Option.exists(selected, (each) => each.id === project.id),
    mark: projectMarkOf(model, project, requests),
    favicon: Record.get(model.favicons, project.id),
    faviconUrl: projectFaviconUrl(project.id),
  }));
};

const footCurrentOf = (model: Model): SidebarContent["current"] => {
  if (Predicate.isTagged(model.context.route, "Usage")) {
    return "usage";
  }

  return Predicate.isTagged(model.context.route, "Settings")
    ? "settings"
    : "none";
};

const isMenuOpen = (model: Model, target: MenuTarget): boolean =>
  Option.exists(model.menu, (open) =>
    MenuTarget.match(open, {
      Project: ({ projectId }) =>
        Predicate.isTagged(target, "Project") && target.projectId === projectId,
      Thread: ({ threadId }) =>
        Predicate.isTagged(target, "Thread") && target.threadId === threadId,
    })
  );

const previousContentOf = (
  model: Model,
  projectId: Option.Option<string>
): Option.Option<PreviousContent> => {
  const { previous } = model;

  if (
    !Option.isSome(projectId) ||
    !Option.contains(previous.projectId, projectId.value)
  ) {
    return Option.none();
  }

  const routed = Predicate.isTagged(model.context.route, "Thread")
    ? Option.some(model.context.route.params.threadId)
    : Option.none();

  const rows = Option.match(previous.rows, {
    onNone: () => [],
    onSome: (read) => read.threads,
  });

  if (rows.length === 0 && Option.isNone(previous.failure)) {
    return Option.none();
  }

  return Option.some({
    isOpen: previous.isOpen,
    rows: rows.map((thread) => ({
      thread,
      age: formatSidebarAge(
        Option.getOrElse(thread.archivedAt, () => thread.updatedAt),
        model.nowMs
      ),
      isOpen: Option.contains(routed, thread.id),
    })),
    hasMore: Option.exists(previous.rows, (read) => Option.isSome(read.next)),
    isLoading: previous.isLoading,
    failure: previous.failure,
  });
};

const windowKeepingOpen = (
  rows: ReadonlyArray<ManagedRow>,
  shown: number
): LineageWindow<ManagedRow> => {
  const window = lineageWindow(rows, shown);

  const open = rows
    .slice(window.visibleRows.length)
    .find((each) => each.isOpen);

  return open === undefined
    ? window
    : {
        visibleRows: [...window.visibleRows, open],
        hiddenCount: window.hiddenCount - 1,
      };
};

const managedContentOf = (
  model: Model,
  rows: ReadonlyArray<ManagedRow>
): ManagedContent => {
  const groups = managedGroupsOf(rows, (each) => each.row.category);
  const list = model.managedList;

  return {
    count: rows.length,
    live: windowKeepingOpen(groups.live, list.shownLive),
    resting: windowKeepingOpen(groups.resting, list.shownResting),
    restingCount: groups.resting.length,
    isRestingOpen: list.isRestingOpen,
    openResting: list.isRestingOpen
      ? Option.none()
      : Option.fromUndefinedOr(groups.resting.find((each) => each.isOpen)),
  };
};

export const sidebarContentOf = (model: Model): SidebarContent => {
  const requests = requestsOf(model);
  const { nowMs } = model;
  const project = selectedProjectOf(model);
  const openId = Option.map(openThreadOf(model), (thread) => thread.id);

  const top = Option.flatMap(project, (each) => projectThreadFor(model, each));

  return {
    project,
    projectThread: Option.map(top, (thread) => ({
      thread,
      row: rowStatusOf(thread, requests, nowMs),
      age: projectThreadAgeOf(thread, nowMs),
      isOpen: Option.contains(openId, thread.id),
    })),
    managed: managedContentOf(
      model,
      Option.match(top, {
        onNone: () => [],
        onSome: (thread) =>
          managedThreadsFor(model, thread).map((managed) => {
            const row = rowStatusOf(managed, requests, nowMs);

            return {
              thread: managed,
              row,
              meta: managedMetaOf(managed, row, nowMs),
              age: managedAgeOf(managed, nowMs),
              isOpen: Option.contains(openId, managed.id),
            };
          }),
      })
    ),
    previous: previousContentOf(
      model,
      Option.map(project, (each) => each.id)
    ),
    isProjectMenuOpen: Option.exists(project, (each) =>
      isMenuOpen(model, MenuTarget.Project({ projectId: each.id }))
    ),
    current: footCurrentOf(model),
  };
};

const ROLE_WORDS = {
  "project-thread": "project thread",
  scratch: "scratch thread",
  thread: "thread",
} as const;

const PAGE_TITLES = {
  Hero: "",
  Thread: "Thread",
  Draft: "New thread",
  Settings: "Settings",
  Usage: "Usage",
  NotFound: "Not found",
} as const;

export const headerContentOf = (model: Model): HeaderContent => {
  const scratchHint = model.isMac ? "⌘J" : "Ctrl+J";
  const { route } = model.context;

  const plain = (title: string): HeaderContent => ({
    title,
    role: Option.none(),
    status: Option.none(),
    canRefresh: false,
    menu: Option.none(),
    scratchHint,
  });

  if (Predicate.isTagged(route, "Hero")) {
    return plain(
      Option.getOrElse(
        Option.map(selectedProjectOf(model), (project) => project.title),
        () => "Cairn"
      )
    );
  }

  if (!Predicate.isTagged(route, "Thread")) {
    return plain(PAGE_TITLES[route._tag]);
  }

  return Option.match(openThreadOf(model), {
    onNone: () =>
      Option.match(openEarlierThreadOf(model), {
        onNone: () => plain(PAGE_TITLES.Thread),
        onSome: (thread) => ({
          ...plain(thread.title),
          role: Option.some("earlier project thread"),
        }),
      }),
    onSome: (thread) => {
      const role = threadRoleOf(model, thread);
      const project = projectOfThread(model, thread);
      const row = rowStatusOf(thread, requestsOf(model), model.nowMs);
      const projectTitle = Option.map(project, (each) => each.title);

      return {
        title:
          role === "project-thread"
            ? Option.getOrElse(projectTitle, () => thread.title)
            : thread.title,
        role: Option.some(
          role === "managed"
            ? Option.match(projectTitle, {
                onNone: () => "managed thread",
                onSome: (title) => `managed by ${title}'s project thread`,
              })
            : ROLE_WORDS[role]
        ),
        status: Option.some(row),
        canRefresh: role === "project-thread",
        menu:
          role === "project-thread"
            ? Option.none()
            : Option.some({
                threadId: thread.id,
                isOpen: isMenuOpen(
                  model,
                  MenuTarget.Thread({ threadId: thread.id })
                ),
              }),
        scratchHint,
      };
    },
  });
};

export const scratchKeysOf = (model: Model): ReadonlyArray<string> =>
  model.isMac ? ["⌘", "J"] : ["Ctrl", "J"];

export const navigation = (h: H, model: Model, direction: RailDirection) => [
  rail(h, direction, railBubblesOf(model)),
  sidebarList(h, sidebarContentOf(model), `-${direction}`),
];

export const columnView = (h: H, model: Model) =>
  h.aside
    .attr("data-testid", "shell-column")
    .attr("aria-label", "Projects and threads")
    .class("flex w-64 shrink-0 border-e border-stroke-1 max-md:hidden xl:w-88")
    .children(...navigation(h, model, "column"));

export const sheetView = (h: H, model: Model) =>
  model.isSheetOpen
    ? h.div
        .attr("data-testid", "sidebar-sheet")
        .class("contents md:hidden")
        .children(
          h.div
            .attr("aria-hidden", "true")
            .on("click", Message.ClickedCloseSheet())
            .class("fixed inset-0 z-(--layer-scrim) bg-scrim md:hidden"),
          h.div
            .attr("role", "dialog")
            .attr("aria-label", "Projects and threads")
            .class(
              "fixed inset-y-0 start-0 z-(--layer-sheet) flex w-[min(22rem,88vw)] flex-col border-e border-stroke-1 bg-surface-sidebar pt-[env(safe-area-inset-top)] shadow-(--elevation-3) md:hidden"
            )
            .children(...navigation(h, model, "row"))
        )
    : null;

export const headerLeadView = (h: H, model: Model) =>
  headerLead(h, headerContentOf(model));

export const headerActionsView = (h: H, model: Model) =>
  headerActions(h, headerContentOf(model));

export const refreshProjectTitleOf = (model: Model): string =>
  Option.getOrElse(
    Option.map(selectedProjectOf(model), (project) => project.title),
    () => "this project"
  );

export const scratchHeadView = (h: H, model: Model) =>
  scratchHeadExtras(h, model.scratch, scratchKeysOf(model));

const projectNames = (model: Model, projectId: string): ManageNames =>
  Option.match(
    Array.findFirst(
      railProjectsOf(model),
      (project) => project.id === projectId
    ),
    {
      onNone: () => ({ name: "this project", folder: "its folder" }),
      onSome: (project) => ({
        name: project.title,
        folder: project.workspaceRoot,
      }),
    }
  );

export const manageNamesOf = (model: Model): ManageNames =>
  Option.match(model.manage, {
    onNone: () => ({ name: "", folder: "" }),
    onSome: ({ action }) =>
      ManageAction.match(action, {
        RenameProject: ({ projectId }) => projectNames(model, projectId),
        RemoveProject: ({ projectId }) => projectNames(model, projectId),
        RenameThread: () => ({ name: "", folder: "" }),
      }),
  });

export const isEarlierThreadOpen = (model: Model): boolean =>
  Option.isSome(openEarlierThreadOf(model));

export const earlierLaneView = (h: H, model: Model) =>
  Option.match(openEarlierThreadOf(model), {
    onNone: () => null,
    onSome: (thread) =>
      h.div
        .attr("data-testid", "earlier-thread-lane")
        .attr("role", "status")
        .class(
          "chat-composer-lane w-full shrink-0 px-(--space-2) pt-(--space-2) pb-[calc(env(safe-area-inset-bottom)+var(--space-3))] sm:px-(--space-5)"
        )
        .children(
          h.div
            .class(
              "mx-auto flex w-full max-w-(--chat-content-max-width) flex-wrap items-center gap-(--space-3) rounded-(--radius-large) border border-stroke-2 bg-surface-raised px-(--space-4) py-(--space-3)"
            )
            .children(
              h.p
                .class(classNames("min-w-0 flex-1 text-ink-2", TYPE.ui))
                .children(
                  "An earlier project thread, kept to read. A refresh replaced it, so new messages go to the project thread."
                ),
              button(
                h,
                {
                  ...buttonDefaults<Message>(),
                  size: "small",
                  onClick: Option.some(
                    Message.ClickedOpenProjectThread({
                      projectId: thread.projectId,
                    })
                  ),
                  attributes: { "data-testid": "earlier-thread-open-project" },
                },
                ["Open the project thread"]
              )
            )
        ),
  });
