import { Array } from "effect";
import { Component, View } from "effect/ui";
import { Html } from "effect/ui/html";

import { AttachmentsComponent } from "../attachments/Attachments.ts";
import type * as Attachments from "../attachments/Model.ts";
import { heroView } from "../hero/Hero.ts";
import { SettingsComponent } from "../settings/Settings.ts";
import { cardView } from "./Card.ts";
import { LANE_CLASS, SCRATCH_LANE_CLASS, STACK_CLASS } from "./Classes.ts";
import { composerCommandLayers } from "./Command.ts";
import { contextStripView } from "./ContextStrip.ts";
import { ComposerEvents, Message } from "./Message.ts";
import { ComposerProps, ComposerTarget, Model } from "./Model.ts";
import { subscriptions } from "./Subscription.ts";
import { init, inform, syncSettings, update } from "./Update.ts";

type H = Html.H<Message>;

export const view = (
  model: Model,
  attachments: Attachments.Model,
  h: H,
  autofocusScratch = true
) =>
  ComposerTarget.match(model.context.target, {
    None: () => View.text(""),
    Home: () => heroView(model, attachments, h),
    Draft: () => heroView(model, attachments, h),
    Thread: () =>
      h.div
        .attr("data-chat-composer-docked", "true")
        .class(LANE_CLASS)
        .children(
          h.div
            .attr("data-chat-composer-stack", "true")
            .class(STACK_CLASS)
            .children(
              cardView(
                model,
                {
                  attachments,
                  contextStrip: contextStripView(model, h),
                },
                h
              )
            )
        ),
    Scratch: () =>
      h.div
        .attr("data-testid", "scratch-composer")
        .class(SCRATCH_LANE_CLASS)
        .children(
          cardView(
            model,
            { attachments, contextStrip: null, autofocus: autofocusScratch },
            h
          )
        ),
  });

export const ComposerNoDeps = Html.component({
  name: "Composer",
  props: ComposerProps,
  model: Model,
  message: Message,
  events: ComposerEvents,
  restore: false,
  reads: {
    attachments: {
      owner: AttachmentsComponent,
      onChange: () => Message.ChangedAttachments(),
    },
    settings: {
      owner: SettingsComponent,
      optional: true,
      onChange: (settings) =>
        settings.clientLoaded
          ? Message.ChangedSettings({
              sendShortcut: settings.client.sendShortcut,
              followUpBehavior: settings.client.followUpBehavior,
            })
          : undefined,
    },
  },
}).make({
  init: ($) => {
    const step = init($.props);

    return $.set(step.model)
      .run(...step.commands)
      .emit(...step.events);
  },
  update: ($, message) => {
    const { settings } = $.reads;

    const base =
      settings?.clientLoaded === true
        ? syncSettings($.model, settings.client)
        : $.model;

    const step = update(
      base,
      { props: $.props, attachments: $.reads.attachments },
      message
    );

    const nextModel =
      settings?.clientLoaded === true
        ? syncSettings(step.model, settings.client)
        : step.model;

    const applied = $.set(nextModel)
      .run(...step.commands)
      .emit(...step.events);

    const [first, ...rest] = step.toAttachments;

    return first === undefined
      ? applied
      : Array.reduce(
          rest,
          applied.send(AttachmentsComponent, first),
          (done, next) => done.send(AttachmentsComponent, next)
        );
  },
  subscriptions: ({ model, props }) => subscriptions(model, props),
  view: (h, model) =>
    view(inform(model, h.props.context).model, h.reads.attachments, h),
});

export const ComposerComponent = ComposerNoDeps.pipe(
  Component.provide(composerCommandLayers)
);
