// The selected project's sidebar list (the user, 2026-10-29): the project's name and root, its one
// project thread on top (the only thread the user talks to), and under it the threads it manages
// (subagents, brief children, workflow nodes) in the work panel's shape (U-9): the live ones, those
// that ask the user first, then newest first; the resting and failed ones folded under
// "Resting", with their count; each group six rows, then twelve more per "Show more", so the list
// never grows without limit. A row is one line (Ink, the user, 2026-11-14): its status mark, its
// title, and at its end one word or one age, never both: the status word, in its tone, when the
// thread waits on the user, is held or failed; its age while it works; nothing while it rests,
// where the mark alone tells Done from Idle. The open row is on the wash with an ink bar at the
// sidebar's edge. No Active, Settled, Pinned or Snoozed groups.
// Every row opens its thread. The project thread's row counts its goal's criteria when it holds one
// ("2/4 met", from the row's tally; plan 6H). Under them, "Previous (n)" folds the project's earlier
// project threads, the ones a refresh replaced (ADR 0048), newest first; each opens read only. The
// project's head carries its menu (rename, remove; U-10). The foot holds Usage and Settings, with no
// meters.

import {
  goalTallyShort,
  goalTallyText,
} from "@cairn/client-logic/GoalProgress";
import { showMoreCount } from "@cairn/client-logic/ThreadLineage";
import type { LineageWindow } from "@cairn/client-logic/ThreadLineage";
import type { ProjectShell, ThreadShell } from "@cairn/protocol/Shell";
import { Option } from "effect";
import type { Html } from "effect/ui/html";

import { buttonDefaults, button } from "../ui/Button.ts";
import type { Child } from "../ui/Child.ts";
import {
  FEEDBACK_MOTION,
  FOCUS_RING_INSET,
  HIT_HEIGHT,
  MEASURED,
  TYPE,
  WEIGHT_MEDIUM,
  WEIGHT_STRONG,
} from "../ui/Classes.ts";
import { classNames } from "../ui/ClassNames.ts";
import { disclosure } from "../ui/Disclosure.ts";
import { glyph, statusGlyph } from "../ui/Glyph.ts";
import { Gauge, Plus, Settings } from "../ui/Phosphor.ts";
import { TONE_TEXT } from "../ui/Tone.ts";
import type { RowStatus } from "./Derived.ts";
import { manageItem, menuAnchor } from "./Manage.ts";
import { Message } from "./Message.ts";
import { ManageAction, MenuTarget } from "./Model.ts";
import type { ManagedGroup } from "./Model.ts";

/** A managed thread as its row shows it. */
export interface ManagedRow {
  readonly thread: ThreadShell;
  readonly row: RowStatus;
  /** Its status word and its age, as one phrase. */
  readonly meta: string;
  /** Its age alone. */
  readonly age: string;
  readonly isOpen: boolean;
}

/**
 * The threads the project thread manages, in the work panel's shape (U-9): the live ones (those
 * that ask the user first) in a window, and the resting and failed ones folded behind their count,
 * in a window of their own, so the list never grows without limit on screen.
 */
export interface ManagedContent {
  /** Every thread the project thread manages. */
  readonly count: number;
  readonly live: LineageWindow<ManagedRow>;
  readonly resting: LineageWindow<ManagedRow>;
  readonly restingCount: number;
  readonly isRestingOpen: boolean;
  /**
   * The open thread's row while it rests in the closed fold: drawn under the fold's header, so the
   * list still says where the user is. Each window keeps the open row in it too.
   */
  readonly openResting: Option.Option<ManagedRow>;
}

/** The project thread as its row shows it. */
export interface ProjectThreadRow {
  readonly thread: ThreadShell;
  readonly row: RowStatus;
  readonly age: string;
  readonly isOpen: boolean;
}

/** An earlier project thread as its row in the "Previous" fold shows it. */
export interface PreviousRow {
  readonly thread: ThreadShell;
  /** How long ago a refresh replaced it. */
  readonly age: string;
  readonly isOpen: boolean;
}

