// The transcript's rows (plan look track L7, surfaces note S12), in Paper and ink (the user,
// 2026-11-13): the user's words on the wash with their time, the model's answer as plain prose, the
// work as quiet lines in the faint ink with their glyphs, an input the brain wrote (a wake, a
// subagent's question) as one more quiet line, never a bubble, a send whose own row has not come
// yet as the user's bubble marked "Not sent yet" (or "Sent", once the brain has it), and a settled
// turn folded behind one line that says how
// long it worked and what it did ("Worked for 3m 41s · 4 edits · 9 reads · 2 commands"). Colour
// is left to status: a failed call's glyph and words take the failed tone, and nothing else has a
// hue. The rows are classic's (a port of t3code's
// `MessagesTimeline.tsx` and `WorkLog.tsx`): the same items, Messages and hooks
// (`data-timeline-row-kind`, `data-message-role`, the test ids), so the list, the judges and the
// update read them unchanged.
//
// Every control in a row (a fold, a tool group, a call with output, copy, Retry) is at least
// `--hit-target` tall on a coarse pointer and shows the `--stroke-focus` ring on keyboard focus
// only. A row is drawn twice, in the list and in its off-screen measuring box (ADR 0041), so it
// keeps no state of its own.

import type { FoldTallyKind } from "@cairn/client-logic/FoldTally";
import type { FoldTraceSegment } from "@cairn/client-logic/FoldTrace";
import { formatDuration } from "@cairn/client-logic/Time";
import type {
  TimelineMessage,
  WorkEntry,
} from "@cairn/client-logic/TimelineEntries";
import type { TimelineRow } from "@cairn/client-logic/TimelineRows";
import { shouldCollapseUserMessage } from "@cairn/client-logic/TimelineRows";
import {
  liveThoughtLine,
  liveWorkEntryLabel,
  workEntryDisplayLabel,
  workEntryIndicatesToolFailure,
} from "@cairn/client-logic/ToolSummary";
import type { ToolGroupSummaryKind } from "@cairn/client-logic/ToolSummary";
import { Match, Option } from "effect";
import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";

import { icon } from "../composer/Icon.ts";
import type { IconNode } from "../composer/Icon.ts";
import { changedFilesCard } from "../diff/CardView.ts";
import type { Child } from "../ui/Child.ts";
import {
  FEEDBACK_MOTION,
  FOCUS_RING,
  FOCUS_RING_INSET,
  HIT_HEIGHT,
  HIT_TARGET,
  MEASURED,
  TYPE,
  WEIGHT_MEDIUM,
} from "../ui/Classes.ts";
import { classNames } from "../ui/ClassNames.ts";
import { statusGlyph } from "../ui/Glyph.ts";
import {
  Brain,
  Check,
  ChevronRight,
  CircleAlert,
  Copy,
  Eye,
  FilePen,
  Globe,
  Info,
  Minimize2,
  Paperclip,
  RotateCcw,
  Search,
  Sparkles,
  SquareTerminal,
  Wrench,
} from "../ui/Phosphor.ts";
import { markdownView } from "./markdown/View.ts";
import { Message } from "./Message.ts";
import type { HistoryState } from "./Model.ts";
import type { RowContext } from "./RowContext.ts";
import { WorkingTimer } from "./RowContext.ts";
import type { ChangedFilesRow, ListItem, MessageItem } from "./Rows.ts";
import { subagentRowViews } from "./Subagents.ts";
import { formatClock, formatFull } from "./Time.ts";

import "./timeline.css";

type H = Html.H<Message>;

/**
 * The row frame: the full-width frame inset like the chat canvas, the centred lane (classic's
 * `chat-content-lane`, so the chat width setting holds), and the row element with its hooks.
 *
 * The transcript is a ledger (Ink, the user, 2026-11-14): where the chat column is wide enough
 * (`@4xl/chat`, the container `shell/Layout.ts` names), every row starts after a gutter, and a
 * row's time stands in it, level with its first line. Narrower (a phone, the scratch overlay, a
 * column squeezed by the work panel), there is no gutter and a row's time sits under it.
 */
const FRAME_CLASS =
  "messages-timeline-row-frame px-[calc(var(--space-3)-var(--chat-timeline-gutter,0px))] sm:px-[calc(var(--space-12)-var(--chat-timeline-gutter,0px))]";

