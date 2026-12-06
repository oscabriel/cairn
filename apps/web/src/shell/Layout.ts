// The app's layout (plan look track L6) as the shell component, drawn in the root's boundary: the
// shell's left column (or the phone's sheet), and beside it the open page under the new chat
// header, with the hold banner above a thread's transcript, and beside the chat column the work
// panel (plan 6E) or the goal panel (plan 6H) while one is open (a bottom sheet under `lg`); the
// scratch overlay, the refresh confirm, the add-project picker and the rename and remove dialog
// float over it. An earlier project thread is read only: a bar in place of the composer leads to
// the project thread (ADR 0048). The chat header carries the connection mark, drawn from the
// root's connection.
//
// The page's own parts (the notice, the transcript, the composer, the hero, usage and settings
// pages, the diff toggle, the scratch thread's transcript and composer) are the root's slots,
// placed here rather than drawn here, so they keep the root's Messages and Mounts. What the root
// knows (the shell rows, the route, the connection) comes in as props; what it asks of the shell
// (open the add-project picker, follow the draft hero's project, adopt or forget a scratch launch)
// comes in as numbered requests, each applied once (`Update.ts`'s `catchUp`). What the shell asks
// of the root goes out as events (`Events`).
//
// The work panel, the goal panel, the refresh confirm, the add-project picker and the rename and
// remove dialog each load as their own chunk (`Component.lazy`): nothing here imports them
// statically, so a cold load never fetches them (`Budget.test.ts`).

import type { ThreadShell } from "@cairn/protocol/Shell";
import { Option, Predicate, Schema } from "effect";
import { Component } from "effect/ui";
import { Html } from "effect/ui/html";

import type { Connection } from "../connection/Reconnect.ts";
import { AppRoute } from "../Route.ts";
import type { Child } from "../ui/Child.ts";
import { FONT_UI } from "../ui/Classes.ts";
import { classNames } from "../ui/ClassNames.ts";
import { modalSheet } from "../ui/Sheet.ts";
import { shellCommandLayers } from "./Command.ts";
import { connectionMark } from "./ConnectionMark.ts";
import { goalChipView, goalInputsOf } from "./Goal.ts";
import type { GoalInputs } from "./Goal.ts";
import { chatHeaderBand } from "./Header.ts";
import { holdBanner } from "./Hold.ts";
import { Events, Message } from "./Message.ts";
import { initial, Model, QueuedShellRequest, ShellContext } from "./Model.ts";
import { scratchBody, scratchSheet } from "./Scratch.ts";
import { subscriptions } from "./Subscription.ts";
import { catchUp, sameContext, scratchEventOf, update } from "./Update.ts";
import type { UpdateReturn } from "./Update.ts";
import {
  columnView,
  earlierLaneView,
  headerActionsView,
  headerLeadView,
  isEarlierThreadOpen,
  manageNamesOf,
  refreshProjectTitleOf,
  scratchHeadView,
  sheetView,
} from "./View.ts";
import { workInputsOf, workToggleView } from "./Work.ts";
import type { WorkInputs, WorkThreadInput } from "./Work.ts";

// ---------------------------------------------------------------------------------------------
// Props

const ConnectionSchema = Schema.declare(
  (input): input is Connection =>
    Predicate.isObject(input) && Predicate.hasProperty(input, "state")
);

const OpenThreadSchema = Schema.declare(
  (input): input is WorkThreadInput =>
    Predicate.isObject(input) &&
    Predicate.hasProperty(input, "threadId") &&
    Predicate.hasProperty(input, "docs") &&
    Predicate.hasProperty(input, "entries")
);

const ThreadRowSchema = Schema.declare(
  (input): input is ThreadShell =>
    Predicate.isObject(input) && Predicate.hasProperty(input, "id")
);

/** What the root gives the shell. */
export const ShellProps = Schema.Struct({
  ...ShellContext.fields,
  /** The socket's state, for the chat header's connection mark. */
  connection: ConnectionSchema,
  /** The open thread's row, for the hold banner above its transcript. */
  holdThread: Schema.Option(ThreadRowSchema),
  /**
   * The thread page's documents and transcript, once it holds a thread: the work panel and the
   * goal chip read the routed thread's.
   */
  openThread: Schema.Option(OpenThreadSchema),
  /** What the root asked of the shell, numbered; each is applied once, in order. */
  requests: Schema.Array(QueuedShellRequest),
});

export type ShellProps = typeof ShellProps.Type;

/** The root's slots the layout places. */
export const SHELL_SLOTS = [
  "notice",
  "page",
  "usage",
  "thread",
  "threadControls",
  "composerLane",
  "scratchThread",
  "scratchComposer",
] as const;

/** Where the root's slots are placed, as the component's view hands them over. */
export type ShellOutlets = {
  readonly [Name in (typeof SHELL_SLOTS)[number]]: Child<Message>;
};

