import { BRAIN_KEY, BrainId, ProjectId, ThreadId } from "@cairn/domain/Ids";
import type { ApprovalId } from "@cairn/domain/Ids";
import { requestPath, threadPath } from "@cairn/domain/ThreadAddress";
import { DEFAULT_WARN_PERCENT } from "@cairn/domain/Types";
import type { ModelSpec } from "@cairn/domain/Types";
import type { BrainSettings } from "@cairn/domain/views/SettingsView";
import type {
  ProjectRow,
  ShellSidebar,
} from "@cairn/domain/views/ShellSidebarView";
import { DateTime, Match, Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import type { View } from "effect/ui";
import { Html, HtmlSubscription } from "effect/ui/html";

import { Settings } from "../../domain/ClientSettings.ts";
import type { StoredSettings } from "../../domain/ClientSettings.ts";
import { formatRoute, Route } from "../../domain/Route.ts";
import type { CachedShell } from "../../domain/ShellCache.ts";
import { CountBadge } from "../../kit/Badge.ts";
import { Banner } from "../../kit/Banner.ts";
import { Button, IconButton, buttonDefaults } from "../../kit/Button.ts";
import {
  FEEDBACK_MOTION,
  FOCUS_RING,
  PRESS_FEEDBACK,
  TYPE,
  WEIGHT_MEDIUM,
  WEIGHT_STRONG,
  classNames,
} from "../../kit/Classes.ts";
import { DelayedStatus } from "../../kit/DelayedStatus.ts";
import { Icon } from "../../kit/Icons.ts";
import type { IconName } from "../../kit/Icons.ts";
import { SCRIM_CLASS, Sheet } from "../../kit/Sheet.ts";
import { toastRegion } from "../../kit/Toast.ts";
import { ScheduledPageNoDeps } from "../../pages/ScheduledPage.ts";
import { SettingsPageNoDeps } from "../../pages/SettingsPage.ts";
import { UsagePageNoDeps } from "../../pages/UsagePage.ts";
import {
  WorkflowsPageNoDeps,
  WorkflowsWaitingNoDeps,
} from "../../pages/WorkflowsPage.ts";
import { brainLayer } from "../../queries/BrainScope.ts";
import { CairnUi } from "../../queries/CairnUi.ts";
import { MintId, SaveClientSettings } from "../../queries/ClientCommands.ts";
import { ConnectionState } from "../../queries/ConnectionSupervisor.ts";
import {
  BrainLine,
  BrainSwitcherNoDeps,
  brainInitials,
} from "../brains/BrainSwitcher.ts";
import {
  commandFailureText,
  connectionProblemText,
  connectionWord,
} from "../Describe.ts";
import {
  isModelOffered,
  modelNeededText,
  resolveFallbackModel,
} from "../models/ModelResolution.ts";
import {
  CommandPaletteNoDeps,
  PALETTE_LABEL,
} from "../palette/CommandPalette.ts";
import { shownThreadOf } from "../palette/PaletteItems.ts";
import { AddProjectFormNoDeps } from "../projects/AddProjectForm.ts";
import { HeroViewNoDeps } from "../thread/HeroView.ts";
import { OpenedLinkKey } from "../thread/LinkedRequest.ts";
import type { OpenedLink } from "../thread/LinkedRequest.ts";
import { deleteInTurn } from "../thread/ThreadDelete.ts";
import { ThreadPanel, ThreadViewNoDeps } from "../thread/ThreadView.ts";
import { LOCAL_ZONE } from "../thread/TimeFormat.ts";
import { BrainSkew } from "./BrainSkew.ts";
import {
  CATCHING_UP,
  cachedSidebarOf,
  CachedShells,
  ShellCacheKeeper,
} from "./CachedShells.ts";
import { FocusRegion } from "./FocusRegions.ts";
import { PageSignals } from "./PageSignals.ts";
import { ProjectThreadsNoDeps, unreadMark } from "./ProjectThreads.ts";
import {
  INITIAL_UNDER_FAVICON_CLASS,
  FAVICON_HOVER_RING,
  FAVICON_SELECTED_RING,
  RailFaviconNoDeps,
} from "./RailFavicon.ts";
import type { RailFaviconPlace } from "./RailFavicon.ts";
import { ArchivedRow, ArchiveUndoNoDeps } from "./RowActions.ts";
import {
  savedSidebarWidth,
  SHELL_WINDOW_SLOT,
  SIDEBAR_ROOM_CLASS,
  SIDEBAR_FRAME_SLOT,
  sidebarWidthClass,
  ThreadListEdge,
} from "./SidebarEdge.ts";
import { SlowRequests } from "./SlowRequests.ts";
import {
  boundKeys,
  isApplePlatform,
  keyTextOf,
  steppedThreadOf,
  threadWalkOf,
} from "./ThreadKeys.ts";

export const ShellOverlay = Schema.Literals([
  "none",
  "add-brain",
  "scratch",
  "add-project",
  "palette",
]);

export type ShellOverlay = typeof ShellOverlay.Type;

export const ShellFrameMessage = UiSchema.TaggedEnum({
  Navigated: { path: Schema.String },
  ClickedProject: { projectId: ProjectId },
  ToggledDrawer: {},
  ChangedOverlay: { overlay: ShellOverlay },
  ChangedPanel: { panel: ThreadPanel },
  AddedProject: { projectId: ProjectId },
  ClickedClearScratch: {},
  MintedScratch: { threadId: Schema.String },
  LaunchedScratch: { threadId: ThreadId },
  DeletedOldScratch: {
    projectId: ProjectId,
    remaining: Schema.Array(ThreadId),
  },
  FailedScratch: { reason: Schema.String },
  SelectedBrain: { brainId: BrainId },
  AskedAddBrain: {},
  AskedPalette: {},
  AskedReconnect: { brainId: BrainId },
  AskedRemove: { brainId: BrainId },
  ChangedClientSettings: { settings: Settings },
  RemovedProject: {},
  FailedScope: {},
  HeroLaunching: { projectId: ProjectId },
  HeroLaunched: { threadId: ThreadId },
  SteppedThread: { step: Schema.Finite },
  JumpedToRow: { index: Schema.Finite },
  ToggledThreadList: {},
  OpenedLink: { opened: Schema.Int },
  ChangedViewport: { wide: Schema.Boolean },
  ResizedThreadList: { width: Schema.Finite, hidden: Schema.Boolean },
  SavedThreadList: {},
  FailedThreadListSave: {},
  OpenedWorkflowRun: { threadId: ThreadId },
  CycledRegion: { step: Schema.Finite },
  ArchivedThread: ArchivedRow.fields,
  ClosedArchiveUndo: { threadId: ThreadId },
});

export type ShellFrameMessage = typeof ShellFrameMessage.Type;

export const ShellFrameEvents = UiSchema.TaggedEnum({
  Navigate: { path: Schema.String },
  ChangedOverlay: { overlay: ShellOverlay },
  ChangedPanel: { panel: ThreadPanel },
  SelectedBrain: { brainId: BrainId },
  AddBrain: {},
  ReconnectBrain: { brainId: BrainId },
  RemoveBrain: { brainId: BrainId },
  ChangedClientSettings: { settings: Settings },
});

export const ShellFrameProps = Schema.Struct({
  brainId: BrainId,
  brains: Schema.Array(BrainLine),
  route: Route,
  panel: ThreadPanel,
  overlay: ShellOverlay,
  clientSettings: Settings,
  brainUrl: Schema.String,
});

export type ShellFrameProps = typeof ShellFrameProps.Type;

export const ShellFrameModel = Schema.Struct({
  selectedProject: Schema.Option(ProjectId),
  drawerOpen: Schema.Boolean,
  drawerSince: Schema.Int,
  wide: Schema.Boolean,
  scratchThread: Schema.Option(ThreadId),
  heroLaunch: Schema.Option(ProjectId),
  error: Schema.Option(Schema.String),
  threadListError: Schema.Option(Schema.String),
  archiveUndo: Schema.Option(ArchivedRow),
});

export type ShellFrameModel = typeof ShellFrameModel.Type;

const ShellFrameDef = Html.component({
  name: "ShellFrame",
  props: ShellFrameProps,
  model: ShellFrameModel,
  message: ShellFrameMessage,
  events: ShellFrameEvents,
  reads: {
    cachedShells: { owner: CachedShells, optional: true },
    openedLink: {
      owner: OpenedLinkKey,
      optional: true,
      onChange: ({ opened }) => ShellFrameMessage.OpenedLink({ opened }),
    },
  },
  queries: {
    sidebar: {
      query: CairnUi.ShellSidebarView,
      args: () => ({ key: BRAIN_KEY }),
    },
    settings: {
      query: CairnUi.SettingsView,
      args: ({ props }) =>
        props.overlay === "scratch" ? { key: BRAIN_KEY } : undefined,
    },
  },
});

export const scratchShortcutHint = (userAgent: string): Option.Option<string> =>
  keyTextOf("scratch", isApplePlatform(userAgent));

const userAgentOf = (): string => globalThis.navigator.userAgent;

const pageOriginOf = (): string => globalThis.location.origin;

const routeThread = (route: Route): Option.Option<ThreadId> =>
  route._tag === "Thread" ? Option.some(route.threadId) : Option.none();

export const projectOfThread = (
  sidebar: ShellSidebar,
  threadId: ThreadId
): Option.Option<ProjectId> =>
  Option.orElse(
    Option.map(
      Option.fromNullishOr(
        sidebar.threads.find((thread) => thread.threadId === threadId)
      ),
      (thread) => thread.projectId
    ),
    () =>
      Option.map(
        Option.fromNullishOr(
          sidebar.projects.find((project) =>
            project.earlierThreadIds.includes(threadId)
          )
        ),
        (project) => project.projectId
      )
  );

export const projectRootOf = (
  sidebar: ShellSidebar,
  threadId: ThreadId
): Option.Option<string> =>
  Option.flatMap(projectOfThread(sidebar, threadId), (projectId) =>
    Option.map(
      Option.fromNullishOr(
        sidebar.projects.find((project) => project.projectId === projectId)
      ),
      (project): string => project.root
    )
  );

export const activeProjectOf = (
  sidebar: ShellSidebar,
  route: Route,
  selected: Option.Option<ProjectId>
): Option.Option<ProjectRow> => {
  const firstFolder = sidebar.rows.find((row) => !row.isScratch);
  const fromRoute = Option.flatMap(routeThread(route), (threadId) =>
    projectOfThread(sidebar, threadId)
  );
  const wanted = Option.orElse(fromRoute, () => selected);
  const found = Option.flatMap(wanted, (projectId) =>
    Option.fromNullishOr(
      sidebar.rows.find((row) => row.projectId === projectId)
    )
  );

  return Option.orElse(found, () => Option.fromNullishOr(firstFolder));
};

const scratchRowOf = (sidebar: ShellSidebar): Option.Option<ProjectRow> =>
  Option.fromNullishOr(sidebar.rows.find((row) => row.isScratch));

const sidebarOf = (
  result: AsyncResult.AsyncResult<
    { readonly state: Option.Option<ShellSidebar> },
    unknown
  >
): Option.Option<ShellSidebar> =>
  AsyncResult.isSuccess(result) ? result.value.state : Option.none();

interface ShownSidebar {
  readonly sidebar: Option.Option<ShellSidebar>;
  readonly catchingUp: boolean;
}

export const shownSidebarOf = (
  live: Option.Option<ShellSidebar>,
  cached: Option.Option<ShellSidebar>
): ShownSidebar =>
  Option.isSome(live)
    ? { sidebar: live, catchingUp: false }
    : { sidebar: cached, catchingUp: Option.isSome(cached) };

const visibleSidebarOf = (
  result: AsyncResult.AsyncResult<
    { readonly state: Option.Option<ShellSidebar> },
    unknown
  >,
  cachedShells: ReadonlyArray<CachedShell> | undefined,
  brainId: BrainId
): ShownSidebar =>
  shownSidebarOf(
    sidebarOf(result),
    AsyncResult.isInitial(result)
      ? cachedSidebarOf(cachedShells, brainId)
      : Option.none()
  );

const pageNameOf = (route: Route): Option.Option<string> =>
  route._tag === "Settings" ||
  route._tag === "Usage" ||
  route._tag === "Scheduled" ||
  route._tag === "Workflows"
    ? Option.some(route._tag)
    : Option.none();

const handleClearScratch = ShellFrameDef.update("ClickedClearScratch", ($) =>
  $.evolve({ error: Option.none() }).run(
    MintId.make({ prefix: "scratch" }).pipe(
      Command.map((threadId) => ShellFrameMessage.MintedScratch({ threadId }))
    )
  )
);

const scratchModelOf = (
  settings: BrainSettings,
  scratch: ProjectRow
): Option.Option<ModelSpec> =>
  Option.orElse(
    Option.filter(
      Option.flatMap(
        Option.fromNullishOr(scratch.topLevel[0]),
        (thread) => thread.model
      ),
      (spec) => isModelOffered(settings, spec)
    ),
    () => resolveFallbackModel(settings)
  );

const handleMintedScratch = ShellFrameDef.update(
  "MintedScratch",
  ($, { threadId }) => {
    const scratch = Option.flatMap(sidebarOf($.queries.sidebar), scratchRowOf);

    if (Option.isNone(scratch)) {
      return $.evolve({
        error: Option.some("This brain has no scratch project."),
      });
    }

    const settings = AsyncResult.isSuccess($.queries.settings)
      ? $.queries.settings.value.state
      : Option.none();

    if (Option.isNone(settings)) {
      return $.evolve({
        error: Option.some(
          "The brain's model list has not loaded yet. Try again in a moment."
        ),
      });
    }

    const model = scratchModelOf(settings.value, scratch.value);

    if (Option.isNone(model)) {
      return $.evolve({
        error: Option.some(modelNeededText(settings.value)),
      });
    }

    const minted = ThreadId.make(threadId);

    return $.run(
      CairnUi.LaunchScratchThread.make({
        input: {
          projectId: scratch.value.projectId,
          threadId: minted,
          launch: {
            title: Option.some("Scratch"),
            model,
            workspace: { _tag: "ScratchDir", path: Option.none() },
            modeCeiling: "full-access",
            permissions: { mode: "full-access", allow: [] },
            budget: {
              maxListMicros: Option.none(),
              maxTokens: Option.none(),
              warnPercent: DEFAULT_WARN_PERCENT,
            },
          },
        },
      }).pipe(
        Command.match({
          onSuccess: () =>
            ShellFrameMessage.LaunchedScratch({ threadId: minted }),
          onFailure: (failure) =>
            ShellFrameMessage.FailedScratch({
              reason: commandFailureText(failure),
            }),
        })
      )
    );
  }
);

const deleteOldScratch = (
  projectId: ProjectId,
  remaining: ReadonlyArray<ThreadId>
) =>
  deleteInTurn<ShellFrameMessage>(
    projectId,
    remaining,
    (rest) =>
      ShellFrameMessage.DeletedOldScratch({ projectId, remaining: rest }),
    (reason) => ShellFrameMessage.FailedScratch({ reason })
  );

const handleLaunchedScratch = ShellFrameDef.update(
  "LaunchedScratch",
  ($, { threadId }) => {
    const launched = $.evolve({ scratchThread: Option.some(threadId) });
    const scratch = Option.flatMap(sidebarOf($.queries.sidebar), scratchRowOf);

    return Option.match(
      Option.flatMap(scratch, (row) =>
        deleteOldScratch(
          row.projectId,
          row.topLevel
            .map((line) => line.threadId)
            .filter((old) => old !== threadId)
        )
      ),
      { onNone: () => launched, onSome: (command) => launched.run(command) }
    );
  }
);

const handleDeletedOldScratch = ShellFrameDef.update(
  "DeletedOldScratch",
  ($, { projectId, remaining }) =>
    Option.match(deleteOldScratch(projectId, remaining), {
      onNone: () => $.model,
      onSome: (command) => $.run(command),
    })
);

const toggledDrawer = (
  model: ShellFrameModel,
  link: OpenedLink | undefined
): ShellFrameModel => ({
  ...model,
  drawerOpen: !model.drawerOpen,
  drawerSince: link?.opened ?? 0,
});

const navigate = (path: string) => ShellFrameEvents.Navigate({ path });

type WalkPick = (
  walk: ReadonlyArray<ThreadId>,
  current: Option.Option<ThreadId>
) => Option.Option<ThreadId>;

const walkTargetOf = (
  sidebar: Option.Option<ShellSidebar>,
  route: Route,
  selected: Option.Option<ProjectId>,
  pick: WalkPick
): Option.Option<ThreadId> => {
  const row = Option.flatMap(sidebar, (shown) =>
    activeProjectOf(shown, route, selected)
  );
  const current = Option.orElse(routeThread(route), () =>
    Option.flatMap(row, (shown) =>
      Option.map(shown.projectThread, (thread) => thread.threadId)
    )
  );

  return Option.flatMap(row, (shown) => pick(threadWalkOf(shown), current));
};

const handleSteppedThread = ShellFrameDef.update(
  "SteppedThread",
  ($, { step }) =>
    Option.match(
      walkTargetOf(
        visibleSidebarOf(
          $.queries.sidebar,
          $.reads.cachedShells,
          $.props.brainId
        ).sidebar,
        $.props.route,
        $.model.selectedProject,
        (walk, current) => steppedThreadOf(walk, current, step)
      ),
      {
        onNone: () => $.model,
        onSome: (threadId) =>
          $.evolve({ drawerOpen: false }).emit(
            navigate(threadPath($.props.brainId, threadId))
          ),
      }
    )
);

const handleJumpedToRow = ShellFrameDef.update("JumpedToRow", ($, { index }) =>
  Option.match(
    walkTargetOf(
      visibleSidebarOf($.queries.sidebar, $.reads.cachedShells, $.props.brainId)
        .sidebar,
      $.props.route,
      $.model.selectedProject,
      (walk) => Option.fromNullishOr(walk[index])
    ),
    {
      onNone: () => $.model,
      onSome: (threadId) =>
        $.evolve({ drawerOpen: false }).emit(
          navigate(threadPath($.props.brainId, threadId))
        ),
    }
  )
);

const saveThreadList = (patch: typeof StoredSettings.Type) =>
  SaveClientSettings.make({ patch }).pipe(
    Command.match({
      onSuccess: () => ShellFrameMessage.SavedThreadList(),
      onFailure: () => ShellFrameMessage.FailedThreadListSave(),
    })
  );

const THREAD_LIST_NOT_SAVED =
  "This browser could not save the thread list's width or whether it shows.";

const bubbleMark = <Msg>(h: Html.H<Msg>, row: ProjectRow) => {
  if (row.pendingRequests > 0) {
    return h.span
      .class(
        "absolute -top-1 -right-1 rounded-(--radius-round) ring-2 ring-surface-frame"
      )
      .children(CountBadge(h, "waiting", row.pendingRequests));
  }

  if (row.needsYou) {
    return h.span
      .class(
        "absolute -top-0.5 -right-0.5 inline-flex rounded-(--radius-round) ring-2 ring-surface-frame"
      )
      .children(unreadMark(h));
  }

  return (
    row.liveCount > 0 &&
    h.span
      .attr("aria-hidden", "true")
      .class(
        "absolute -right-0.5 -bottom-0.5 size-2 rounded-(--radius-round) bg-tone-working ring-2 ring-surface-frame"
      )
  );
};

export const railBubble = <Msg>(
  h: Html.H<Msg>,
  row: ProjectRow,
  active: boolean,
  onPress: Msg,
  favicon: Option.Option<RailFaviconPlace> = Option.none()
) =>
  h.li.key(row.projectId).children(
    h.button
      .attrs({
        type: "button",
        "data-slot": "project-bubble",
        "data-project": row.projectId,
        "aria-current": active ? "true" : undefined,
        "aria-label": `${row.title}${row.needsYou ? ", needs you" : ""}`,
        title: row.title,
      })
      .class(
        classNames(
          "group/bubble relative flex size-[34px] items-center justify-center rounded-[9px]",
          TYPE.small,
          WEIGHT_STRONG,
          FOCUS_RING,
          FEEDBACK_MOTION,
          PRESS_FEEDBACK,
          active
            ? classNames(
                "bg-accent-fill text-accent-ink shadow-sm",
                FAVICON_SELECTED_RING
              )
            : classNames(
                "bg-select-1 text-ink-2 hover:bg-select-2 hover:text-ink-1",
                FAVICON_HOVER_RING
              )
        )
      )
      .on("click", onPress)
      .children(
        h.span
          .attr("aria-hidden", "true")
          .class(INITIAL_UNDER_FAVICON_CLASS)
          .children(brainInitials(row.title)),
        Option.isSome(favicon) &&
          RailFaviconNoDeps(h, {
            key: `favicon:${favicon.value.placement}:${favicon.value.brainId}:${row.projectId}`,
            props: { brainId: favicon.value.brainId, projectId: row.projectId },
          }),
        bubbleMark(h, row)
      )
  );

const footerLink = <R = never>(
  h: Html.H<ShellFrameMessage>,
  label: string,
  icon: IconName,
  message: ShellFrameMessage,
  hint: Option.Option<string>,
  active = false,
  unread = false,
  aside: View.Input<ShellFrameMessage, R> = false
) =>
  h.button
    .attrs({
      type: "button",
      "data-slot": "footer-link",
      "aria-current": active ? "page" : undefined,
    })
    .class(
      classNames(
        "flex h-[30px] w-full items-center gap-(--space-2) rounded-[7px] px-2",
        TYPE.small,
        FOCUS_RING,
        FEEDBACK_MOTION,
        PRESS_FEEDBACK,
        active
          ? classNames("bg-select-3 text-ink-1", WEIGHT_MEDIUM)
          : "text-ink-2 hover:bg-sidebar-row-hover hover:text-ink-1"
      )
    )
    .on("click", message)
    .children(
      Icon(h, icon, "small"),
      h.span.class("flex-1 text-start").children(label),
      unread && unreadMark(h),
      aside,
      Option.isSome(hint) &&
        h.kbd
          .class("font-(family-name:--font-code) text-ink-3", TYPE.micro)
          .children(hint.value)
    );

const shownConnectionState = Option.liftPredicate(Schema.is(ConnectionState));

const connectionBanner = (
  h: Html.H<ShellFrameMessage>,
  line: BrainLine,
  state: ConnectionState
) =>
  h.div
    .attr("data-slot", "connection-mark")
    .class("px-(--space-4) pt-(--space-2)")
    .children(
      Banner(h, {
        tone: state === "offline" ? "failed" : "waiting",
        mark: Option.some(state === "offline" ? "failed" : "busy"),
        title: `${line.name}: ${connectionWord(state)}`,
        detail: Option.map(line.problem, connectionProblemText),
        actions: [
          Button(
            h,
            {
              ...buttonDefaults<ShellFrameMessage>(),
              size: "small",
              onPress: Option.some(
                ShellFrameMessage.AskedReconnect({
                  brainId: line.brainId,
                })
              ),
            },
            ["Reconnect"]
          ),
        ],
      })
    );

const connectionMark = (
  h: Html.H<ShellFrameMessage>,
  brain: Option.Option<BrainLine>
) =>
  DelayedStatus(h, {
    key: "connection-mark",
    props: {
      status: Option.map(
        Option.filter(brain, (line) => line.state !== "live"),
        (line) => line.state
      ),
    },
    view: ({ shown }) =>
      h.div.class("contents").children(
        Option.match(
          Option.all({
            line: brain,
            state: Option.flatMap(shown, shownConnectionState),
          }),
          {
            onNone: () => [],
            onSome: ({ line, state }) => connectionBanner(h, line, state),
          }
        )
      ),
  });

export const WIDE_VIEWPORT = "(min-width: 48rem)";

export const ShellFrameNoDeps = ShellFrameDef.make({
  init: () => ({
    selectedProject: Option.none(),
    drawerOpen: false,
    drawerSince: 0,
    wide: true,
    scratchThread: Option.none(),
    heroLaunch: Option.none(),
    error: Option.none(),
    threadListError: Option.none(),
    archiveUndo: Option.none(),
  }),
  update: {
    Navigated: ($, { path }) =>
      $.evolve({ drawerOpen: false }).emit(navigate(path)),
    OpenedLink: ($, { opened }) =>
      opened === $.model.drawerSince
        ? $.model
        : $.evolve({ drawerOpen: false, drawerSince: opened }),
    ClickedProject: ($, { projectId }) => {
      const { sidebar } = visibleSidebarOf(
        $.queries.sidebar,
        $.reads.cachedShells,
        $.props.brainId
      );
      const row = Option.flatMap(sidebar, (shown) =>
        Option.fromNullishOr(
          shown.rows.find((line) => line.projectId === projectId)
        )
      );
      const target = Option.match(
        Option.flatMap(row, (line) => line.projectThread),
        {
          onNone: () =>
            formatRoute(Route.BrainHome({ brainId: $.props.brainId })),
          onSome: (thread) => threadPath($.props.brainId, thread.threadId),
        }
      );

      return $.evolve({ selectedProject: Option.some(projectId) }).emit(
        navigate(target)
      );
    },
    ToggledDrawer: ($) => $.set(toggledDrawer($.model, $.reads.openedLink)),
    ChangedOverlay: ($, { overlay }) =>
      $.emit(ShellFrameEvents.ChangedOverlay({ overlay })),
    ChangedPanel: ($, { panel }) =>
      $.emit(ShellFrameEvents.ChangedPanel({ panel })),
    AddedProject: ($, { projectId }) =>
      $.evolve({ selectedProject: Option.some(projectId) })
        .emit(ShellFrameEvents.ChangedOverlay({ overlay: "none" }))
        .emit(
          navigate(formatRoute(Route.BrainHome({ brainId: $.props.brainId })))
        ),
    ClickedClearScratch: handleClearScratch,
    MintedScratch: handleMintedScratch,
    LaunchedScratch: handleLaunchedScratch,
    DeletedOldScratch: handleDeletedOldScratch,
    FailedScratch: ($, { reason }) => $.evolve({ error: Option.some(reason) }),
    SelectedBrain: ($, { brainId }) =>
      $.emit(ShellFrameEvents.SelectedBrain({ brainId })),
    AskedAddBrain: ($) => $.emit(ShellFrameEvents.AddBrain()),
    AskedPalette: ($) =>
      $.evolve({ drawerOpen: false }).emit(
        ShellFrameEvents.ChangedOverlay({ overlay: "palette" })
      ),
    AskedReconnect: ($, { brainId }) =>
      $.emit(ShellFrameEvents.ReconnectBrain({ brainId })),
    AskedRemove: ($, { brainId }) =>
      $.emit(ShellFrameEvents.RemoveBrain({ brainId })),
    ChangedClientSettings: ($, { settings }) =>
      $.emit(ShellFrameEvents.ChangedClientSettings({ settings })),
    RemovedProject: ($) =>
      $.evolve({ selectedProject: Option.none() }).emit(
        navigate(formatRoute(Route.BrainHome({ brainId: $.props.brainId })))
      ),
    FailedScope: ($) =>
      $.evolve({ error: Option.some("The brain dropped its connection.") }),
    HeroLaunching: ($, { projectId }) =>
      $.evolve({ heroLaunch: Option.some(projectId) }),
    HeroLaunched: ($, { threadId }) =>
      $.evolve({ heroLaunch: Option.none(), drawerOpen: false }).emit(
        navigate(threadPath($.props.brainId, threadId))
      ),
    SteppedThread: handleSteppedThread,
    JumpedToRow: handleJumpedToRow,
    ToggledThreadList: ($) =>
      $.model.wide
        ? $.run(
            saveThreadList({
              sidebarHidden: !$.props.clientSettings.sidebarHidden,
            })
          )
        : $.set(toggledDrawer($.model, $.reads.openedLink)),
    ChangedViewport: ($, { wide }) => $.evolve({ wide }),
    ResizedThreadList: ($, { width, hidden }) =>
      $.run(
        saveThreadList(
          hidden
            ? { sidebarHidden: true }
            : { sidebarWidth: savedSidebarWidth(width) }
        )
      ),
    SavedThreadList: ($) => $.evolve({ threadListError: Option.none() }),
    FailedThreadListSave: ($) =>
      $.evolve({ threadListError: Option.some(THREAD_LIST_NOT_SAVED) }),
    OpenedWorkflowRun: ($, { threadId }) =>
      $.evolve({ drawerOpen: false })
        .emit(ShellFrameEvents.ChangedPanel({ panel: "work" }))
        .emit(navigate(threadPath($.props.brainId, threadId))),
    CycledRegion: ($, { step }) => $.run(FocusRegion.make({ step })),
    ArchivedThread: ($, { projectId, threadId, title }) =>
      $.evolve({ archiveUndo: Option.some({ projectId, threadId, title }) }),
    ClosedArchiveUndo: ($, { threadId }) =>
      Option.exists($.model.archiveUndo, (shown) => shown.threadId === threadId)
        ? $.evolve({ archiveUndo: Option.none() })
        : $.model,
  },
  subscriptions: ($) => [
    boundKeys<"shell", ShellFrameMessage>(
      $.props.clientSettings.keyBindings,
      "shell",
      {
        "previous-thread": () => ShellFrameMessage.SteppedThread({ step: -1 }),
        "next-thread": () => ShellFrameMessage.SteppedThread({ step: 1 }),
        "numbered-thread": (index) => ShellFrameMessage.JumpedToRow({ index }),
        "thread-list": () => ShellFrameMessage.ToggledThreadList(),
        "next-region": () => ShellFrameMessage.CycledRegion({ step: 1 }),
        "previous-region": () => ShellFrameMessage.CycledRegion({ step: -1 }),
      }
    ),
    HtmlSubscription.onMediaQuery(WIDE_VIEWPORT, (wide) =>
      ShellFrameMessage.ChangedViewport({ wide })
    ),
  ],
  view: (h, model) => {
    const { props } = h;
    const { sidebar, catchingUp } = visibleSidebarOf(
      h.queries.sidebar,
      h.reads.cachedShells,
      props.brainId
    );
    const active = Option.flatMap(sidebar, (shown) =>
      activeProjectOf(shown, props.route, model.selectedProject)
    );
    const folders = Option.match(sidebar, {
      onNone: (): ReadonlyArray<ProjectRow> => [],
      onSome: (shown) => shown.rows.filter((row) => !row.isScratch),
    });
    const brain = Option.fromNullishOr(
      props.brains.find((line) => line.brainId === props.brainId)
    );
    const brainName = Option.match(brain, {
      onNone: () => "Brain",
      onSome: (line) => line.name,
    });
    const activeThread = routeThread(props.route);
    const listHidden = props.clientSettings.sidebarHidden;
    const scratchRow = Option.flatMap(sidebar, scratchRowOf);
    const scratchThread = Option.orElse(model.scratchThread, () =>
      Option.flatMap(scratchRow, (row) =>
        Option.map(
          Option.fromNullishOr(row.topLevel[0]),
          (line) => line.threadId
        )
      )
    );

    const railIn = (placement: "desktop" | "drawer") =>
      h.nav
        .attrs({ "data-slot": "rail", "aria-label": "Brains and projects" })
        .class(
          "flex w-[52px] shrink-0 flex-col items-center gap-(--space-2) overflow-y-auto bg-surface-rail py-(--space-3)"
        )
        .children(
          BrainSwitcherNoDeps(h, {
            key: `brain-switcher:${placement}`,
            props: {
              brains: props.brains,
              activeBrainId: Option.some(props.brainId),
            },
            onEmit: {
              Selected: ({ brainId }) =>
                ShellFrameMessage.SelectedBrain({ brainId }),
              AddBrain: () => ShellFrameMessage.AskedAddBrain(),
              Reconnect: ({ brainId }) =>
                ShellFrameMessage.AskedReconnect({ brainId }),
              Remove: ({ brainId }) =>
                ShellFrameMessage.AskedRemove({ brainId }),
            },
          }),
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
                  ) &&
                    props.route._tag !== "Settings" &&
                    props.route._tag !== "Usage" &&
                    props.route._tag !== "Scheduled" &&
                    props.route._tag !== "Workflows",
                  ShellFrameMessage.ClickedProject({
                    projectId: row.projectId,
                  }),
                  Option.some({ brainId: props.brainId, placement })
                )
              )
            ),
          IconButton(
            h,
            {
              ...buttonDefaults<ShellFrameMessage>(),
              variant: "ghost",
              size: "small",
              onPress: Option.some(
                ShellFrameMessage.ChangedOverlay({ overlay: "add-project" })
              ),
            },
            "Add project",
            Icon(h, "FolderPlus", "small")
          ),
          placement === "desktop" &&
            h.div.class("mt-auto").children(
              IconButton(
                h,
                {
                  ...buttonDefaults<ShellFrameMessage>(),
                  variant: "ghost",
                  size: "small",
                  onPress: Option.some(ShellFrameMessage.ToggledThreadList()),
                },
                listHidden ? "Show the thread list" : "Hide the thread list",
                Icon(h, "PanelLeft", "small")
              )
            )
        );

    const projectList = Option.match(active, {
      onNone: () =>
        h.p.class("px-2 text-ink-3", TYPE.small).children("No projects yet."),
      onSome: (row) =>
        ProjectThreadsNoDeps(h, {
          key: row.projectId,
          props: { brainId: props.brainId, row, activeThreadId: activeThread },
          onEmit: {
            OpenedThread: ({ threadId }) =>
              ShellFrameMessage.Navigated({
                path: threadPath(props.brainId, threadId),
              }),
            Removed: () => ShellFrameMessage.RemovedProject(),
            Archived: ({ projectId, threadId, title }) =>
              ShellFrameMessage.ArchivedThread({ projectId, threadId, title }),
          },
        }),
    });

    const threadList = h.aside
      .attrs({ "data-slot": "sidebar", "aria-label": "Project threads" })
      .class(
        "flex w-full min-w-0 flex-col gap-(--space-2) overflow-y-auto border-r border-stroke-1 bg-surface-sidebar p-2"
      )
      .children(
        h.div.class("flex items-center justify-between px-1.5 pt-1").children(
          h.span
            .class("inline-flex items-center gap-1.5 text-ink-3", TYPE.micro)
            .children(
              h.span
                .attr("aria-hidden", "true")
                .class(
                  "inline-block size-1.5 rounded-(--radius-round)",
                  !catchingUp &&
                    Option.exists(brain, (line) => line.state === "live")
                    ? "bg-tone-done"
                    : "bg-tone-waiting"
                ),
              brainName,
              catchingUp &&
                h.span
                  .attrs({ "data-slot": "shell-catching-up", role: "status" })
                  .children(`· ${CATCHING_UP}`)
            ),
          IconButton(
            h,
            {
              ...buttonDefaults<ShellFrameMessage>(),
              variant: "ghost",
              size: "small",
              onPress: Option.some(ShellFrameMessage.AskedPalette()),
            },
            PALETTE_LABEL,
            Icon(h, "Search", "small")
          )
        ),
        catchingUp
          ? projectList
          : AsyncResult.match(h.queries.sidebar, {
              onInitial: () =>
                DelayedStatus(h, {
                  key: "projects-loading",
                  props: { status: Option.some("loading") },
                  view: ({ shown }) =>
                    h.p
                      .class("px-2 text-ink-3", TYPE.small)
                      .children(Option.isSome(shown) ? "Loading projects" : ""),
                }),
              onFailure: () =>
                h.p
                  .attr("role", "alert")
                  .class("px-2 text-tone-failed", TYPE.small)
                  .children("The projects could not be read."),
              onSuccess: () => projectList,
            }),
        h.div
          .class("mt-auto flex flex-col gap-0.5 border-t border-stroke-1 pt-2")
          .children(
            toastRegion(
              h,
              "Thread notices",
              Option.match(model.archiveUndo, {
                onNone: () => false,
                onSome: (archived) =>
                  ArchiveUndoNoDeps(h, {
                    key: `archive-undo:${archived.threadId}`,
                    props: archived,
                    onEmit: {
                      Closed: () =>
                        ShellFrameMessage.ClosedArchiveUndo({
                          threadId: archived.threadId,
                        }),
                    },
                  }),
              })
            ),
            footerLink(
              h,
              "Scratch",
              "SquareTerminal",
              ShellFrameMessage.ChangedOverlay({ overlay: "scratch" }),
              scratchShortcutHint(userAgentOf()),
              props.overlay === "scratch",
              Option.exists(scratchRow, (row) => row.needsYou)
            ),
            footerLink(
              h,
              "Scheduled",
              "Clock",
              ShellFrameMessage.Navigated({
                path: formatRoute(Route.Scheduled({ brainId: props.brainId })),
              }),
              Option.none(),
              props.route._tag === "Scheduled"
            ),
            footerLink(
              h,
              "Workflows",
              "ListTree",
              ShellFrameMessage.Navigated({
                path: formatRoute(Route.Workflows({ brainId: props.brainId })),
              }),
              Option.none(),
              props.route._tag === "Workflows",
              false,
              WorkflowsWaitingNoDeps(h, {
                key: `workflows-waiting:${props.brainId}`,
              })
            ),
            footerLink(
              h,
              "Usage",
              "Gauge",
              ShellFrameMessage.Navigated({
                path: formatRoute(Route.Usage({ brainId: props.brainId })),
              }),
              Option.none(),
              props.route._tag === "Usage"
            ),
            footerLink(
              h,
              "Settings",
              "Settings",
              ShellFrameMessage.Navigated({
                path: formatRoute(Route.Settings({ brainId: props.brainId })),
              }),
              Option.none(),
              props.route._tag === "Settings"
            )
          )
      );

    const sidebarFrame = h.div
      .attrs({
        "data-slot": SIDEBAR_FRAME_SLOT,
        "data-hidden": listHidden ? "true" : "false",
      })
      .class(
        "relative flex w-64 shrink-0 transition-opacity duration-(--duration-feedback) data-hiding:opacity-50 md:min-w-0 md:shrink",
        sidebarWidthClass(listHidden)
      )
      .children(
        threadList,
        !listHidden &&
          ThreadListEdge(h, {
            key: "thread-list-edge",
            onEmit: {
              Resized: ({ width, hidden }) =>
                ShellFrameMessage.ResizedThreadList({ width, hidden }),
            },
          })
      );

    const onThreadEvents = {
      OpenedThread: ({ threadId }: { readonly threadId: ThreadId }) =>
        ShellFrameMessage.Navigated({
          path: threadPath(props.brainId, threadId),
        }),
      ToggledPanel: ({ panel }: { readonly panel: ThreadPanel }) =>
        ShellFrameMessage.ChangedPanel({ panel }),
      Replaced: ({ threadId }: { readonly threadId: ThreadId }) =>
        ShellFrameMessage.Navigated({
          path: threadPath(props.brainId, threadId),
        }),
      OpenedRequest: ({
        approvalId,
        threadId,
      }: {
        readonly approvalId: ApprovalId;
        readonly threadId: ThreadId;
      }) =>
        ShellFrameMessage.Navigated({
          path: requestPath(props.brainId, threadId, approvalId),
        }),
      LeftMissingThread: () =>
        ShellFrameMessage.Navigated({
          path: formatRoute(Route.BrainHome({ brainId: props.brainId })),
        }),
    };

    const isProjectThread = (threadId: ThreadId): boolean =>
      Option.exists(sidebar, (shown) =>
        shown.rows.some((row) =>
          Option.exists(
            row.projectThread,
            (thread) => thread.threadId === threadId
          )
        )
      );

    const threadView = (threadId: ThreadId) =>
      ThreadViewNoDeps(h, {
        key: threadId,
        props: {
          brainId: props.brainId,
          threadId,
          sendShortcut: props.clientSettings.sendShortcut,
          followUp: props.clientSettings.followUp,
          timestampFormat: props.clientSettings.timestampFormat,
          toolVisibility: props.clientSettings.toolVisibility,
          panel: props.panel,
          keyboardScope: "page",
          overlayActive: props.overlay !== "none",
          isProjectThread: isProjectThread(threadId),
          projectRoot: Option.flatMap(sidebar, (shown) =>
            projectRootOf(shown, threadId)
          ),
        },
        onEmit: onThreadEvents,
      });

    const emptyState = h.section
      .attrs({ "data-slot": "empty-brain", "aria-label": "No projects" })
      .class(
        "m-auto flex max-w-md flex-col items-center gap-(--space-3) p-(--space-6) text-center"
      )
      .children(
        h.h1
          .class("text-ink-1", TYPE.title, WEIGHT_STRONG)
          .children(`${brainName} has no projects yet`),
        h.p
          .class("text-ink-2")
          .children(
            "Add a folder on the brain's host to start a project thread."
          ),
        Button(
          h,
          {
            ...buttonDefaults<ShellFrameMessage>(),
            variant: "primary",
            onPress: Option.some(
              ShellFrameMessage.ChangedOverlay({ overlay: "add-project" })
            ),
          },
          ["Add a project"]
        )
      );

    const main = Match.valueTags(props.route, {
      Thread: ({ threadId }) => threadView(threadId),
      Usage: ({ brainId }) => UsagePageNoDeps(h, { key: `usage:${brainId}` }),
      Scheduled: ({ brainId }) =>
        ScheduledPageNoDeps(h, {
          key: `scheduled:${brainId}`,
          props: { timeZone: DateTime.zoneToString(LOCAL_ZONE) },
        }),
      Workflows: ({ brainId }) =>
        WorkflowsPageNoDeps(h, {
          key: `workflows:${brainId}`,
          props: { timeZone: DateTime.zoneToString(LOCAL_ZONE) },
          onEmit: {
            OpenedRun: ({ threadId }) =>
              ShellFrameMessage.OpenedWorkflowRun({ threadId }),
          },
        }),
      Settings: ({ brainId }) =>
        SettingsPageNoDeps(h, {
          key: `settings:${brainId}`,
          props: {
            brainId,
            brainUrl: props.brainUrl,
            brainName,
            clientSettings: props.clientSettings,
          },
          onEmit: {
            OpenedThread: ({ threadId }) =>
              ShellFrameMessage.Navigated({
                path: threadPath(props.brainId, threadId),
              }),
          },
        }),
      BrainHome: () =>
        Option.match(sidebar, {
          onNone: () => h.p.class("m-auto text-ink-3").children("Loading"),
          onSome: () =>
            Option.match(active, {
              onNone: () => emptyState,
              onSome: (row) => {
                const hero = HeroViewNoDeps(h, {
                  key: `hero:${row.projectId}`,
                  props: {
                    brainId: props.brainId,
                    projectId: row.projectId,
                    projectTitle: row.title,
                    projects: folders.map((folder) => ({
                      projectId: folder.projectId,
                      title: folder.title,
                    })),
                    canStartScratch: Option.isSome(scratchRow),
                    scratchShortcut: scratchShortcutHint(userAgentOf()),
                    sendShortcut: props.clientSettings.sendShortcut,
                  },
                  onEmit: {
                    Launching: () =>
                      ShellFrameMessage.HeroLaunching({
                        projectId: row.projectId,
                      }),
                    Launched: ({ threadId }) =>
                      ShellFrameMessage.HeroLaunched({ threadId }),
                    PickedProject: ({ projectId }) =>
                      ShellFrameMessage.ClickedProject({ projectId }),
                    AddProject: () =>
                      ShellFrameMessage.ChangedOverlay({
                        overlay: "add-project",
                      }),
                    StartWithoutProject: () =>
                      ShellFrameMessage.ChangedOverlay({ overlay: "scratch" }),
                  },
                });
                const launching = Option.contains(
                  model.heroLaunch,
                  row.projectId
                );

                return Option.match(row.projectThread, {
                  onSome: (thread) =>
                    launching ? hero : threadView(thread.threadId),
                  onNone: () => hero,
                });
              },
            }),
        }),
      Home: () => emptyState,
      Onboarding: () => emptyState,
      NotFound: ({ path }) =>
        h.section
          .class(
            "m-auto flex flex-col items-center gap-(--space-2) p-(--space-6)"
          )
          .children(
            h.h1.class("text-ink-1", TYPE.title).children("Nothing here"),
            h.p.class("text-ink-3").children(path)
          ),
    });

    const scratchSheet = Sheet(h, {
      id: "scratch",
      title: "Scratch",
      kind: "panel",
      layout: "fill",
      role: "dialog",
      open: props.overlay === "scratch",
      closeLabel: "Close scratch",
      onClose: () => ShellFrameMessage.ChangedOverlay({ overlay: "none" }),
      body: [
        Option.match(scratchThread, {
          onNone: () =>
            h.p
              .class("p-(--space-4) text-ink-2")
              .children(
                Option.isSome(scratchRow)
                  ? "A scratch thread has full access and no project. Start one to try something quickly."
                  : "This brain has no scratch project."
              ),
          onSome: (threadId) =>
            ThreadViewNoDeps(h, {
              key: `scratch:${threadId}`,
              props: {
                brainId: props.brainId,
                threadId,
                sendShortcut: props.clientSettings.sendShortcut,
                followUp: props.clientSettings.followUp,
                timestampFormat: props.clientSettings.timestampFormat,
                toolVisibility: props.clientSettings.toolVisibility,
                panel: "none",
                keyboardScope: "overlay",
                overlayActive: true,
                isProjectThread: false,
                projectRoot: Option.flatMap(sidebar, (shown) =>
                  projectRootOf(shown, threadId)
                ),
              },
              onEmit: onThreadEvents,
            }),
        }),
      ],
      actions: [
        Option.isSome(model.error) &&
          h.p
            .attr("role", "alert")
            .class("me-auto text-tone-failed", TYPE.small)
            .children(model.error.value),
        Button(
          h,
          {
            ...buttonDefaults<ShellFrameMessage>(),
            size: "small",
            isDisabled: Option.isNone(scratchRow),
            isBusy:
              h.isRunning(CairnUi.LaunchScratchThread) ||
              h.isRunning(CairnUi.DeleteThread),
            onPress: Option.some(ShellFrameMessage.ClickedClearScratch()),
          },
          [Option.isSome(scratchThread) ? "Clear" : "Start scratch thread"]
        ),
      ],
    });

    const addProjectSheet = Sheet(h, {
      id: "add-project",
      title: "Add a project",
      kind: "dialog",
      layout: "text",
      role: "dialog",
      open: props.overlay === "add-project",
      closeLabel: "Close",
      onClose: () => ShellFrameMessage.ChangedOverlay({ overlay: "none" }),
      body: [
        AddProjectFormNoDeps(h, {
          key: `add-project:${props.brainId}`,
          props: { brainId: props.brainId, submitLabel: "Add project" },
          onEmit: {
            Added: ({ projectId }) =>
              ShellFrameMessage.AddedProject({ projectId }),
          },
        }),
      ],
      actions: [],
    });

    return h.div
      .attrs({ "data-slot": "shell", "data-brain": props.brainId })
      .class("flex h-dvh min-h-0 w-full bg-surface-frame text-ink-1")
      .children(
        h.div
          .key("shell-rail-desktop")
          .class("hidden md:flex")
          .children(railIn("desktop")),
        h.div
          .key("shell-inset-window")
          .attr("data-slot", SHELL_WINDOW_SLOT)
          .class(
            "flex min-h-0 min-w-0 flex-1 overflow-hidden bg-surface-ground md:my-2 md:mr-2 md:rounded-xl md:shadow-(--elevation-1)"
          )
          .children(
            h.div
              .key("shell-drawer")
              .attrs({
                "data-slot": "drawer",
                "data-open": model.drawerOpen ? "true" : "false",
              })
              .class(
                model.drawerOpen
                  ? "fixed inset-y-0 left-0 z-(--layer-sheet) flex shadow-(--elevation-3) md:static md:z-auto md:shadow-none"
                  : "hidden md:flex",
                SIDEBAR_ROOM_CLASS
              )
              .children(
                model.drawerOpen &&
                  h.div.class("flex md:hidden").children(railIn("drawer")),
                sidebarFrame
              ),
            h.div
              .key("shell-column")
              .class("flex min-h-0 min-w-0 flex-1 flex-col bg-surface-ground")
              .children(
                h.header
                  .key("shell-mobile-header")
                  .class(
                    "flex h-12 shrink-0 items-center gap-(--space-2) border-b border-stroke-1 px-(--space-2) md:hidden"
                  )
                  .children(
                    IconButton(
                      h,
                      {
                        ...buttonDefaults<ShellFrameMessage>(),
                        variant: "ghost",
                        size: "small",
                        onPress: Option.some(ShellFrameMessage.ToggledDrawer()),
                      },
                      "Open menu",
                      Icon(h, "Menu", "small")
                    ),
                    h.span
                      .class("min-w-0 flex-1 truncate", TYPE.ui, WEIGHT_MEDIUM)
                      .children(
                        Option.match(
                          Option.orElse(pageNameOf(props.route), () =>
                            Option.map(active, (row): string => row.title)
                          ),
                          {
                            onNone: () => brainName,
                            onSome: (place) => `${brainName} / ${place}`,
                          }
                        )
                      )
                  ),
                h.div
                  .key("shell-connection-mark")
                  .class("contents")
                  .children(
                    BrainSkew(h, {
                      key: "brain-skew",
                      props: { brainId: props.brainId },
                    }),
                    connectionMark(h, brain),
                    SlowRequests(h, { key: "slow-requests" }),
                    Option.isSome(model.threadListError) &&
                      h.p
                        .attr("role", "alert")
                        .class(
                          "px-(--space-4) pt-(--space-2) text-tone-failed",
                          TYPE.small
                        )
                        .children(model.threadListError.value)
                  ),
                h.div
                  .key("shell-main")
                  .class("flex min-h-0 flex-1")
                  .children(main)
              )
          ),
        h.div
          .key("shell-scrim")
          .class("contents")
          .children(
            model.drawerOpen &&
              h.div
                .attr("aria-hidden", "true")
                .class(SCRIM_CLASS, "md:hidden")
                .on("click", ShellFrameMessage.ToggledDrawer())
          ),
        h.div.key("shell-scratch").class("contents").children(scratchSheet),
        h.div
          .key("shell-palette")
          .class("contents")
          .children(
            CommandPaletteNoDeps(h, {
              key: `palette:${props.brainId}`,
              props: {
                brainId: props.brainId,
                brains: props.brains,
                open: props.overlay === "palette",
                activeProject: Option.map(active, (row) => row.projectId),
                openThread: shownThreadOf(
                  props.route,
                  active,
                  model.heroLaunch
                ),
                theme: props.clientSettings.theme,
                pageOrigin: pageOriginOf(),
              },
              onEmit: {
                Opened: () =>
                  ShellFrameMessage.ChangedOverlay({ overlay: "palette" }),
                Closed: () =>
                  ShellFrameMessage.ChangedOverlay({ overlay: "none" }),
                Navigate: ({ path }) => ShellFrameMessage.Navigated({ path }),
                ShowScratch: () =>
                  ShellFrameMessage.ChangedOverlay({ overlay: "scratch" }),
                AddProject: () =>
                  ShellFrameMessage.ChangedOverlay({ overlay: "add-project" }),
                SelectedBrain: ({ brainId }) =>
                  ShellFrameMessage.SelectedBrain({ brainId }),
                ChangedClientSettings: ({ settings }) =>
                  ShellFrameMessage.ChangedClientSettings({ settings }),
              },
            })
          ),
        h.div
          .key("shell-add-project")
          .class("contents")
          .children(addProjectSheet),
        h.div
          .key("shell-page-signals")
          .class("contents")
          .children(
            PageSignals(h, {
              key: `page-signals:${props.brainId}`,
              props: {
                brainId: props.brainId,
                route: props.route,
                activeProject: Option.map(active, (row) => row.projectId),
                openThread: shownThreadOf(
                  props.route,
                  active,
                  model.heroLaunch
                ),
                sounds: props.clientSettings.sounds,
              },
            })
          ),
        h.div
          .key("shell-cache-keeper")
          .class("contents")
          .children(
            Option.exists(brain, (line) => line.state === "unauthenticated")
              ? null
              : ShellCacheKeeper(h, {
                  key: `shell-cache:${props.brainId}`,
                  props: { brainId: props.brainId },
                })
          )
      );
  },
});

export const ShellFrame = Component.provide(
  ShellFrameNoDeps,
  {
    key: (props: ShellFrameProps) => props.brainId,
    layer: brainLayer,
  },
  { onFailure: () => ShellFrameMessage.FailedScope() }
);