const frame = (
  h: H,
  kind: string,
  className: string,
  children: ReadonlyArray<Child<Message>>,
  role: Option.Option<"user" | "assistant"> = Option.none(),
  gutter: Child<Message> = null
) =>
  h.div.class(FRAME_CLASS).children(
    h.div
      .attr("data-timeline-root", "true")
      .class("chat-content-lane relative overflow-x-clip @4xl/chat:ps-18")
      .children(
        gutter,
        h.div
          .attr("data-timeline-row-kind", kind)
          .attr("data-message-role", Option.getOrUndefined(role))
          .class(className)
          .children(...children)
      )
  );

/** Hides a row's own time where the gutter shows it. */
const UNDER_ROW = "@4xl/chat:hidden";

/**
 * A row's time in the gutter, level with the row's first line (`className` lowers it past a
 * box's padding). Drawn only where the gutter is; `UNDER_ROW` hides the row's own time there.
 */
const gutterTime = (h: H, at: number, className = "") =>
  h.span
    .attr("data-timeline-gutter-time", "true")
    .attr("title", formatFull(at))
    .class(
      "absolute start-0 top-0 hidden w-18 whitespace-nowrap text-(length:--text-micro) text-ink-3 leading-(--text-body-leading) @4xl/chat:block",
      MEASURED,
      className
    )
    .children(formatClock(at));

/** A line's time, in the faint ink and the measured face; its full date on hover. */
const time = (h: H, at: number, className = "") =>
  h.span
    .attr("title", formatFull(at))
    .class(
      "shrink-0 whitespace-nowrap text-ink-3",
      MEASURED,
      TYPE.micro,
      className
    )
    .children(formatClock(at));

const ICON_BUTTON_CLASS = classNames(
  "inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-(--radius-small) text-ink-3 hover:bg-select-1 hover:text-ink-1 [&_svg]:size-3.5",
  HIT_TARGET,
  FOCUS_RING,
  FEEDBACK_MOTION
);

const copyButton = (h: H, rowId: string, text: string, copied: boolean) =>
  h.button
    .attr("type", "button")
    .attr("aria-label", copied ? "Copied" : "Copy message")
    .attr("data-testid", "message-copy")
    .on("click", Message.ClickedCopy({ rowId, text }))
    .class(ICON_BUTTON_CLASS)
    .children(copied ? icon(h, Check, "check", "") : icon(h, Copy, "copy", ""));

const chip = (h: H, glyph: IconNode, name: string, label: string) =>
  h.span
    .attr("data-testid", "user-message-chip")
    .class(
      "inline-flex max-w-full items-center gap-(--space-1-5) rounded-(--radius-small) border border-stroke-1 bg-surface-sunken px-(--space-2) py-(--space-0-5) text-ink-2",
      TYPE.small
    )
    .children(
      icon(h, glyph, name, "size-3.5 shrink-0 text-ink-3"),
      h.span.class("min-w-0 truncate").children(label)
    );

const userChips = (h: H, message: TimelineMessage) => [
  ...message.attachments.map((attachment) =>
    chip(h, Paperclip, "paperclip", attachment.name)
  ),
  ...message.attachmentNames.map((name) =>
    chip(h, Paperclip, "paperclip", name)
  ),
  ...message.images.map((image) =>
    chip(h, Paperclip, "paperclip", `Image (${image.mimeType})`)
  ),
  ...message.skills.map((skill) => chip(h, Sparkles, "sparkles", skill)),
];

/** A screen-reader heading naming who wrote a message. */
const author = (h: H, name: string) =>
  h.h3.class("sr-only select-none").children(name);

const TEXT_BUTTON_CLASS = classNames(
  "inline-flex cursor-pointer items-center rounded-(--radius-small) text-ink-2 hover:text-ink-1",
  TYPE.small,
  WEIGHT_MEDIUM,
  HIT_HEIGHT,
  FOCUS_RING
);

/** Under a send still in the outbox, in place of its time and copy button. */
const NOT_SENT = "Not sent yet";

/** Under a send the brain acknowledged whose own row has not come yet. */
const SENT = "Sent";

/**
 * The user's message in its bubble, with its time and copy button below; a send whose own row has
 * not come yet draws the same bubble, dimmed, with `pendingLabel` ("Not sent yet" while it waits in
 * the outbox, "Sent" once the brain has it) in their place.
 */
