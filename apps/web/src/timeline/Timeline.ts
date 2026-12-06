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

export const TimelineProps = Schema.Struct({
  threadId: Schema.Option(Schema.String),
  state: Schema.Option(ThreadViewStateSchema),
  workspaceRoot: Schema.Option(Schema.String),
  subagents: Schema.Option(SubagentShellsSchema),
  queuedSends: Schema.Array(QueuedSend),
  broken: Schema.optionalKey(BrokenControl),
});

export type TimelineProps = typeof TimelineProps.Type;

export const TimelineModel = Schema.Struct({
  timeline: Model,
  reach: HistoryReach,
});

export type TimelineModel = typeof TimelineModel.Type;

const NO_REACH: HistoryReach = Option.none();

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
