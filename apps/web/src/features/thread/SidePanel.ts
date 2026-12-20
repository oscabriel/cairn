import { BrainId, ThreadId } from "@cairn/domain/Ids";
import { Effect, Function, Match, Option, Schema, Stream } from "effect";
import { Command, Component, Mount, Subscription, UiSchema } from "effect/ui";
import { Html, HtmlSubscription } from "effect/ui/html";

import {
  MAX_PANEL_WIDTH,
  MIN_PANEL_WIDTH,
  PANEL_WIDTH_PROPERTY,
} from "../../domain/ClientSettings.ts";
import { buttonDefaults, IconButton } from "../../kit/Button.ts";
import {
  classNames,
  FOCUS_RING_INSET,
  TYPE,
  WEIGHT_MEDIUM,
} from "../../kit/Classes.ts";
import { edgeResizes, resizeHandle } from "../../kit/EdgeResize.ts";
import type { ResizableEdge } from "../../kit/EdgeResize.ts";
import { Icon } from "../../kit/Icons.ts";
import type { IconName } from "../../kit/Icons.ts";
import { SCRIM_CLASS } from "../../kit/Sheet.ts";
import { SaveClientSettings } from "../../queries/ClientCommands.ts";
import { MachinePlace, NOT_ON_A_HAND_YET } from "../machines/MachinePlace.ts";
import { pressedKey } from "../shell/ThreadKeys.ts";
import type { ThreadKeyPayload } from "../shell/ThreadKeys.ts";
import { ChangesPanelNoDeps } from "./changes/ChangesPanel.ts";
import { basenameOf, FileTarget, parentSuffixes } from "./FileLinks.ts";
import {
  AttachmentPreviewPanelNoDeps,
  FilePreviewPanelNoDeps,
} from "./FilePreviewPanel.ts";
import { GoalPanelNoDeps } from "./GoalPanel.ts";
import {
  PanelKeys,
  PanelRequest,
  PanelRequests,
  PanelTab,
} from "./PanelRequests.ts";
import {
  TerminalDrawerNoDeps,
  TerminalToggle,
} from "./terminal/TerminalDrawer.ts";
import { ThreadDetailsNoDeps } from "./ThreadDetails.ts";
import { WorkPanelNoDeps } from "./WorkPanel.ts";

export const ShownPanel = Schema.Literals(["none", "work", "goal"]);

export type ShownPanel = typeof ShownPanel.Type;

export const SidePanelProps = Schema.Struct({
  brainId: BrainId,
  threadId: ThreadId,
  root: Schema.Option(Schema.String),
  initial: ShownPanel,
  changes: Schema.Boolean,
  goal: Schema.Boolean,
  terminal: Schema.Boolean,
  keys: PanelKeys,
  escapeHeld: Schema.Boolean,
  hasComposer: Schema.Boolean,
  place: Schema.optionalKey(MachinePlace),
});

export type SidePanelProps = typeof SidePanelProps.Type;

export const SidePanelModel = Schema.Struct({
  mode: Schema.Literals(["hidden", "launcher", "tab"]),
  tabs: Schema.Array(PanelTab),
  active: Schema.Option(Schema.String),
  closed: Schema.Array(PanelTab),
  maximised: Schema.Boolean,
});

export type SidePanelModel = typeof SidePanelModel.Type;

export const SidePanelMessage = UiSchema.TaggedEnum({
  GotRequest: { request: PanelRequest },
  ClickedTab: { key: Schema.String },
  ClickedCloseTab: { key: Schema.String },
  ClickedClosePanel: {},
  ClickedAdd: {},
  ToggleVisibility: {},
  ClickedMaximise: {},
  PressedCloseTab: {},
  PressedReopenTab: {},
  PressedEscape: {},
  ResizedPanel: { width: Schema.Finite },
  FollowedFile: { key: Schema.String, target: FileTarget },
  OpenedThread: { threadId: ThreadId },
  OpenedImage: { url: Schema.String, alt: Schema.String },
  FailedSave: {},
  Ignored: {},
});

export type SidePanelMessage = typeof SidePanelMessage.Type;

export const SidePanelEvents = UiSchema.TaggedEnum({
  Changed: {
    panel: ShownPanel,
    maximised: Schema.Boolean,
    open: Schema.Boolean,
    terminal: Schema.Boolean,
  },
  OpenedThread: { threadId: ThreadId },
  OpenedImage: { url: Schema.String, alt: Schema.String },
  Failed: { reason: Schema.String },
});

export const CLOSED_TABS_KEPT = 20;

export const MIN_TRANSCRIPT_WIDTH = 480;

const ownerKeyOf = (owner: Option.Option<ThreadId>): string =>
  Option.match(owner, {
    onNone: () => "",
    onSome: (threadId) => `${threadId}:`,
  });