const userMessageView = (
  h: H,
  rowId: string,
  message: TimelineMessage,
  context: RowContext,
  pendingLabel: Option.Option<string> = Option.none()
) => {
  const pending = Option.isSome(pendingLabel);
  const collapsible = shouldCollapseUserMessage(message.text);
  const collapsed = collapsible && !context.expanded;
  const chips = userChips(h, message);

  return frame(
    h,
    pending ? "pending" : "message",
    "pb-(--space-4)",
    [
      h.div
        .class(
          "group flex flex-col items-start gap-(--space-1)",
          pending && "opacity-60"
        )
        .children(
          h.div
            .attr("data-testid", pending ? "pending-message" : "user-message")
            .class(
              "relative max-w-[85%] rounded-(--radius-large) bg-surface-sunken px-(--space-3) py-(--space-2) text-ink-1 sm:max-w-[78%]"
            )
            .children(
              author(h, "You"),
              chips.length > 0 &&
                h.div
                  .class("mb-(--space-2) flex flex-wrap gap-(--space-1-5)")
                  .children(...chips),
              h.div
                .attr("data-user-message-body", "true")
                .attr(
                  "data-user-message-collapsed",
                  collapsed ? "true" : "false"
                )
                .class("relative")
                .children(
                  h.div
                    .class(
                      "chat-markdown w-full min-w-0 [overflow-wrap:anywhere] [word-break:break-word] whitespace-pre-wrap text-ink-1",
                      TYPE.body,
                      collapsed &&
                        "max-h-[11rem] overflow-hidden [mask-image:linear-gradient(to_bottom,black_70%,transparent)]"
                    )
                    .children(message.text)
                ),
              collapsible &&
                h.button
                  .attr("type", "button")
                  .attr("aria-expanded", collapsed ? "false" : "true")
                  .on("click", Message.ToggledUserMessage({ rowId }))
                  .class("mt-(--space-1)", TEXT_BUTTON_CLASS)
                  .children(collapsed ? "Show more" : "Show less")
            ),
          h.div
            .class("flex items-center gap-(--space-1) ps-(--space-1)")
            .children(
              pending &&
                h.span
                  .attr("data-testid", "pending-state")
                  .class("text-ink-3", TYPE.micro)
                  .children(Option.getOrElse(pendingLabel, () => NOT_SENT)),
              !pending &&
                copyButton(
                  h,
                  rowId,
                  message.text,
                  Option.contains(context.copiedRowId, rowId)
                ),
              !pending && time(h, message.createdAt, UNDER_ROW)
            )
        ),
    ],
    // A pending send is not yet the thread's: the judges' user rows are the ones the brain echoed.
    pending ? Option.none() : Option.some("user"),
    !pending && gutterTime(h, message.createdAt, "top-(--space-2)")
  );
};

/** The copy button and time under an answer. */
const metaView = (
  h: H,
  rowId: string,
  message: TimelineMessage,
  copy: boolean,
  context: RowContext
) =>
  h.div
    .attr("data-testid", "assistant-meta")
    .class("mt-(--space-1) flex items-center gap-(--space-1)")
    .children(
      copy &&
        copyButton(
          h,
          rowId,
          message.text,
          Option.contains(context.copiedRowId, rowId)
        ),
      !message.streaming && time(h, message.updatedAt, UNDER_ROW)
    );

/** A turn's changed-files card; `rowId` is the row it sits in, which keeps it open or folded. */
const filesCard = (
  h: H,
  rowId: string,
  files: ChangedFilesRow,
  context: RowContext
) =>
  changedFilesCard(h, {
    turn: files.turn,
    files: files.files,
    moreFiles: files.moreFiles,
    onOpen: (path) => Message.ClickedOpenDiff({ turn: files.turn, path }),
    expanded: context.expanded,
    onToggle: Message.ToggledChangedFiles({ rowId }),
  });

const assistantMessageView = (h: H, row: MessageItem, context: RowContext) =>
  frame(
    h,
    "message",
    row.showAssistantMeta || Option.isSome(row.changedFiles)
      ? "pb-(--space-4)"
      : "pb-(--space-2)",
    [
      h.div.class("relative min-w-0 text-ink-1").children(
        author(h, "Assistant"),
        markdownView(
          {
            h,
            rowId: row.id,
            highlightedLanguages: context.highlightedLanguages,
            copiedRowId: context.copiedRowId,
          },
          row.message.text,
          row.message.streaming
        ),
        Option.isSome(row.changedFiles) &&
          filesCard(h, row.id, row.changedFiles.value, context),
        row.showAssistantMeta &&
          metaView(
            h,
            row.id,
            row.message,
            row.showAssistantCopyButton && !row.assistantCopyStreaming,
            context
          )
      ),
    ],
    Option.some("assistant"),
    row.showAssistantMeta &&
      !row.message.streaming &&
      gutterTime(h, row.message.updatedAt)
  );