/** The "Previous" fold: the project's earlier project threads read so far. */
export interface PreviousContent {
  readonly isOpen: boolean;
  readonly rows: ReadonlyArray<PreviousRow>;
  /** Another page follows the rows shown. */
  readonly hasMore: boolean;
  readonly isLoading: boolean;
  readonly failure: Option.Option<string>;
}

/** What the sidebar list shows for the selected project. */
export interface SidebarContent {
  readonly project: Option.Option<ProjectShell>;
  readonly projectThread: Option.Option<ProjectThreadRow>;
  readonly managed: ManagedContent;
  /** None until the project's earlier project threads are read, and while it has none. */
  readonly previous: Option.Option<PreviousContent>;
  /** The project's menu is open. */
  readonly isProjectMenuOpen: boolean;
  /** The route is the usage page or the settings page: its foot button shows as current. */
  readonly current: "usage" | "settings" | "none";
}

const ROW = classNames(
  "relative flex min-h-8.5 w-full min-w-0 cursor-pointer items-center gap-(--space-2) rounded-(--radius-small) px-(--space-2) text-start text-ink-2 hover:bg-select-1 aria-[current=page]:bg-select-3 aria-[current=page]:text-ink-1 aria-[current=page]:hover:bg-select-4",
  // The open row's ink bar, at the sidebar's edge (the list's inline padding is the gap).
  "before:pointer-events-none before:absolute before:inset-y-1.5 before:-start-1.5 before:w-0.5 before:rounded-(--radius-mark) aria-[current=page]:before:bg-ink-1",
  HIT_HEIGHT,
  FOCUS_RING_INSET,
  FEEDBACK_MOTION
);

/**
 * What ends a row: the status word in its tone when the thread waits on the user, is held or
 * failed; its age while it works; nothing while it rests.
 */
const aside = (h: Html.H<Message>, row: RowStatus, age: string) => {
  if (row.category === "resting") {
    return null;
  }

  return row.category === "active"
    ? h.span
        .attr("data-testid", "shell-row-age")
        .class(classNames("shrink-0 text-ink-3", MEASURED, TYPE.small))
        .children(age)
    : h.span
        .attr("data-testid", "shell-row-word")
        .attr("aria-hidden", "true")
        .class(classNames("shrink-0", TONE_TEXT[row.status.tone], TYPE.small))
        .children(row.status.word);
};

/** A status mark with its word for assistive technology; the word is the row's title attribute. */
const mark = (h: Html.H<Message>, row: RowStatus) =>
  h.span
    .attr("data-testid", "shell-status")
    .attr("title", row.status.word)
    .class(classNames("inline-flex shrink-0", TONE_TEXT[row.status.tone]))
    .children(
      statusGlyph(h, row.status.mark, "regular"),
      h.span.class("sr-only").children(row.status.word)
    );

const projectThreadView = (h: Html.H<Message>, top: ProjectThreadRow) =>
  h.button
    .attr("type", "button")
    .attr("data-testid", "shell-project-thread")
    .attr("data-thread-item", top.thread.id)
    .attr("aria-current", top.isOpen ? "page" : undefined)
    .on("click", Message.ClickedThread({ threadId: top.thread.id }))
    .class(classNames(ROW, "text-ink-1"))
    .children(
      mark(h, top.row),
      h.span
        .class(classNames("min-w-0 flex-1 truncate", TYPE.ui, WEIGHT_MEDIUM))
        .children("Project thread"),
      Option.match(top.thread.goal, {
        onNone: () => null,
        onSome: (tally) =>
          h.span
            .attr("data-testid", "shell-goal-tally")
            .attr("data-met", String(tally.met))
            .attr("data-total", String(tally.total))
            .attr("title", `Goal: ${goalTallyText(tally)}`)
            .class(classNames("shrink-0 tabular-nums text-ink-2", TYPE.small))
            .children(goalTallyShort(tally)),
      }),
      aside(h, top.row, top.age)
    );

