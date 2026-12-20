import { BRAIN_KEY, BrainId } from "@cairn/domain/Ids";
import { Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { CountBadge, Dot } from "../../kit/Badge.ts";
import { Button, IconButton, buttonDefaults } from "../../kit/Button.ts";
import {
  TYPE,
  WEIGHT_STRONG,
  classNames,
  FEEDBACK_MOTION,
  FOCUS_RING,
  PRESS_FEEDBACK,
} from "../../kit/Classes.ts";
import { Icon } from "../../kit/Icons.ts";
import { ActionMenu, menuAction } from "../../kit/Menu.ts";
import type { Tone } from "../../kit/Tone.ts";
import { brainScope } from "../../queries/BrainScope.ts";
import { CairnUi } from "../../queries/CairnUi.ts";
import {
  ConnectionProblem,
  ConnectionState,
} from "../../queries/ConnectionSupervisor.ts";
import { connectionProblemText, connectionWord } from "../Describe.ts";

export const BrainLine = Schema.Struct({
  brainId: BrainId,
  name: Schema.String,
  url: Schema.String,
  state: ConnectionState,
  problem: Schema.Option(ConnectionProblem),
  generation: Schema.Int,
});

export type BrainLine = typeof BrainLine.Type;

export const CONNECTION_TONE: Readonly<Record<ConnectionState, Tone>> = {
  connecting: "working",
  live: "done",
  reconnecting: "working",
  unauthenticated: "waiting",
  offline: "failed",
};

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

const firstGrapheme = (word: string): string =>
  [...graphemes.segment(word)][0]?.segment ?? "";

export const brainInitials = (name: string): string =>
  name
    .split(/\s+/u)
    .filter((word) => word !== "")
    .slice(0, 2)
    .map((word) => firstGrapheme(word).toUpperCase())
    .join("") || "B";

export const BrainBubbleMessage = UiSchema.TaggedEnum({
  Clicked: {},
  Counted: { count: Schema.Int },
  FailedScope: {},
});

export type BrainBubbleMessage = typeof BrainBubbleMessage.Type;

export const BrainBubbleEvents = UiSchema.TaggedEnum({
  Selected: { brainId: BrainId },
  Counted: { brainId: BrainId, count: Schema.Int },
});

export const BrainBubbleProps = Schema.Struct({
  brain: BrainLine,
  active: Schema.Boolean,
});

export type BrainBubbleProps = typeof BrainBubbleProps.Type;

const bubbleClass = (active: boolean): string =>
  classNames(
    "relative flex size-9 shrink-0 items-center justify-center rounded-[9px] text-ink-1",
    TYPE.small,
    WEIGHT_STRONG,
    FOCUS_RING,
    FEEDBACK_MOTION,
    PRESS_FEEDBACK,
    active
      ? "bg-select-3 text-ink-1"
      : "bg-select-1 text-ink-2 hover:bg-select-2 hover:text-ink-1"
  );

export const bubbleView = <Msg>(
  h: Html.H<Msg>,
  brain: BrainLine,
  active: boolean,
  needsYou: number,
  onClick: Msg
) =>
  h.button
    .attrs({
      type: "button",
      "data-slot": "brain-bubble",
      "data-brain": brain.brainId,
      "data-state": brain.state,
      "aria-current": active ? "true" : undefined,
      "aria-label": `${brain.name}, ${connectionWord(brain.state)}${needsYou > 0 ? `, ${String(needsYou)} need you` : ""}`,
      title: Option.match(brain.problem, {
        onNone: () => `${brain.name} (${connectionWord(brain.state)})`,
        onSome: (problem) => `${brain.name}: ${connectionProblemText(problem)}`,
      }),
    })
    .class(bubbleClass(active))
    .on("click", onClick)
    .children(
      brainInitials(brain.name),
      h.span
        .class("absolute -right-0.5 -bottom-0.5")
        .children(
          Dot(h, CONNECTION_TONE[brain.state], connectionWord(brain.state))
        ),
      needsYou > 0 &&
        h.span
          .class("absolute -top-1 -right-1")
          .children(CountBadge(h, "waiting", needsYou))
    );

const BrainBubbleDef = Html.component({
  name: "BrainBubble",
  props: BrainBubbleProps,
  model: Schema.Struct({ count: Schema.Int }),
  message: BrainBubbleMessage,
  events: BrainBubbleEvents,
  queries: {
    sidebar: {
      query: CairnUi.ShellSidebarView,
      args: () => ({ key: BRAIN_KEY }),
      onChange: (result) =>
        AsyncResult.isSuccess(result)
          ? BrainBubbleMessage.Counted({
              count: Option.match(result.value.state, {
                onNone: () => 0,
                onSome: (state) => state.needsYouCount,
              }),
            })
          : undefined,
    },
  },
});

export const BrainBubbleNoDeps = BrainBubbleDef.make({
  init: () => ({ count: 0 }),
  update: {
    Clicked: ($) =>
      $.emit(BrainBubbleEvents.Selected({ brainId: $.props.brain.brainId })),
    Counted: ($, { count }) =>
      $.set({ count }).emit(
        BrainBubbleEvents.Counted({ brainId: $.props.brain.brainId, count })
      ),
    FailedScope: ($) => $.model,
  },
  view: (h, model) =>
    bubbleView(
      h,
      h.props.brain,
      h.props.active,
      model.count,
      BrainBubbleMessage.Clicked()
    ),
});

export const BrainBubble = Component.provide(
  BrainBubbleNoDeps,
  {
    key: (props: BrainBubbleProps) => props.brain.brainId,
    layer: brainScope.layer,
  },
  { onFailure: () => BrainBubbleMessage.FailedScope() }
);

export const BrainSwitcherMessage = UiSchema.TaggedEnum({
  ClickedBrain: { brainId: BrainId },
  CountedBrain: { brainId: BrainId, count: Schema.Int },
  ClickedAdd: {},
  ChangedMenu: { brainId: BrainId, open: Schema.Boolean },
  PickedMenu: { brainId: BrainId, value: Schema.String },
  ConfirmedRemove: { brainId: BrainId },
  CancelledRemove: {},
});

export type BrainSwitcherMessage = typeof BrainSwitcherMessage.Type;

export const BrainSwitcherEvents = UiSchema.TaggedEnum({
  Selected: { brainId: BrainId },
  AddBrain: {},
  Reconnect: { brainId: BrainId },
  Remove: { brainId: BrainId },
});

export const BrainSwitcherProps = Schema.Struct({
  brains: Schema.Array(BrainLine),
  activeBrainId: Schema.Option(BrainId),
});

export const BrainSwitcherModel = Schema.Struct({
  counts: Schema.Record(Schema.String, Schema.Int),
  menu: Schema.Option(BrainId),
  confirmingRemove: Schema.Option(BrainId),
});

export type BrainSwitcherModel = typeof BrainSwitcherModel.Type;

const BRAIN_ACTIONS = [
  menuAction("reconnect", "Reconnect"),
  { ...menuAction("remove", "Remove from this browser"), isDestructive: true },
];

export const needsYouElsewhere = (
  counts: Readonly<Record<string, number>>,
  activeBrainId: Option.Option<BrainId>,
  brains: ReadonlyArray<BrainLine>
): number =>
  Object.entries(counts)
    .filter(
      ([brainId]) =>
        brains.some(
          (brain) => brain.brainId === brainId && brain.state === "live"
        ) &&
        Option.match(activeBrainId, {
          onNone: () => true,
          onSome: (active) => active !== brainId,
        })
    )
    .reduce((total, [, count]) => total + count, 0);

const removeConfirm = (h: Html.H<BrainSwitcherMessage>, brain: BrainLine) =>
  h.div
    .attrs({
      "data-slot": "confirm-remove",
      role: "group",
      "aria-label": `Remove ${brain.name} from this browser?`,
    })
    .class(
      "absolute top-0 left-full z-(--layer-sheet) ms-(--space-2) flex w-56 flex-col gap-(--space-2) rounded-(--radius-medium) bg-surface-overlay p-(--space-3) text-ink-1 shadow-(--elevation-3)",
      TYPE.small
    )
    .children(
      h.p.children(
        `Remove ${brain.name} from this browser? Its sign-in is forgotten here; the brain keeps running.`
      ),
      h.div.class("flex justify-end gap-(--space-1)").children(
        Button(
          h,
          {
            ...buttonDefaults<BrainSwitcherMessage>(),
            size: "small",
            variant: "ghost",
            onPress: Option.some(BrainSwitcherMessage.CancelledRemove()),
          },
          ["Keep"]
        ),
        Button(
          h,
          {
            ...buttonDefaults<BrainSwitcherMessage>(),
            size: "small",
            variant: "danger",
            onPress: Option.some(
              BrainSwitcherMessage.ConfirmedRemove({
                brainId: brain.brainId,
              })
            ),
          },
          ["Remove"]
        )
      )
    );

export const BrainSwitcherNoDeps = Html.component({
  name: "BrainSwitcher",
  props: BrainSwitcherProps,
  model: BrainSwitcherModel,
  message: BrainSwitcherMessage,
  events: BrainSwitcherEvents,
}).make({
  init: () => ({
    counts: {},
    menu: Option.none(),
    confirmingRemove: Option.none(),
  }),
  update: {
    ClickedBrain: ($, { brainId }) =>
      $.emit(BrainSwitcherEvents.Selected({ brainId })),
    CountedBrain: ($, { brainId, count }) =>
      $.evolve({ counts: (counts) => ({ ...counts, [brainId]: count }) }),
    ClickedAdd: ($) => $.emit(BrainSwitcherEvents.AddBrain()),
    ChangedMenu: ($, { brainId, open }) =>
      $.evolve({ menu: open ? Option.some(brainId) : Option.none() }),
    PickedMenu: ($, { brainId, value }) =>
      value === "remove"
        ? $.evolve({
            menu: Option.none(),
            confirmingRemove: Option.some(brainId),
          })
        : $.evolve({
            menu: Option.none(),
            confirmingRemove: Option.none(),
          }).emit(BrainSwitcherEvents.Reconnect({ brainId })),
    ConfirmedRemove: ($, { brainId }) =>
      $.evolve({
        confirmingRemove: Option.none(),
        counts: (counts) =>
          Object.fromEntries(
            Object.entries(counts).filter(([known]) => known !== brainId)
          ),
      }).emit(BrainSwitcherEvents.Remove({ brainId })),
    CancelledRemove: ($) => $.evolve({ confirmingRemove: Option.none() }),
  },
  view: (h, model) => {
    const elsewhere = needsYouElsewhere(
      model.counts,
      h.props.activeBrainId,
      h.props.brains
    );

    return h.nav
      .attrs({ "data-slot": "brain-switcher", "aria-label": "Brains" })
      .class("flex flex-col items-center gap-(--space-2)")
      .children(
        elsewhere > 0 &&
          h.span
            .attrs({
              "data-slot": "needs-you-elsewhere",
              role: "status",
              "aria-label": `${String(elsewhere)} need you on other brains`,
            })
            .class(
              "flex items-center gap-(--space-1) text-tone-waiting",
              TYPE.micro
            )
            .children(Icon(h, "CircleDot", "small"), String(elsewhere)),
        h.ul.class("flex flex-col items-center gap-(--space-2)").children(
          h.props.brains.map((brain) => {
            const active = Option.exists(
              h.props.activeBrainId,
              (id) => id === brain.brainId
            );

            return h.li
              .key(brain.brainId)
              .class(
                "group relative flex flex-col items-center gap-(--space-0-5)"
              )
              .children(
                brain.state === "live"
                  ? BrainBubble(h, {
                      key: `${brain.brainId}:${String(brain.generation)}`,
                      props: { brain, active },
                      onEmit: {
                        Selected: ({ brainId }) =>
                          BrainSwitcherMessage.ClickedBrain({ brainId }),
                        Counted: ({ brainId, count }) =>
                          BrainSwitcherMessage.CountedBrain({ brainId, count }),
                      },
                    })
                  : bubbleView(
                      h,
                      brain,
                      active,
                      0,
                      BrainSwitcherMessage.ClickedBrain({
                        brainId: brain.brainId,
                      })
                    ),
                ActionMenu(h, {
                  key: `menu:${brain.brainId}`,
                  label: `${brain.name} options`,
                  open: Option.exists(model.menu, (id) => id === brain.brainId),
                  actions: BRAIN_ACTIONS,
                  trigger: {
                    variant: "ghost",
                    size: "small",
                    icon: "Ellipsis",
                  },
                  onOpenChange: (open) =>
                    BrainSwitcherMessage.ChangedMenu({
                      brainId: brain.brainId,
                      open,
                    }),
                  onPick: (value) =>
                    BrainSwitcherMessage.PickedMenu({
                      brainId: brain.brainId,
                      value,
                    }),
                }),
                Option.contains(model.confirmingRemove, brain.brainId) &&
                  removeConfirm(h, brain)
              );
          })
        ),
        IconButton(
          h,
          {
            ...buttonDefaults<BrainSwitcherMessage>(),
            variant: "ghost",
            onPress: Option.some(BrainSwitcherMessage.ClickedAdd()),
          },
          "Add brain",
          Icon(h, "Plus")
        )
      );
  },
});