const ACTION_ICONS: Readonly<
  Record<WorkEntry["action"], readonly [IconNode, string]>
> = {
  read: [Eye, "eye"],
  edit: [FilePen, "file-pen"],
  command: [SquareTerminal, "square-terminal"],
  "code-search": [Search, "search"],
  search: [Globe, "globe"],
  other: [Wrench, "wrench"],
};

const SUMMARY_ICONS: Readonly<
  Record<ToolGroupSummaryKind, readonly [IconNode, string]>
> = {
  ...ACTION_ICONS,
  reasoning: [Brain, "brain"],
  "dynamic-tool": [Wrench, "wrench"],
  mixed: [Wrench, "wrench"],
};

const entryGlyph = (entry: WorkEntry): readonly [IconNode, string] => {
  if (entry.kind === "reasoning") {
    return [Brain, "brain"];
  }

  if (workEntryIndicatesToolFailure(entry)) {
    return [CircleAlert, "circle-alert"];
  }

  return ACTION_ICONS[entry.action];
};

/** A work line's glyph: the faint ink, or the failed tone for a call that failed. */
const glyph = (
  h: H,
  [node, name]: readonly [IconNode, string],
  failed: boolean
) =>
  h.span
    .class(
      "flex size-4 shrink-0 items-center justify-center",
      failed ? "text-tone-failed" : "text-ink-3"
    )
    .children(icon(h, node, name, "size-3.5 shrink-0"));

/** One work line: the glyph, the one-line label, and what trails it. */
const workLine = (
  h: H,
  mark: Child<Message>,
  label: Child<Message>,
  trailing: ReadonlyArray<Child<Message>>,
  wrap = false
) =>
  h.span
    .class(
      "flex min-h-6 w-full min-w-0 gap-(--space-2) text-ink-2",
      TYPE.ui,
      wrap ? "items-start" : "items-center"
    )
    .children(
      mark,
      h.span
        .class(
          "min-w-0 flex-1 text-left",
          wrap ? "[overflow-wrap:anywhere]" : "truncate"
        )
        .children(label),
      ...trailing
    );

/** A row that opens or folds something: a work line as a control, a finger tall on a phone. */
const INTERACTIVE_CLASS = classNames(
  "flex w-full min-w-0 cursor-pointer items-center rounded-(--radius-small) px-(--space-1) hover:bg-select-1 [&:hover_*]:text-ink-1",
  HIT_HEIGHT,
  FOCUS_RING_INSET,
  FEEDBACK_MOTION
);

const STILL_CLASS =
  "flex w-full min-w-0 items-center rounded-(--radius-small) px-(--space-1)";

type WorkLogLayout = "standalone" | "group-header" | "group-content";

const WORK_LOG_PADDING: Readonly<Record<WorkLogLayout, string>> = {
  standalone: "pb-(--space-2)",
  "group-header": "pb-0",
  "group-content": "pb-(--space-1)",
};

/** Each part of a work log owns its trailing space, so a log that continues runs on unbroken. */
const workLogBlock = (
  h: H,
  layout: WorkLogLayout,
  continues: boolean,
  children: ReadonlyArray<Child<Message>>
) =>
  h.div
    .class(continues ? "pb-0" : WORK_LOG_PADDING[layout])
    .children(...children);

const entryLabel = (h: H, label: string, failed: boolean) =>
  h.span.class(failed && "text-tone-failed").children(label);

const disclosureChevron = (h: H) =>
  h.span
    .attr("aria-hidden", "true")
    .class(
      "flex size-4 shrink-0 items-center justify-center text-ink-3 transition-transform duration-(--duration-feedback) group-open/details:rotate-90"
    )
    .children(icon(h, ChevronRight, "chevron-right", "size-3"));

/** A fold's or a group's chevron: right while folded, down while open. */
const chevron = (h: H, expanded: boolean) =>
  h.span
    .attr("aria-hidden", "true")
    .class(
      "flex size-4 shrink-0 items-center justify-center text-ink-3 transition-transform duration-(--duration-feedback)",
      expanded && "rotate-90"
    )
    .children(icon(h, ChevronRight, "chevron-right", "size-3"));