export const tabKeyOf = (tab: PanelTab): string =>
  PanelTab.match(tab, {
    Terminal: () => "terminal",
    Work: () => "work",
    Goal: () => "goal",
    File: ({ owner, target }) => `file:${ownerKeyOf(owner)}${target.path}`,
    Attachment: ({ attachment }) => `attachment:${attachment.id}`,
    Changes: ({ owner }) =>
      Option.match(owner, {
        onNone: () => "changes",
        onSome: (threadId) => `changes:${threadId}`,
      }),
    Thread: ({ threadId }) => `thread:${threadId}`,
    Details: () => "details",
  });

const loadSideThread = async () => {
  const { SideThreadMount } = await import("./SideThread.ts");

  return SideThreadMount;
};

export const SideThread = Component.lazy("SideThread", loadSideThread);

const sameTab =
  (key: string) =>
  (tab: PanelTab): boolean =>
    tabKeyOf(tab) === key;

const activeTabOf = (model: SidePanelModel): Option.Option<PanelTab> =>
  Option.flatMap(model.active, (key) =>
    Option.fromUndefinedOr(model.tabs.find(sameTab(key)))
  );

export const shownPanelOf = (model: SidePanelModel): ShownPanel => {
  if (model.mode !== "tab") {
    return "none";
  }

  return Option.match(model.active, {
    onNone: () => "none",
    onSome: (key) => (key === "work" || key === "goal" ? key : "none"),
  });
};

const remembered = (
  closed: ReadonlyArray<PanelTab>,
  leaving: ReadonlyArray<PanelTab>
): ReadonlyArray<PanelTab> =>
  [
    ...leaving,
    ...closed.filter(
      (held) => !leaving.some((tab) => tabKeyOf(tab) === tabKeyOf(held))
    ),
  ].slice(0, CLOSED_TABS_KEPT);

export const openedTab = (
  model: SidePanelModel,
  tab: PanelTab
): SidePanelModel => {
  const key = tabKeyOf(tab);
  const held = model.tabs.some(sameTab(key));

  return {
    ...model,
    mode: "tab",
    tabs: held
      ? model.tabs.map((shown) => (sameTab(key)(shown) ? tab : shown))
      : [...model.tabs, tab],
    active: Option.some(key),
    closed: model.closed.filter((shown) => !sameTab(key)(shown)),
  };
};

export const closedTab = (
  model: SidePanelModel,
  key: string
): SidePanelModel => {
  const at = model.tabs.findIndex(sameTab(key));
  const leaving = model.tabs[at];

  if (leaving === undefined) {
    return model;
  }

  const tabs = model.tabs.filter((_, index) => index !== at);
  const neighbour = Option.fromUndefinedOr(tabs[at] ?? tabs[at - 1]);

  return {
    mode: tabs.length === 0 ? "launcher" : model.mode,
    tabs,
    active: Option.contains(model.active, key)
      ? Option.map(neighbour, tabKeyOf)
      : model.active,
    closed: remembered(model.closed, [leaving]),
    maximised: model.maximised && tabs.length > 0,
  };
};

const hiddenPanel = (model: SidePanelModel): SidePanelModel => ({
  ...model,
  mode: "hidden",
  maximised: false,
});

const toggleVisibility = (model: SidePanelModel): SidePanelModel =>
  model.mode === "hidden"
    ? { ...model, mode: model.tabs.length > 0 ? "tab" : "launcher" }
    : hiddenPanel(model);

const toggleLauncher = (model: SidePanelModel): SidePanelModel => ({
  ...model,
  mode: model.mode === "launcher" && model.tabs.length > 0 ? "tab" : "launcher",
});

export const reopenedTab = (model: SidePanelModel): SidePanelModel =>
  Option.match(
    Option.fromUndefinedOr(
      model.closed.find((tab) => !model.tabs.some(sameTab(tabKeyOf(tab))))
    ),
    { onNone: () => model, onSome: (tab) => openedTab(model, tab) }
  );

const toggledTab = (model: SidePanelModel, tab: PanelTab): SidePanelModel => {
  const key = tabKeyOf(tab);

  if (model.mode === "tab" && Option.contains(model.active, key)) {
    return model.tabs.length === 1 ? hiddenPanel(model) : closedTab(model, key);
  }

  return openedTab(model, tab);
};

const followedFile = (
  model: SidePanelModel,
  key: string,
  target: FileTarget
): SidePanelModel => {
  const owner = Option.flatMap(
    Option.fromUndefinedOr(model.tabs.find(sameTab(key))),
    (tab) => (PanelTab.is("File")(tab) ? tab.owner : Option.none())
  );
  const next = PanelTab.File({ target, owner });
  const nextKey = tabKeyOf(next);

  if (nextKey !== key && model.tabs.some(sameTab(nextKey))) {
    return openedTab(
      { ...model, tabs: model.tabs.filter((tab) => !sameTab(key)(tab)) },
      next
    );
  }

  return {
    ...model,
    tabs: model.tabs.map((tab) => (sameTab(key)(tab) ? next : tab)),
    active: Option.some(nextKey),
  };
};