const managedView = (h: Html.H<Message>, managed: ManagedRow) =>
  h.li.children(
    h.button
      .attr("type", "button")
      .attr("data-testid", "shell-managed-thread")
      .attr("data-thread-item", managed.thread.id)
      .attr("title", managed.meta)
      .attr("aria-current", managed.isOpen ? "page" : undefined)
      .on("click", Message.ClickedThread({ threadId: managed.thread.id }))
      .class(ROW)
      .children(
        mark(h, managed.row),
        h.span
          .attr("data-testid", "shell-row-title")
          .class(
            classNames(
              "min-w-0 flex-1 truncate",
              TYPE.ui,
              Option.isSome(managed.thread.pendingRuntimeRequest)
                ? WEIGHT_STRONG
                : WEIGHT_MEDIUM
            )
          )
          .children(managed.thread.title),
        aside(h, managed.row, managed.age)
      )
  );

const head = (h: Html.H<Message>, project: ProjectShell, isMenuOpen: boolean) =>
  h.div
    .class(
      "flex h-14 shrink-0 items-center gap-(--space-2) border-b border-stroke-1 ps-(--space-4) pe-(--space-2)"
    )
    .children(
      h.div.class("flex min-w-0 flex-1 flex-col justify-center").children(
        h.h2
          .attr("data-testid", "shell-project-title")
          .class(classNames("truncate text-ink-1", TYPE.body, WEIGHT_STRONG))
          .children(project.title),
        h.span
          .class(
            classNames(
              "truncate font-(family-name:--font-code) text-ink-3",
              TYPE.small
            )
          )
          .children(project.workspaceRoot)
      ),
      menuAnchor(h, {
        target: MenuTarget.Project({ projectId: project.id }),
        label: `${project.title} project actions`,
        testId: "shell-project-menu",
        isOpen: isMenuOpen,
        items: [
          manageItem(
            h,
            "Rename project",
            ManageAction.RenameProject({ projectId: project.id })
          ),
          manageItem(
            h,
            "Remove project",
            ManageAction.RemoveProject({ projectId: project.id })
          ),
        ],
      })
    );

const previousRowView = (h: Html.H<Message>, row: PreviousRow) =>
  h.li.children(
    h.button
      .attr("type", "button")
      .attr("data-testid", "shell-previous-thread")
      .attr("data-thread-item", row.thread.id)
      .attr("aria-current", row.isOpen ? "page" : undefined)
      .on("click", Message.ClickedPreviousThread({ thread: row.thread }))
      .class(ROW)
      .children(
        h.span
          .class(classNames("min-w-0 flex-1 truncate", TYPE.ui, WEIGHT_MEDIUM))
          .children(row.thread.title),
        h.span
          .class(classNames("shrink-0 tabular-nums text-ink-3", TYPE.small))
          .children(row.age)
      )
  );

