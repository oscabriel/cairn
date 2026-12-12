import { ProjectId } from "@cairn/domain/Ids";
import { Option, Schema } from "effect";
import { Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { IconButton, buttonDefaults } from "../../kit/Button.ts";
import {
  classNames,
  FEEDBACK_MOTION,
  FOCUS_RING,
  FOCUS_RING_INSET,
  HIT_HEIGHT,
  TOUCH_INPUT_TEXT,
  TYPE,
  WEIGHT_MEDIUM,
} from "../../kit/Classes.ts";
import { Icon } from "../../kit/Icons.ts";

export const HeroProject = Schema.Struct({
  projectId: ProjectId,
  title: Schema.String,
});

export type HeroProject = typeof HeroProject.Type;

export const HeroProjectPickerProps = Schema.Struct({
  projectId: ProjectId,
  projectTitle: Schema.String,
  projects: Schema.Array(HeroProject),
});

export type HeroProjectPickerProps = typeof HeroProjectPickerProps.Type;

export const HeroProjectPickerModel = Schema.Struct({
  open: Schema.Boolean,
  query: Schema.String,
  highlighted: Schema.Finite,
});

export type HeroProjectPickerModel = typeof HeroProjectPickerModel.Type;

export const HeroProjectPickerMessage = UiSchema.TaggedEnum({
  Toggled: {},
  Closed: {},
  PressedEscape: {},
  UpdatedQuery: { text: Schema.String },
  MovedHighlight: { step: Schema.Finite },
  PickedHighlighted: {},
  PickedProject: { projectId: ProjectId },
  PickedAddProject: {},
});

export type HeroProjectPickerMessage = typeof HeroProjectPickerMessage.Type;

export const HeroProjectPickerEvents = UiSchema.TaggedEnum({
  Picked: { projectId: ProjectId },
  AddProject: {},
});

export const SEARCH_PROJECTS_PLACEHOLDER = "Search projects...";

export const NO_MATCHING_PROJECTS = "No matching projects.";

const SearchField = Html.ref("HeroProjectPicker.search", "input");

const Trigger = Html.ref("HeroProjectPicker.trigger", "button");

const HighlightedOption = Html.ref("HeroProjectPicker.highlighted", "button");

type PickerOption =
  | { readonly _tag: "Project"; readonly project: HeroProject }
  | { readonly _tag: "AddProject" };

const searchTextOf = (text: string): string =>
  text.trim().normalize("NFC").toLocaleLowerCase();

export const pickerProjectsOf = (
  props: HeroProjectPickerProps,
  query: string
): ReadonlyArray<HeroProject> => {
  const ordered = [
    ...props.projects.filter(
      (project) => project.projectId === props.projectId
    ),
    ...props.projects.filter(
      (project) => project.projectId !== props.projectId
    ),
  ];
  const wanted = searchTextOf(query);

  return wanted === ""
    ? ordered
    : ordered.filter((project) => searchTextOf(project.title).includes(wanted));
};

const optionsOf = (
  props: HeroProjectPickerProps,
  query: string
): ReadonlyArray<PickerOption> => [
  ...pickerProjectsOf(props, query).map((project): PickerOption => ({
    _tag: "Project",
    project,
  })),
  ...(searchTextOf(query) === ""
    ? [{ _tag: "AddProject" } satisfies PickerOption]
    : []),
];

const wrapped = (index: number, count: number): number =>
  count === 0 ? -1 : ((index % count) + count) % count;

const CLOSED = { open: false, query: "", highlighted: -1 };

const pickerKey = (key: {
  readonly key: string;
  readonly ctrl: boolean;
  readonly meta: boolean;
  readonly composing: boolean;
}): HeroProjectPickerMessage | undefined => {
  if (key.composing || key.ctrl || key.meta) {
    return undefined;
  }

  switch (key.key) {
    case "ArrowDown": {
      return HeroProjectPickerMessage.MovedHighlight({ step: 1 });
    }
    case "ArrowUp": {
      return HeroProjectPickerMessage.MovedHighlight({ step: -1 });
    }
    case "Enter": {
      return HeroProjectPickerMessage.PickedHighlighted();
    }
    case "Escape": {
      return HeroProjectPickerMessage.PressedEscape();
    }
    default: {
      return undefined;
    }
  }
};

const HeroProjectPickerDef = Html.component({
  name: "HeroProjectPicker",
  props: HeroProjectPickerProps,
  model: HeroProjectPickerModel,
  message: HeroProjectPickerMessage,
  events: HeroProjectPickerEvents,
});

const handlePickedProject = HeroProjectPickerDef.update(
  "PickedProject",
  ($, { projectId }) => {
    const closed = $.evolve(CLOSED).run(
      HtmlCommand.focus(Trigger, () => Component.noop)
    );

    return projectId === $.props.projectId
      ? closed
      : closed.emit(HeroProjectPickerEvents.Picked({ projectId }));
  }
);

const handlePickedAddProject = HeroProjectPickerDef.update(
  "PickedAddProject",
  ($) => $.evolve(CLOSED).emit(HeroProjectPickerEvents.AddProject())
);

export const HeroProjectPickerNoDeps = HeroProjectPickerDef.make({
  init: () => CLOSED,
  update: {
    Toggled: ($) =>
      $.model.open
        ? $.evolve(CLOSED)
        : $.evolve({ open: true, query: "", highlighted: 0 }).run(
            HtmlCommand.focus(SearchField, () => Component.noop)
          ),
    Closed: ($) => $.evolve(CLOSED),
    PressedEscape: ($) =>
      $.evolve(CLOSED).run(HtmlCommand.focus(Trigger, () => Component.noop)),
    UpdatedQuery: ($, { text }) => $.evolve({ query: text, highlighted: 0 }),
    MovedHighlight: ($, { step }) => {
      const count = optionsOf($.props, $.model.query).length;

      if (count === 0) {
        return $.model;
      }

      const fromNone = step > 0 ? -1 : count;
      const start = $.model.highlighted === -1 ? fromNone : $.model.highlighted;

      return $.evolve({ highlighted: wrapped(start + step, count) }).run(
        HtmlCommand.scrollIntoView(HighlightedOption, () => Component.noop, {
          block: "nearest",
        })
      );
    },
    PickedHighlighted: ($) => {
      const option = optionsOf($.props, $.model.query)[$.model.highlighted];

      if (option === undefined) {
        return $.model;
      }

      return option._tag === "Project"
        ? handlePickedProject(
            $,
            HeroProjectPickerMessage.PickedProject({
              projectId: option.project.projectId,
            })
          )
        : handlePickedAddProject(
            $,
            HeroProjectPickerMessage.PickedAddProject()
          );
    },
    PickedProject: handlePickedProject,
    PickedAddProject: handlePickedAddProject,
  },
  view: (h, model) => {
    const { props } = h;
    const projects = pickerProjectsOf(props, model.query);
    const searching = searchTextOf(model.query) !== "";
    const listId = `hero-projects-${props.projectId}`;

    const trigger = h.button
      .ref(Trigger)
      .attrs({
        type: "button",
        "data-slot": "hero-project-trigger",
        "aria-label": `Project: ${props.projectTitle}. Choose a project`,
        "aria-haspopup": "listbox",
        "aria-expanded": model.open ? "true" : "false",
        title: props.projectTitle,
      })
      .class(
        classNames(
          "inline-flex min-w-0 max-w-full cursor-pointer items-baseline gap-1 rounded-(--radius-small) underline-offset-4 decoration-from-font hover:underline",
          FOCUS_RING,
          FEEDBACK_MOTION,
          model.open && "underline"
        )
      )
      .on("click", HeroProjectPickerMessage.Toggled())
      .children(
        h.span.class("min-w-0 truncate").children(props.projectTitle),
        h.span
          .attr("aria-hidden", "true")
          .class("shrink-0 self-center text-ink-3")
          .children(Icon(h, "ChevronDown", "small"))
      );

    const optionRow = (
      key: string,
      index: number,
      label: string,
      selected: boolean,
      onPick: HeroProjectPickerMessage,
      glyph: Option.Option<"Plus">
    ) => {
      const highlighted = model.highlighted === index;
      const button = h.button
        .key(key)
        .attrs({
          type: "button",
          role: "option",
          "data-slot": "hero-project-option",
          "data-highlighted": highlighted ? "true" : undefined,
          "aria-selected": selected ? "true" : "false",
        })
        .class(
          classNames(
            "flex w-full min-w-0 items-center gap-2 rounded-[7px] px-2 py-1.5 text-start",
            TYPE.small,
            FOCUS_RING_INSET,
            FEEDBACK_MOTION,
            HIT_HEIGHT,
            highlighted
              ? "bg-select-2 text-ink-1"
              : "text-ink-2 hover:bg-select-1 hover:text-ink-1"
          )
        )
        .on("click", onPick)
        .children(
          Option.isSome(glyph) && Icon(h, glyph.value, "small"),
          h.span
            .class("min-w-0 flex-1 truncate", WEIGHT_MEDIUM)
            .children(label),
          selected && Icon(h, "Check", "small")
        );

      return highlighted ? button.ref(HighlightedOption) : button;
    };

    const popover = model.open && [
      h.div
        .key("hero-project-backdrop")
        .attr("aria-hidden", "true")
        .class("fixed inset-0 z-(--layer-popover) max-sm:bg-scrim")
        .on("click", HeroProjectPickerMessage.Closed()),
      h.div
        .key("hero-project-dialog")
        .attrs({
          role: "dialog",
          "aria-label": "Choose a project",
          "data-slot": "hero-project-popover",
        })
        .class(
          classNames(
            "cairn-popover z-[51] flex flex-col overflow-hidden bg-surface-overlay text-start text-ink-1 shadow-(--elevation-3)",
            TYPE.ui,
            "font-(--weight-regular) tracking-normal",
            "max-sm:fixed max-sm:inset-x-0 max-sm:bottom-0 max-sm:max-h-[80dvh] max-sm:rounded-t-(--radius-large) max-sm:pb-[env(safe-area-inset-bottom)]",
            "sm:absolute sm:top-[calc(100%+6px)] sm:left-1/2 sm:w-72 sm:-translate-x-1/2 sm:origin-top sm:rounded-(--radius-large)"
          )
        )
        .on("keydown", pickerKey, { preventDefault: true })
        .children(
          h.div
            .class(
              "flex min-h-12 shrink-0 items-center gap-2 border-b border-stroke-1 ps-4 pe-2 sm:hidden"
            )
            .children(
              h.span
                .class("min-w-0 flex-1 truncate", WEIGHT_MEDIUM)
                .children("Choose a project"),
              IconButton(
                h,
                {
                  ...buttonDefaults<HeroProjectPickerMessage>(),
                  variant: "ghost",
                  size: "small",
                  onPress: Option.some(HeroProjectPickerMessage.Closed()),
                },
                "Close",
                Icon(h, "X", "small")
              )
            ),
          h.div
            .class(
              "flex items-center gap-2 border-b border-stroke-1 px-3 py-2 text-ink-3"
            )
            .children(
              Icon(h, "Search", "small"),
              h.input
                .ref(SearchField)
                .attrs({
                  type: "text",
                  "aria-label": "Search projects",
                  "aria-controls": listId,
                  placeholder: SEARCH_PROJECTS_PLACEHOLDER,
                  autocomplete: "off",
                  enterkeyhint: "go",
                })
                .class(
                  "min-w-0 flex-1 bg-transparent text-ink-1 outline-none placeholder:text-ink-3",
                  TYPE.small,
                  TOUCH_INPUT_TEXT
                )
                .value(model.query)
                .on("input", ({ value }) =>
                  HeroProjectPickerMessage.UpdatedQuery({ text: value })
                )
            ),
          h.div
            .attrs({ id: listId, role: "listbox", "aria-label": "Projects" })
            .class(
              "flex min-h-0 flex-col gap-0.5 overflow-y-auto overscroll-contain p-1.5 sm:max-h-72"
            )
            .children(
              projects.length === 0
                ? h.p
                    .class("px-2 py-5 text-center text-ink-3", TYPE.small)
                    .children(NO_MATCHING_PROJECTS)
                : projects.map((project, index) =>
                    optionRow(
                      project.projectId,
                      index,
                      project.title,
                      project.projectId === props.projectId,
                      HeroProjectPickerMessage.PickedProject({
                        projectId: project.projectId,
                      }),
                      Option.none()
                    )
                  ),
              !searching &&
                optionRow(
                  "add-project",
                  projects.length,
                  "Add project",
                  false,
                  HeroProjectPickerMessage.PickedAddProject(),
                  Option.some("Plus")
                )
            )
        ),
    ];

    return h.span
      .attrs({ "data-slot": "hero-project-picker" })
      .class("relative inline-flex min-w-0 max-w-full justify-center")
      .children(trigger, popover);
  },
});
