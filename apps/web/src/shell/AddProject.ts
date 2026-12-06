// The add-project picker, opened by the rail's + bubble and the hero's Add project: a folder on the
// Beelink, typed or browsed to, becomes a project. It is the sheet in its dialog shape: a
// sheet from the bottom edge on a phone, from `md` a dialog under the top of the window, which
// takes focus on its first control (not the field, so a phone's keyboard stays down while the user
// browses). The listing comes from `projects.browse` (folders only, under the home folder); a folder
// entered (a row) or Up lists it and makes it the one to add. Every row and button is at
// least `--hit-target` tall on a coarse pointer. Its own chunk: the shell loads
// `AddProjectDialog` with `Component.lazy` (`Layout.ts`), and it hands every Message back to the
// shell.

import type { BrowseResult } from "@cairn/protocol/Projects";
import { Option, Schema } from "effect";
import { Html, HtmlKeyboard } from "effect/ui/html";

import { buttonDefaults, button } from "../ui/Button.ts";
import {
  FEEDBACK_MOTION,
  FOCUS_WITHIN_RING,
  HIT_HEIGHT,
  TYPE,
  WEIGHT_MEDIUM,
} from "../ui/Classes.ts";
import { classNames } from "../ui/ClassNames.ts";
import { glyph } from "../ui/Glyph.ts";
import { ArrowUp, Folder, GitBranch } from "../ui/Phosphor.ts";
import { row, rowDefaults } from "../ui/Row.ts";
import { placedSheet, sheetDefaults } from "../ui/Sheet.ts";
import type { SheetPlacement } from "../ui/Sheet.ts";
import { folderOf } from "./Derived.ts";
import { Message } from "./Message.ts";
import { AddProjectState, FolderListing } from "./Model.ts";

/** The picker's id; its dialog's and its title's ids derive from it. */
const ADD_PROJECT_ID = "add-project";

const FIELD_ID = "add-project-folder";

const note = (h: Html.H<Message>, words: string) =>
  h.p
    .class(classNames("px-(--space-2) py-(--space-3) text-ink-3", TYPE.ui))
    .children(words);

const entries = (h: Html.H<Message>, result: BrowseResult) =>
  h.div.class("flex min-h-0 flex-1 flex-col").children(
    h.div
      .class(
        "flex min-w-0 items-center gap-(--space-2) border-b border-stroke-1 px-(--space-1) py-(--space-1)"
      )
      .children(
        Option.match(result.parent, {
          onNone: () => null,
          onSome: (parent) =>
            button(
              h,
              {
                ...buttonDefaults<Message>(),
                variant: "ghost",
                size: "small",
                onClick: Option.some(
                  Message.ClickedBrowseFolder({ path: parent })
                ),
                ariaLabel: Option.some("Up to the folder above"),
                attributes: { "data-testid": "add-project-up" },
              },
              [glyph(h, ArrowUp, "arrow-up", "small"), "Up"]
            ),
        }),
        h.span
          .attr("data-testid", "add-project-path")
          .class(
            classNames(
              "min-w-0 truncate font-(family-name:--font-code) text-ink-3",
              TYPE.small
            )
          )
          .children(result.path)
      ),
    result.entries.length === 0
      ? note(h, "No folders here.")
      : h.ul
          .attr("aria-label", "Folders")
          .class(
            "flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain p-(--space-1)"
          )
          .children(
            ...result.entries.map((entry) =>
              h.li.key(entry.path).children(
                row(
                  h,
                  {
                    ...rowDefaults<Message>(),
                    onClick: Option.some(
                      Message.ClickedBrowseFolder({ path: entry.path })
                    ),
                    attributes: { "data-testid": "add-project-entry" },
                  },
                  {
                    leading: Option.some(
                      h.span
                        .class("text-ink-3")
                        .children(glyph(h, Folder, "folder", "regular"))
                    ),
                    title: entry.name,
                    meta: Option.none(),
                    hint: Option.none(),
                    trailing: entry.isGitRepo
                      ? [
                          h.span
                            .attr("role", "img")
                            .attr("aria-label", "git checkout")
                            .class("px-(--space-1) text-ink-3")
                            .children(
                              glyph(h, GitBranch, "git-branch", "small")
                            ),
                        ]
                      : [],
                  }
                )
              )
            )
          )
  );

const listing = (h: Html.H<Message>, state: AddProjectState) =>
  h.div
    .attr("data-testid", "add-project-listing")
    .class(
      "flex min-h-0 flex-1 flex-col overflow-hidden rounded-(--radius-small) border border-stroke-1 bg-surface-sunken"
    )
    .children(
      FolderListing.match(state.listing, {
        Loading: () => note(h, "Listing folders..."),
        Loaded: ({ result }) => entries(h, result),
        Failed: ({ message }) => note(h, message),
      })
    );

