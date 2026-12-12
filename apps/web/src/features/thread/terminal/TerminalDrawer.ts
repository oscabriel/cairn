import { BrainId, ThreadId } from "@cairn/domain/Ids";
import { Effect, Option, Queue, Schema, Stream } from "effect";
import { Command, Component, Mount, Subscription, UiSchema } from "effect/ui";
import { Html, HtmlSubscription } from "effect/ui/html";

import {
  PutInComposer,
  threadComposerScope,
} from "../../../domain/ComposerInbox.ts";
import { Button, buttonDefaults, IconButton } from "../../../kit/Button.ts";
import { classNames, FOCUS_RING_INSET, TYPE } from "../../../kit/Classes.ts";
import { Icon } from "../../../kit/Icons.ts";
import { pressedKey } from "../../shell/ThreadKeys.ts";
import type { ThreadKeyPayload } from "../../shell/ThreadKeys.ts";
import { PanelKeys } from "../PanelRequests.ts";
import {
  CLOSED_DRAWER,
  clampedHeight,
  DrawerLayout,
  keepDrawer,
  recallDrawer,
} from "./TerminalLayouts.ts";
import { GhosttyTerminal } from "./TerminalMount.ts";
import {
  CloseTerminal,
  RequestTerminal,
  TerminalRequest,
  TerminalRequests,
} from "./TerminalRequests.ts";
import { TerminalReport } from "./TerminalSocket.ts";
import {
  MAX_TERMINALS_PER_THREAD,
  selectionText,
  terminalLabel,
  TerminalNumber,
  terminalQuote,
} from "./TerminalWire.ts";

export const TerminalTabState = Schema.Literals(["live", "ended", "failed"]);

export type TerminalTabState = typeof TerminalTabState.Type;

export const TerminalTab = Schema.Struct({
  id: TerminalNumber,
  generation: Schema.Int,
  state: TerminalTabState,
  note: Schema.String,
  run: Schema.Option(Schema.String),
  sessionId: Schema.Option(Schema.String),
});

export type TerminalTab = typeof TerminalTab.Type;

export const TerminalSelection = Schema.Struct({
  id: TerminalNumber,
  text: Schema.String,
});

export const TerminalDrawerProps = Schema.Struct({
  brainId: BrainId,
  threadId: ThreadId,
  available: Schema.Boolean,
  embedded: Schema.optionalKey(Schema.Boolean),
  hasComposer: Schema.Boolean,
  keys: PanelKeys,
});

export type TerminalDrawerProps = typeof TerminalDrawerProps.Type;

export const TerminalDrawerModel = Schema.Struct({
  restored: Schema.Boolean,
  open: Schema.Boolean,
  openedThisVisit: Schema.Boolean,
  tabs: Schema.Array(TerminalTab),
  active: Schema.Option(TerminalNumber),
  height: Schema.Finite,
  selection: Schema.Option(TerminalSelection),
  notice: Schema.Option(Schema.String),
});

export type TerminalDrawerModel = typeof TerminalDrawerModel.Type;

export const TerminalDrawerMessage = UiSchema.TaggedEnum({
  Restored: { layout: Schema.Option(DrawerLayout) },
  GotRequest: { request: TerminalRequest },
  PressedToggle: {},
  ClickedNew: {},
  ClickedTab: { id: TerminalNumber },
  ClickedCloseTab: { id: TerminalNumber },
  FailedClose: { id: TerminalNumber },
  ClickedHide: {},
  ClickedRestart: { id: TerminalNumber },
  ClickedAddToChat: {},
  Reported: { id: TerminalNumber, report: TerminalReport },
  Resized: { height: Schema.Finite },
});

export type TerminalDrawerMessage = typeof TerminalDrawerMessage.Type;

export const DRAWER_SLOT = "terminal-drawer";

export const RESIZE_STEP = 32;

export const ALL_TERMINALS_BUSY_TEXT =
  "All eight terminals are in use, so the command was not run. Close one and run it again.";

export const closeFailedText = (id: number): string =>
  `${terminalLabel(id)}'s shell could not be ended. It ends by itself after 30 minutes with no device attached.`;

