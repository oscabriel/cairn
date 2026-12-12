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
import { classNames, FOCUS_RING_INSET, TYPE } from "../../kit/Classes.ts";
import { edgeResizes, resizeHandle } from "../../kit/EdgeResize.ts";
import type { ResizableEdge } from "../../kit/EdgeResize.ts";
import { Icon } from "../../kit/Icons.ts";
import type { IconName } from "../../kit/Icons.ts";
import { SCRIM_CLASS } from "../../kit/Sheet.ts";
import { SaveClientSettings } from "../../queries/ClientCommands.ts";
import { pressedKey } from "../shell/ThreadKeys.ts";
import type { ThreadKeyPayload } from "../shell/ThreadKeys.ts";
import { ChangesPanelNoDeps } from "./changes/ChangesPanel.ts";
import { basenameOf, FileTarget, parentSuffixes } from "./FileLinks.ts";
import {
  AttachmentPreviewPanelNoDeps,
  FilePreviewPanelNoDeps,
} from "./FilePreviewPanel.ts";
import { GoalPanelNoDeps } from "./GoalPanel.ts";
import { PanelRequest, PanelRequests, PanelTab } from "./PanelRequests.ts";
import { ThreadDetailsNoDeps } from "./ThreadDetails.ts";
import { WorkPanelNoDeps } from "./WorkPanel.ts";

export const ShownPanel = Schema.Literals(["none", "work", "goal"]);

export type ShownPanel = typeof ShownPanel.Type;

export const PanelKeys = Schema.Literals(["page", "overlay", "off"]);

export type PanelKeys = typeof PanelKeys.Type;

export const SidePanelProps = Schema.Struct({
  brainId: BrainId,
  threadId: ThreadId,
  root: Schema.Option(Schema.String),
  initial: ShownPanel,
  keys: PanelKeys,
  escapeHeld: Schema.Boolean,
  hasComposer: Schema.Boolean,
});

export type SidePanelProps = typeof SidePanelProps.Type;

export const SidePanelModel = Schema.Struct({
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
  Changed: { panel: ShownPanel, maximised: Schema.Boolean },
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

export const shownPanelOf = (model: SidePanelModel): ShownPanel =>
  Option.match(activeTabOf(model), {
    onNone: () => "none",
    onSome: (tab) =>
      PanelTab.match(tab, {
        Work: (): ShownPanel => "work",
        Goal: (): ShownPanel => "goal",
        File: (): ShownPanel => "none",
        Attachment: (): ShownPanel => "none",
        Changes: (): ShownPanel => "none",
        Thread: (): ShownPanel => "none",
        Details: (): ShownPanel => "none",
      }),
  });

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
    tabs,
    active: Option.contains(model.active, key)
      ? Option.map(neighbour, tabKeyOf)
      : model.active,
    closed: remembered(model.closed, [leaving]),
    maximised: model.maximised && tabs.length > 0,
  };
};

const closedPanel = (model: SidePanelModel): SidePanelModel => {
  const active = activeTabOf(model);
  const others = model.tabs
    .filter((tab) => !Option.exists(active, (shown) => shown === tab))
    .toReversed();

  return {
    tabs: [],
    active: Option.none(),
    closed: remembered(model.closed, [...Option.toArray(active), ...others]),
    maximised: false,
  };
};

export const reopenedTab = (model: SidePanelModel): SidePanelModel =>
  Option.match(
    Option.fromUndefinedOr(
      model.closed.find((tab) => !model.tabs.some(sameTab(tabKeyOf(tab))))
    ),
    { onNone: () => model, onSome: (tab) => openedTab(model, tab) }
  );

const toggledTab = (model: SidePanelModel, tab: PanelTab): SidePanelModel =>
  Option.contains(model.active, tabKeyOf(tab))
    ? closedTab(model, tabKeyOf(tab))
    : openedTab(model, tab);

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

const toggledPanelMessage = (model: SidePanelModel): SidePanelMessage => {
  if (model.tabs.length > 0) {
    return SidePanelMessage.ClickedClosePanel();
  }

  return model.closed.length > 0
    ? SidePanelMessage.PressedReopenTab()
    : SidePanelMessage.GotRequest({
        request: PanelRequest.Open({ tab: PanelTab.Work() }),
      });
};

