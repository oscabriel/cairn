// The transcript as an `effect/ui` component: its props are what the thread page knows (the routed
// thread, that thread's view, its working directory, its subagents' shell rows and its sends still
// in the outbox), its Model the transcript's own (Model.ts), and its events what it asks of the
// page: a page of history to put in front, a Retry to queue, the diff panel to open.
//
// A props change never reaches `update`, so the Model follows the props through `syncProps`: the
// thread switch (`switchThread`), the queued sends (`informQueued`) and a change of the view's
// shape (`afterView`), applied by the view to what it draws and by `update` before each message.
// Both apply the same pure function, so the Model the view draws is the one `update` then holds.
// Nothing here is worth restoring on Back (the scroll place is the DOM's), so `restore` is off.

import type { ThreadViewState } from "@cairn/client-logic/ThreadView";
import { Option, Predicate, Schema } from "effect";
import { Component, UiStruct } from "effect/ui";
import { Html } from "effect/ui/html";

import { timelineCommandLayers } from "./Command.ts";
import { BrokenControl } from "./list/Model.ts";
import { Events, Message } from "./Message.ts";
import { initial, Model, QueuedSend } from "./Model.ts";
import type { Model as TranscriptModel } from "./Model.ts";
import type { SubagentShells } from "./Subagents.ts";
import {
  afterView,
  informQueued,
  historyReachOf,
  rowsReplaced,
  switchThread,
  update,
  HistoryReach,
} from "./Update.ts";
import { view } from "./View.ts";

const ThreadViewStateSchema = Schema.declare(
  (input): input is ThreadViewState =>
    Predicate.isObject(input) && Predicate.hasProperty(input, "view")
);

const SubagentShellsSchema = Schema.declare(
  (input): input is SubagentShells =>
    Predicate.isObject(input) && Predicate.hasProperty(input, "children")
);

/** What the thread page gives the transcript. */
export const TimelineProps = Schema.Struct({
  threadId: Schema.Option(Schema.String),
  state: Schema.Option(ThreadViewStateSchema),
  workspaceRoot: Schema.Option(Schema.String),
  subagents: Schema.Option(SubagentShellsSchema),
  queuedSends: Schema.Array(QueuedSend),
  /** One of the list's broken controls; only the judges' harness sets it (list/Model.ts). */
  broken: Schema.optionalKey(BrokenControl),
});

export type TimelineProps = typeof TimelineProps.Type;

/** The component's Model: the transcript's, and the shape of the view it last followed. */
export const TimelineModel = Schema.Struct({
  timeline: Model,
  reach: HistoryReach,
});

export type TimelineModel = typeof TimelineModel.Type;

const NO_REACH: HistoryReach = Option.none();

/** The Model before any props: no thread, nothing followed. */
export const initialTimelineModel: TimelineModel = {
  timeline: initial,
  reach: NO_REACH,
};

const withBroken = (
  model: TranscriptModel,
  broken: BrokenControl
): TranscriptModel =>
  model.ui.list.broken === broken
    ? model
    : UiStruct.evolve(model, {
        ui: UiStruct.evolve({ list: UiStruct.evolve({ broken }) }),
      });

/**
 * The Model brought up to `props`: the routed thread shown, its queued sends known, and the list's
 * heights of rows gone since the view last changed shape forgotten. The same Model when nothing
 * changed, so the view's lazy rows keep their arguments.
 */
export const syncProps = (
  model: TimelineModel,
  props: TimelineProps
): TimelineModel => {
  const shown = switchThread(model.timeline, props.threadId).model;
  const queued = informQueued(shown, props.queuedSends);
  const reach = historyReachOf(props.state);
  const before = shown === model.timeline ? model.reach : NO_REACH;
  const replaced = rowsReplaced(before, reach);

  const followed = replaced
    ? afterView(queued, Option.none(), props.state).model
    : queued;

  const timeline = withBroken(followed, props.broken ?? "none");

  return timeline === model.timeline && !replaced
    ? model
    : { timeline, reach: replaced ? reach : before };
};

/** The transcript, mounted by the thread page with `TimelineProps`. */
export const TimelineComponent = Html.component({
  name: "Timeline",
  props: TimelineProps,
  model: TimelineModel,
  message: Message,
  events: Events,
  restore: false,
})
  .make({
    init: ($) => syncProps(initialTimelineModel, $.props),
    update: ($, message) => {
      const synced = syncProps($.model, $.props);
      const result = update(synced.timeline, message);
      const commands = result.commands ?? [];

      const step = $.set({ ...synced, timeline: result.model }).run(
        ...commands
      );

      return result.outMessage === undefined
        ? step
        : step.emit(result.outMessage);
    },
    view: (h, model) => {
      const synced = syncProps(model, h.props);

      return view(h, synced.timeline, {
        state: h.props.state,
        workspaceRoot: h.props.workspaceRoot,
        subagents: h.props.subagents,
      });
    },
  })
  .pipe(Component.provide(timelineCommandLayers));
