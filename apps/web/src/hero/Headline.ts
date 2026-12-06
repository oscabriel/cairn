import { Option, Predicate } from "effect";
import type { Html } from "effect/ui/html";

import { draftProject, pickableProjects } from "../composer/Drafts.ts";
import { icon } from "../composer/Icon.ts";
import { Message } from "../composer/Message.ts";
import { Popover } from "../composer/Model.ts";
import type { Model } from "../composer/Model.ts";
import { button, buttonDefaults } from "../ui/Button.ts";
import type { Child } from "../ui/Child.ts";
import {
  FEEDBACK_MOTION,
  FOCUS_RING,
  HIT_TARGET,
  TYPE,
  WEIGHT_MEDIUM,
  WEIGHT_STRONG,
} from "../ui/Classes.ts";
import { classNames } from "../ui/ClassNames.ts";
import { ChevronDown, FolderPlus, Plus } from "../ui/Phosphor.ts";

type H = Html.H<Message>;

const HEADING_CLASS = classNames(
  "w-full text-balance text-center text-ink-1 [overflow-wrap:anywhere]",
  TYPE.display,
  WEIGHT_STRONG
);

const PICKER_CLASS = classNames(
  "inline-flex h-8 max-w-full min-w-0 cursor-pointer items-center gap-(--space-1-5) rounded-(--radius-small) bg-select-2 px-(--space-2) text-ink-1 hover:bg-select-3 data-popup-open:bg-select-3 [&_svg]:size-3.5 [&_svg]:shrink-0 [&_svg]:text-ink-3",
  TYPE.ui,
  WEIGHT_MEDIUM,
  HIT_TARGET,
  FOCUS_RING,
  FEEDBACK_MOTION
);

const QUIET_CLASS = classNames(
  "inline-flex h-8 cursor-pointer items-center rounded-(--radius-small) px-(--space-2) text-ink-2 hover:text-ink-1 hover:bg-select-1",
  TYPE.ui,
  HIT_TARGET,
  FOCUS_RING,
  FEEDBACK_MOTION
);

const projectPicker = (model: Model, name: string, h: H) => {
  const open = Option.exists(model.popover, (popover) =>
    Predicate.isTagged(popover, "Project")
  );

  return h.button
    .attrs({
      type: "button",
      "data-draft-project-trigger": "",
      "data-testid": "hero-project-trigger",
      "data-popup-open": open ? "" : undefined,
      "aria-haspopup": "listbox",
      "aria-expanded": open ? "true" : "false",
    })
    .class(PICKER_CLASS)
    .on(
      "click",
      Message.OpenedPopover({
        popover: Popover.Project({ query: "", highlighted: Option.none() }),
      })
    )
    .children(
      h.span.class("min-w-0 truncate").children(name),
      icon(h, ChevronDown, "chevron-down", "")
    );
};

const startWithoutProject = (h: H) =>
  h.button
    .attrs({ type: "button", "data-testid": "hero-start-without-project" })
    .class(QUIET_CLASS)
    .on("click", Message.ClickedStartWithoutProject())
    .children("or start without a project");

const choices = (children: ReadonlyArray<Child<Message>>, h: H) =>
  h.div
    .class(
      "flex w-full min-w-0 flex-wrap items-center justify-center gap-x-(--space-2) gap-y-(--space-1)"
    )
    .children(...children);

export const headlineView = (model: Model, h: H) => {
  const project = draftProject(model);

  const isScratch = Option.exists(
    project,
    (current) => current.kind === "scratch"
  );

  const name = Option.match(project, {
    onNone: () => "Choose a project",
    onSome: (current) => (isScratch ? "No project" : current.title),
  });

  return h.div
    .attr("data-testid", "hero-headline")
    .class("mx-auto flex w-full min-w-0 flex-col items-center gap-(--space-3)")
    .children(
      h.h1
        .class(HEADING_CLASS)
        .children(
          isScratch ? "What should we work on?" : "What should we build?"
        ),
      choices(
        isScratch
          ? [projectPicker(model, name, h)]
          : [
              h.span.class(`text-ink-3 ${TYPE.ui}`).children("in"),
              projectPicker(model, name, h),
              startWithoutProject(h),
            ],
        h
      )
    );
};

export const hasNoProjects = (model: Model): boolean =>
  pickableProjects(model).length === 0;

export const noProjectsView = (h: H) =>
  h.div
    .attr("data-testid", "hero-no-projects")
    .class("flex flex-1 items-center justify-center p-(--space-6)")
    .children(
      h.div
        .class(
          "flex w-full max-w-lg flex-col items-center gap-(--space-3) text-center"
        )
        .children(
          h.h1.class(HEADING_CLASS).children("What should we work on?"),
          h.p
            .class(`text-ink-2 ${TYPE.body}`)
            .children("Add a project, or start without one."),
          h.div
            .class(
              "mt-(--space-3) flex flex-wrap justify-center gap-(--space-2)"
            )
            .children(
              button(
                h,
                {
                  ...buttonDefaults<Message>(),
                  variant: "primary",
                  onClick: Option.some(Message.ClickedAddProject()),
                  attributes: { "data-testid": "hero-add-project" },
                },
                [icon(h, Plus, "plus", "size-4"), "Add project"]
              ),
              button(
                h,
                {
                  ...buttonDefaults<Message>(),
                  onClick: Option.some(Message.ClickedStartWithoutProject()),
                  attributes: { "data-testid": "hero-start-scratch" },
                },
                [
                  icon(h, FolderPlus, "folder-plus", "size-4"),
                  "Start without a project",
                ]
              )
            )
        )
    );