/** "Previous (n)": the project's earlier project threads, folded; each opens read only. */
const previousSection = (
  h: Html.H<Message>,
  previous: Option.Option<PreviousContent>,
  idSuffix: string
) =>
  Option.match(previous, {
    onNone: () => null,
    onSome: (content) =>
      h.div
        .attr("data-testid", "shell-previous")
        .class("px-(--space-1-5) pt-(--space-4)")
        .children(
          disclosure(
            h,
            {
              id: `shell-previous${idSuffix}`,
              isOpen: content.isOpen,
              onToggle: () => Message.ClickedPreviousThreads(),
              isDisabled: false,
              attributes: { "data-testid": "shell-previous-toggle" },
            },
            {
              glyph: Option.none(),
              title: `Previous (${String(content.rows.length)}${content.hasMore ? "+" : ""})`,
              tally: Option.none(),
              body: [
                h.ul
                  .attr("data-testid", "shell-previous-list")
                  .attr("aria-label", "Earlier project threads")
                  .class("flex flex-col gap-(--space-0-5)")
                  .children(
                    ...content.rows.map((row) => previousRowView(h, row))
                  ),
                content.hasMore
                  ? button(
                      h,
                      {
                        ...buttonDefaults<Message>(),
                        variant: "ghost",
                        size: "small",
                        isBusy: content.isLoading,
                        onClick: Option.some(
                          Message.ClickedMorePreviousThreads()
                        ),
                        attributes: { "data-testid": "shell-previous-more" },
                      },
                      ["Show more"]
                    )
                  : null,
                Option.match(content.failure, {
                  onNone: () => null,
                  onSome: (text) =>
                    h.p
                      .attr("role", "status")
                      .class(
                        classNames("px-(--space-2) text-ink-2", TYPE.small)
                      )
                      .children(text),
                }),
              ],
            }
          )
        ),
  });

const noProjectThread = (h: Html.H<Message>, projectId: ProjectShell["id"]) =>
  h.div
    .attr("data-testid", "shell-no-project-thread")
    .class("flex flex-col gap-(--space-2) px-(--space-4) py-(--space-4)")
    .children(
      h.p
        .class(classNames("text-ink-2", TYPE.ui))
        .children(
          "No project thread yet. The first message you send here starts it."
        ),
      button(
        h,
        {
          ...buttonDefaults<Message>(),
          size: "small",
          onClick: Option.some(
            Message.ClickedStartProjectThread({ projectId })
          ),
        },
        [glyph(h, Plus, "plus", "small"), "Start the project thread"]
      )
    );

/** "Show N more" under a managed group, while it hides rows. */
const managedMore = (h: Html.H<Message>, hidden: number, group: ManagedGroup) =>
  hidden <= 0
    ? null
    : h.div.class("px-(--space-1-5)").children(
        button(
          h,
          {
            ...buttonDefaults<Message>(),
            variant: "ghost",
            size: "small",
            onClick: Option.some(Message.ClickedMoreManaged({ group })),
            attributes: {
              "data-testid": "shell-managed-more",
              "data-group": group,
            },
          },
          [`Show ${String(showMoreCount(hidden))} more`]
        )
      );

const managedList = (
  h: Html.H<Message>,
  testId: string,
  rows: ReadonlyArray<ManagedRow>
) =>
  h.ul
    .attr("data-testid", testId)
    .class("flex flex-col gap-(--space-0-5) px-(--space-1-5)")
    .children(...rows.map((each) => managedView(h, each)));

const managedSection = (
  h: Html.H<Message>,
  managed: ManagedContent,
  idSuffix: string
) => [
  h.div
    .class(
      classNames(
        "flex items-center justify-between px-(--space-4) pt-(--space-4) pb-(--space-1-5) text-ink-3",
        TYPE.small
      )
    )
    .children(
      h.h3.children("Threads it manages"),
      h.span
        .attr("data-testid", "shell-managed-count")
        .class("tabular-nums")
        .children(String(managed.count))
    ),
  managed.count === 0
    ? h.p
        .attr("data-testid", "shell-managed-empty")
        .class(classNames("px-(--space-4) text-ink-3", TYPE.small))
        .children("Subagents, briefs and workflow nodes it starts show here.")
    : null,
  managed.live.visibleRows.length === 0
    ? null
    : managedList(h, "shell-managed-list", managed.live.visibleRows),
  managedMore(h, managed.live.hiddenCount, "live"),
  managed.restingCount === 0
    ? null
    : h.div
        .attr("data-testid", "shell-resting")
        .class("px-(--space-1-5) pt-(--space-1-5)")
        .children(
          disclosure(
            h,
            {
              id: `shell-resting${idSuffix}`,
              isOpen: managed.isRestingOpen,
              onToggle: () => Message.ClickedRestingThreads(),
              isDisabled: false,
              attributes: { "data-testid": "shell-resting-toggle" },
            },
            {
              glyph: Option.none(),
              title: "Resting",
              tally: Option.some(
                h.span
                  .attr("data-testid", "shell-resting-count")
                  .class(classNames("text-ink-3", MEASURED, TYPE.small))
                  .children(String(managed.restingCount))
              ),
              body: [
                managedList(
                  h,
                  "shell-resting-list",
                  managed.resting.visibleRows
                ),
                managedMore(h, managed.resting.hiddenCount, "resting"),
              ],
            }
          )
        ),
  Option.match(managed.openResting, {
    onNone: () => null,
    onSome: (open) => managedList(h, "shell-resting-open", [open]),
  }),
];