export const panelKeyMessage =
  (props: SidePanelProps, model: SidePanelModel) =>
  (payload: ThreadKeyPayload): SidePanelMessage | undefined => {
    if (props.keys === "off" || payload.composing || payload.defaultPrevented) {
      return undefined;
    }

    const scoped =
      props.keys === "overlay" ? { ...payload, modal: false } : payload;

    if (payload.key === "Escape") {
      return !props.escapeHeld && !scoped.modal && activeIsFile(model)
        ? SidePanelMessage.PressedEscape()
        : undefined;
    }

    return Option.getOrUndefined(
      Option.flatMap(pressedKey("panel", scoped), (press) =>
        Match.value(press.id).pipe(
          Match.when("close-panel-tab", () =>
            Option.isSome(model.active)
              ? Option.some(SidePanelMessage.PressedCloseTab())
              : Option.none()
          ),
          Match.when("toggle-side-panel", () =>
            Option.some(toggledPanelMessage(model))
          ),
          Match.when("maximise-side-panel", () =>
            model.tabs.length > 0
              ? Option.some(SidePanelMessage.ClickedMaximise())
              : Option.none()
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
    Work: () => "Work",
    Goal: () => "Goal",
    File: ({ target }) =>
      basenameOf(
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
    Work: (): IconName => "PanelRight",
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

const changesFrom = (
  before: SidePanelModel,
  after: SidePanelModel
): ReadonlyArray<typeof SidePanelEvents.Type> =>
  shownPanelOf(before) === shownPanelOf(after) &&
  before.maximised === after.maximised
    ? []
    : [
        SidePanelEvents.Changed({
          panel: shownPanelOf(after),
          maximised: after.maximised,
        }),
      ];

const requested = (
  model: SidePanelModel,
  request: PanelRequest
): SidePanelModel =>
  PanelRequest.match(request, {
    Open: ({ tab }) => openedTab(model, tab),
    Toggle: ({ tab }) => toggledTab(model, tab),
  });

const closedActive = (model: SidePanelModel): SidePanelModel =>
  Option.match(model.active, {
    onNone: () => model,
    onSome: (key) => closedTab(model, key),
  });

const tabButton = (
  h: Html.H<SidePanelMessage>,
  props: SidePanelProps,
  model: SidePanelModel,
  suffixes: FolderSuffixes,
  tab: PanelTab
) => {
  const key = tabKeyOf(tab);
  const active = Option.contains(model.active, key);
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
        .class(
          "panel-tab-scroll flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto"
        )
        .children(
          model.tabs.map((tab) => tabButton(h, props, model, suffixes, tab))
        ),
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
          Icon(h, model.maximised ? "Minimize2" : "Maximize2", "small")
        )
      ),
      IconButton(
        h,
        {
          ...buttonDefaults<SidePanelMessage>(),
          variant: "ghost",
          size: "small",
          onPress: Option.some(SidePanelMessage.ClickedClosePanel()),
        },
        "Close side panel",
        Icon(h, "X", "small")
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
            .children("This thread has no folder to open files from."),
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

const panelView = (
  h: Html.H<SidePanelMessage>,
  props: SidePanelProps,
  model: SidePanelModel,
  tab: PanelTab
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
        "data-panel": panelNameOf(tab),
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
        !model.maximised && panelHandle(h),
        tabStrip(h, props, model, suffixes),
        h.div
          .attrs({
            role: "tabpanel",
            "aria-label": labelOf(tab, props.root, suffixes),
          })
          .class("flex min-h-0 flex-1 flex-col overflow-hidden")
          .children(tabBody(h, props, tab))
      ),
  ];
};

export const SidePanelNoDeps = SidePanelDef.make({
  init: ({ props }) => {
    const tabs = tabsOf(props.initial);

    return {
      tabs,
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
      const next = { ...$.model, active: Option.some(key) };

      return $.set(next).emit(...changesFrom($.model, next));
    },
    ClickedCloseTab: ($, { key }) => {
      const next = closedTab($.model, key);

      return $.set(next).emit(...changesFrom($.model, next));
    },
    ClickedClosePanel: ($) => {
      const next = closedPanel($.model);

      return $.set(next).emit(...changesFrom($.model, next));
    },
    ClickedMaximise: ($) => {
      const next = {
        ...$.model,
        maximised: !$.model.maximised && $.model.tabs.length > 0,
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
        Option.match(activeTabOf(model), {
          onNone: () => null,
          onSome: (tab) => panelView(h, h.props, model, tab),
        })
      ),
});