const tabsOf = (initial: ShownPanel): ReadonlyArray<PanelTab> => {
  if (initial === "work") {
    return [PanelTab.Work()];
  }

  return initial === "goal" ? [PanelTab.Goal()] : [];
};

const PANEL_SELECTOR = '[data-slot="thread-panel"]';

const CONTAINER_SELECTOR = '[data-slot="thread-view"]';

export const clampedWidth = (width: number, room: number): number =>
  Math.round(
    Math.min(
      MAX_PANEL_WIDTH,
      Math.max(MIN_PANEL_WIDTH, Math.min(width, room - MIN_TRANSCRIPT_WIDTH))
    )
  );

const roomOf = (panel: HTMLElement): number =>
  panel.closest(CONTAINER_SELECTOR)?.clientWidth ?? globalThis.innerWidth;

const panelOf = (node: HTMLElement): Option.Option<HTMLElement> =>
  Option.fromNullOr(node.closest<HTMLElement>(PANEL_SELECTOR));

const showWidth = (panel: HTMLElement, width: number): void => {
  panel.style.setProperty(PANEL_WIDTH_PROPERTY, `${String(width)}px`);
};

const PANEL_EDGE: ResizableEdge = {
  hostOf: panelOf,
  growsToward: "left",
  clamp: (wanted, panel) => clampedWidth(wanted, roomOf(panel)),
  show: (panel, { width }) => {
    showWidth(panel, width);
  },
  settle: Function.constVoid,
};

export const panelResizes = (node: HTMLElement): Stream.Stream<number> =>
  edgeResizes(node, PANEL_EDGE).pipe(Stream.map(({ width }) => width));

export const PanelResize = Mount.makeStream("PanelResize", {}, panelResizes);

export const panelRequests = (threadId: ThreadId) =>
  Subscription.make("panel-requests", threadId, (held) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const requests = yield* PanelRequests;

        return requests.requests(ThreadId.make(held));
      })
    ).pipe(Stream.map((request) => SidePanelMessage.GotRequest({ request })))
  );

const activeIsFile = (model: SidePanelModel): boolean =>
  Option.exists(
    activeTabOf(model),
    (tab) => PanelTab.is("File")(tab) || PanelTab.is("Attachment")(tab)
  );

interface Surface {
  readonly label: string;
  readonly shortcut: string;
  readonly icon: IconName;
  readonly tab: PanelTab;
  readonly available: boolean;
}

export const surfacesFor = (props: SidePanelProps): ReadonlyArray<Surface> => [
  {
    label: "Terminal",
    shortcut: "T",
    icon: "SquareTerminal",
    tab: PanelTab.Terminal(),
    available: props.terminal,
  },
  {
    label: "Files",
    shortcut: "F",
    icon: "FolderOpen",
    tab: PanelTab.File({
      owner: Option.none(),
      target: { path: "", line: Option.none(), column: Option.none() },
    }),
    available: Option.isSome(props.root),
  },
  {
    label: "Changes",
    shortcut: "D",
    icon: "FileDiff",
    tab: PanelTab.Changes({ owner: Option.none(), focus: Option.none() }),
    available: props.changes,
  },
  {
    label: "Work",
    shortcut: "W",
    icon: "Bot",
    tab: PanelTab.Work(),
    available: true,
  },
  {
    label: "Goal",
    shortcut: "G",
    icon: "Target",
    tab: PanelTab.Goal(),
    available: props.goal,
  },
  {
    label: "Thread details",
    shortcut: "I",
    icon: "Info",
    tab: PanelTab.Details(),
    available: true,
  },
];

const pickedSurface = (tab: PanelTab) =>
  SidePanelMessage.GotRequest({ request: PanelRequest.Open({ tab }) });

export const panelKeyMessage =
  (props: SidePanelProps, model: SidePanelModel) =>
  (payload: ThreadKeyPayload): SidePanelMessage | undefined => {
    if (props.keys === "off" || payload.composing || payload.defaultPrevented) {
      return undefined;
    }

    const scoped =
      props.keys === "overlay" ? { ...payload, modal: false } : payload;

    if (
      model.mode === "launcher" &&
      !scoped.modal &&
      !payload.editable &&
      !payload.repeat &&
      !payload.ctrl &&
      !payload.alt &&
      !payload.meta
    ) {
      const surface = surfacesFor(props).find(
        (item) => item.available && item.shortcut === payload.key.toUpperCase()
      );

      if (surface !== undefined) {
        return pickedSurface(surface.tab);
      }
    }

    if (payload.key === "Escape") {
      return !props.escapeHeld &&
        !scoped.modal &&
        (model.mode === "launcher" ||
          (model.mode === "tab" && activeIsFile(model)))
        ? SidePanelMessage.PressedEscape()
        : undefined;
    }

    return Option.getOrUndefined(
      Option.flatMap(pressedKey("panel", scoped), (press) =>
        Match.value(press.id).pipe(
          Match.when("close-panel-tab", () =>
            model.mode === "hidden"
              ? Option.none()
              : Option.some(SidePanelMessage.PressedCloseTab())
          ),
          Match.when("toggle-side-panel", () =>
            Option.some(SidePanelMessage.ToggleVisibility())
          ),
          Match.when("maximise-side-panel", () =>
            model.mode === "hidden"
              ? Option.none()
              : Option.some(SidePanelMessage.ClickedMaximise())
          ),
          Match.orElse(() =>
            model.closed.length > 0
              ? Option.some(SidePanelMessage.PressedReopenTab())
              : Option.none()
          )
        )
      )
    );
  };