const footButton = (
  h: Html.H<Message>,
  testId: string,
  label: string,
  icon: Child<Message>,
  message: Message,
  isCurrent: boolean
) =>
  h.button
    .attr("type", "button")
    .attr("data-testid", testId)
    .attr("aria-current", isCurrent ? "page" : undefined)
    .on("click", message)
    .class(
      classNames(
        "flex min-h-8.5 w-full min-w-0 cursor-pointer items-center gap-(--space-2) rounded-(--radius-small) px-(--space-2) text-start text-ink-2 hover:bg-select-1 hover:text-ink-1 aria-[current=page]:bg-select-3 aria-[current=page]:text-ink-1",
        "pointer-coarse:h-(--hit-target)",
        TYPE.ui,
        WEIGHT_MEDIUM,
        FOCUS_RING_INSET,
        FEEDBACK_MOTION
      )
    )
    .children(icon, h.span.children(label));

/** The foot: Usage and Settings as two quiet rows, like the list's, with no meters. */
export const foot = (h: Html.H<Message>, current: SidebarContent["current"]) =>
  h.div
    .attr("data-testid", "shell-foot")
    .class(
      "flex shrink-0 flex-col gap-(--space-0-5) border-t border-stroke-1 px-(--space-1-5) pt-(--space-2) pb-[max(var(--space-2),env(safe-area-inset-bottom))]"
    )
    .children(
      footButton(
        h,
        "shell-usage",
        "Usage",
        glyph(h, Gauge, "gauge", "regular"),
        Message.ClickedUsage(),
        current === "usage"
      ),
      footButton(
        h,
        "shell-settings",
        "Settings",
        glyph(h, Settings, "settings", "regular"),
        Message.ClickedSettings(),
        current === "settings"
      )
    );

/**
 * The selected project's list: its head, its project thread, the threads it manages, the earlier
 * ones, the foot. `idSuffix` keeps element ids unique while the phone's sheet draws a second copy.
 */
export const sidebarList = (
  h: Html.H<Message>,
  content: SidebarContent,
  idSuffix = ""
) =>
  h.div
    .attr("data-testid", "shell-sidebar")
    .class("flex min-h-0 min-w-0 flex-1 flex-col bg-surface-sidebar")
    .children(
      ...Option.match(content.project, {
        onNone: () => [
          h.div
            .attr("data-testid", "shell-no-projects")
            .class(
              classNames("px-(--space-4) py-(--space-6) text-ink-2", TYPE.ui)
            )
            .children(
              "Add a project to start. Its project thread will show here."
            ),
        ],
        onSome: (project) => [
          head(h, project, content.isProjectMenuOpen),
          h.div.class("min-h-0 flex-1 overflow-y-auto pb-(--space-3)").children(
            ...Option.match(content.projectThread, {
              onNone: () => [noProjectThread(h, project.id)],
              onSome: (top) => [
                h.div
                  .class("px-(--space-1-5) pt-(--space-2)")
                  .children(projectThreadView(h, top)),
                ...managedSection(h, content.managed, idSuffix),
              ],
            }),
            previousSection(h, content.previous, idSuffix)
          ),
        ],
      }),
      foot(h, content.current)
    );
