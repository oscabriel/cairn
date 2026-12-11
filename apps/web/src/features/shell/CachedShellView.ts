import type { BrainId, ThreadId } from "@cairn/domain/Ids";
import type {
  ProjectRow,
  ShellSidebar,
  ThreadRow,
} from "@cairn/domain/views/ShellSidebarView";
import { Option } from "effect";
import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

import { formatRoute, Route } from "../../domain/Route.ts";
import { CountBadge } from "../../kit/Badge.ts";
import {
  FEEDBACK_MOTION,
  FOCUS_RING_INSET,
  TYPE,
  WEIGHT_MEDIUM,
  WEIGHT_STRONG,
  classNames,
} from "../../kit/Classes.ts";
import { TONE_TEXT } from "../../kit/Tone.ts";
import type { ConnectionState } from "../../queries/ConnectionSupervisor.ts";
import { describeThreadRow, titleOr } from "../Describe.ts";
import { cachedMarkOf } from "./CachedShells.ts";
import { orderedManaged } from "./ProjectThreads.ts";
import { activeProjectOf, railBubble } from "./ShellFrame.ts";
import { SIDEBAR_ROOM_CLASS, sidebarWidthClass } from "./SidebarEdge.ts";

export interface CachedShellContent<Msg, R> {
  readonly brainId: BrainId;
  readonly brainName: string;
  readonly state: Option.Option<ConnectionState>;
  readonly route: Route;
  readonly sidebar: ShellSidebar;
  readonly sidebarHidden: boolean;
  readonly switcher: View.Node<Msg, R>;
  readonly body: View.Children<Msg, R>;
  readonly navigate: (path: string) => Msg;
}

const threadPathOf = (brainId: BrainId, threadId: ThreadId): string =>
  formatRoute(Route.Thread({ brainId, threadId }));

const projectPathOf = (brainId: BrainId, row: ProjectRow): string =>
  Option.match(row.projectThread, {
    onNone: () => formatRoute(Route.BrainHome({ brainId })),
    onSome: (thread) => threadPathOf(brainId, thread.threadId),
  });

const openThreadOf = (route: Route): Option.Option<ThreadId> =>
  route._tag === "Thread" ? Option.some(route.threadId) : Option.none();

const cachedThreadRow = <Msg, R>(
  h: Html.H<Msg>,
  content: CachedShellContent<Msg, R>,
  row: ThreadRow,
  fallback: string
) => {
  const state = describeThreadRow(row);
  const open = Option.contains(openThreadOf(content.route), row.threadId);

  return h.li.key(row.threadId).children(
    h.button
      .attrs({
        type: "button",
        "data-slot": "thread-row",
        "data-thread": row.threadId,
        "aria-current": open ? "page" : undefined,
      })
      .class(
        classNames(
          "flex w-full min-w-0 items-center gap-(--space-2) rounded-[8px] px-2 py-1.5 text-start",
          FOCUS_RING_INSET,
          FEEDBACK_MOTION,
          open ? "bg-select-3 text-ink-1" : "hover:bg-sidebar-row-hover"
        )
      )
      .on(
        "click",
        content.navigate(threadPathOf(content.brainId, row.threadId))
      )
      .children(
        h.span
          .class("min-w-0 flex-1 truncate text-ink-1", TYPE.small)
          .children(titleOr(row.title, fallback)),
        row.pendingRequests > 0 &&
          CountBadge(h, "waiting", row.pendingRequests),
        h.span
          .class(
            "shrink-0",
            TYPE.micro,
            state.tone === "neutral" ? "text-ink-3" : TONE_TEXT[state.tone]
          )
          .children(state.word)
      )
  );
};

