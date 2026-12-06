// The thread page's view (plan look track L7): the stream's status line, then the transcript, then
// the diff panel while it is open. L6's layout draws the chat header and the hold banner above it
// and the composer lane below; its header controls (the diff toggle) come from `headerControls`
// here, which the root places in the shell's thread controls. The panel and its toggle are off
// while `DIFF_PANEL_ENABLED` is false (`../../diff/Panel.ts`).

import type { ThreadId } from "@cairn/protocol/Ids";
import type { Entry } from "@cairn/protocol/Thread";
import { Option, Predicate } from "effect";
import type { Html } from "effect/ui/html";

import { panelPropsOf } from "../../diff/Model.ts";
import { DIFF_PANEL_ENABLED, diffPanelPlaceholder } from "../../diff/Panel.ts";
import { toggleView } from "../../diff/ToggleView.ts";
import { TimelineComponent } from "../../timeline/Timeline.ts";
import { FOCUS_RING, TYPE } from "../../ui/Classes.ts";
import { classNames } from "../../ui/ClassNames.ts";
import { LazyDiffPanel } from "./DiffPanel.ts";
import type { LaunchFailure } from "./LaunchFailure.ts";
import { ThreadPageMessage } from "./Message.ts";
import { ThreadStatus } from "./Model.ts";
import type { ThreadPageModel, ThreadPageProps } from "./Model.ts";

type H = Html.H<ThreadPageMessage>;

const STATUS_CLASS = classNames(
  "mx-auto w-full max-w-(--chat-content-max-width) px-(--space-6) pt-(--space-4)",
  TYPE.ui
);

/** Why the launch failed, in place of "does not exist", with a link to its first message. */
const launchFailureLine = <Msg>(h: Html.H<Msg>, failure: LaunchFailure) =>
  h.div
    .attr("data-testid", "thread-status")
    .attr("role", "status")
    .class(`${STATUS_CLASS} flex flex-col gap-(--space-1) text-ink-1`)
    .children(
      h.p
        .class("flex items-start gap-(--space-1-5)")
        .children(
          h.span.class("text-tone-failed").children("✕"),
          `This thread did not start. ${failure.message}`
        ),
      Option.match(failure.retryUrl, {
        onNone: () => null,
        onSome: (url) =>
          h.a
            .attr("data-testid", "thread-launch-retry")
            .attr("href", url)
            .class(
              `rounded-(--radius-small) text-accent-text underline underline-offset-4 ${FOCUS_RING}`
            )
            .children(
              "Your first message is in a new draft. Edit it and send again."
            ),
      })
    );

/** One line of the stream's status, in `tone`. */
const statusParagraph = <Msg>(h: Html.H<Msg>, tone: string, text: string) =>
  h.p
    .attr("data-testid", "thread-status")
    .class(`${STATUS_CLASS} ${tone}`)
    .children(text);

const statusOf = <Msg>(h: Html.H<Msg>, model: ThreadPageModel) =>
  ThreadStatus.match(model.status, {
    Loading: () => statusParagraph(h, "text-ink-2", "Loading the thread..."),
    Ready: () => null,
    Missing: () =>
      statusParagraph(h, "text-ink-2", "This thread does not exist."),
    Failed: ({ message }) => statusParagraph(h, "text-ink-1", message),
  });

/** The line above the transcript: a failed launch's reason, else the stream's status. */
export const statusLine = <Msg>(
  h: Html.H<Msg>,
  model: ThreadPageModel,
  launchFailure: Option.Option<LaunchFailure>
) =>
  Option.isSome(launchFailure) && !Predicate.isTagged(model.status, "Ready")
    ? launchFailureLine(h, launchFailure.value)
    : statusOf(h, model);

/** The diff panel while it is open: its component once its chunk has loaded, a placeholder before. */
const diffPanel = (h: H, model: ThreadPageModel) =>
  DIFF_PANEL_ENABLED
    ? Option.match(model.diff.opening, {
        onNone: () => null,
        onSome: (opening) =>
          LazyDiffPanel(h, {
            props: panelPropsOf(model.diff, opening),
            onEmit: {
              Closed: () => ThreadPageMessage.ClosedDiffPanel(),
              ChangedWhitespace: ({ ignoreWhitespace }) =>
                ThreadPageMessage.ChangedDiffWhitespace({ ignoreWhitespace }),
            },
            fallback: (result) =>
              diffPanelPlaceholder(h, Predicate.isTagged(result, "Failure")),
          }),
      })
    : null;

/** The thread page: its status line, the transcript over the page's view, and the diff panel. */
export const threadPageView = (
  h: H,
  model: ThreadPageModel,
  props: ThreadPageProps
) =>
  h.section
    .attr("data-testid", "thread-page")
    .class("flex min-h-0 flex-1 flex-col")
    .children(
      statusLine(h, model, props.launchFailure),
      TimelineComponent(h, {
        props: {
          threadId: model.threadId,
          state: model.view,
          workspaceRoot: props.workspaceRoot,
          subagents: props.subagents,
          queuedSends: props.queuedSends,
        },
        onEmit: {
          ReceivedHistory: ({ before, page }) =>
            ThreadPageMessage.ReceivedHistory({ before, page }),
          RequestedSend: ({ item }) =>
            ThreadPageMessage.RequestedSend({ item }),
          RequestedDiff: ({ path, turn }) =>
            ThreadPageMessage.RequestedDiff({ path, turn }),
        },
      }),
      diffPanel(h, model)
    );

/** What the chat header's diff toggle reads of the page (`ChangedThreadState`). */
export interface HeaderControlsInputs<Msg> {
  /** Whether the panel is open: the toggle is pressed. */
  readonly diffOpen: boolean;
  readonly threadId: Option.Option<ThreadId>;
  /** The history paged in front of the view, which may hold the newest checkpoint. */
  readonly older: ReadonlyArray<Entry>;
  /** The view's entries. */
  readonly entries: ReadonlyArray<Entry>;
  /** What a press sends; the root bumps the page's `toggleDiffSeq` for it. */
  readonly onToggle: Msg;
}

/**
 * The thread page's controls in the chat header: the diff toggle, while the panel is on. It is
 * disabled until the thread has a checkpointed turn; the page works out the turn itself when the
 * press reaches it.
 */
export const headerControls = <Msg>(
  h: Html.H<Msg>,
  { diffOpen, entries, older, onToggle, threadId }: HeaderControlsInputs<Msg>
) =>
  DIFF_PANEL_ENABLED
    ? toggleView(h, diffOpen, { threadId, older, entries }, () => onToggle)
    : null;
