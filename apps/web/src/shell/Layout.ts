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

export const ShellProps = Schema.Struct({
  ...ShellContext.fields,
  connection: ConnectionSchema,
  holdThread: Schema.Option(ThreadRowSchema),
  openThread: Schema.Option(OpenThreadSchema),
  requests: Schema.Array(QueuedShellRequest),
});

export type ShellProps = typeof ShellProps.Type;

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

export type ShellOutlets = {
  readonly [Name in (typeof SHELL_SLOTS)[number]]: Child<Message>;
};

export const contextOf = (props: ShellProps): ShellContext => ({
  shell: props.shell,
  route: props.route,
  hasClient: props.hasClient,
  isLive: props.isLive,
  defaults: props.defaults,
  draftProjectId: props.draftProjectId,
});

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

const drawnModelOf = (model: Model, props: ShellProps): Model => {
  const context = contextOf(props);

  return sameContext(model.context, context) ? model : { ...model, context };
};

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

export const preloadShellOverlays = async (): Promise<void> => {
  await Promise.allSettled([
    WorkPanel.preload(),
    GoalPanel.preload(),
    RefreshConfirm.preload(),
    AddProjectPicker.preload(),
    ManageDialog.preload(),
  ]);
};

const relay = (message: Message): Message => message;

type H = Html.H<Message>;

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

const lane = (h: H, model: Model, slots: ShellOutlets) =>
  isEarlierThreadOpen(model) ? earlierLaneView(h, model) : slots.composerLane;

const workPanel = (h: H, model: Model, inputs: Option.Option<WorkInputs>) =>
  model.work.isOpen && Option.isSome(inputs)
    ? WorkPanel(h, {
        props: { work: model.work, inputs: inputs.value, isWide: model.isWide },
        onEmit: relay,
      })
    : null;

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

const layout = (h: H, model: Model, props: ShellProps, slots: ShellOutlets) =>
  h.div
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

export const ShellComponent = ShellNoDeps.pipe(
  Component.provide(shellCommandLayers)
);