const cachedProject = <Msg, R>(
  h: Html.H<Msg>,
  content: CachedShellContent<Msg, R>,
  row: ProjectRow
) => {
  const { awake } = orderedManaged(row.managed);

  return h.div
    .attrs({ "data-slot": "project-threads", "data-project": row.projectId })
    .class("flex flex-col gap-(--space-2)")
    .children(
      h.h2
        .class(
          "min-w-0 truncate px-1.5 text-ink-1 tracking-[-0.01em]",
          TYPE.body,
          WEIGHT_STRONG
        )
        .children(row.title),
      h.ul
        .attr("aria-label", `${row.title} threads`)
        .class("flex flex-col gap-0.5")
        .children(
          ...Option.toArray(row.projectThread).map((thread) =>
            cachedThreadRow(
              h,
              content,
              { ...thread, title: Option.none() },
              "Project thread"
            )
          ),
          ...awake.map((thread) =>
            cachedThreadRow(h, content, thread, "Untitled thread")
          )
        )
    );
};

export const CachedShellView = <Msg, R>(
  h: Html.H<Msg>,
  content: CachedShellContent<Msg, R>
) => {
  const active = activeProjectOf(content.sidebar, content.route, Option.none());
  const listHidden =
    content.sidebarHidden &&
    Option.match(content.state, {
      onNone: () => true,
      onSome: (state) => state === "connecting",
    });
  const folders = content.sidebar.rows.filter((row) => !row.isScratch);

  return h.div
    .attrs({ "data-slot": "brain-offline", "data-cached": "true" })
    .class("flex h-dvh w-full bg-surface-frame text-ink-1")
    .children(
      h.nav
        .attrs({ "data-slot": "rail", "aria-label": "Brains and projects" })
        .class(
          "flex w-[52px] shrink-0 flex-col items-center gap-(--space-2) overflow-y-auto bg-surface-rail py-(--space-3)"
        )
        .children(
          content.switcher,
          h.div.attr("aria-hidden", "true").class("my-1 h-px w-6 bg-stroke-2"),
          h.ul
            .attr("aria-label", "Projects")
            .class("flex flex-col items-center gap-(--space-2)")
            .children(
              folders.map((row) =>
                railBubble(
                  h,
                  row,
                  Option.exists(
                    active,
                    (shown) => shown.projectId === row.projectId
                  ),
                  content.navigate(projectPathOf(content.brainId, row))
                )
              )
            )
        ),
      h.div
        .class(
          "flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto bg-surface-ground md:my-2 md:mr-2 md:flex-row md:overflow-hidden md:rounded-xl md:shadow-(--elevation-1)"
        )
        .children(
          h.aside
            .attrs({
              "data-slot": "sidebar",
              "data-hidden": listHidden ? "true" : "false",
              "aria-label": "Project threads",
            })
            .class(
              "order-2 flex w-full shrink-0 flex-col gap-(--space-2) p-2 md:order-1 md:overflow-y-auto md:border-r md:border-stroke-1 md:bg-surface-sidebar",
              SIDEBAR_ROOM_CLASS,
              sidebarWidthClass(listHidden)
            )
            .children(
              h.p
                .attrs({ "data-slot": "shell-catching-up", role: "status" })
                .class(
                  "inline-flex items-center gap-1.5 px-1.5 pt-1 text-ink-3",
                  TYPE.micro
                )
                .children(
                  h.span
                    .attr("aria-hidden", "true")
                    .class(
                      "inline-block size-1.5 rounded-(--radius-round) bg-tone-waiting"
                    ),
                  h.span
                    .class(WEIGHT_MEDIUM)
                    .children(
                      `${content.brainName} · ${cachedMarkOf(content.state)}`
                    )
                ),
              Option.match(active, {
                onNone: () =>
                  h.p
                    .class("px-2 text-ink-3", TYPE.small)
                    .children("No projects yet."),
                onSome: (row) => cachedProject(h, content, row),
              })
            ),
          h.main
            .class(
              "order-1 flex flex-col items-center justify-center p-(--space-6) md:order-2 md:flex-1"
            )
            .children(
              h.div
                .class("flex w-full max-w-md flex-col gap-(--space-3)")
                .children(content.body)
            )
        )
    );
};