const freshTab = (id: number): TerminalTab => ({
  id,
  generation: 0,
  state: "live",
  note: "",
  run: Option.none(),
  sessionId: Option.none(),
});

export const initialDrawer: TerminalDrawerModel = {
  restored: false,
  open: CLOSED_DRAWER.open,
  openedThisVisit: CLOSED_DRAWER.open,
  tabs: [],
  active: Option.none(),
  height: CLOSED_DRAWER.height,
  selection: Option.none(),
  notice: Option.none(),
};

export const layoutOf = (model: TerminalDrawerModel): DrawerLayout => ({
  open: model.open,
  tabs: model.tabs.map((tab) => tab.id),
  active: model.active,
  height: model.height,
});

export const restoredDrawer = (
  model: TerminalDrawerModel,
  layout: Option.Option<DrawerLayout>
): TerminalDrawerModel => {
  if (Option.isNone(layout) || model.open || model.tabs.length > 0) {
    return { ...model, restored: true };
  }

  const tabs = layout.value.tabs.map(freshTab);
  const open = layout.value.open && tabs.length > 0;

  return {
    ...model,
    restored: true,
    open,
    openedThisVisit: open,
    tabs,
    active: Option.filter(layout.value.active, (id) =>
      tabs.some((tab) => tab.id === id)
    ).pipe(Option.orElse(() => Option.fromUndefinedOr(tabs[0]?.id))),
    height: clampedHeight(layout.value.height),
  };
};

const freeIdOf = (model: TerminalDrawerModel): Option.Option<number> =>
  Option.fromUndefinedOr(
    Array.from({ length: MAX_TERMINALS_PER_THREAD }, (_, at) => at + 1).find(
      (id) => !model.tabs.some((tab) => tab.id === id)
    )
  );

export const withNewTab = (model: TerminalDrawerModel): TerminalDrawerModel =>
  Option.match(freeIdOf(model), {
    onNone: () => ({ ...model, open: true, openedThisVisit: true }),
    onSome: (id) => ({
      ...model,
      open: true,
      openedThisVisit: true,
      tabs: [...model.tabs, freshTab(id)],
      active: Option.some(id),
      notice: Option.none(),
    }),
  });

export const openedDrawer = (model: TerminalDrawerModel): TerminalDrawerModel =>
  model.tabs.length === 0
    ? withNewTab(model)
    : { ...model, open: true, openedThisVisit: true };

export const toggledDrawer = (
  model: TerminalDrawerModel
): TerminalDrawerModel =>
  model.open ? { ...model, open: false } : openedDrawer(model);

export const withoutTab = (
  model: TerminalDrawerModel,
  id: number
): TerminalDrawerModel => {
  const at = model.tabs.findIndex((tab) => tab.id === id);

  if (at === -1) {
    return model;
  }

  const tabs = model.tabs.filter((tab) => tab.id !== id);
  const neighbour = Option.fromUndefinedOr(tabs[at] ?? tabs[at - 1]);

  return {
    ...model,
    open: model.open && tabs.length > 0,
    tabs,
    active: Option.contains(model.active, id)
      ? Option.map(neighbour, (tab) => tab.id)
      : model.active,
    selection: Option.filter(model.selection, (held) => held.id !== id),
  };
};

const restartedTab = (
  model: TerminalDrawerModel,
  id: number
): TerminalDrawerModel => ({
  ...model,
  tabs: model.tabs.map((tab) =>
    tab.id === id
      ? {
          ...tab,
          generation: tab.generation + 1,
          state: "live" as const,
          note: "",
          run: Option.none(),
          sessionId: Option.none(),
        }
      : tab
  ),
  active: Option.some(id),
});

export const withRunTab = (
  model: TerminalDrawerModel,
  command: string
): TerminalDrawerModel => {
  const opened = { ...model, open: true, openedThisVisit: true };

  return Option.match(freeIdOf(opened), {
    onNone: () => ({
      ...opened,
      notice: Option.some(ALL_TERMINALS_BUSY_TEXT),
    }),
    onSome: (id) => ({
      ...opened,
      tabs: [...opened.tabs, { ...freshTab(id), run: Option.some(command) }],
      active: Option.some(id),
      notice: Option.none(),
    }),
  });
};