/** One work entry: a call with output opens it in place (a native `<details>`), else a line. */
const workEntryRow = (h: H, entry: WorkEntry, context: RowContext) => {
  const label = workEntryDisplayLabel(entry, context.workspaceRoot);
  const failed = workEntryIndicatesToolFailure(entry);
  const mark = glyph(h, entryGlyph(entry), failed);

  const body = Option.orElse(entry.output, () =>
    entry.kind === "reasoning" ? entry.detail : Option.none()
  );

  return Option.match(body, {
    onNone: (): Child<Message> =>
      h.div
        .class(STILL_CLASS)
        .children(
          workLine(h, mark, entryLabel(h, label, failed), [
            time(h, entry.createdAt),
          ])
        ),
    onSome: (text) =>
      h.details.class("group/details w-full min-w-0").children(
        h.summary
          .attr("aria-label", failed ? `${label}, tool call failed` : label)
          .class(
            INTERACTIVE_CLASS,
            "list-none [&::-webkit-details-marker]:hidden"
          )
          .children(
            workLine(h, mark, entryLabel(h, label, failed), [
              time(h, entry.createdAt),
              disclosureChevron(h),
            ])
          ),
        h.div
          .class(
            "ms-(--space-6) mt-(--space-1) max-h-96 cursor-auto overflow-auto rounded-(--radius-small) border border-stroke-1 bg-surface-sunken px-(--space-2) py-(--space-1-5) select-text"
          )
          .children(
            h.pre
              .class(
                "font-(family-name:--font-code) whitespace-pre-wrap text-ink-2 [overflow-wrap:anywhere]",
                TYPE.small
              )
              .children(text)
          )
      ),
  });
};

const workRowView = (
  h: H,
  row: Extract<TimelineRow, { readonly kind: "work" }>,
  context: RowContext
) => {
  if (row.isExpandedToolGroup) {
    return frame(h, "work", "", [
      workLogBlock(h, "group-content", row.continuesWorkLog, [
        h.div
          .attr("role", "region")
          .attr("aria-label", "Tool calls")
          .attr("data-testid", "work-group-details")
          .class(
            "ms-(--space-2) flex max-h-[min(18rem,50dvh)] flex-col overflow-x-hidden overflow-y-auto border-l border-stroke-2 ps-(--space-2)"
          )
          .children(
            ...row.groupedEntries.map((entry) =>
              workEntryRow(h, entry, context)
            )
          ),
      ]),
    ]);
  }

  return frame(h, "work", "", [
    workLogBlock(h, "standalone", row.continuesWorkLog, [
      h.section
        .attr("aria-label", "Activity")
        .class("flex flex-col")
        .children(
          ...row.groupedEntries.map((entry) => workEntryRow(h, entry, context))
        ),
    ]),
  ]);
};

const toggleView = (
  h: H,
  row: Extract<TimelineRow, { readonly kind: "work-toggle" }>
) =>
  frame(h, "work-toggle", "", [
    workLogBlock(
      h,
      row.expanded ? "group-header" : "standalone",
      row.continuesWorkLog,
      [
        h.button
          .attr("type", "button")
          .attr("aria-expanded", row.expanded ? "true" : "false")
          .attr(
            "aria-label",
            row.hasFailure ? `${row.summary}, tool call failed` : row.summary
          )
          .attr("data-testid", "work-toggle")
          .on("click", Message.ToggledWorkGroup({ groupId: row.groupId }))
          .class(INTERACTIVE_CLASS)
          .children(
            workLine(
              h,
              glyph(h, SUMMARY_ICONS[row.summaryKind], row.hasFailure),
              h.span.children(row.summary),
              [time(h, row.createdAt), chevron(h, row.expanded)]
            )
          ),
      ]
    ),
  ]);

const SHINE = "live-tool-shine [--visible-animation-state:running]";

/** The live activity: one work line sized to its words, with the shine while it works. */
const liveActivity = (
  h: H,
  mark: readonly [IconNode, string],
  label: string,
  shine: boolean,
  failed: boolean
) =>
  h.span
    .class("flex w-fit max-w-full min-w-0")
    .children(
      workLine(
        h,
        glyph(h, mark, failed),
        h.span.class(shine && !failed && SHINE).children(label),
        []
      )
    );