/** What the shell is told: the props' context. */
export const contextOf = (props: ShellProps): ShellContext => ({
  shell: props.shell,
  route: props.route,
  hasClient: props.hasClient,
  isLive: props.isLive,
  defaults: props.defaults,
  draftProjectId: props.draftProjectId,
});

/** The props reduced to what says the context moved or a request came, for `ChangedProps`. */
const propsDepsOf = (props: ShellProps) => [
  AppRoute.printPath(props.route),
  props.hasClient,
  props.isLive,
  Option.match(props.shell, {
    onNone: () => -1,
    onSome: (shell) => shell.snapshotSequence,
  }),
  Option.isSome(props.defaults),
  Option.getOrNull(props.draftProjectId),
  props.requests.at(-1)?.seq ?? 0,
];

/** The model drawn: the props' context at once, before the shell has caught up with it. */
const drawnModelOf = (model: Model, props: ShellProps): Model => {
  const context = contextOf(props);

  return sameContext(model.context, context) ? model : { ...model, context };
};

// ---------------------------------------------------------------------------------------------
// The overlays, each its own chunk

const WorkPanel = Component.lazy("WorkPanel", async () => {
  const loaded = await import("./WorkPanel.ts");

  return loaded.WorkPanel;
});

const GoalPanel = Component.lazy("GoalPanel", async () => {
  const loaded = await import("./GoalPanel.ts");

  return loaded.GoalPanel;
});

const RefreshConfirm = Component.lazy("RefreshConfirm", async () => {
  const loaded = await import("./Refresh.ts");

  return loaded.RefreshConfirmDialog;
});

const AddProjectPicker = Component.lazy("AddProjectPicker", async () => {
  const loaded = await import("./AddProject.ts");

  return loaded.AddProjectDialog;
});

const ManageDialog = Component.lazy("ManageDialog", async () => {
  const loaded = await import("./ManageDialog.ts");

  return loaded.ManageDialogComponent;
});

/** Fetches every overlay's chunk ahead of need (`page/Chunks.ts`); a failed fetch is left. */
export const preloadShellOverlays = async (): Promise<void> => {
  await Promise.allSettled([
    WorkPanel.preload(),
    GoalPanel.preload(),
    RefreshConfirm.preload(),
    AddProjectPicker.preload(),
    ManageDialog.preload(),
  ]);
};

/** Every Message an overlay sends is the shell's own. */
const relay = (message: Message): Message => message;

// ---------------------------------------------------------------------------------------------
// The view

type H = Html.H<Message>;

/** What the routed thread's header and side panels read, and whether the window is wide. */
interface ThreadPanels {
  readonly work: Option.Option<WorkInputs>;
  readonly goal: Option.Option<GoalInputs>;
}

const panelsOf = (model: Model, props: ShellProps): ThreadPanels => {
  const source = {
    route: model.context.route,
    shell: model.context.shell,
    thread: props.openThread,
  };

  return { work: workInputsOf(source), goal: goalInputsOf(source) };
};

const header = (
  h: H,
  model: Model,
  connection: Connection,
  controls: ReadonlyArray<Child<Message>>
) =>
  chatHeaderBand(h, [
    headerLeadView(h, model),
    connectionMark(h, connection),
    ...controls,
    headerActionsView(h, model),
  ]);

/**
 * Under the transcript: the composer's lane, or for an earlier project thread (read only, ADR
 * 0048) the bar that leads to the project thread.
 */
const lane = (h: H, model: Model, slots: ShellOutlets) =>
  isEarlierThreadOpen(model) ? earlierLaneView(h, model) : slots.composerLane;

/** The work panel beside the chat column, while it is open on a thread with work to show. */
const workPanel = (h: H, model: Model, inputs: Option.Option<WorkInputs>) =>
  model.work.isOpen && Option.isSome(inputs)
    ? WorkPanel(h, {
        props: { work: model.work, inputs: inputs.value, isWide: model.isWide },
        onEmit: relay,
      })
    : null;

/** The goal panel beside the chat column, while it is open on a thread with criteria. */
const goalPanel = (h: H, model: Model, inputs: Option.Option<GoalInputs>) =>
  model.goal.isOpen && Option.isSome(inputs)
    ? GoalPanel(h, {
        props: {
          panel: model.goal,
          inputs: inputs.value,
          isWide: model.isWide,
        },
        onEmit: relay,
      })
    : null;

const threadBody = (
  h: H,
  model: Model,
  props: ShellProps,
  slots: ShellOutlets
) => {
  const panels = panelsOf(model, props);
  const { isWide } = model;

  return h.div
    .attr("data-slot", "chat-row")
    .class("flex min-h-0 min-w-0 flex-1")
    .children(
      h.div
        .attr("data-chat-column", "true")
        .attr("data-chat-column-maximized-away", "false")
        .class(
          "@container/chat relative flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden"
        )
        .children(
          header(h, model, props.connection, [
            slots.threadControls,
            workToggleView(h, model.work, { inputs: panels.work, isWide }),
            goalChipView(h, model.goal, { inputs: panels.goal, isWide }),
          ]),
          holdBanner(h, props.holdThread),
          slots.thread,
          lane(h, model, slots)
        ),
      workPanel(h, model, panels.work),
      goalPanel(h, model, panels.goal)
    );
};

