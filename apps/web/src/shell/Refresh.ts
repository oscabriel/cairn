// The refresh confirm: a refresh replaces the project thread with a new one and archives this one
// (5H), stopping its run, its queue and its working subagents, so it asks first. The new thread
// starts with the message typed here; Refresh waits until there is one. A Refresh that could not go
// (the project thread left the shell meanwhile) says why here and keeps the message. It is the
// sheet in its dialog shape, an alert dialog whose field takes focus when it opens. Its own chunk:
// the shell loads `RefreshConfirmDialog` with `Component.lazy` (`Layout.ts`), so a cold load never
// fetches it, and it hands every Message back to the shell.

import { Option, Schema } from "effect";
import { Html } from "effect/ui/html";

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
import { REFRESH_TEXT_ID, RefreshConfirm } from "./Model.ts";

/** The confirm's id; its dialog's and its title's ids derive from it. */
const REFRESH_ID = "refresh-confirm";

const body = (
  h: Html.H<Message>,
  confirm: RefreshConfirm,
  autofocus: boolean
) =>
  h.div.class("flex flex-col gap-(--space-3)").children(
    h.p
      .class(classNames("text-ink-2", TYPE.ui))
      .children(
        "A new project thread starts with the message below. This one is archived, and its run and working subagents stop; you can still open it under Previous in the sidebar."
      ),
    h.label
      .attr("for", REFRESH_TEXT_ID)
      .class(classNames("text-ink-1", TYPE.ui, WEIGHT_MEDIUM))
      .children("First message"),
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
        h.textarea
          .id(REFRESH_TEXT_ID)
          .attr("data-testid", "refresh-text")
          .attr("rows", "3")
          .attr("placeholder", "What the new project thread starts on")
          // The dialog's field takes focus when it opens over the page, never in a contained specimen.
          .attr("autofocus", autofocus ? "" : undefined)
          .value(confirm.text)
          .on("input", ({ value }) => Message.ChangedRefreshText({ value }))
          .class(
            classNames(
              "min-h-20 min-w-0 flex-1 resize-none bg-transparent py-(--space-2) text-ink-1 outline-none placeholder:text-ink-3",
              TYPE.ui
            )
          )
      ),
    Option.match(confirm.failure, {
      onNone: () => null,
      onSome: (text) =>
        banner(
          h,
          {
            tone: "failed",
            mark: Option.none(),
            title: "Not refreshed.",
            detail: Option.some(text),
            actions: [],
          },
          { "data-testid": "refresh-failure" }
        ),
    })
  );

const actions = (h: Html.H<Message>, confirm: RefreshConfirm) => [
  button(
    h,
    {
      ...buttonDefaults<Message>(),
      variant: "ghost",
      onClick: Option.some(Message.ClickedCancelRefresh()),
      attributes: { "data-testid": "refresh-confirm-cancel" },
    },
    ["Cancel"]
  ),
  button(
    h,
    {
      ...buttonDefaults<Message>(),
      variant: "primary",
      onClick: Option.some(Message.ClickedConfirmRefresh()),
      isDisabled: confirm.text.trim() === "",
      isBusy: confirm.isSending,
      attributes: { "data-testid": "refresh-confirm-go" },
    },
    ["Refresh"]
  ),
];

/** The confirm for the refresh being asked, at `placement`. */
export const refreshConfirmSheet = (
  h: Html.H<Message>,
  confirm: RefreshConfirm,
  projectTitle: string,
  placement: SheetPlacement
) =>
  placedSheet(
    h,
    placement,
    {
      ...sheetDefaults<Message>(
        REFRESH_ID,
        `Refresh ${projectTitle}'s project thread?`
      ),
      kind: "dialog",
      role: "alertdialog",
      onClose: Message.ClickedCancelRefresh(),
      attributes: { "data-testid": "refresh-confirm" },
    },
    [body(h, confirm, placement === "viewport")],
    actions(h, confirm)
  );

/** The confirm, when a refresh is being asked; nothing otherwise. */
export const refreshConfirm = (
  h: Html.H<Message>,
  refresh: Option.Option<RefreshConfirm>,
  projectTitle: string,
  placement: SheetPlacement
) =>
  Option.match(refresh, {
    onNone: () => null,
    onSome: (confirm) =>
      refreshConfirmSheet(h, confirm, projectTitle, placement),
  });

/** What the shell gives the confirm: the refresh being asked and the project's title. */
export const RefreshConfirmProps = Schema.Struct({
  confirm: RefreshConfirm,
  projectTitle: Schema.String,
});

export type RefreshConfirmProps = typeof RefreshConfirmProps.Type;

/** The confirm over the page, as its own chunk; every Message it sends goes back to the shell. */
export const RefreshConfirmDialog = Html.component({
  name: "RefreshConfirm",
  props: RefreshConfirmProps,
  model: Schema.Struct({}),
  message: Message,
  events: Message,
}).make({
  init: () => ({}),
  update: ($, message) => $.emit(message),
  view: (h) =>
    refreshConfirmSheet(h, h.props.confirm, h.props.projectTitle, "viewport"),
});