const liveView = (
  h: H,
  row: Extract<TimelineRow, { readonly kind: "work-live" }>,
  context: RowContext
) => {
  const thought = Option.match(row.thought, {
    onNone: () => "",
    onSome: (entry) =>
      row.expanded
        ? ""
        : liveThoughtLine(Option.getOrElse(entry.detail, () => "")),
  });

  return frame(h, "work-live", "", [
    workLogBlock(
      h,
      row.expanded ? "group-header" : "standalone",
      row.continuesWorkLog,
      [
        h.button
          .attr("type", "button")
          .attr("aria-expanded", row.expanded ? "true" : "false")
          .attr("data-testid", "work-live")
          .on("click", Message.ToggledWorkGroup({ groupId: row.groupId }))
          .class(
            INTERACTIVE_CLASS,
            thought !== "" &&
              "flex-col items-start gap-(--space-1) py-(--space-1)"
          )
          .children(
            thought !== "" &&
              workLine(
                h,
                glyph(h, [Brain, "brain"], false),
                h.span.class("line-clamp-4").children(thought),
                [],
                true
              ),
            liveActivity(
              h,
              entryGlyph(row.entry),
              liveWorkEntryLabel(row.entry, context.workspaceRoot, row.active),
              row.active,
              workEntryIndicatesToolFailure(row.entry)
            )
          ),
      ]
    ),
  ]);
};

const thinkingView = (
  h: H,
  row: Extract<TimelineRow, { readonly kind: "thinking" }>
) => {
  const activity = liveActivity(h, [Brain, "brain"], "Thinking", true, false);

  return frame(h, "thinking", "", [
    workLogBlock(
      h,
      row.expanded ? "group-header" : "standalone",
      row.continuesWorkLog,
      [
        Option.match(row.groupId, {
          onNone: (): Child<Message> =>
            h.div
              .attr("data-testid", "thinking")
              .class(STILL_CLASS)
              .children(activity),
          onSome: (groupId) =>
            h.button
              .attr("type", "button")
              .attr("aria-expanded", row.expanded ? "true" : "false")
              .attr("data-testid", "thinking")
              .on("click", Message.ToggledWorkGroup({ groupId }))
              .class(INTERACTIVE_CLASS)
              .children(activity),
        }),
      ]
    ),
  ]);
};

/** The working line: the working glyph and how long the turn has run, ticking each second. */
const workingView = (
  h: H,
  row: Extract<TimelineRow, { readonly kind: "working" }>
) =>
  frame(h, "working", "pb-(--space-1-5)", [
    h.div
      .attr("data-testid", "working")
      .class(
        "flex h-6 min-w-0 items-center gap-(--space-1-5) px-(--space-1) text-ink-2 tabular-nums",
        TYPE.small
      )
      .children(
        h.span
          .class("flex size-4 shrink-0 text-tone-working")
          .children(statusGlyph(h, "busy", "small")),
        h.span.class("whitespace-nowrap").children(
          ...Option.match(row.createdAt, {
            onNone: (): ReadonlyArray<Child<Message>> => ["Working..."],
            onSome: (startedAt) => [
              "Working for ",
              h.span
                .onMount(WorkingTimer({ startedAt }))
                .children(formatDuration(0)),
            ],
          })
        )
      ),
  ]);

/** The ink each kind of call takes on the trace bar: three depths, no hue (the look brief). */
const TRACE_INK: Readonly<Record<FoldTallyKind, string>> = {
  edit: "bg-ink-1",
  command: "bg-ink-2",
  agent: "bg-ink-2",
  read: "bg-ink-3/45",
  search: "bg-ink-3/45",
  tool: "bg-ink-3/45",
};

/**
 * A fold's trace bar: a segment per hidden call, as wide as the call was long, under the fold
 * line and inset to its words. It is decoration: the tally beside it says the same in words.
 */
const traceBar = (h: H, trace: ReadonlyArray<FoldTraceSegment>) =>
  h.div
    .attr("data-testid", "fold-trace")
    .attr("aria-hidden", "true")
    .class("ms-(--space-6) mt-(--space-1) flex h-1.5 min-w-0 gap-px")
    .children(
      ...trace.map((segment) =>
        h.span
          .attr("data-trace-kind", segment.kind)
          .class("min-w-0.5 rounded-(--radius-mark)", TRACE_INK[segment.kind])
          .style({ flexGrow: String(segment.ms) })
      )
    );

/**
 * A settled turn's fold line: the chevron, how long it worked, then what the hidden work was (its
 * tally), and the turn's time at the end, with the trace bar under it when the calls' lengths are
 * known. One line: on a phone the tally truncates from the right.
 */