const routeBody = (
  h: H,
  model: Model,
  props: ShellProps,
  slots: ShellOutlets
) => {
  const { route } = model.context;

  if (Predicate.isTagged(route, "Thread")) {
    return [threadBody(h, model, props, slots)];
  }

  if (Predicate.isTagged(route, "Usage")) {
    return [header(h, model, props.connection, []), slots.usage];
  }

  return [header(h, model, props.connection, []), slots.page];
};

/**
 * The scratch overlay while it is shown: a dialog on the sheet holding the scratch thread's
 * transcript and, at its foot, the one composer, which serves the overlay meanwhile (U-16).
 */
const scratch = (h: H, model: Model, slots: ShellOutlets) => {
  const { isOpen, threadId } = model.scratch;

  if (!isOpen) {
    return null;
  }

  return modalSheet(
    h,
    {
      ...scratchSheet<Message>([scratchHeadView(h, model)]),
      role: "dialog",
      onClose: Message.ClickedCloseScratch(),
    },
    [
      scratchBody(
        h,
        Option.map(threadId, () => slots.scratchThread)
      ),
      slots.scratchComposer,
    ],
    []
  );
};

/** The refresh confirm, the add-project picker and the rename and remove dialog, while open. */
const overlays = (h: H, model: Model) => [
  Option.match(model.refresh, {
    onNone: () => null,
    onSome: (confirm) =>
      RefreshConfirm(h, {
        props: { confirm, projectTitle: refreshProjectTitleOf(model) },
        onEmit: relay,
      }),
  }),
  Option.match(model.addProject, {
    onNone: () => null,
    onSome: (state) =>
      AddProjectPicker(h, {
        props: { state },
        onEmit: relay,
      }),
  }),
  Option.match(model.manage, {
    onNone: () => null,
    onSome: (manage) =>
      ManageDialog(h, {
        props: { manage, names: manageNamesOf(model) },
        onEmit: relay,
      }),
  }),
];

/** The whole app in the new look; the root element keeps `#root` and the frame's hooks. */
const layout = (h: H, model: Model, props: ShellProps, slots: ShellOutlets) =>
  h.div
    // It keeps index.html's id and with it the #root rules in styles.css (the safe-area top
    // inset).
    .id("root")
    .attr("data-ui", "next")
    .attr("data-route", model.context.route._tag)
    .attr("data-slot", "sidebar-wrapper")
    .attr("data-sidebar-state", "expanded")
    .class(
      classNames(
        "flex h-dvh min-h-0 w-full overflow-hidden bg-surface-ground text-ink-1",
        FONT_UI
      )
    )
    .children(
      columnView(h, model),
      h.main
        .attr("data-slot", "sidebar-inset")
        .class(
          "relative flex h-dvh min-h-0 min-w-0 flex-1 flex-col overflow-hidden overscroll-y-none bg-surface-ground"
        )
        .children(slots.notice, ...routeBody(h, model, props, slots)),
      sheetView(h, model),
      scratch(h, model, slots),
      ...overlays(h, model)
    );

// ---------------------------------------------------------------------------------------------
// The component

/** A step's result in the component: the shell caught up, stepped, and the root told. */
const settle = (
  before: Model,
  caught: ReadonlyArray<UpdateReturn>,
  after: UpdateReturn
) => ({
  model: after.model,
  commands: [...caught, after].flatMap((each) => each.commands ?? []),
  events: [
    ...[...caught, after].flatMap((each) =>
      Option.toArray(Option.fromUndefinedOr(each.event))
    ),
    ...scratchEventOf(before, after.model),
  ],
});

/** The shell with its Commands still to provide (`shellCommandLayers`); tests fake them. */
export const ShellNoDeps = Html.component({
  name: "Shell",
  props: ShellProps,
  model: Model,
  message: Message,
  events: Events,
  slots: SHELL_SLOTS,
  restore: false,
}).make({
  init: ($) => {
    const caught = catchUp(initial, contextOf($.props), $.props.requests);
    const next = settle(initial, [], caught);

    return $.set(next.model)
      .run(...next.commands)
      .emit(...next.events);
  },
  update: ($, message) => {
    const caught = catchUp($.model, contextOf($.props), $.props.requests);
    const stepped = update(caught.model, message);
    const next = settle($.model, [caught], stepped);

    return $.set(next.model)
      .run(...next.commands)
      .emit(...next.events);
  },
  subscriptions: ($) => subscriptions($.model, propsDepsOf($.props)),
  view: (h, model) => layout(h, drawnModelOf(model, h.props), h.props, h.slots),
});

/** The shell, with its Commands over the live connection and the device's storage. */
export const ShellComponent = ShellNoDeps.pipe(
  Component.provide(shellCommandLayers)
);
