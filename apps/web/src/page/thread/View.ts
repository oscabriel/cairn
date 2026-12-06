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

export const statusLine = <Msg>(
  h: Html.H<Msg>,
  model: ThreadPageModel,
  launchFailure: Option.Option<LaunchFailure>
) =>
  Option.isSome(launchFailure) && !Predicate.isTagged(model.status, "Ready")
    ? launchFailureLine(h, launchFailure.value)
    : statusOf(h, model);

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

export interface HeaderControlsInputs<Msg> {
  readonly diffOpen: boolean;
  readonly threadId: Option.Option<ThreadId>;
  readonly older: ReadonlyArray<Entry>;
  readonly entries: ReadonlyArray<Entry>;
  readonly onToggle: Msg;
}

export const headerControls = <Msg>(
  h: Html.H<Msg>,
  { diffOpen, entries, older, onToggle, threadId }: HeaderControlsInputs<Msg>
) =>
  DIFF_PANEL_ENABLED
    ? toggleView(h, diffOpen, { threadId, older, entries }, () => onToggle)
    : null;