const reportedTab = (
  model: TerminalDrawerModel,
  id: number,
  report: TerminalReport
): TerminalDrawerModel =>
  TerminalReport.match(report, {
    Attached: ({ sessionId }) => ({
      ...model,
      tabs: model.tabs.map((tab) =>
        tab.id === id ? { ...tab, sessionId } : tab
      ),
    }),
    Ran: () => ({
      ...model,
      tabs: model.tabs.map((tab) =>
        tab.id === id ? { ...tab, run: Option.none() } : tab
      ),
    }),
    Selected: ({ text }) => ({
      ...model,
      selection:
        selectionText(text) === ""
          ? Option.filter(model.selection, (held) => held.id !== id)
          : Option.some({ id, text }),
    }),
    Ended: ({ text }) => ({
      ...model,
      tabs: model.tabs.map((tab) =>
        tab.id === id ? { ...tab, state: "ended" as const, note: text } : tab
      ),
    }),
    Failed: ({ text }) => ({
      ...model,
      tabs: model.tabs.map((tab) =>
        tab.id === id ? { ...tab, state: "failed" as const, note: text } : tab
      ),
    }),
  });

export const drawerRequests = (threadId: ThreadId) =>
  Subscription.make("terminal-requests", threadId, (held) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const requests = yield* TerminalRequests;

        return requests.requests(ThreadId.make(held));
      })
    ).pipe(
      Stream.map((request) => TerminalDrawerMessage.GotRequest({ request }))
    )
  );

export const drawerKeyMessage =
  (props: TerminalDrawerProps) =>
  (payload: ThreadKeyPayload): TerminalDrawerMessage | undefined => {
    if (props.keys === "off" || !props.available) {
      return undefined;
    }

    const scoped =
      props.keys === "overlay" ? { ...payload, modal: false } : payload;

    return Option.getOrUndefined(
      Option.map(pressedKey("terminal", scoped), () =>
        TerminalDrawerMessage.PressedToggle()
      )
    );
  };

const DRAWER_SELECTOR = `[data-slot="${DRAWER_SLOT}"]`;

const drawerOf = (handle: HTMLElement): Option.Option<HTMLElement> =>
  Option.fromNullOr(handle.closest<HTMLElement>(DRAWER_SELECTOR));

const showHeight = (drawer: HTMLElement, height: number): void => {
  drawer.style.height = `${String(height)}px`;
};

const keyStep = (key: string): Option.Option<number> => {
  if (key === "ArrowUp") {
    return Option.some(RESIZE_STEP);
  }

  return key === "ArrowDown" ? Option.some(-RESIZE_STEP) : Option.none();
};

export const drawerResizes = (handle: HTMLElement): Stream.Stream<number> =>
  Stream.callback<number>((queue) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const controller = new AbortController();
        const drag = { startY: 0, startHeight: 0, height: 0, active: false };
        const listen = <K extends keyof HTMLElementEventMap>(
          name: K,
          react: (event: HTMLElementEventMap[K]) => void
        ) => {
          handle.addEventListener(name, react, { signal: controller.signal });
        };
        const finish = () => {
          if (drag.active && drag.height !== drag.startHeight) {
            Queue.offerUnsafe(queue, drag.height);
          }

          drag.active = false;
        };

        listen("pointerdown", (event) => {
          const drawer = drawerOf(handle);

          if (event.button !== 0 || Option.isNone(drawer)) {
            return;
          }

          event.preventDefault();
          handle.setPointerCapture(event.pointerId);
          drag.startY = event.clientY;
          drag.startHeight = drawer.value.getBoundingClientRect().height;
          drag.height = drag.startHeight;
          drag.active = true;
        });
        listen("pointermove", (event) => {
          const drawer = drawerOf(handle);

          if (!drag.active || Option.isNone(drawer)) {
            return;
          }

          drag.height = clampedHeight(
            drag.startHeight + drag.startY - event.clientY
          );
          showHeight(drawer.value, drag.height);
        });
        listen("pointerup", finish);
        listen("pointercancel", finish);
        listen("lostpointercapture", finish);
        listen("keydown", (event) => {
          const drawer = drawerOf(handle);
          const step = keyStep(event.key);

          if (Option.isNone(step) || Option.isNone(drawer)) {
            return;
          }

          event.preventDefault();

          const height = clampedHeight(
            drawer.value.getBoundingClientRect().height + step.value
          );

          showHeight(drawer.value, height);
          Queue.offerUnsafe(queue, height);
        });

        return controller;
      }),
      (controller) =>
        Effect.sync(() => {
          controller.abort();
        })
    )
  );

