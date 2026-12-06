// The composer's view and its component (plan look track L7), drawn in the Stone look. A draft's
// page is the hero; an open thread docks the box under its transcript; with no target it draws
// nothing. One instance serves every target: the parent places it at one path for the page's whole
// life, so its drafts, its measurements and its uploads' tray survive a move between pages.
//
// While the scratch overlay is shown the one composer serves it (U-16): the scratch target draws
// the same box at the overlay's foot, so its model pill, mode, attachments, queue or steer and Stop
// come with it, and the page under the overlay draws none, since only one editor may be live at a
// time. The overlay's editor takes the keyboard as it is drawn (`autofocus`).
//
// The composer reads the attachments component above it (`AttachmentsComponent`), which holds
// every draft's tray, and sends it the files and sends it is handed; it reads the settings
// component, when one is above it, for the Send shortcut and Follow-up behaviour. `ComposerNoDeps`
// requires its Commands; `ComposerComponent` provides them over the live connection, this device's
// store and the Router (`composerCommandLayers`).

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

/** The composer for its target: the hero, the docked lane, the scratch overlay's lane or nothing. */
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
    // The box with no context strip, since the scratch thread runs in a throwaway folder of its own.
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

/**
 * The composer, without its Commands' Layers: tests drive it with a scene or a story, and
 * `ComposerComponent` provides them. Nothing of it is restored on Back: its drafts are in storage
 * and its uploads in the attachments component.
 */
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

    // Then its sends to the attachments component, in order.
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

/**
 * The composer with its Commands over the live connection, this device's store and the Router: the
 * parent provides `CairnConnection`, `KeyValueStore` and `Router`, and places the attachments
 * component above it.
 */
export const ComposerComponent = ComposerNoDeps.pipe(
  Component.provide(composerCommandLayers)
);