type FolderSuffixes = ReadonlyMap<string, string>;

const folderSuffixesOf = (tabs: ReadonlyArray<PanelTab>): FolderSuffixes =>
  parentSuffixes(
    tabs
      .filter(PanelTab.is("File"))
      .map((tab) => tab.target.path)
      .filter((path) => path !== "")
  );

const nameOf = (tab: PanelTab, root: Option.Option<string>): string =>
  PanelTab.match(tab, {
    Terminal: () => "Terminal",
    Work: () => "Work",
    Goal: () => "Goal",
    File: ({ target }) =>
      target.path === ""
        ? "Files"
        : basenameOf(
            target.path,
            Option.getOrElse(root, () => "")
          ),
    Attachment: ({ attachment }) => attachment.name,
    Changes: () => "Changes",
    Thread: ({ title }) => title,
    Details: () => "Details",
  });

const folderOf = (
  tab: PanelTab,
  suffixes: FolderSuffixes
): Option.Option<string> =>
  PanelTab.match(tab, {
    Terminal: () => Option.none(),
    Work: () => Option.none(),
    Goal: () => Option.none(),
    File: ({ target }) => Option.fromUndefinedOr(suffixes.get(target.path)),
    Attachment: () => Option.none(),
    Changes: () => Option.none(),
    Thread: () => Option.none(),
    Details: () => Option.none(),
  });

const labelOf = (
  tab: PanelTab,
  root: Option.Option<string>,
  suffixes: FolderSuffixes
): string =>
  Option.match(folderOf(tab, suffixes), {
    onNone: () => nameOf(tab, root),
    onSome: (folder) => `${nameOf(tab, root)} in ${folder}`,
  });

const iconOf = (tab: PanelTab): IconName =>
  PanelTab.match(tab, {
    Terminal: (): IconName => "SquareTerminal",
    Work: (): IconName => "Bot",
    Goal: (): IconName => "Target",
    File: ({ target }): IconName =>
      target.path === "" ? "FolderOpen" : "File",
    Attachment: (): IconName => "Paperclip",
    Changes: (): IconName => "FileDiff",
    Thread: (): IconName => "Bot",
    Details: (): IconName => "Info",
  });

const panelNameOf = (tab: PanelTab): string =>
  PanelTab.match(tab, {
    Terminal: () => "terminal",
    Work: () => "work",
    Goal: () => "goal",
    File: () => "file",
    Attachment: () => "attachment",
    Changes: () => "changes",
    Thread: () => "thread",
    Details: () => "details",
  });

const titleOf = (tab: PanelTab): string =>
  PanelTab.match(tab, {
    Terminal: () => "Terminal",
    Work: () => "Work",
    Goal: () => "Goal",
    File: ({ target }) => (target.path === "" ? "." : target.path),
    Attachment: ({ attachment }) => attachment.name,
    Changes: () => "Changes",
    Thread: ({ title }) => title,
    Details: () => "Thread details",
  });

const SidePanelDef = Html.component({
  name: "SidePanel",
  props: SidePanelProps,
  model: SidePanelModel,
  message: SidePanelMessage,
  events: SidePanelEvents,
});

const showsTerminal = (model: SidePanelModel): boolean =>
  model.mode === "tab" && Option.contains(model.active, "terminal");

const changesFrom = (
  before: SidePanelModel,
  after: SidePanelModel
): ReadonlyArray<typeof SidePanelEvents.Type> =>
  shownPanelOf(before) === shownPanelOf(after) &&
  (before.mode === "hidden") === (after.mode === "hidden") &&
  showsTerminal(before) === showsTerminal(after) &&
  before.maximised === after.maximised
    ? []
    : [
        SidePanelEvents.Changed({
          panel: shownPanelOf(after),
          maximised: after.maximised,
          open: after.mode !== "hidden",
          terminal: showsTerminal(after),
        }),
      ];

const requested = (
  model: SidePanelModel,
  request: PanelRequest
): SidePanelModel =>
  PanelRequest.match(request, {
    ToggleVisibility: () => toggleVisibility(model),
    Open: ({ tab }) => openedTab(model, tab),
    Toggle: ({ tab }) => toggledTab(model, tab),
  });