export const DrawerResize = Mount.makeStream(
  "TerminalDrawerResize",
  {},
  drawerResizes
);

const tabKeyOf = (tab: TerminalTab): string =>
  `${String(tab.id)}:${String(tab.generation)}`;

const tabButton = (
  h: Html.H<TerminalDrawerMessage>,
  model: TerminalDrawerModel,
  tab: TerminalTab
) => {
  const active = Option.contains(model.active, tab.id);
  const label = terminalLabel(tab.id);

  return h.div
    .key(String(tab.id))
    .class(
      classNames(
        "flex shrink-0 items-center rounded-(--radius-small)",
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
          "aria-selected": active ? "true" : "false",
          "data-terminal": String(tab.id),
          "data-state": tab.state,
        })
        .class(
          classNames(
            "flex cursor-pointer items-center gap-1.5 py-1 ps-2 pe-1",
            FOCUS_RING_INSET
          ),
          TYPE.small
        )
        .on("click", TerminalDrawerMessage.ClickedTab({ id: tab.id }))
        .children(Icon(h, "SquareTerminal", "small"), h.span.children(label)),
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
        .on("click", TerminalDrawerMessage.ClickedCloseTab({ id: tab.id }))
        .children(Icon(h, "X", "small"))
    );
};

const toolbar = (
  h: Html.H<TerminalDrawerMessage>,
  props: TerminalDrawerProps,
  model: TerminalDrawerModel
) =>
  h.div
    .class(
      "flex h-10 shrink-0 items-center gap-(--space-1) border-b border-stroke-1 ps-(--space-2) pe-(--space-1)"
    )
    .children(
      h.div
        .attrs({ role: "tablist", "aria-label": "Terminals" })
        .class(
          "panel-tab-scroll flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto"
        )
        .children(model.tabs.map((tab) => tabButton(h, model, tab))),
      props.hasComposer &&
        Option.isSome(model.selection) &&
        Button(
          h,
          {
            ...buttonDefaults<TerminalDrawerMessage>(),
            variant: "ghost",
            size: "small",
            onPress: Option.some(TerminalDrawerMessage.ClickedAddToChat()),
          },
          [Icon(h, "MessageCircle", "small"), "Add to chat"]
        ),
      IconButton(
        h,
        {
          ...buttonDefaults<TerminalDrawerMessage>(),
          variant: "ghost",
          size: "small",
          isDisabled: model.tabs.length >= MAX_TERMINALS_PER_THREAD,
          onPress: Option.some(TerminalDrawerMessage.ClickedNew()),
        },
        "New terminal",
        Icon(h, "Plus", "small")
      ),
      props.embedded !== true &&
        IconButton(
          h,
          {
            ...buttonDefaults<TerminalDrawerMessage>(),
            variant: "ghost",
            size: "small",
            onPress: Option.some(TerminalDrawerMessage.ClickedHide()),
          },
          "Hide terminal",
          Icon(h, "ChevronDown", "small")
        )
    );