/** Enter in the field adds the folder typed. */
const SUBMIT_KEYS = HtmlKeyboard.shortcuts([
  { key: "Enter", message: Message.SubmittedAddProject(), whileTyping: true },
]);

const field = (h: Html.H<Message>, state: AddProjectState) =>
  h.div.class("flex flex-col gap-(--space-1-5)").children(
    h.label
      .attr("for", FIELD_ID)
      .class(classNames("text-ink-1", TYPE.ui, WEIGHT_MEDIUM))
      .children("Folder"),
    h.div
      .attr("data-slot", "field-shell")
      .class(
        classNames(
          "flex rounded-(--radius-small) border border-stroke-2 bg-surface-sunken px-(--space-2)",
          FOCUS_WITHIN_RING,
          FEEDBACK_MOTION
        )
      )
      .children(
        h.input
          .id(FIELD_ID)
          .attr("data-testid", "add-project-folder")
          .attr("type", "text")
          .attr("placeholder", "~/Developer/my-project")
          .attr("autocomplete", "off")
          .attr("spellcheck", "false")
          .value(state.folder)
          .on("input", ({ value }) =>
            Message.ChangedAddProjectFolder({ value })
          )
          .on("keydown", SUBMIT_KEYS, { preventDefault: true })
          .class(
            classNames(
              "h-9 min-w-0 flex-1 bg-transparent font-(family-name:--font-code) text-ink-1 outline-none placeholder:text-ink-3",
              TYPE.ui,
              HIT_HEIGHT
            )
          )
      )
  );

const body = (h: Html.H<Message>, state: AddProjectState) =>
  h.div.class("flex min-h-0 flex-1 flex-col gap-(--space-3)").children(
    h.p
      .class(classNames("text-ink-2", TYPE.ui))
      .children(
        "Pick a folder on the Beelink, or type its path. A folder that is already a project opens that project."
      ),
    field(h, state),
    listing(h, state),
    Option.match(state.failure, {
      onNone: () => null,
      onSome: (failure) =>
        h.p
          .attr("role", "alert")
          .attr("data-testid", "add-project-failure")
          .class(classNames("text-ink-1", TYPE.ui))
          .children(failure),
    })
  );

const actions = (h: Html.H<Message>, state: AddProjectState) => [
  button(
    h,
    {
      ...buttonDefaults<Message>(),
      variant: "ghost",
      onClick: Option.some(Message.ClickedCancelAddProject()),
      attributes: { "data-testid": "add-project-cancel" },
    },
    ["Cancel"]
  ),
  button(
    h,
    {
      ...buttonDefaults<Message>(),
      variant: "primary",
      onClick: Option.some(Message.SubmittedAddProject()),
      isDisabled: folderOf(state.folder, state.home) === "",
      isBusy: Option.isSome(state.adding),
      attributes: { "data-testid": "add-project-submit" },
    },
    ["Add project"]
  ),
];

/** The picker for `state`, at `placement`. */
export const addProjectSheet = (
  h: Html.H<Message>,
  state: AddProjectState,
  placement: SheetPlacement
) =>
  placedSheet(
    h,
    placement,
    {
      ...sheetDefaults<Message>(ADD_PROJECT_ID, "Add project"),
      kind: "dialog",
      // The listing scrolls on its own inside the sheet's body.
      layout: "fill",
      role: "dialog",
      onClose: Message.ClickedCancelAddProject(),
      panelClass: "h-[min(36rem,85dvh)] md:h-[min(34rem,calc(100dvh-8rem))]",
      attributes: { "data-testid": "add-project" },
    },
    [
      h.div
        .class("flex min-h-0 flex-1 flex-col p-(--space-4)")
        .children(body(h, state)),
    ],
    actions(h, state)
  );

/** The picker, while it is open; nothing otherwise. */
export const addProjectPicker = (
  h: Html.H<Message>,
  addProject: Option.Option<AddProjectState>,
  placement: SheetPlacement
) =>
  Option.match(addProject, {
    onNone: () => null,
    onSome: (state) => addProjectSheet(h, state, placement),
  });

/** What the shell gives the picker: its state while it is open. */
export const AddProjectProps = Schema.Struct({ state: AddProjectState });

export type AddProjectProps = typeof AddProjectProps.Type;

/** The picker over the page, as its own chunk; every Message it sends goes back to the shell. */
export const AddProjectDialog = Html.component({
  name: "AddProjectPicker",
  props: AddProjectProps,
  model: Schema.Struct({}),
  message: Message,
  events: Message,
}).make({
  init: () => ({}),
  update: ($, message) => $.emit(message),
  view: (h) => addProjectSheet(h, h.props.state, "viewport"),
});