const foldView = (
  h: H,
  row: Extract<TimelineRow, { readonly kind: "turn-fold" }>
) =>
  frame(h, "turn-fold", "pb-(--space-2)", [
    h.div.class("flex min-w-0 items-center gap-(--space-2)").children(
      h.button
        .attr("type", "button")
        .attr("aria-expanded", row.expanded ? "true" : "false")
        .attr("data-testid", "turn-fold")
        .attr("data-scroll-anchor-ignore", "true")
        .on("click", Message.ToggledTurnFold({ turnId: row.turnId }))
        .class(
          INTERACTIVE_CLASS,
          "min-h-7 gap-(--space-1-5) text-ink-3",
          TYPE.small
        )
        .children(
          chevron(h, row.expanded),
          h.span.class("shrink-0 whitespace-nowrap").children(row.label),
          row.tally.length > 0 &&
            h.span
              .attr("data-testid", "fold-tally")
              .class("min-w-0 flex-1 truncate text-left")
              .children(
                row.tally
                  .map((part) => ` · ${String(part.count)} ${part.word}`)
                  .join("")
              ),
          time(h, row.createdAt, "ms-auto ps-(--space-2)")
        )
    ),
    row.trace.length > 0 && traceBar(h, row.trace),
  ]);

const compactionView = (
  h: H,
  row: Extract<TimelineRow, { readonly kind: "context-compaction" }>
) =>
  frame(h, "context-compaction", "pb-(--space-4)", [
    h.div
      .attr("role", "separator")
      .attr("aria-label", row.label)
      .class(
        "flex w-full items-center gap-(--space-3) py-(--space-1) text-ink-3",
        TYPE.small
      )
      .children(
        h.span.class("h-px flex-1 bg-stroke-1"),
        h.span
          .class("flex shrink-0 items-center gap-(--space-1-5)")
          .children(icon(h, Minimize2, "minimize-2", "size-3"), row.label),
        h.span.class("h-px flex-1 bg-stroke-1")
      ),
  ]);

/**
 * An input the brain wrote on its own (a wake, a subagent's question, a brief): a quiet line in
 * the notice row's frame, with its time and no copy button, never the user's bubble. A long one
 * folds as a long user message does.
 */
const brainInputView = (
  h: H,
  row: Extract<TimelineRow, { readonly kind: "brain-input" }>,
  context: RowContext
) => {
  const collapsible = shouldCollapseUserMessage(row.message.text);
  const collapsed = collapsible && !context.expanded;

  return frame(h, "brain-input", "", [
    workLogBlock(h, "standalone", false, [
      h.div
        .attr("data-testid", "brain-input")
        .class("flex flex-col gap-(--space-1)")
        .children(
          h.div
            .class(STILL_CLASS)
            .children(
              workLine(
                h,
                glyph(h, [Info, "info"], false),
                h.span
                  .class(
                    "block whitespace-pre-wrap text-ink-3",
                    collapsed &&
                      "max-h-[8rem] overflow-hidden [mask-image:linear-gradient(to_bottom,black_70%,transparent)]"
                  )
                  .children(row.message.text),
                [time(h, row.createdAt)],
                true
              )
            ),
          collapsible &&
            h.div.class("ms-(--space-6)").children(
              h.button
                .attr("type", "button")
                .attr("aria-expanded", collapsed ? "false" : "true")
                .on("click", Message.ToggledUserMessage({ rowId: row.id }))
                .class(TEXT_BUTTON_CLASS)
                .children(collapsed ? "Show more" : "Show less")
            )
        ),
    ]),
  ]);
};

const RETRY_CLASS = classNames(
  "inline-flex h-7 cursor-pointer items-center gap-(--space-1-5) rounded-(--radius-small) border border-stroke-2 bg-select-1 px-(--space-2) text-ink-1 hover:bg-select-2 [&_svg]:size-3.5",
  TYPE.small,
  WEIGHT_MEDIUM,
  HIT_TARGET,
  FOCUS_RING,
  FEEDBACK_MOTION
);

/** A failed turn: a work line in the failed tone, then Retry. */
const errorView = (
  h: H,
  row: Extract<TimelineRow, { readonly kind: "error" }>,
  context: RowContext
) => {
  const prompt = row.retryable ? context.retryPrompt : Option.none();

  return frame(h, "work", "", [
    workLogBlock(h, "standalone", row.continuesWorkLog, [
      h.section.attr("aria-label", "Activity").children(
        h.div
          .attr("data-testid", "error-row")
          .attr("role", "alert")
          .class("flex flex-col gap-(--space-1)")
          .children(
            h.div
              .class(STILL_CLASS)
              .children(
                workLine(
                  h,
                  glyph(h, [CircleAlert, "circle-alert"], true),
                  h.span
                    .class("whitespace-pre-wrap text-tone-failed")
                    .children(
                      Option.getOrElse(
                        row.entry.detail,
                        () => "The turn failed."
                      )
                    ),
                  [time(h, row.createdAt)],
                  true
                )
              ),
            Option.isSome(prompt) &&
              h.div.class("ms-(--space-6) pb-(--space-1)").children(
                h.button
                  .attr("type", "button")
                  .attr("data-testid", "retry")
                  .on(
                    "click",
                    Message.ClickedRetry({
                      threadId: context.threadId,
                      turnId: row.entry.turnId,
                      text: prompt.value.text,
                      attachments: prompt.value.attachments.map(
                        (attachment) => attachment.id
                      ),
                      skillRefs: prompt.value.skills,
                    })
                  )
                  .class(RETRY_CLASS)
                  .children(icon(h, RotateCcw, "rotate-ccw", ""), "Retry")
              )
          )
      ),
    ]),
  ]);
};