const closedActive = (model: SidePanelModel): SidePanelModel => {
  if (model.mode === "launcher") {
    return model.tabs.length > 0 ? toggleLauncher(model) : hiddenPanel(model);
  }

  return Option.match(model.active, {
    onNone: () => model,
    onSome: (key) => closedTab(model, key),
  });
};

const tabButton = (
  h: Html.H<SidePanelMessage>,
  props: SidePanelProps,
  model: SidePanelModel,
  suffixes: FolderSuffixes,
  tab: PanelTab
) => {
  const key = tabKeyOf(tab);
  const active = model.mode === "tab" && Option.contains(model.active, key);
  const label = labelOf(tab, props.root, suffixes);
  const folder = folderOf(tab, suffixes);

  return h.div
    .key(key)
    .class(
      classNames(
        "flex min-w-0 max-w-48 shrink-0 items-center rounded-(--radius-small)",
        active
          ? "bg-select-3 text-ink-1"
          : "text-ink-3 hover:bg-select-2 hover:text-ink-1"
      )
    )
    .children(
      h.button
        .attrs({
          type: "button",
          role: "tab",
          "aria-label": label,
          "aria-selected": active ? "true" : "false",
          title: titleOf(tab),
          "data-tab": key,
        })
        .class(
          classNames(
            "flex min-w-0 cursor-pointer items-center gap-1.5 py-1 ps-2 pe-1",
            FOCUS_RING_INSET
          ),
          TYPE.small
        )
        .on("click", SidePanelMessage.ClickedTab({ key }))
        .children(
          Icon(h, iconOf(tab), "small"),
          h.span.class("truncate").children(nameOf(tab, props.root)),
          Option.isSome(folder) &&
            h.span.class("shrink-0 truncate text-ink-3").children(folder.value)
        ),
      h.button
        .attrs({
          type: "button",
          "aria-label": `Close ${label}`,
          title: `Close ${label}`,
        })
        .class(
          classNames(
            "me-0.5 flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-(--radius-small) text-ink-3 hover:bg-select-2 hover:text-ink-1",
            FOCUS_RING_INSET
          )
        )
        .on("click", SidePanelMessage.ClickedCloseTab({ key }))
        .children(Icon(h, "X", "small"))
    );
};

const revealSelection = (node: HTMLElement): void => {
  node
    .querySelector('[aria-selected="true"]')
    ?.parentElement?.scrollIntoView({ block: "nearest", inline: "nearest" });
};

export const PanelTabNavigation = Mount.make(
  "PanelTabNavigation",
  {},
  (node: HTMLElement) =>
    Effect.gen(function* () {
      const move = moveSurfaceFocus(node, true);
      const observer = new MutationObserver(() => {
        revealSelection(node);
      });

      yield* Effect.acquireRelease(
        Effect.sync(() => {
          node.addEventListener("keydown", move);
          observer.observe(node, {
            childList: true,
            subtree: true,
            attributeFilter: ["aria-selected"],
          });
          revealSelection(node);
        }),
        () =>
          Effect.sync(() => {
            observer.disconnect();
            node.removeEventListener("keydown", move);
          })
      );

      return Component.noop;
    })
);

const tabStrip = (
  h: Html.H<SidePanelMessage>,
  props: SidePanelProps,
  model: SidePanelModel,
  suffixes: FolderSuffixes
) =>
  h.div
    .class(
      "flex h-12 shrink-0 items-center gap-(--space-1) border-b border-stroke-1 ps-(--space-2) pe-(--space-1)"
    )
    .children(
      h.div
        .attrs({ role: "tablist", "aria-label": "Side panel tabs" })
        .onMount(PanelTabNavigation())
        .class(
          "panel-tab-scroll flex min-w-0 items-center gap-0.5 overflow-x-auto"
        )
        .children(
          model.tabs.map((tab) => tabButton(h, props, model, suffixes, tab))
        ),
      IconButton(
        h,
        {
          ...buttonDefaults<SidePanelMessage>(),
          variant: "ghost",
          size: "small",
          isPressed: Option.some(
            model.mode === "launcher" && model.tabs.length > 0
          ),
          onPress: Option.some(SidePanelMessage.ClickedAdd()),
        },
        "Open a surface",
        Icon(h, "Plus", "small")
      ),
      h.span.class("flex-1"),
      h.span.class("max-lg:hidden").children(
        IconButton(
          h,
          {
            ...buttonDefaults<SidePanelMessage>(),
            variant: "ghost",
            size: "small",
            isPressed: Option.some(model.maximised),
            onPress: Option.some(SidePanelMessage.ClickedMaximise()),
          },
          model.maximised ? "Restore side panel" : "Maximise side panel",
          Icon(h, model.maximised ? "Minimize2" : "Maximize2")
        )
      ),
      props.terminal &&
        !showsTerminal(model) &&
        h.span.class("hidden lg:contents").children(
          TerminalToggle(h, {
            key: `terminal-${props.threadId}`,
            props: { threadId: props.threadId },
          })
        ),
      IconButton(
        h,
        {
          ...buttonDefaults<SidePanelMessage>(),
          variant: "ghost",
          size: "small",
          onPress: Option.some(SidePanelMessage.ClickedClosePanel()),
        },
        "Hide side panel",
        Icon(h, "PanelRight")
      )
    );