const tabBody = (
  h: Html.H<TerminalDrawerMessage>,
  props: TerminalDrawerProps,
  model: TerminalDrawerModel,
  tab: TerminalTab
) => {
  const shown = Option.contains(model.active, tab.id);
  const label = terminalLabel(tab.id);

  return h.div
    .key(tabKeyOf(tab))
    .attrs({ role: "tabpanel", "aria-label": label })
    .class(
      "relative min-h-0 flex-1 flex-col bg-surface-sunken",
      shown ? "flex" : "hidden"
    )
    .children(
      h.div
        .attrs({
          "data-slot": "terminal-screen",
          "data-terminal": String(tab.id),
        })
        .class("min-h-0 flex-1 overflow-hidden ps-(--space-2) pt-(--space-1)")
        .onMount(
          GhosttyTerminal({
            brainId: props.brainId,
            threadId: props.threadId,
            terminalId: tab.id,
            run: tab.run,
          }).pipe(
            Mount.map((report) =>
              TerminalDrawerMessage.Reported({ id: tab.id, report })
            )
          )
        ),
      tab.state !== "live" &&
        h.div
          .attrs({ role: "status", "data-slot": "terminal-ended" })
          .class(
            "flex shrink-0 flex-wrap items-center gap-(--space-2) border-t border-stroke-1 px-(--space-3) py-(--space-2) text-ink-2",
            TYPE.small
          )
          .children(
            h.span.class("min-w-0 flex-1").children(tab.note),
            Button(
              h,
              {
                ...buttonDefaults<TerminalDrawerMessage>(),
                variant: "secondary",
                size: "small",
                onPress: Option.some(
                  TerminalDrawerMessage.ClickedRestart({ id: tab.id })
                ),
              },
              [Icon(h, "RotateCcw", "small"), "Start again"]
            )
          )
    );
};

const drawerView = (
  h: Html.H<TerminalDrawerMessage>,
  props: TerminalDrawerProps,
  model: TerminalDrawerModel
) =>
  h.section
    .attrs({
      "data-slot": DRAWER_SLOT,
      "aria-label": "Terminal",
    })
    .class(
      props.embedded === true
        ? "relative flex min-h-0 flex-1 flex-col bg-surface-panel"
        : "relative flex max-h-[50dvh] min-h-[120px] shrink-0 flex-col border-t border-stroke-1 bg-surface-panel md:max-h-[70%]",
      props.embedded !== true && !model.open && "hidden"
    )
    .style({
      height: props.embedded === true ? "auto" : `${String(model.height)}px`,
    })
    .children(
      props.embedded !== true &&
        h.div
          .attrs({
            role: "separator",
            "aria-orientation": "horizontal",
            "aria-label": "Resize the terminal",
            tabindex: "0",
            "data-slot": "terminal-resize",
          })
          .class(
            classNames(
              "absolute inset-x-0 -top-1 z-(--layer-raised) h-2 cursor-row-resize touch-none hover:bg-select-2 active:bg-select-3 max-md:hidden",
              FOCUS_RING_INSET
            )
          )
          .onMount(
            DrawerResize().pipe(
              Mount.map((height) => TerminalDrawerMessage.Resized({ height }))
            )
          ),
      toolbar(h, props, model),
      props.embedded === true &&
        props.available &&
        model.tabs.length === 0 &&
        h.div.class("m-auto").children(
          Button(
            h,
            {
              ...buttonDefaults<TerminalDrawerMessage>(),
              variant: "secondary",
              size: "small",
              onPress: Option.some(TerminalDrawerMessage.ClickedNew()),
            },
            [Icon(h, "SquareTerminal", "small"), "Start terminal"]
          )
        ),
      Option.isSome(model.notice) &&
        h.p
          .attrs({ role: "status", "data-slot": "terminal-notice" })
          .class(
            "shrink-0 border-b border-stroke-1 px-(--space-3) py-(--space-2) text-ink-2",
            TYPE.small
          )
          .children(model.notice.value),
      props.available
        ? model.tabs.map((tab) => tabBody(h, props, model, tab))
        : h.p
            .attr("role", "status")
            .class("p-(--space-4) text-ink-3", TYPE.ui)
            .children(
              "This thread has no folder on the brain's host to start a terminal in."
            )
    );

export const TerminalDrawerEvents = UiSchema.TaggedEnum({ Dismissed: {} });

const TerminalDrawerDef = Html.component({
  name: "TerminalDrawer",
  props: TerminalDrawerProps,
  model: TerminalDrawerModel,
  message: TerminalDrawerMessage,
  events: TerminalDrawerEvents,
});