const HISTORY_LABEL: Readonly<Record<HistoryState, string>> = {
  idle: "Load earlier turns",
  loading: "Loading earlier turns...",
  failed: "Could not load earlier turns. Try again",
};

/** The history control: a hairline with its words in the middle. */
const historyView = (h: H, context: RowContext) => {
  const button = h.button
    .attr("type", "button")
    .attr("data-testid", "load-earlier")
    .attr("aria-label", HISTORY_LABEL[context.history])
    .disabled(
      context.history === "loading" || Option.isNone(context.historyCursor)
    );

  const control = Option.match(context.historyCursor, {
    onNone: () => button,
    onSome: (before) =>
      button.on(
        "click",
        Message.ClickedLoadEarlier({ threadId: context.threadId, before })
      ),
  });

  return h.div
    .class(FRAME_CLASS)
    .children(
      h.div
        .class("chat-content-lane flex flex-col pb-(--space-2)")
        .children(
          control
            .class(
              "flex w-full cursor-pointer items-center gap-(--space-3) rounded-(--radius-small) py-(--space-1-5) text-ink-3 hover:text-ink-1 disabled:cursor-default disabled:opacity-60",
              TYPE.small,
              HIT_HEIGHT,
              FOCUS_RING
            )
            .children(
              h.span
                .attr("aria-hidden", "true")
                .class("h-px flex-1 bg-stroke-1"),
              h.span.class("shrink-0").children(HISTORY_LABEL[context.history]),
              h.span
                .attr("aria-hidden", "true")
                .class("h-px flex-1 bg-stroke-1")
            )
        )
    );
};

/** One item of the transcript. */
export const rowView = (
  h: H,
  item: ListItem,
  context: RowContext
): View.Content<Message> =>
  Match.value(item).pipe(
    Match.discriminatorsExhaustive("kind")({
      history: (): View.Content<Message> => historyView(h, context),
      message: (row) =>
        row.message.role === "user"
          ? userMessageView(h, row.id, row.message, context)
          : assistantMessageView(h, row, context),
      "brain-input": (row) => brainInputView(h, row, context),
      pending: (row) =>
        userMessageView(
          h,
          row.id,
          row.message,
          context,
          Option.some(row.sent ? SENT : NOT_SENT)
        ),
      "assistant-meta": (row) =>
        frame(h, "assistant-meta", "pb-(--space-4)", [
          metaView(
            h,
            row.id,
            row.message,
            row.showAssistantCopyButton && !row.assistantCopyStreaming,
            context
          ),
        ]),
      work: (row) => workRowView(h, row, context),
      "work-toggle": (row) => toggleView(h, row),
      "work-live": (row) => liveView(h, row, context),
      thinking: (row) => thinkingView(h, row),
      working: (row) => workingView(h, row),
      "turn-fold": (row) => foldView(h, row),
      "context-compaction": (row) => compactionView(h, row),
      error: (row) => errorView(h, row, context),
      "changed-files": (row) =>
        frame(h, "changed-files", "pb-(--space-4)", [
          filesCard(h, row.id, row, context),
        ]),
      subagents: (row) =>
        frame(h, "subagents", "pb-(--space-2)", [
          Option.match(Option.all([subagentRowViews(), context.subagents]), {
            onNone: (): Child<Message> => null,
            onSome: ([views, shells]) =>
              views.group(
                h,
                row,
                shells,
                Message.ToggledWorkGroup({ groupId: row.id })
              ),
          }),
        ]),
      "parent-link": (row) =>
        frame(h, "parent-link", "pt-(--space-1) pb-(--space-2)", [
          Option.match(Option.all([subagentRowViews(), context.subagents]), {
            onNone: (): Child<Message> => null,
            onSome: ([views, shells]) => views.parentLink(h, row, shells),
          }),
        ]),
    })
  );