const LIST_BODY =
  "flex min-h-0 flex-1 flex-col gap-(--space-3) overflow-y-auto p-(--space-4)";

const tabBody = (
  h: Html.H<SidePanelMessage>,
  props: SidePanelProps,
  tab: PanelTab
) =>
  PanelTab.match(tab, {
    Terminal: () =>
      TerminalDrawerNoDeps(h, {
        key: `side:${props.threadId}`,
        props: {
          brainId: props.brainId,
          threadId: props.threadId,
          keys: props.keys,
          hasComposer: props.hasComposer,
          available: props.terminal,
          embedded: true,
        },
        onEmit: {
          Dismissed: () =>
            SidePanelMessage.ClickedCloseTab({ key: "terminal" }),
        },
      }),
    Work: () =>
      h.div.class(LIST_BODY).children(
        WorkPanelNoDeps(h, {
          key: props.threadId,
          props: { brainId: props.brainId, threadId: props.threadId },
          onEmit: {
            OpenedThread: ({ threadId }) =>
              SidePanelMessage.OpenedThread({ threadId }),
          },
        })
      ),
    Goal: () =>
      h.div.class(LIST_BODY).children(
        GoalPanelNoDeps(h, {
          key: props.threadId,
          props: { threadId: props.threadId },
        })
      ),
    File: ({ owner, target }) =>
      Option.match(props.root, {
        onNone: () =>
          h.p
            .attr("role", "status")
            .class("p-(--space-4) text-ink-3", TYPE.ui)
            .children(
              props.place === undefined
                ? "This thread has no folder to open files from."
                : `This thread's files are on ${props.place.title}. Cairn cannot open them from here yet.`
            ),
        onSome: (root) =>
          FilePreviewPanelNoDeps(h, {
            key: `${Option.getOrElse(owner, () => props.threadId)}:${target.path}`,
            props: {
              brainId: props.brainId,
              threadId: Option.getOrElse(owner, () => props.threadId),
              root,
              target,
            },
            onEmit: {
              Opened: ({ target: next }) =>
                SidePanelMessage.FollowedFile({
                  key: tabKeyOf(tab),
                  target: next,
                }),
              OpenedImage: ({ alt, url }) =>
                SidePanelMessage.OpenedImage({ url, alt }),
            },
          }),
      }),
    Attachment: ({ attachment }) =>
      AttachmentPreviewPanelNoDeps(h, {
        key: `${props.threadId}:attachment:${attachment.id}`,
        props: { brainId: props.brainId, attachment },
        onEmit: {
          Opened: () => SidePanelMessage.Ignored(),
          OpenedImage: ({ alt, url }) =>
            SidePanelMessage.OpenedImage({ url, alt }),
        },
      }),
    Changes: ({ focus, owner }) =>
      ChangesPanelNoDeps(h, {
        key: Option.getOrElse(owner, () => props.threadId),
        props: {
          brainId: props.brainId,
          threadId: Option.getOrElse(owner, () => props.threadId),
          focus,
          hasComposer: props.hasComposer,
        },
      }),
    Thread: ({ threadId, title }) =>
      SideThread(h, {
        key: `${props.threadId}:thread:${threadId}`,
        props: { brainId: props.brainId, threadId, title },
        onEmit: {
          OpenedThread: ({ threadId: opened }) =>
            SidePanelMessage.OpenedThread({ threadId: opened }),
          Requested: ({ request }) => SidePanelMessage.GotRequest({ request }),
          Closed: () =>
            SidePanelMessage.ClickedCloseTab({ key: tabKeyOf(tab) }),
        },
        fallback: (result) =>
          h.p
            .attr("role", result._tag === "Failure" ? "alert" : "status")
            .class(
              "p-(--space-4)",
              TYPE.ui,
              result._tag === "Failure" ? "text-tone-failed" : "text-ink-3"
            )
            .children(
              result._tag === "Failure"
                ? "This thread could not be opened here. Reload the page to try again."
                : "Opening the thread"
            ),
      }),
    Details: () =>
      ThreadDetailsNoDeps(h, {
        key: `${props.threadId}:details`,
        props: {
          brainId: props.brainId,
          threadId: props.threadId,
          root: props.root,
        },
        onEmit: {
          OpenedThread: ({ threadId }) =>
            SidePanelMessage.OpenedThread({ threadId }),
        },
      }),
  });

const panelHandle = (h: Html.H<SidePanelMessage>) =>
  resizeHandle(
    h,
    {
      label: "Resize the side panel",
      slot: "side-panel-resize",
      side: "left",
      from: "lg",
    },
    PanelResize().pipe(
      Mount.map((width) => SidePanelMessage.ResizedPanel({ width }))
    )
  );