export const TerminalDrawerNoDeps = TerminalDrawerDef.make({
  init: () => initialDrawer,
  update: {
    Restored: ($, { layout }) => {
      const restored = restoredDrawer($.model, layout);

      return $.set(
        $.props.embedded === true && $.props.available
          ? openedDrawer(restored)
          : restored
      );
    },
    GotRequest: ($, { request }) =>
      TerminalRequest.match(request, {
        Toggle: () =>
          $.props.embedded === true
            ? $.emit(TerminalDrawerEvents.Dismissed())
            : $.set(toggledDrawer($.model)),
        Open: () => $.set(openedDrawer($.model)),
        Run: ({ command }) =>
          $.set(
            $.props.available
              ? withRunTab($.model, command)
              : openedDrawer($.model)
          ),
      }),
    PressedToggle: ($) =>
      $.props.embedded === true
        ? $.emit(TerminalDrawerEvents.Dismissed())
        : $.set(toggledDrawer($.model)),
    ClickedNew: ($) => $.set(withNewTab($.model)),
    ClickedTab: ($, { id }) => $.evolve({ active: Option.some(id) }),
    ClickedCloseTab: ($, { id }) => {
      const sessionId =
        $.model.tabs.find((tab) => tab.id === id)?.sessionId ?? Option.none();
      const next = $.set({ ...withoutTab($.model, id), notice: Option.none() });

      if (Option.isNone(sessionId)) {
        return next;
      }

      return next.run(
        CloseTerminal.make({
          brainId: $.props.brainId,
          threadId: $.props.threadId,
          terminalId: id,
          sessionId: sessionId.value,
        }).pipe(
          Command.match({
            onSuccess: () => Component.noop,
            onFailure: () => TerminalDrawerMessage.FailedClose({ id }),
          })
        )
      );
    },
    FailedClose: ($, { id }) =>
      $.evolve({ notice: Option.some(closeFailedText(id)) }),
    ClickedHide: ($) => $.evolve({ open: false }),
    ClickedRestart: ($, { id }) => $.set(restartedTab($.model, id)),
    ClickedAddToChat: ($) =>
      Option.match($.model.selection, {
        onNone: () => $.model,
        onSome: ({ id, text }) =>
          $.evolve({ selection: Option.none() }).run(
            PutInComposer.make({
              scope: threadComposerScope($.props.threadId),
              insert: {
                text: terminalQuote(id, text),
                attachments: [],
                files: [],
                placement: "append",
              },
            })
          ),
      }),
    Reported: ($, { id, report }) => $.set(reportedTab($.model, id, report)),
    Resized: ($, { height }) => $.evolve({ height: clampedHeight(height) }),
  },
  subscriptions: ($) => [
    $.model.restored
      ? keepDrawer($.props.brainId, $.props.threadId, {
          ...layoutOf($.model),
          open: $.model.open && $.props.embedded !== true,
        })
      : recallDrawer($.props.brainId, $.props.threadId, (layout) =>
          TerminalDrawerMessage.Restored({ layout })
        ),
    drawerRequests($.props.threadId),
    HtmlSubscription.onDocument("keydown", drawerKeyMessage($.props), {
      preventDefault: true,
    }),
  ],
  view: (h, model) =>
    h.div
      .attr("data-slot", "terminal-drawer-host")
      .class("contents")
      .children(
        ((h.props.embedded === true && model.restored) ||
          model.open ||
          (model.openedThisVisit && model.tabs.length > 0)) &&
          drawerView(h, h.props, model)
      ),
});

export const TerminalToggleMessage = UiSchema.TaggedEnum({ Clicked: {} });

export const TerminalToggle = Html.component({
  name: "TerminalToggle",
  props: Schema.Struct({ threadId: ThreadId }),
  model: Schema.Struct({}),
  message: TerminalToggleMessage,
}).make({
  init: () => ({}),
  update: {
    Clicked: ($) =>
      $.run(
        RequestTerminal.make({
          threadId: $.props.threadId,
          request: TerminalRequest.Toggle(),
        })
      ),
  },
  view: (h) =>
    IconButton(
      h,
      {
        ...buttonDefaults<typeof TerminalToggleMessage.Type>(),
        variant: "ghost",
        size: "small",
        onPress: Option.some(TerminalToggleMessage.Clicked()),
      },
      "Toggle terminal drawer",
      h.span.class("rotate-90").children(Icon(h, "PanelRight"))
    ),
});
