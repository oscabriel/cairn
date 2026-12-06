import { Option, Predicate, Schema } from "effect";
import { Html, HtmlKeyboard } from "effect/ui/html";

import { banner } from "../ui/Banner.ts";
import { buttonDefaults, button } from "../ui/Button.ts";
import {
  FEEDBACK_MOTION,
  FOCUS_WITHIN_RING,
  TYPE,
  WEIGHT_MEDIUM,
} from "../ui/Classes.ts";
import { classNames } from "../ui/ClassNames.ts";
import { placedSheet, sheetDefaults } from "../ui/Sheet.ts";
import type { SheetPlacement } from "../ui/Sheet.ts";
import { Message } from "./Message.ts";
import { MANAGE_TEXT_ID, ManageAction, ManageState } from "./Model.ts";

const MANAGE_ID = "manage-dialog";

export const ManageNames = Schema.Struct({
  name: Schema.String,
  folder: Schema.String,
});

export type ManageNames = typeof ManageNames.Type;

const CONFIRM_KEYS = HtmlKeyboard.shortcuts([
  { key: "Enter", message: Message.ClickedConfirmManage(), whileTyping: true },
]);

const titleOf = (action: ManageAction, names: ManageNames): string =>
  ManageAction.match(action, {
    RenameProject: () => "Rename project",
    RemoveProject: () => `Remove ${names.name}?`,
    RenameThread: () => "Rename thread",
  });

const nameField = (
  h: Html.H<Message>,
  manage: ManageState,
  autofocus: boolean
) =>
  h.div.class("flex flex-col gap-(--space-1-5)").children(
    h.label
      .attr("for", MANAGE_TEXT_ID)
      .class(classNames("text-ink-1", TYPE.ui, WEIGHT_MEDIUM))
      .children("Name"),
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
          .id(MANAGE_TEXT_ID)
          .attr("type", "text")
          .attr("data-testid", "manage-text")
          .value(manage.text)
          .attr("autofocus", autofocus ? "" : undefined)
          .on("input", ({ value }) => Message.ChangedManageText({ value }))
          .on("keydown", CONFIRM_KEYS, { preventDefault: true })
          .class(
            classNames(
              "min-h-10 min-w-0 flex-1 bg-transparent text-ink-1 outline-none placeholder:text-ink-3",
              TYPE.ui
            )
          )
      )
  );

const removeWords = (names: ManageNames): string =>
  `Its project thread, its earlier project threads and the threads they manage leave Cairn, and any of them still working stops. The folder ${names.folder} and everything in it stays on the Beelink, and you can add it again as a project.`;

const body = (
  h: Html.H<Message>,
  open: ManageState,
  names: ManageNames,
  isRemove: boolean,
  autofocus: boolean
) =>
  h.div.class("flex flex-col gap-(--space-3)").children(
    isRemove
      ? h.p
          .attr("data-testid", "manage-remove-words")
          .class(classNames("text-ink-2", TYPE.ui))
          .children(removeWords(names))
      : nameField(h, open, autofocus),
    Option.match(open.failure, {
      onNone: () => null,
      onSome: (text) =>
        banner(
          h,
          {
            tone: "failed",
            mark: Option.none(),
            title: isRemove ? "Not removed." : "Not renamed.",
            detail: Option.some(text),
            actions: [],
          },
          { "data-testid": "manage-failure" }
        ),
    })
  );

const actions = (
  h: Html.H<Message>,
  open: ManageState,
  isRemove: boolean,
  autofocus: boolean
) => [
  button(
    h,
    {
      ...buttonDefaults<Message>(),
      variant: "ghost",
      onClick: Option.some(Message.ClickedCancelManage()),
      attributes: {
        id: `${MANAGE_TEXT_ID}-cancel`,
        "data-testid": "manage-cancel",
        autofocus: autofocus && isRemove ? "" : undefined,
      },
    },
    ["Cancel"]
  ),
  button(
    h,
    {
      ...buttonDefaults<Message>(),
      variant: isRemove ? "danger" : "primary",
      onClick: Option.some(Message.ClickedConfirmManage()),
      isDisabled: !isRemove && open.text.trim() === "",
      isBusy: open.isSending,
      attributes: { "data-testid": "manage-confirm" },
    },
    [isRemove ? "Remove project" : "Save"]
  ),
];

export const manageSheet = (
  h: Html.H<Message>,
  open: ManageState,
  names: ManageNames,
  placement: SheetPlacement
) => {
  const isRemove = Predicate.isTagged(open.action, "RemoveProject");
  const autofocus = placement === "viewport";

  return placedSheet(
    h,
    placement,
    {
      ...sheetDefaults<Message>(MANAGE_ID, titleOf(open.action, names)),
      kind: "dialog",
      role: isRemove ? "alertdialog" : "dialog",
      onClose: Message.ClickedCancelManage(),
      attributes: { "data-testid": "manage-dialog" },
    },
    [body(h, open, names, isRemove, autofocus)],
    actions(h, open, isRemove, autofocus)
  );
};

export const manageDialog = (
  h: Html.H<Message>,
  manage: Option.Option<ManageState>,
  names: ManageNames,
  placement: SheetPlacement
) =>
  Option.match(manage, {
    onNone: () => null,
    onSome: (open) => manageSheet(h, open, names, placement),
  });

export const ManageDialogProps = Schema.Struct({
  manage: ManageState,
  names: ManageNames,
});

export type ManageDialogProps = typeof ManageDialogProps.Type;

export const ManageDialogComponent = Html.component({
  name: "ManageDialog",
  props: ManageDialogProps,
  model: Schema.Struct({}),
  message: Message,
  events: Message,
}).make({
  init: () => ({}),
  update: ($, message) => $.emit(message),
  view: (h) => manageSheet(h, h.props.manage, h.props.names, "viewport"),
});