const moveSurfaceFocus =
  (node: HTMLElement, tabs = false) =>
  (event: KeyboardEvent): void => {
    if (
      event.isComposing ||
      event.altKey ||
      event.metaKey ||
      event.ctrlKey ||
      event.defaultPrevented
    ) {
      return;
    }

    const rows = [
      ...node.querySelectorAll<HTMLButtonElement>(
        tabs ? 'button[role="tab"]' : "button:enabled"
      ),
    ];
    const focused = node.ownerDocument.activeElement;
    const index =
      focused instanceof HTMLButtonElement ? rows.indexOf(focused) : -1;
    const last = rows.length - 1;
    const target = Match.value(event.key).pipe(
      Match.when(tabs ? "ArrowRight" : "ArrowDown", () =>
        index === last ? 0 : index + 1
      ),
      Match.when(tabs ? "ArrowLeft" : "ArrowUp", () =>
        index <= 0 ? last : index - 1
      ),
      Match.when("Home", () => 0),
      Match.when("End", () => last),
      Match.orElse(() => -1)
    );

    if (target >= 0) {
      event.preventDefault();
      rows[target]?.focus();
      if (tabs) {
        rows[target]?.click();
      }
    }
  };

export const SurfaceFocus = Mount.make(
  "SurfaceFocus",
  {},
  (node: HTMLElement) =>
    Effect.gen(function* () {
      const move = moveSurfaceFocus(node);

      yield* Effect.acquireRelease(
        Effect.sync(() => {
          node.focus({ preventScroll: true });
          node.addEventListener("keydown", move);
        }),
        () =>
          Effect.sync(() => {
            node.removeEventListener("keydown", move);
          })
      );

      return Component.noop;
    })
);

const OFF_A_HAND: ReadonlySet<string> = new Set([
  "Terminal",
  "Files",
  "Changes",
]);

export const unavailableWhy = (
  { place }: SidePanelProps,
  { available, label }: Surface
): Option.Option<string> =>
  !available && place !== undefined && OFF_A_HAND.has(label)
    ? Option.some(NOT_ON_A_HAND_YET)
    : Option.none();

const launcher = (h: Html.H<SidePanelMessage>, props: SidePanelProps) =>
  h.div
    .attrs({
      "data-slot": "surface-launcher",
      tabindex: "-1",
      role: "group",
      "aria-label": "Open a surface",
    })
    .class(
      "flex min-h-0 flex-1 flex-col overflow-y-auto px-6 pb-12 outline-none"
    )
    .onMount(SurfaceFocus())
    .children(
      h.div.class("mx-auto my-auto w-full max-w-xs py-6").children(
        h.h3
          .class("mb-3 text-center text-ink-1", TYPE.ui, WEIGHT_MEDIUM)
          .children("Open a surface"),
        h.div.class("flex flex-col gap-0.5").children(
          surfacesFor(props).map((item) =>
            h.button
              .key(item.shortcut)
              .attrs({
                type: "button",
                disabled: item.available ? undefined : "",
                "aria-label": [
                  item.label,
                  ...Option.toArray(unavailableWhy(props, item)),
                ].join(", "),
                "aria-keyshortcuts": item.shortcut,
              })
              .class(
                classNames(
                  "flex h-9 w-full cursor-pointer items-center gap-2.5 rounded-(--radius-small) px-2.5 text-start text-ink-2 enabled:hover:bg-select-2 enabled:hover:text-ink-1 disabled:cursor-default disabled:text-ink-3",
                  FOCUS_RING_INSET
                ),
                TYPE.ui
              )
              .on("click", pickedSurface(item.tab))
              .children(
                h.span
                  .class(
                    "flex min-w-0 flex-1 items-center gap-2.5",
                    !item.available && "opacity-40"
                  )
                  .children(Icon(h, item.icon), h.span.children(item.label)),
                Option.isSome(unavailableWhy(props, item)) &&
                  h.span
                    .attr("data-slot", "surface-why")
                    .class("shrink-0 text-ink-2", TYPE.small)
                    .children(
                      Option.getOrElse(unavailableWhy(props, item), () => "")
                    ),
                h.kbd
                  .class(
                    "inline-flex size-5 items-center justify-center rounded-(--radius-small) bg-select-1 font-sans text-ink-3",
                    TYPE.small
                  )
                  .children(item.shortcut)
              )
          )
        )
      )
    );

const panelView = (
  h: Html.H<SidePanelMessage>,
  props: SidePanelProps,
  model: SidePanelModel,
  tab: Option.Option<PanelTab>
) => {
  const suffixes = folderSuffixesOf(model.tabs);

  return [
    h.div
      .key("panel-scrim")
      .class(SCRIM_CLASS, "lg:hidden")
      .attr("aria-hidden", "true")
      .on("click", SidePanelMessage.ClickedClosePanel()),
    h.aside
      .key("panel")
      .attrs({
        "data-slot": "thread-panel",
        "data-panel": Option.match(tab, {
          onNone: () => "launcher",
          onSome: panelNameOf,
        }),
        "data-maximised": model.maximised ? "true" : "false",
        "aria-label": "Side panel",
      })
      .class(
        "fixed inset-x-0 bottom-0 z-(--layer-sheet) flex h-[85%] flex-col overflow-hidden rounded-t-(--radius-large) bg-surface-overlay shadow-(--elevation-3)",
        "lg:relative lg:z-auto lg:h-auto lg:shrink-0 lg:overflow-visible lg:rounded-none lg:border-l lg:border-stroke-1 lg:bg-surface-panel lg:shadow-none",
        model.maximised
          ? "lg:min-w-0 lg:flex-1"
          : "lg:w-[var(--side-panel-width,480px)] lg:max-w-[calc(100%_-_480px)] lg:min-w-[288px]"
      )
      .children(
        tabStrip(h, props, model, suffixes),
        Option.isNone(tab)
          ? launcher(h, props)
          : h.div
              .attrs({
                role: "tabpanel",
                "aria-label": labelOf(tab.value, props.root, suffixes),
              })
              .class("flex min-h-0 flex-1 flex-col overflow-hidden")
              .children(tabBody(h, props, tab.value)),
        !model.maximised && panelHandle(h)
      ),
  ];
};

export const SidePanelNoDeps = SidePanelDef.make({
  init: ({ props }) => {
    const tabs = tabsOf(props.initial);

    return {
      tabs,
      mode: tabs.length === 0 ? "hidden" : "tab",
      active: Option.map(Option.fromUndefinedOr(tabs[0]), tabKeyOf),
      closed: [],
      maximised: false,
    };
  },
  update: {
    GotRequest: ($, { request }) => {
      const next = requested($.model, request);

      return $.set(next).emit(...changesFrom($.model, next));
    },
    ClickedTab: ($, { key }) => {
      const next: SidePanelModel = {
        ...$.model,
        mode: "tab",
        active: Option.some(key),
      };

      return $.set(next).emit(...changesFrom($.model, next));
    },
    ClickedCloseTab: ($, { key }) => {
      const next = closedTab($.model, key);

      return $.set(next).emit(...changesFrom($.model, next));
    },
    ClickedAdd: ($) => {
      const next = toggleLauncher($.model);

      return $.set(next).emit(...changesFrom($.model, next));
    },
    ToggleVisibility: ($) => {
      const next = toggleVisibility($.model);

      return $.set(next).emit(...changesFrom($.model, next));
    },
    ClickedClosePanel: ($) => {
      const next = hiddenPanel($.model);

      return $.set(next).emit(...changesFrom($.model, next));
    },
    ClickedMaximise: ($) => {
      const next = {
        ...$.model,
        maximised: !$.model.maximised,
      };

      return $.set(next).emit(...changesFrom($.model, next));
    },
    PressedCloseTab: ($) => {
      const next = closedActive($.model);

      return $.set(next).emit(...changesFrom($.model, next));
    },
    PressedReopenTab: ($) => {
      const next = reopenedTab($.model);

      return $.set(next).emit(...changesFrom($.model, next));
    },
    PressedEscape: ($) => {
      const next = closedActive($.model);

      return $.set(next).emit(...changesFrom($.model, next));
    },
    ResizedPanel: ($, { width }) =>
      $.run(
        SaveClientSettings.make({
          patch: {
            panelWidth: Math.round(
              Math.min(MAX_PANEL_WIDTH, Math.max(MIN_PANEL_WIDTH, width))
            ),
          },
        }).pipe(
          Command.match({
            onSuccess: () => SidePanelMessage.Ignored(),
            onFailure: () => SidePanelMessage.FailedSave(),
          })
        )
      ),
    FollowedFile: ($, { key, target }) => {
      const next = followedFile($.model, key, target);

      return $.set(next).emit(...changesFrom($.model, next));
    },
    OpenedThread: ($, { threadId }) =>
      $.emit(SidePanelEvents.OpenedThread({ threadId })),
    OpenedImage: ($, { alt, url }) =>
      $.emit(SidePanelEvents.OpenedImage({ url, alt })),
    FailedSave: ($) =>
      $.emit(
        SidePanelEvents.Failed({
          reason: "This browser could not save the side panel's width.",
        })
      ),
    Ignored: ($) => $.model,
  },
  subscriptions: ($) => [
    panelRequests($.props.threadId),
    HtmlSubscription.onDocument("keydown", panelKeyMessage($.props, $.model), {
      preventDefault: true,
    }),
  ],
  view: (h, model) =>
    h.div
      .attr("data-slot", "side-panel")
      .class("contents")
      .children(
        model.mode !== "hidden" &&
          panelView(
            h,
            h.props,
            model,
            model.mode === "launcher" ? Option.none() : activeTabOf(model)
          )
      ),
});
