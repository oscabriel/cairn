import type {
  CapturedCheckpoint,
  CheckpointTurn,
} from "@cairn/domain/aggregates/Checkpoint";
import {
  HTML_RENDER_COLUMN_WIDTH,
  htmlRenderFrameHeight,
} from "@cairn/domain/HtmlRender";
import type { HtmlRenderRef } from "@cairn/domain/HtmlRender";
import { ThreadId } from "@cairn/domain/Ids";
import type { ApprovalId, AttachmentId, BrainId } from "@cairn/domain/Ids";
import type {
  ProposedPlan,
  TodoItem,
  TodoStatus,
} from "@cairn/domain/PlanTools";
import { AttachmentRef } from "@cairn/domain/Types";
import type { ApprovalLine } from "@cairn/domain/views/ThreadDetailView";
import { Option, Schema } from "effect";
import { UiSchema } from "effect/ui";
import type { View } from "effect/ui";
import { Html } from "effect/ui/html";

import type { TimestampFormat } from "../../domain/ClientSettings.ts";
import {
  classNames,
  FOCUS_RING,
  MEASURED,
  TYPE,
  WEIGHT_MEDIUM,
} from "../../kit/Classes.ts";
import { Icon, StatusGlyph } from "../../kit/Icons.ts";
import type { IconName, StatusMark } from "../../kit/Icons.ts";
import { markOfTone, TONE_TEXT } from "../../kit/Tone.ts";
import { isPreviewable } from "../../queries/FileQueries.ts";
import type { LiveToolSlot } from "../../queries/TranscriptWire.ts";
import {
  folderTail,
  machineTitleOr,
  placeText,
} from "../machines/MachinePlace.ts";
import type { MachinePlace } from "../machines/MachinePlace.ts";
import { ANSWERED_MARK } from "./AnsweredRequest.ts";
import { changedFilesHeight } from "./changes/ChangedFilesCard.ts";
import { chatMarkdown, sentMessageMarkdown } from "./ChatMarkdown.ts";
import type {
  FileLinkActions,
  FolderImageView,
  MarkdownActions,
} from "./ChatMarkdown.ts";
import { attachmentMetaOf } from "./FilePreviewPanel.ts";
import { openBesideLabel } from "./OpenBeside.ts";
import { PanelRequest, PanelTab, RequestPanel } from "./PanelRequests.ts";
import { todoTally } from "./PlanArtifacts.ts";
import { READ_ALOUD_LABEL, READ_KEY } from "./ReadAloud.ts";
import { COPY_SKIP } from "./SelectionMarkdown.ts";
import type { ThreadLinkTarget } from "./ThreadLinks.ts";
import {
  formatElapsed,
  formatFullTimestamp,
  formatTimestamp,
} from "./TimeFormat.ts";
import { parseAnsi, toolInspector } from "./ToolInspector.ts";
import {
  humanToolName,
  TOOL_ICON,
  toolKindOf,
  toolSummary,
} from "./ToolPresentation.ts";
import type { TraceSegment } from "./ToolPresentation.ts";
import { noteBodyText, refusalOf } from "./TranscriptModel.ts";
import type {
  SubagentChild,
  SubagentNoteLine,
  TimelineRow,
  WorkingPhase,
  WorkItem,
  WorkStatus,
} from "./TranscriptModel.ts";
import type { ImageRef, UsageSummary } from "./TranscriptParse.ts";

export interface RowContext<Msg> {
  readonly brainId: BrainId;
  readonly threadId: ThreadId;
  readonly nowMs: number;
  readonly timestampFormat: TimestampFormat;
  readonly expandedItems: ReadonlySet<string>;
  readonly expandedMessages: ReadonlySet<string>;
  readonly wrapped: ReadonlySet<string>;
  readonly copied: Option.Option<string>;
  readonly activeMatch: Option.Option<string>;
  readonly linkedRequest: Option.Option<ApprovalId>;
  readonly onToggleTurn: (key: string) => Msg;
  readonly onToggleGroup: (key: string) => Msg;
  readonly onToggleItem: (key: string) => Msg;
  readonly onToggleMessage: (key: string) => Msg;
  readonly onToggleWrap: (key: string) => Msg;
  readonly onCopy: (key: string, text: string) => Msg;
  readonly onReply: Option.Option<(text: string) => Msg>;
  readonly rewind: Option.Option<RewindActions<Msg>>;
  readonly onOpenImages: (
    images: ReadonlyArray<ImageRef>,
    index: number
  ) => Msg;
  readonly onOpenUrlImage: (url: string, alt: string) => Msg;
  readonly onOpenThread: (threadId: string) => Msg;
  readonly onOpenBeside: Option.Option<
    (threadId: ThreadId, title: string) => Msg
  >;
  readonly resolveThread: (
    threadId: ThreadId
  ) => Option.Option<ThreadLinkTarget>;
  readonly onOpenAttachment: (attachmentId: AttachmentId) => Msg;
  readonly onOpenHtmlRender: (render: HtmlRenderRef) => Msg;
  readonly files: Option.Option<FileLinkActions<Msg>>;
  readonly elsewhere: Option.Option<MachinePlace>;
  readonly places: ReadonlyMap<string, MachinePlace>;
  readonly onRunInTerminal: Option.Option<(command: string) => Msg>;
  readonly onReadAloud: Option.Option<(key: string) => Msg>;
}

export interface RewindActions<Msg> {
  readonly busy: boolean;
  readonly onEditFrom: (entryId: number) => Msg;
  readonly onForkAfter: (entryId: number) => Msg;
}

export interface RowSlots<Msg, R> {
  readonly picture: (image: ImageRef, position: number) => View.Input<Msg, R>;
  readonly approval: (line: ApprovalLine) => View.Input<Msg, R>;
  readonly attachmentPicture: (attachment: AttachmentRef) => View.Input<Msg, R>;
  readonly htmlRender: (render: HtmlRenderRef) => View.Input<Msg, R>;
  readonly folderImage: FolderImageView<Msg, R>;
  readonly changedFiles: (
    turn: CheckpointTurn,
    capture: CapturedCheckpoint
  ) => View.Input<Msg, R>;
  readonly planActions: (key: string) => View.Input<Msg, R>;
  readonly attachmentPreview: (
    h: Html.H<Msg>,
    threadId: ThreadId,
    attachment: AttachmentRef
  ) => View.Input<Msg, R>;
}

export const noPlanActions = (): null => null;

export const rowSlots = <
  Msg,
  PictureR,
  ApprovalR,
  AttachmentR,
  RenderR,
  FolderImageR,
  ChangedFilesR,
  PlanActionsR = never,
  PreviewR = never,
>(
  picture: (image: ImageRef, position: number) => View.Input<Msg, PictureR>,
  approval: (line: ApprovalLine) => View.Input<Msg, ApprovalR>,
  attachmentPicture: (
    attachment: AttachmentRef
  ) => View.Input<Msg, AttachmentR>,
  htmlRender: (render: HtmlRenderRef) => View.Input<Msg, RenderR>,
  folderImage: FolderImageView<Msg, FolderImageR>,
  changedFiles: (
    turn: CheckpointTurn,
    capture: CapturedCheckpoint
  ) => View.Input<Msg, ChangedFilesR>,
  planActions: (key: string) => View.Input<Msg, PlanActionsR> = noPlanActions,
  attachmentPreview: (
    h: Html.H<Msg>,
    threadId: ThreadId,
    attachment: AttachmentRef
  ) => View.Input<Msg, PreviewR> = attachmentPreviewFrame
): RowSlots<
  Msg,
  | PictureR
  | ApprovalR
  | AttachmentR
  | RenderR
  | FolderImageR
  | ChangedFilesR
  | PlanActionsR
  | PreviewR
> => ({
  picture,
  approval,
  attachmentPicture,
  htmlRender,
  folderImage,
  changedFiles,
  planActions,
  attachmentPreview,
});

export const TALL_MESSAGE_LINES = 14;

export const TALL_MESSAGE_CHARS = 1200;

export const isTallMessage = (text: string): boolean =>
  text.length > TALL_MESSAGE_CHARS ||
  text.split("\n").length > TALL_MESSAGE_LINES;

const ROW_GAP = "pb-(--space-3)";

export const LEADING_ROW_SPACE = "pt-(--space-6)";

const QUIET_BUTTON = classNames(
  "inline-flex cursor-pointer items-center gap-1 rounded-(--radius-small) px-1.5 py-0.5 text-ink-3 hover:bg-select-1 hover:text-ink-1",
  FOCUS_RING
);

const markdownActions = <Msg, R = never>(
  context: RowContext<Msg>,
  scope: string,
  folderImage: Option.Option<FolderImageView<Msg, R>>
): MarkdownActions<Msg, R> => ({
  scope,
  copied: context.copied,
  wrapped: context.wrapped,
  onCopy: context.onCopy,
  onToggleWrap: context.onToggleWrap,
  onOpenImage: context.onOpenUrlImage,
  files: context.files,
  elsewhere: context.elsewhere,
  folderImage,
  threads: Option.some({
    brainId: context.brainId,
    resolve: context.resolveThread,
    onOpen: (threadId: ThreadId) => context.onOpenThread(threadId),
  }),
  runInTerminal: context.onRunInTerminal,
});

const noteActions = <Msg>(
  context: RowContext<Msg>,
  scope: string,
  childThreadId: string
): MarkdownActions<Msg> =>
  Option.match(Option.fromUndefinedOr(context.places.get(childThreadId)), {
    onNone: () => markdownActions<Msg>(context, scope, Option.none()),
    onSome: (place) => ({
      ...markdownActions<Msg>(context, scope, Option.none()),
      files: Option.none(),
      elsewhere: Option.some(place),
      runInTerminal: Option.none(),
    }),
  });

const copyButton = <Msg>(
  h: Html.H<Msg>,
  context: RowContext<Msg>,
  key: string,
  text: string,
  label: string
) => {
  const copied = Option.contains(context.copied, key);

  return h.button
    .attrs({
      type: "button",
      "aria-label": copied ? "Copied" : label,
      title: copied ? "Copied" : label,
      "data-copied": copied ? "true" : "false",
    })
    .class(QUIET_BUTTON, TYPE.micro)
    .on("click", context.onCopy(key, text))
    .children(Icon(h, copied ? "Check" : "Copy", "small"));
};

const timestampView = <Msg>(
  h: Html.H<Msg>,
  context: RowContext<Msg>,
  atMs: Option.Option<number>
) =>
  Option.match(atMs, {
    onNone: () => null,
    onSome: (ms) =>
      h.time
        .attrs({
          "data-slot": "message-time",
          title: formatFullTimestamp(ms),
          [COPY_SKIP]: "",
        })
        .class("text-ink-3 tabular-nums", TYPE.micro)
        .children(
          context.nowMs > 0
            ? formatTimestamp(ms, context.nowMs, context.timestampFormat)
            : formatFullTimestamp(ms)
        ),
  });

const imageThumb = <Msg, R>(
  h: Html.H<Msg>,
  context: RowContext<Msg>,
  slots: RowSlots<Msg, R>,
  images: ReadonlyArray<ImageRef>,
  index: number
) => {
  const image = images[index];

  if (image === undefined) {
    return null;
  }

  const picture = slots.picture(image, index);

  return h.button
    .key(`image:${String(image.entryId)}:${String(image.index)}`)
    .attrs({
      type: "button",
      "aria-label": `Open image ${String(index + 1)}`,
      "data-slot": "transcript-image",
    })
    .class(
      classNames(
        "size-24 cursor-zoom-in overflow-hidden rounded-(--radius-medium) border border-stroke-1 bg-surface-sunken",
        FOCUS_RING
      )
    )
    .on("click", context.onOpenImages(images, index))
    .children(picture);
};

const imageStrip = <Msg, R>(
  h: Html.H<Msg>,
  context: RowContext<Msg>,
  slots: RowSlots<Msg, R>,
  images: ReadonlyArray<ImageRef>,
  align: "start" | "end"
) =>
  images.length > 0 &&
  h.div
    .class(
      "flex flex-wrap gap-(--space-2)",
      align === "end" ? "justify-end" : "justify-start"
    )
    .children(
      images.map((_, index) => imageThumb(h, context, slots, images, index))
    );

const CHIP_BUTTON = classNames(
  "flex min-w-0 flex-1 cursor-pointer items-center gap-2 py-1.5 ps-2.5 pe-2 text-start hover:bg-select-1",
  FOCUS_RING
);

const chipBody = <Msg>(
  h: Html.H<Msg>,
  attachment: AttachmentRef,
  glyph: IconName
) => [
  h.span.class("text-ink-2").children(Icon(h, "File", "regular")),
  h.span
    .class("flex min-w-0 flex-1 flex-col")
    .children(
      h.span
        .class("truncate text-ink-1", TYPE.small, WEIGHT_MEDIUM)
        .children(attachment.name),
      h.span
        .class("text-ink-3", TYPE.micro)
        .children(attachmentMetaOf(attachment))
    ),
  h.span.class("text-ink-3").children(Icon(h, glyph, "small")),
];

export const attachmentPreviewFrame = <Msg>(
  h: Html.H<Msg>,
  _threadId: ThreadId,
  attachment: AttachmentRef
) =>
  h.span
    .attr("data-slot", "attachment-preview-frame")
    .class(CHIP_BUTTON)
    .children(chipBody(h, attachment, "Eye"));

const AttachmentPreviewMessage = UiSchema.TaggedEnum({ ClickedPreview: {} });

export const AttachmentPreviewButtonNoDeps = Html.component({
  name: "AttachmentPreviewButton",
  props: Schema.Struct({ threadId: ThreadId, attachment: AttachmentRef }),
  model: Schema.Struct({}),
  message: AttachmentPreviewMessage,
}).make({
  init: () => ({}),
  update: {
    ClickedPreview: ($) =>
      $.run(
        RequestPanel.make({
          threadId: $.props.threadId,
          request: PanelRequest.Open({
            tab: PanelTab.Attachment({ attachment: $.props.attachment }),
          }),
        })
      ),
  },
  view: (h) => {
    const { attachment } = h.props;

    return h.button
      .attrs({
        type: "button",
        "data-slot": "attachment-preview",
        "aria-label": `Preview ${attachment.name}, ${attachmentMetaOf(attachment)}`,
        title: `Preview ${attachment.name}`,
      })
      .class(CHIP_BUTTON, "rounded-s-(--radius-medium)")
      .on("click", AttachmentPreviewMessage.ClickedPreview())
      .children(chipBody(h, attachment, "Eye"));
  },
});

export const attachmentPreviewButton = <Msg>(
  h: Html.H<Msg>,
  threadId: ThreadId,
  attachment: AttachmentRef
) =>
  AttachmentPreviewButtonNoDeps(h, {
    key: `${threadId}:${attachment.id}`,
    props: { threadId, attachment },
  });

const attachmentChip = <Msg, R>(
  h: Html.H<Msg>,
  context: RowContext<Msg>,
  slots: RowSlots<Msg, R>,
  attachment: AttachmentRef
) => {
  const previewable = isPreviewable(attachment);

  return h.div
    .key(`attachment:${attachment.id}`)
    .attrs({
      "data-slot": "attachment-chip",
      "data-previewable": previewable ? "true" : "false",
    })
    .class(
      "flex max-w-full min-w-0 items-stretch overflow-hidden rounded-(--radius-medium) border border-stroke-1 bg-surface-raised sm:max-w-[18rem]"
    )
    .children(
      previewable
        ? slots.attachmentPreview(h, context.threadId, attachment)
        : h.button
            .attrs({
              type: "button",
              "data-slot": "attachment-download",
              "aria-label": `Download ${attachment.name}, ${attachmentMetaOf(attachment)}`,
              title: `Download ${attachment.name}`,
            })
            .class(CHIP_BUTTON)
            .on("click", context.onOpenAttachment(attachment.id))
            .children(chipBody(h, attachment, "ArrowDownToLine")),
      previewable &&
        h.button
          .attrs({
            type: "button",
            "data-slot": "attachment-download",
            "aria-label": `Download ${attachment.name}`,
            title: `Download ${attachment.name}`,
          })
          .class(
            classNames(
              "flex shrink-0 cursor-pointer items-center border-s border-stroke-1 px-2 text-ink-3 hover:bg-select-1 hover:text-ink-1",
              FOCUS_RING
            )
          )
          .on("click", context.onOpenAttachment(attachment.id))
          .children(Icon(h, "ArrowDownToLine", "small"))
    );
};

const attachmentChips = <Msg, R>(
  h: Html.H<Msg>,
  context: RowContext<Msg>,
  slots: RowSlots<Msg, R>,
  attachments: ReadonlyArray<AttachmentRef>
) =>
  attachments.length > 0 &&
  h.div
    .attrs({ "data-slot": "attachment-chips" })
    .class("flex max-w-[80%] flex-wrap justify-end gap-(--space-2)")
    .children(
      attachments.map((attachment) =>
        attachmentChip(h, context, slots, attachment)
      )
    );

const outboxImage = <Msg, R>(
  h: Html.H<Msg>,
  slots: RowSlots<Msg, R>,
  attachment: AttachmentRef
) =>
  h.span
    .key(`outbox-image:${attachment.id}`)
    .attrs({ "data-slot": "outbox-image" })
    .class(
      "flex size-24 overflow-hidden rounded-(--radius-medium) border border-stroke-1 bg-surface-sunken opacity-60"
    )
    .children(slots.attachmentPicture(attachment));

const foldToggle = <Msg>(
  h: Html.H<Msg>,
  context: RowContext<Msg>,
  key: string,
  expanded: boolean
) =>
  h.button
    .attrs({ type: "button", "aria-expanded": expanded ? "true" : "false" })
    .class(QUIET_BUTTON, TYPE.small)
    .on("click", context.onToggleMessage(key))
    .children(
      Icon(h, expanded ? "ChevronUp" : "ChevronDown", "small"),
      expanded ? "Show less" : "Show more"
    );

const rewindButton = <Msg>(
  h: Html.H<Msg>,
  busy: boolean,
  label: string,
  glyph: "Pencil" | "GitBranch",
  message: Msg
) =>
  h.button
    .attrs({
      type: "button",
      "aria-label": label,
      title: label,
      disabled: busy ? "" : undefined,
      "data-slot": "rewind",
    })
    .class(
      QUIET_BUTTON,
      "disabled:cursor-default disabled:opacity-50",
      TYPE.micro
    )
    .on("click", message)
    .children(Icon(h, glyph, "small"));

export const authorHeading = <Msg>(h: Html.H<Msg>, author: string) =>
  h.h3
    .attrs({
      "data-slot": "author-heading",
      "aria-label": author,
      [COPY_SKIP]: "",
    })
    .class("sr-only");

export const STEER_MARK_TEXT = "Steer";

export const STEER_MARK_TITLE = "Steered the running turn";

const userRow = <Msg, R>(
  h: Html.H<Msg>,
  row: Extract<TimelineRow, { readonly _tag: "User" }>,
  context: RowContext<Msg>,
  slots: RowSlots<Msg, R>
) => {
  const tall = isTallMessage(row.text);
  const expanded = context.expandedMessages.has(row.key);

  return h.article
    .attrs({
      "data-slot": "transcript-row",
      "data-role": "user",
      "aria-label": "You",
    })
    .class(
      "group/message flex flex-col items-end gap-(--space-1)",
      row.groupedWithNext ? "pb-(--space-1)" : ROW_GAP,
      TYPE.body
    )
    .children(
      authorHeading(h, "You"),
      row.steered &&
        h.span
          .attrs({
            "data-slot": "steer-mark",
            title: STEER_MARK_TITLE,
            [COPY_SKIP]: "",
          })
          .class(
            "me-1 inline-flex items-center gap-(--space-1) text-ink-3",
            TYPE.micro
          )
          .children(Icon(h, "CornerUpRight", "small"), STEER_MARK_TEXT),
      imageStrip(h, context, slots, row.images, "end"),
      attachmentChips(h, context, slots, row.files),
      row.text !== "" &&
        h.div
          .attr("data-slot", "user-bubble")
          .class(
            "user-markdown relative max-w-[80%] min-w-0 break-words rounded-2xl bg-select-2 px-3.5 py-2.5 text-ink-1",
            row.groupedWithPrevious && "rounded-tr-md",
            row.groupedWithNext && "rounded-br-md",
            tall && !expanded && "max-h-44 overflow-hidden fade-bottom"
          )
          .children(
            sentMessageMarkdown(
              h,
              row.text,
              markdownActions(context, row.key, Option.some(slots.folderImage)),
              false
            )
          ),
      h.div
        .attr(COPY_SKIP, "")
        .class(
          "flex items-center gap-(--space-1) opacity-0 transition-opacity group-hover/message:opacity-100 group-focus-within/message:opacity-100 pointer-coarse:opacity-100",
          tall && "opacity-100"
        )
        .children(
          tall && foldToggle(h, context, row.key, expanded),
          timestampView(h, context, row.timestampMs),
          row.text !== "" &&
            copyButton(h, context, `copy:${row.key}`, row.text, "Copy message"),
          Option.match(context.rewind, {
            onNone: () => null,
            onSome: (rewind) =>
              rewindButton(
                h,
                rewind.busy,
                "Edit from here",
                "Pencil",
                rewind.onEditFrom(row.entryId)
              ),
          })
        )
    );
};

const outboxRow = <Msg, R>(
  h: Html.H<Msg>,
  row: Extract<TimelineRow, { readonly _tag: "Outbox" }>,
  context: RowContext<Msg>,
  slots: RowSlots<Msg, R>
) =>
  h.article
    .attrs({
      "data-slot": "transcript-row",
      "data-role": "outbox",
      "data-sent": row.sent ? "true" : "false",
      "aria-label": `You, ${row.label.toLowerCase()}`,
    })
    .class("flex flex-col items-end gap-(--space-1)", ROW_GAP, TYPE.body)
    .children(
      authorHeading(h, "You"),
      row.attachments.some((attachment) => attachment.kind === "image") &&
        h.div
          .class("flex flex-wrap justify-end gap-(--space-2)")
          .children(
            row.attachments
              .filter((attachment) => attachment.kind === "image")
              .map((attachment) => outboxImage(h, slots, attachment))
          ),
      attachmentChips(
        h,
        context,
        slots,
        row.attachments.filter((attachment) => attachment.kind !== "image")
      ),
      row.text !== "" &&
        h.div
          .attr("data-slot", "user-bubble")
          .class(
            "max-w-[80%] min-w-0 whitespace-pre-wrap break-words rounded-2xl bg-select-2 px-3.5 py-2.5 text-ink-1 opacity-60"
          )
          .children(row.text),
      h.span
        .attrs({ "data-slot": "outbox-state", role: "status", [COPY_SKIP]: "" })
        .class(
          "inline-flex items-center gap-(--space-1) text-ink-3",
          TYPE.micro
        )
        .children(Icon(h, row.sent ? "Check" : "Clock", "small"), row.label)
    );

const brainInputRow = <Msg>(
  h: Html.H<Msg>,
  row: Extract<TimelineRow, { readonly _tag: "BrainInput" }>,
  context: RowContext<Msg>
) => {
  const tall = isTallMessage(row.text);
  const expanded = context.expandedMessages.has(row.key);

  return h.article
    .attrs({
      "data-slot": "transcript-row",
      "data-role": "brain_input",
      "aria-label": "Brain",
    })
    .class(ROW_GAP, TYPE.small)
    .children(
      authorHeading(h, "Brain"),
      h.div
        .class(
          "flex flex-col gap-(--space-1) rounded-(--radius-medium) bg-select-1 px-3 py-2 text-ink-2"
        )
        .children(
          h.div
            .attr(COPY_SKIP, "")
            .class("flex items-center gap-(--space-1) text-ink-3", TYPE.micro)
            .children(
              Icon(h, "Brain", "small"),
              h.span.class(WEIGHT_MEDIUM).children("Brain"),
              timestampView(h, context, row.timestampMs)
            ),
          h.p
            .class(
              "whitespace-pre-wrap break-words",
              tall && !expanded && "max-h-44 overflow-hidden fade-bottom"
            )
            .children(row.text),
          tall && h.div.children(foldToggle(h, context, row.key, expanded))
        )
    );
};

const tokensLabel = (tokens: number): string =>
  tokens >= 1000 ? `${(tokens / 1000).toFixed(1)}k` : String(tokens);

const usageLabel = (usage: UsageSummary): string => {
  const tokens = `${tokensLabel(usage.totalTokens)} tokens`;

  return usage.costTotal > 0
    ? `${tokens} · $${usage.costTotal.toFixed(usage.costTotal < 0.01 ? 4 : 2)}`
    : tokens;
};

const modelLabel = (model: string): string => model.split("/").at(-1) ?? model;

const assistantMeta = <Msg>(
  h: Html.H<Msg>,
  row: Extract<TimelineRow, { readonly _tag: "Assistant" }>,
  context: RowContext<Msg>
) =>
  h.div
    .attrs({ "data-slot": "assistant-meta", [COPY_SKIP]: "" })
    .class(
      "flex flex-wrap items-center gap-x-(--space-2) gap-y-1 text-ink-3 opacity-70 transition-opacity group-hover/message:opacity-100 group-focus-within/message:opacity-100",
      TYPE.micro
    )
    .children(
      timestampView(h, context, row.timestampMs),
      Option.match(row.model, {
        onNone: () => null,
        onSome: (model) => h.span.children(modelLabel(model)),
      }),
      Option.match(
        Option.filter(row.usage, ({ totalTokens }) => totalTokens > 0),
        {
          onNone: () => null,
          onSome: (usage) =>
            h.span.class("tabular-nums").children(usageLabel(usage)),
        }
      ),
      row.text.trim() !== "" &&
        Option.match(context.onReply, {
          onNone: () => null,
          onSome: (onReply) =>
            h.button
              .attrs({
                type: "button",
                "aria-label": "Reply to this response",
                title: "Reply to this response",
              })
              .class(QUIET_BUTTON, TYPE.micro)
              .on("click", onReply(row.text))
              .children(Icon(h, "CornerUpLeft", "small")),
        }),
      copyButton(h, context, `copy:${row.key}`, row.text, "Copy response"),
      row.text.trim() !== "" &&
        Option.match(context.onReadAloud, {
          onNone: () => null,
          onSome: (onReadAloud) =>
            h.button
              .attrs({
                type: "button",
                "aria-label": READ_ALOUD_LABEL,
                title: READ_ALOUD_LABEL,
                "data-slot": "read-aloud",
              })
              .class(QUIET_BUTTON, TYPE.micro)
              .on("click", onReadAloud(row.key))
              .children(Icon(h, "Play", "small")),
        }),
      Option.match(context.rewind, {
        onNone: () => null,
        onSome: (rewind) =>
          rewindButton(
            h,
            rewind.busy,
            "Fork from this response",
            "GitBranch",
            rewind.onForkAfter(row.entryId)
          ),
      })
    );

const STOP_BADGE: Readonly<Record<string, string>> = {
  length: "Output limit reached",
  aborted: "Stopped",
};

export const stopBadgeText = (
  stopReason: Option.Option<string>
): Option.Option<string> =>
  Option.flatMap(stopReason, (reason) =>
    Option.fromUndefinedOr(STOP_BADGE[reason])
  );

const stopBadge = <Msg>(h: Html.H<Msg>, stopReason: Option.Option<string>) =>
  Option.match(stopBadgeText(stopReason), {
    onNone: () => null,
    onSome: (text) =>
      h.span
        .attrs({ "data-slot": "stop-reason", role: "note", [COPY_SKIP]: "" })
        .class(
          "inline-flex w-fit items-center gap-1 rounded-full bg-tone-waiting-wash px-2 py-0.5 text-tone-waiting",
          TYPE.micro
        )
        .children(Icon(h, "CircleAlert", "small"), text),
  });

const assistantRow = <Msg, R>(
  h: Html.H<Msg>,
  row: Extract<TimelineRow, { readonly _tag: "Assistant" }>,
  context: RowContext<Msg>,
  slots: RowSlots<Msg, R>
) =>
  h.article
    .attrs({
      "data-slot": "transcript-row",
      "data-role": "assistant",
      "aria-label": "Assistant",
      [READ_KEY]: row.key,
    })
    .class(
      "group/message flex min-w-0 flex-col gap-(--space-1) px-0.5",
      ROW_GAP,
      TYPE.body
    )
    .children(
      authorHeading(h, "Assistant"),
      row.text !== "" &&
        chatMarkdown(
          h,
          row.text,
          markdownActions(context, row.key, Option.some(slots.folderImage)),
          false
        ),
      Option.match(row.errorMessage, {
        onNone: () => null,
        onSome: (message) =>
          h.p
            .attr("role", "note")
            .class(
              "flex items-start gap-(--space-1) rounded-(--radius-small) bg-tone-failed-wash px-2 py-1.5 text-tone-failed",
              TYPE.small
            )
            .children(
              Icon(h, "OctagonAlert", "small"),
              h.span.children(message)
            ),
      }),
      stopBadge(h, row.stopReason),
      row.truncated &&
        h.span
          .attr(COPY_SKIP, "")
          .class("text-ink-3", TYPE.micro)
          .children("Shortened for the screen."),
      row.isTerminal && assistantMeta(h, row, context)
    );

const WORKING_LABEL: Readonly<Record<WorkingPhase, string>> = {
  working: "Working",
  preparing: "Preparing",
  compacting: "Compacting context",
  retrying: "Retrying",
  stopping: "Stopping",
};

const workingLabel = (
  row: Extract<TimelineRow, { readonly _tag: "WorkingHeader" }>
): string =>
  Option.match(row.retry, {
    onNone: () => WORKING_LABEL[row.phase],
    onSome: ({ attempt, maxAttempts }) =>
      row.phase === "stopping"
        ? WORKING_LABEL.stopping
        : `${WORKING_LABEL.retrying}, attempt ${String(attempt)} of ${String(maxAttempts)}`,
  });

const workingHeaderRow = <Msg>(
  h: Html.H<Msg>,
  row: Extract<TimelineRow, { readonly _tag: "WorkingHeader" }>,
  context: RowContext<Msg>
) => {
  const elapsed = Option.filter(
    Option.map(row.startedAtMs, (startedAt) => context.nowMs - startedAt),
    (ms) => context.nowMs > 0 && ms >= 0
  );

  return h.div
    .attrs({ "data-slot": "working-header", role: "status" })
    .class(
      "flex items-center gap-(--space-2) pb-(--space-2) text-ink-2",
      TYPE.small
    )
    .children(
      h.span.class("shimmer", WEIGHT_MEDIUM).children(workingLabel(row)),
      Option.match(elapsed, {
        onNone: () => null,
        onSome: (ms) =>
          h.span
            .class("text-ink-3 tabular-nums")
            .children(`for ${formatElapsed(ms)}`),
      })
    );
};

const TRACE_CLASS: Readonly<Record<TraceSegment["kind"], string>> = {
  read: "bg-trace-read",
  edit: "bg-trace-edit",
  command: "bg-trace-command",
  search: "bg-trace-search",
  web: "bg-trace-web",
  agent: "bg-trace-agent",
  code: "bg-trace-code",
  tool: "bg-trace-tool",
  thinking: "bg-trace-thinking",
};

const traceBar = <Msg>(h: Html.H<Msg>, segments: ReadonlyArray<TraceSegment>) =>
  segments.length > 1 &&
  h.span
    .attrs({ "data-slot": "trace-bar", "aria-hidden": "true" })
    .class(
      "ms-7 me-1.5 flex h-1 max-w-80 gap-px overflow-hidden rounded-full bg-select-1"
    )
    .children(
      segments.map((segment, index) =>
        h.span
          .key(String(index))
          .attr("data-kind", segment.kind)
          .class("h-full min-w-0.5", TRACE_CLASS[segment.kind])
          .style({ width: `${(segment.share * 100).toFixed(2)}%` })
      )
    );

const failureBadge = <Msg>(h: Html.H<Msg>, failures: number) =>
  failures > 0 &&
  h.span
    .attr("data-slot", "failure-count")
    .class(
      "inline-flex shrink-0 items-center gap-0.5 whitespace-nowrap rounded-full bg-tone-failed-wash px-1.5 text-tone-failed tabular-nums",
      TYPE.micro
    )
    .children(
      Icon(h, "CircleX", "small"),
      failures === 1 ? "1 failed" : `${String(failures)} failed`
    );

const countBadge = <Msg>(
  h: Html.H<Msg>,
  word: "declined" | "unknown",
  count: number
) =>
  count > 0 &&
  h.span
    .attr("data-slot", `${word}-count`)
    .class(
      "inline-flex shrink-0 items-center whitespace-nowrap rounded-full bg-select-2 px-1.5 text-ink-2 tabular-nums",
      TYPE.micro
    )
    .children(`${String(count)} ${word}`);

const refusalLines = <Msg>(h: Html.H<Msg>, refusals: ReadonlyArray<string>) =>
  refusals.map((text) =>
    h.p
      .key(text)
      .attrs({ "data-slot": "refusal", "data-findable": "true" })
      .class("ps-7 pe-2 pb-1 text-ink-2 [overflow-wrap:anywhere]", TYPE.small)
      .children(text)
  );

const turnFoldRow = <Msg>(
  h: Html.H<Msg>,
  row: Extract<TimelineRow, { readonly _tag: "TurnFold" }>,
  context: RowContext<Msg>
) =>
  h.div.class("flex flex-col gap-1", ROW_GAP).children(
    h.button
      .attrs({
        type: "button",
        "data-slot": "turn-fold",
        "aria-expanded": row.expanded ? "true" : "false",
        "data-stopped": row.stopped ? "true" : "false",
      })
      .class(
        classNames(
          "flex w-full min-w-0 cursor-pointer items-center gap-(--space-2) rounded-(--radius-small) px-1.5 py-1 text-start text-ink-3 hover:bg-select-1 hover:text-ink-1",
          FOCUS_RING
        ),
        TYPE.small
      )
      .on("click", context.onToggleTurn(row.foldKey))
      .attr("data-findable", "true")
      .children(
        Icon(h, row.expanded ? "ChevronDown" : "ChevronRight", "small"),
        h.span.class("min-w-0 truncate").children(row.label),
        failureBadge(h, row.failures),
        countBadge(h, "unknown", row.unknown),
        countBadge(h, "declined", row.declined)
      ),
    !row.expanded && refusalLines(h, row.refusals),
    traceBar(h, row.segments)
  );

const STATUS_MARK: Readonly<Record<WorkStatus, StatusMark>> = {
  pending: "todo",
  running: "busy",
  waiting: "needs",
  done: "done",
  failed: "failed",
  declined: "idle",
  unanswered: "idle",
  ended: "idle",
  stopped: "idle",
};

const diffStatView = <Msg>(h: Html.H<Msg>, item: WorkItem) =>
  Option.match(item.diffStat, {
    onNone: () => null,
    onSome: ({ additions, deletions }) =>
      h.span
        .class("shrink-0 tabular-nums", MEASURED, TYPE.micro)
        .children(
          h.span.class("text-diff-added").children(`+${String(additions)}`),
          " ",
          h.span.class("text-diff-removed").children(`−${String(deletions)}`)
        ),
  });

const durationView = <Msg>(h: Html.H<Msg>, item: WorkItem) =>
  Option.match(item.durationMs, {
    onNone: () => null,
    onSome: (ms) =>
      ms >= 1000 &&
      h.span
        .class("shrink-0 text-ink-3 tabular-nums", TYPE.micro)
        .children(formatElapsed(ms)),
  });

const hasDetail = (item: WorkItem): boolean =>
  Option.isSome(item.tool) || Option.isSome(item.thinking);

const workDetail = <Msg>(
  h: Html.H<Msg>,
  item: WorkItem,
  context: RowContext<Msg>
) =>
  Option.match(item.thinking, {
    onSome: (text) =>
      h.div
        .attr("data-slot", "reasoning-trace")
        .class(
          "ms-5 max-h-96 overflow-y-auto overscroll-contain border-s border-stroke-1 ps-3 text-ink-3",
          TYPE.small
        )
        .children(
          chatMarkdown(
            h,
            text,
            markdownActions(context, item.key, Option.none()),
            false
          )
        ),
    onNone: () =>
      h.div.class("ms-5").children(
        toolInspector(h, item, {
          copied: context.copied,
          onCopy: context.onCopy,
        })
      ),
  });

const workLine = <Msg>(
  h: Html.H<Msg>,
  item: WorkItem,
  context: RowContext<Msg>
) => {
  const expanded = context.expandedItems.has(item.key);
  const expandable = hasDetail(item);
  const ariaExpanded = expanded ? "true" : "false";
  const icon =
    item.status === "running" ||
    item.status === "waiting" ||
    item.status === "failed"
      ? StatusGlyph(h, STATUS_MARK[item.status], "small")
      : Icon(h, TOOL_ICON[item.kind], "small");

  return h.div
    .key(item.key)
    .attrs({
      "data-slot": "work-item",
      "data-kind": item.kind,
      "data-status": item.status,
    })
    .class("flex min-w-0 flex-col gap-(--space-1)")
    .children(
      h.button
        .attrs({
          type: "button",
          "aria-expanded": expandable ? ariaExpanded : undefined,
        })
        .disabled(!expandable)
        .attr("data-findable", "true")
        .class(
          classNames(
            "flex w-full min-w-0 items-center gap-(--space-2) rounded-(--radius-small) px-1.5 py-1 text-start text-ink-2 enabled:cursor-pointer enabled:hover:bg-select-1 enabled:hover:text-ink-1",
            FOCUS_RING
          ),
          item.status === "failed" && "text-tone-failed",
          item.status === "waiting" && "text-tone-waiting",
          TYPE.small
        )
        .on("click", context.onToggleItem(item.key))
        .children(
          icon,
          h.span
            .class(
              "min-w-0 flex-1 truncate",
              item.status === "running" && "shimmer"
            )
            .children(item.summary),
          diffStatView(h, item),
          durationView(h, item)
        ),
      !expanded && refusalLines(h, Option.toArray(refusalOf(item))),
      expanded && expandable && workDetail(h, item, context)
    );
};

const workGroupRow = <Msg>(
  h: Html.H<Msg>,
  row: Extract<TimelineRow, { readonly _tag: "WorkGroup" }>,
  context: RowContext<Msg>
) =>
  h.div.class(ROW_GAP).children(
    h.section
      .attrs({ "data-slot": "work-group", "aria-label": row.label })
      .class(
        "flex flex-col rounded-(--radius-medium) border border-stroke-1 bg-surface-raised"
      )
      .children(
        h.button
          .attrs({
            type: "button",
            "aria-expanded": row.expanded ? "true" : "false",
            "data-findable": "true",
          })
          .class(
            classNames(
              "flex w-full min-w-0 cursor-pointer items-center gap-(--space-2) rounded-(--radius-medium) px-2.5 py-1.5 text-start text-ink-2 hover:text-ink-1",
              FOCUS_RING
            ),
            TYPE.small
          )
          .on("click", context.onToggleGroup(row.key))
          .children(
            row.running
              ? StatusGlyph(h, "busy", "small")
              : Icon(h, "ListTree", "small"),
            h.span.class("min-w-0 truncate", WEIGHT_MEDIUM).children(row.label),
            !row.expanded &&
              h.span
                .class(
                  "min-w-0 flex-1 truncate text-ink-3",
                  row.running && "shimmer"
                )
                .children(row.latest),
            failureBadge(h, row.failures),
            countBadge(h, "unknown", row.unknown),
            countBadge(h, "declined", row.declined),
            h.span
              .class("ms-auto shrink-0")
              .children(
                Icon(h, row.expanded ? "ChevronUp" : "ChevronDown", "small")
              )
          ),
        !row.expanded && refusalLines(h, row.refusals),
        row.expanded &&
          h.div
            .attr("data-slot", "work-group-items")
            .class(
              "flex max-h-72 flex-col gap-0.5 overflow-y-auto border-t border-stroke-1 p-1"
            )
            .children(row.items.map((item) => workLine(h, item, context)))
      )
  );

const workItemRow = <Msg>(
  h: Html.H<Msg>,
  row: Extract<TimelineRow, { readonly _tag: "WorkItem" }>,
  context: RowContext<Msg>
) => h.div.class("pb-(--space-2)").children(workLine(h, row.item, context));

const viewedImagesRow = <Msg, R>(
  h: Html.H<Msg>,
  row: Extract<TimelineRow, { readonly _tag: "ViewedImages" }>,
  context: RowContext<Msg>,
  slots: RowSlots<Msg, R>
) =>
  h.div
    .attr("data-slot", "viewed-images")
    .class(ROW_GAP)
    .children(imageStrip(h, context, slots, row.images, "start"));

const htmlRenderRow = <Msg, R>(
  h: Html.H<Msg>,
  row: Extract<TimelineRow, { readonly _tag: "HtmlRender" }>,
  context: RowContext<Msg>,
  slots: RowSlots<Msg, R>
) =>
  h.div
    .attr("data-slot", "html-render-row")
    .class(ROW_GAP)
    .children(
      slots.htmlRender(row.render),
      h.div.class("flex min-w-0 items-center pt-(--space-1)").children(
        h.button
          .attrs({
            type: "button",
            "data-slot": "html-render-expand",
            title: "Open full screen",
            "aria-label": `Open ${row.render.title} full screen`,
          })
          .class(classNames(QUIET_BUTTON, "min-w-0", TYPE.small))
          .on("click", context.onOpenHtmlRender(row.render))
          .children(
            Icon(h, "Maximize2", "small"),
            h.span.class("truncate").children(row.render.title)
          )
      )
    );

const proposedPlanCard = <Msg, R>(
  h: Html.H<Msg>,
  key: string,
  plan: ProposedPlan,
  actionable: boolean,
  context: RowContext<Msg>,
  slots: RowSlots<Msg, R>
) => {
  const title = plan.title.trim();
  const tall = isTallMessage(plan.markdown);
  const expanded = context.expandedMessages.has(key);
  const copyKey = `copy:${key}`;
  const copied = Option.contains(context.copied, copyKey);

  return h.section
    .attrs({
      "data-slot": "proposed-plan",
      "aria-label": `Proposed plan: ${title}`,
    })
    .class(
      "flex min-w-0 flex-col gap-(--space-3) rounded-(--radius-medium) border border-stroke-1 p-(--space-4)",
      TYPE.body
    )
    .children(
      h.div
        .class("flex min-w-0 items-center gap-(--space-2)")
        .children(
          h.span
            .class(
              "shrink-0 rounded-full bg-select-2 px-2 py-0.5 text-ink-2",
              TYPE.micro,
              WEIGHT_MEDIUM
            )
            .children("Plan"),
          h.h3
            .attr("title", title)
            .class("min-w-0 flex-1 truncate text-ink-1", WEIGHT_MEDIUM)
            .children(title)
        ),
      h.div
        .attr("data-slot", "proposed-plan-body")
        .class(
          "min-w-0 break-words",
          tall && !expanded && "max-h-96 overflow-hidden fade-bottom"
        )
        .children(
          chatMarkdown(
            h,
            plan.markdown,
            markdownActions(context, key, Option.some(slots.folderImage)),
            false
          )
        ),
      h.div
        .attr("data-slot", "proposed-plan-actions")
        .class("flex min-w-0 flex-wrap items-center gap-(--space-2)")
        .children(
          tall && foldToggle(h, context, key, expanded),
          h.button
            .attrs({
              type: "button",
              "data-slot": "proposed-plan-copy",
              "data-copied": copied ? "true" : "false",
            })
            .class(QUIET_BUTTON, TYPE.small)
            .on("click", context.onCopy(copyKey, plan.markdown))
            .children(
              Icon(h, copied ? "Check" : "Copy", "small"),
              copied ? "Copied" : "Copy"
            ),
          actionable && slots.planActions(key)
        )
    );
};

const TODO_LOOK: Readonly<
  Record<TodoStatus, { readonly mark: StatusMark; readonly word: string }>
> = {
  pending: { mark: "todo", word: "pending" },
  in_progress: { mark: "busy", word: "in progress" },
  completed: { mark: "done", word: "completed" },
};

const TODO_TEXT: Readonly<Record<TodoStatus, string>> = {
  pending: "text-ink-2",
  in_progress: "text-ink-1",
  completed: "text-ink-3 line-through",
};

export const todoChecklist = <Msg>(
  h: Html.H<Msg>,
  items: ReadonlyArray<TodoItem>
) =>
  h.ol
    .attr("aria-label", "Steps")
    .class("flex min-w-0 flex-col gap-1")
    .children(
      items.map((item, index) =>
        h.li
          .key(`${String(index)}:${item.content}`)
          .attrs({ "data-slot": "todo-step", "data-status": item.status })
          .class("flex min-w-0 items-start gap-(--space-2)")
          .children(
            StatusGlyph(h, TODO_LOOK[item.status].mark, "small"),
            h.span
              .class("min-w-0 break-words", TODO_TEXT[item.status])
              .children(item.content.trim()),
            h.span.class("sr-only").children(`, ${TODO_LOOK[item.status].word}`)
          )
      )
    );

const todoListCard = <Msg>(h: Html.H<Msg>, items: ReadonlyArray<TodoItem>) =>
  h.section
    .attrs({ "data-slot": "todo-list", "aria-label": "Todo list" })
    .class(
      "flex min-w-0 flex-col gap-(--space-2) rounded-(--radius-medium) bg-select-1 px-3 py-2",
      TYPE.small
    )
    .children(
      h.p
        .class("flex min-w-0 items-center gap-(--space-1) text-ink-2")
        .children(
          Icon(h, "SquareCheck", "small"),
          h.span
            .class("min-w-0 truncate", WEIGHT_MEDIUM)
            .children(todoTally(items))
        ),
      todoChecklist(h, items)
    );

const planArtifactRow = <Msg, R>(
  h: Html.H<Msg>,
  row: Extract<TimelineRow, { readonly _tag: "PlanArtifact" }>,
  context: RowContext<Msg>,
  slots: RowSlots<Msg, R>
) =>
  h.div
    .attr("data-slot", "plan-artifact-row")
    .class(ROW_GAP)
    .children(
      row.artifact._tag === "ProposedPlan"
        ? proposedPlanCard(
            h,
            row.key,
            row.artifact.plan,
            row.actionable,
            context,
            slots
          )
        : todoListCard(h, row.artifact.items)
    );

const TAIL_LINES = 12;

const tailOf = (text: string): string =>
  text.split("\n").slice(-TAIL_LINES).join("\n");

const ArgsJson = Schema.fromJsonString(Schema.Json);

const decodeArgs = Schema.decodeUnknownOption(ArgsJson);

export const decodedArgsSummary = (slot: LiveToolSlot): Option.Option<string> =>
  Option.map(decodeArgs(slot.argsPreview), (args) =>
    toolSummary(slot.name, args, Option.none(), true)
  );

export const liveArgsSummary = (slot: LiveToolSlot): string =>
  Option.getOrElse(decodedArgsSummary(slot), () => slot.argsPreview);

const ansiOutput = <Msg>(h: Html.H<Msg>, text: string) =>
  parseAnsi(text).map((segment) =>
    segment.classes.length === 0
      ? segment.text
      : h.span.class(segment.classes.join(" ")).children(segment.text)
  );

const liveToolLine = <Msg>(
  h: Html.H<Msg>,
  slot: LiveToolSlot,
  output: Option.Option<string>
) => {
  const running = slot.status === "running" || slot.status === "pending";

  return h.div
    .key(slot.callId)
    .attrs({ "data-slot": "live-tool", "data-status": slot.status })
    .class("flex min-w-0 flex-col gap-(--space-1)")
    .children(
      h.div
        .class(
          "flex min-w-0 items-center gap-(--space-2) px-1.5 py-1 text-ink-2",
          TYPE.small
        )
        .children(
          running
            ? StatusGlyph(h, "busy", "small")
            : Icon(h, TOOL_ICON[toolKindOf(slot.name)], "small"),
          h.span
            .class("min-w-0 truncate", WEIGHT_MEDIUM, running && "shimmer")
            .children(liveArgsSummary(slot) || humanToolName(slot.name))
        ),
      Option.match(
        Option.filter(output, (text) => text !== ""),
        {
          onNone: () => null,
          onSome: (text) =>
            h.pre
              .class(
                "tool-output ms-5 max-h-40 overflow-auto rounded-(--radius-small) p-(--space-2)",
                TYPE.micro
              )
              .children(ansiOutput(h, tailOf(text))),
        }
      )
    );
};

const liveWorkRow = <Msg>(
  h: Html.H<Msg>,
  row: Extract<TimelineRow, { readonly _tag: "LiveWork" }>,
  context: RowContext<Msg>
) => {
  const slotted = new Set(row.tools.map((slot) => slot.callId));
  const orphanOutput = Object.entries(row.toolOutput).filter(
    ([callId]) => !slotted.has(callId)
  );

  return h.div
    .attr("data-slot", "live-work")
    .class("flex flex-col gap-(--space-1)", ROW_GAP)
    .children(
      row.thinking !== "" &&
        h.div
          .attr("data-slot", "live-thinking")
          .class("flex flex-col gap-(--space-1) px-1.5", TYPE.small)
          .children(
            h.span
              .class("flex items-center gap-(--space-2) text-ink-2")
              .children(
                Icon(h, "Lightbulb", "small"),
                h.span.class("shimmer", WEIGHT_MEDIUM).children("Thinking")
              ),
            h.div
              .attr("data-slot", "live-thinking-text")
              .class(
                "ms-5 flex max-h-96 flex-col-reverse overflow-y-auto overscroll-contain text-ink-3"
              )
              .children(
                h.div.children(
                  chatMarkdown(
                    h,
                    row.thinking,
                    markdownActions(context, "live-thinking", Option.none()),
                    true
                  )
                )
              )
          ),
      row.tools.map((slot) =>
        liveToolLine(
          h,
          slot,
          Option.fromUndefinedOr(row.toolOutput[slot.callId])
        )
      ),
      orphanOutput.map(([callId, chunk]) =>
        h.pre
          .key(callId)
          .class(
            "tool-output max-h-40 overflow-auto rounded-(--radius-small) p-(--space-2)",
            TYPE.micro
          )
          .children(ansiOutput(h, tailOf(chunk)))
      )
    );
};

const liveAssistantRow = <Msg, R>(
  h: Html.H<Msg>,
  row: Extract<TimelineRow, { readonly _tag: "LiveAssistant" }>,
  context: RowContext<Msg>,
  slots: RowSlots<Msg, R>
) =>
  h.article
    .attrs({
      "data-slot": "live-row",
      "aria-label": "Assistant is writing",
    })
    .class("flex min-w-0 flex-col px-0.5 text-ink-1", ROW_GAP, TYPE.body)
    .children(
      authorHeading(h, "Assistant"),
      chatMarkdown(
        h,
        row.text,
        markdownActions(context, "live", Option.some(slots.folderImage)),
        true
      )
    );

const subagentLine = <Msg>(
  h: Html.H<Msg>,
  child: SubagentChild,
  context: RowContext<Msg>
) => {
  const place = Option.fromUndefinedOr(context.places.get(child.threadId));

  return h.div
    .key(child.threadId)
    .class("flex w-full min-w-0 items-center gap-0.5")
    .children(
      h.button
        .attrs({
          type: "button",
          "data-slot": "subagent-row",
          "data-tone": child.tone,
          "data-findable": "true",
        })
        .class(
          classNames(
            "flex min-w-0 flex-1 cursor-pointer items-center gap-(--space-2) rounded-(--radius-small) px-2 py-1 text-start text-ink-2 hover:bg-select-1 hover:text-ink-1",
            FOCUS_RING
          ),
          TYPE.small
        )
        .on("click", context.onOpenThread(child.threadId))
        .children(
          StatusGlyph(h, markOfTone(child.tone), "small"),
          h.span.class("min-w-0 flex-1 truncate").children(child.title),
          Option.isSome(place) &&
            h.span
              .attrs({
                "data-slot": "subagent-place",
                title: placeText(place.value),
              })
              .class("max-w-[35%] shrink-0 truncate text-ink-3", TYPE.micro)
              .children(`on ${place.value.title}`),
          Option.match(
            Option.flatMap(place, ({ folder }) => folder),
            {
              onNone: () => null,
              onSome: (folder) =>
                h.span
                  .attrs({ "data-slot": "subagent-folder", title: folder })
                  .class(
                    "hidden max-w-[35%] shrink-0 truncate font-(family-name:--font-code) text-ink-3 sm:inline",
                    TYPE.micro
                  )
                  .children(folderTail(folder)),
            }
          ),
          h.span
            .attr("data-slot", "subagent-state")
            .class("shrink-0", TONE_TEXT[child.tone], TYPE.micro)
            .children(child.word),
          Icon(h, "ChevronRight", "small")
        ),
      Option.match(context.onOpenBeside, {
        onNone: () => null,
        onSome: (onOpen) =>
          h.button
            .attrs({
              type: "button",
              "aria-label": openBesideLabel(child.title),
              title: openBesideLabel(child.title),
              "data-slot": "subagent-beside",
            })
            .class(
              classNames(
                "flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-(--radius-small) text-ink-3 hover:bg-select-1 hover:text-ink-1",
                FOCUS_RING
              )
            )
            .on("click", onOpen(ThreadId.make(child.threadId), child.title))
            .children(Icon(h, "PanelRight", "small")),
      })
    );
};

const subagentsRow = <Msg>(
  h: Html.H<Msg>,
  row: Extract<TimelineRow, { readonly _tag: "Subagents" }>,
  context: RowContext<Msg>
) => {
  const [only] = row.children;

  if (row.children.length === 1 && only !== undefined) {
    return h.div
      .class(ROW_GAP)
      .children(
        h.section
          .attrs({ "data-slot": "subagents", "aria-label": "Subagent" })
          .children(subagentLine(h, only, context))
      );
  }

  return h.div.class(ROW_GAP).children(
    h.section
      .attrs({ "data-slot": "subagents", "aria-label": "Subagents" })
      .class(
        "flex flex-col gap-0.5 rounded-(--radius-medium) border border-stroke-1 bg-surface-raised p-1"
      )
      .children(
        h.button
          .attrs({
            type: "button",
            "aria-expanded": row.expanded ? "true" : "false",
            "data-slot": "subagent-tally",
            "data-findable": "true",
          })
          .class(
            classNames(
              "flex w-full min-w-0 cursor-pointer items-center gap-(--space-1) rounded-(--radius-small) px-2 py-1 text-start text-ink-3 hover:text-ink-1",
              FOCUS_RING
            ),
            TYPE.micro,
            WEIGHT_MEDIUM
          )
          .on("click", context.onToggleGroup(row.key))
          .children(
            Icon(h, "Bot", "small"),
            h.span.class("min-w-0 flex-1 truncate").children(row.label),
            Icon(h, row.expanded ? "ChevronUp" : "ChevronDown", "small")
          ),
        row.expanded &&
          row.children.map((child) => subagentLine(h, child, context))
      )
  );
};

type DividerLine = Extract<TimelineRow, { readonly _tag: "Divider" }>;

export const COMPACTION_FAILED_TEXT = "Context compaction failed";

export const dividerText = (row: DividerLine): string => {
  if (row.kind === "model") {
    return row.text;
  }

  if (row.kind === "reset") {
    return "Reset";
  }

  if (Option.isSome(row.failure)) {
    return COMPACTION_FAILED_TEXT;
  }

  return Option.match(row.tokens, {
    onNone: () => "Context compacted",
    onSome: ({ after, before }) =>
      `Context compacted ${tokensLabel(before)} → ${tokensLabel(after)} tokens`,
  });
};

const DIVIDER_GLYPHS: Readonly<
  Record<DividerLine["kind"], Option.Option<IconName>>
> = {
  compaction: Option.some("Minimize2"),
  reset: Option.none(),
  model: Option.none(),
};

const dividerRow = <Msg>(h: Html.H<Msg>, row: DividerLine) => {
  const failed = Option.isSome(row.failure);
  const glyph = failed
    ? Option.some<IconName>("CircleAlert")
    : DIVIDER_GLYPHS[row.kind];

  return h.div
    .attrs({
      "data-slot": "transcript-divider",
      "data-kind": row.kind,
      "data-failed": failed ? "true" : undefined,
      role: "separator",
    })
    .class(
      "flex items-center gap-(--space-3) py-(--space-2)",
      failed ? "text-tone-failed" : "text-ink-3",
      ROW_GAP,
      TYPE.micro
    )
    .children(
      h.span.class("h-px flex-1 bg-stroke-1"),
      h.span
        .class(
          "flex min-w-0 max-w-[80%] items-center gap-(--space-1) tabular-nums"
        )
        .children(
          Option.match(glyph, {
            onNone: () => null,
            onSome: (name) => Icon(h, name, "small"),
          }),
          h.span.class("shrink-0").children(dividerText(row)),
          Option.match(row.failure, {
            onNone: () => null,
            onSome: (failure) =>
              h.span
                .attrs({ "data-slot": "divider-detail", title: failure })
                .class("min-w-0 truncate opacity-80")
                .children(`· ${failure}`),
          })
        ),
      h.span.class("h-px flex-1 bg-stroke-1")
    );
};

export const VISIT_LINE_TEXT = "New since your last visit";

const visitLineRow = <Msg>(h: Html.H<Msg>) =>
  h.div
    .attrs({ "data-slot": "visit-line", role: "separator" })
    .class(
      "flex items-center gap-(--space-3) py-(--space-2) text-accent-text",
      ROW_GAP,
      TYPE.micro
    )
    .children(
      h.span.class("h-px flex-1 bg-accent-fill"),
      h.span.class("shrink-0").children(VISIT_LINE_TEXT),
      h.span.class("h-px flex-1 bg-accent-fill")
    );

const noticeRow = <Msg>(
  h: Html.H<Msg>,
  row: Extract<TimelineRow, { readonly _tag: "Notice" }>
) =>
  h.div
    .attrs({ "data-slot": "transcript-notice", "data-kind": row.kind })
    .class(ROW_GAP, TYPE.small)
    .children(
      h.p
        .class(
          "flex items-start gap-(--space-2) whitespace-pre-wrap break-words",
          row.kind === "notice"
            ? "rounded-(--radius-small) bg-tone-waiting-wash px-3 py-1.5 text-ink-2"
            : "px-3 py-1 text-ink-3"
        )
        .children(
          Icon(h, row.kind === "notice" ? "Info" : "MessageCircle", "small"),
          h.span.class("min-w-0").children(row.text)
        )
    );

const NOTE_ICON: Readonly<Record<SubagentNoteLine["kind"], IconName>> = {
  correction: "Info",
  question: "MessageCircle",
  settlement: "Bot",
};

const noteMachine = <Msg>(
  note: SubagentNoteLine,
  context: RowContext<Msg>
): Option.Option<string> =>
  Option.map(note.hand, (hand) => {
    const place = context.places.get(note.childThreadId);

    return place === undefined || place.title === hand
      ? machineTitleOr(hand, note.handTitle)
      : place.title;
  });

const subagentNoteRow = <Msg>(
  h: Html.H<Msg>,
  row: Extract<TimelineRow, { readonly _tag: "SubagentNote" }>,
  context: RowContext<Msg>
) => {
  const { note } = row;
  const tall = isTallMessage(noteBodyText(note));
  const expanded = context.expandedMessages.has(row.key);
  const corrects = note.kind === "correction";

  return h.div
    .attrs({
      "data-slot": "subagent-note",
      "data-kind": note.kind,
      "data-tone": note.tone,
    })
    .class(ROW_GAP, TYPE.small)
    .children(
      authorHeading(
        h,
        corrects ? `Correction: ${note.title}` : `Subagent ${note.title}`
      ),
      h.div
        .class(
          "flex items-start gap-(--space-2) px-3 text-ink-3",
          corrects
            ? "rounded-(--radius-medium) border border-stroke-1 bg-surface-raised py-2"
            : "py-1"
        )
        .children(
          h.span
            .class("flex h-5 shrink-0 items-center")
            .children(Icon(h, NOTE_ICON[note.kind], "small")),
          h.div.class("flex min-w-0 flex-1 flex-col gap-(--space-1)").children(
            h.p
              .attr("data-slot", "subagent-note-head")
              .class("flex min-w-0 flex-wrap items-baseline gap-x-(--space-1)")
              .children(
                corrects &&
                  h.span
                    .attr("data-slot", "subagent-note-label")
                    .class("text-ink-1", WEIGHT_MEDIUM)
                    .children("Correction:"),
                h.button
                  .attrs({ type: "button", "data-findable": "true" })
                  .class(
                    classNames(
                      "min-w-0 max-w-full cursor-pointer truncate rounded-(--radius-small) text-start text-ink-2 hover:text-ink-1 hover:underline",
                      FOCUS_RING
                    ),
                    WEIGHT_MEDIUM
                  )
                  .on("click", context.onOpenThread(note.childThreadId))
                  .children(note.title),
                Option.match(noteMachine(note, context), {
                  onNone: () => null,
                  onSome: (machine) => h.span.children(`on ${machine}`),
                }),
                h.span
                  .attr("data-slot", "subagent-note-word")
                  .class(TONE_TEXT[note.tone])
                  .children(note.word),
                note.facts.length > 0 &&
                  h.span
                    .attr("data-slot", "subagent-note-facts")
                    .children(`· ${note.facts.join(" · ")}`)
              ),
            note.body.length > 0 &&
              h.div
                .attr("data-slot", "subagent-note-body")
                .class(
                  "flex min-w-0 flex-col gap-(--space-2) break-words",
                  tall && !expanded && "max-h-44 overflow-hidden fade-bottom"
                )
                .children(
                  note.body.map((part) =>
                    part.format === "markdown"
                      ? chatMarkdown(
                          h,
                          part.text,
                          noteActions(context, row.key, note.childThreadId),
                          false
                        )
                      : h.p.class("whitespace-pre-wrap").children(part.text)
                  )
                ),
            tall && h.div.children(foldToggle(h, context, row.key, expanded))
          )
        )
    );
};

const isLinked = <Msg>(
  context: RowContext<Msg>,
  approvalId: ApprovalId
): boolean => Option.contains(context.linkedRequest, approvalId);

const approvalRow = <Msg, R>(
  h: Html.H<Msg>,
  row: Extract<TimelineRow, { readonly _tag: "Approval" }>,
  context: RowContext<Msg>,
  slots: RowSlots<Msg, R>
) => {
  const { approvalId } = row.line;
  const linked = isLinked(context, approvalId);

  return h.div.class(ROW_GAP).children(
    h.div
      .attrs({
        "data-linked-request": linked ? approvalId : undefined,
        role: linked ? "group" : undefined,
        "aria-label": linked ? "The request you opened" : undefined,
        tabindex: linked ? "-1" : undefined,
      })
      .class(
        "rounded-(--radius-medium)",
        linked &&
          "outline-2 outline-solid outline-offset-2 outline-tone-waiting"
      )
      .children(slots.approval(row.line))
  );
};

const answeredRequestRow = <Msg>(
  h: Html.H<Msg>,
  row: Extract<TimelineRow, { readonly _tag: "AnsweredRequest" }>
) => {
  const { summary } = row;

  return h.div
    .attrs({
      "data-slot": "answered-request",
      "data-kind": row.line.approval.kind,
      "data-outcome": summary.outcome,
      role: "group",
      "aria-label": `${summary.kind}: ${summary.answer}`,
    })
    .class(ROW_GAP, TYPE.small)
    .children(
      h.div
        .class(
          "flex min-w-0 items-start gap-(--space-2) rounded-(--radius-small) border border-stroke-1 px-3 py-1.5"
        )
        .children(
          StatusGlyph(h, ANSWERED_MARK[summary.outcome], "small"),
          h.div.class("flex min-w-0 flex-1 flex-col gap-0.5").children(
            h.p
              .attr("data-slot", "answered-request-subject")
              .class(
                "min-w-0 break-words text-ink-3",
                summary.brief && "line-clamp-3 whitespace-pre-wrap"
              )
              .children(
                h.span.class(WEIGHT_MEDIUM).children(`${summary.kind} · `),
                summary.subject
              ),
            h.p
              .attr("data-slot", "answered-request-answer")
              .class("min-w-0 whitespace-pre-wrap break-words text-ink-1")
              .children(
                summary.answer,
                Option.isSome(summary.by) &&
                  h.span
                    .class("text-ink-3")
                    .children(` · by ${summary.by.value}`)
              ),
            Option.isSome(summary.note) &&
              h.p
                .attr("data-slot", "answered-request-note")
                .class("min-w-0 whitespace-pre-wrap break-words text-ink-3")
                .children(summary.note.value)
          )
        )
    );
};

const changedFilesRow = <Msg, R>(
  row: Extract<TimelineRow, { readonly _tag: "ChangedFiles" }>,
  slots: RowSlots<Msg, R>
) => slots.changedFiles(row.turn, row.capture);

const rowBody = <Msg, R>(
  h: Html.H<Msg>,
  row: TimelineRow,
  context: RowContext<Msg>,
  slots: RowSlots<Msg, R>
) => {
  if (row._tag === "User") {
    return userRow(h, row, context, slots);
  }

  if (row._tag === "Assistant") {
    return assistantRow(h, row, context, slots);
  }

  if (row._tag === "BrainInput") {
    return brainInputRow(h, row, context);
  }

  if (row._tag === "WorkingHeader") {
    return workingHeaderRow(h, row, context);
  }

  if (row._tag === "TurnFold") {
    return turnFoldRow(h, row, context);
  }

  if (row._tag === "WorkGroup") {
    return workGroupRow(h, row, context);
  }

  if (row._tag === "WorkItem") {
    return workItemRow(h, row, context);
  }

  return restRowBody(h, row, context, slots);
};

const restRowBody = <Msg, R>(
  h: Html.H<Msg>,
  row: TimelineRow,
  context: RowContext<Msg>,
  slots: RowSlots<Msg, R>
) => {
  if (row._tag === "ViewedImages") {
    return viewedImagesRow(h, row, context, slots);
  }

  if (row._tag === "HtmlRender") {
    return htmlRenderRow(h, row, context, slots);
  }

  if (row._tag === "PlanArtifact") {
    return planArtifactRow(h, row, context, slots);
  }

  if (row._tag === "LiveWork") {
    return liveWorkRow(h, row, context);
  }

  if (row._tag === "LiveAssistant") {
    return liveAssistantRow(h, row, context, slots);
  }

  if (row._tag === "Subagents") {
    return subagentsRow(h, row, context);
  }

  if (row._tag === "Divider") {
    return dividerRow(h, row);
  }

  if (row._tag === "Notice") {
    return noticeRow(h, row);
  }

  if (row._tag === "VisitLine") {
    return visitLineRow(h);
  }

  if (row._tag === "SubagentNote") {
    return subagentNoteRow(h, row, context);
  }

  if (row._tag === "Outbox") {
    return outboxRow(h, row, context, slots);
  }

  if (row._tag === "AnsweredRequest") {
    return answeredRequestRow(h, row);
  }

  if (row._tag === "ChangedFiles") {
    return changedFilesRow(row, slots);
  }

  return row._tag === "Approval" ? approvalRow(h, row, context, slots) : null;
};

export const timelineRowView = <Msg, R>(
  h: Html.H<Msg>,
  row: TimelineRow,
  context: RowContext<Msg>,
  slots: RowSlots<Msg, R>,
  leads: boolean
) =>
  h.div.class("min-w-0 px-(--space-5)", leads && LEADING_ROW_SPACE).children(
    h.div
      .attrs({
        "data-row-tag": row._tag,
        "data-find-active": Option.contains(context.activeMatch, row.key)
          ? "true"
          : undefined,
      })
      .class(
        "min-w-0 rounded-(--radius-medium) data-[find-active=true]:find-active"
      )
      .children(rowBody(h, row, context, slots))
  );

const lineEstimate = (text: string, charsPerLine: number): number =>
  text
    .split("\n")
    .reduce(
      (total, line) =>
        total + Math.max(1, Math.ceil(line.length / charsPerLine)),
      0
    );

const BODY_LINE_PX = 24;

const textHeight = (text: string, charsPerLine: number, cap: number): number =>
  Math.min(cap, lineEstimate(text, charsPerLine) * BODY_LINE_PX);

const ESTIMATE_BY_TAG: Readonly<Partial<Record<TimelineRow["_tag"], number>>> =
  {
    WorkingHeader: 32,
    TurnFold: 40,
    WorkItem: 36,
    ViewedImages: 120,
    Divider: 44,
    VisitLine: 36,
    Approval: 260,
    AnsweredRequest: 64,
  };

export const estimatedRowHeight = (row: TimelineRow): number => {
  const fixed = ESTIMATE_BY_TAG[row._tag];

  if (fixed !== undefined) {
    return fixed;
  }

  if (row._tag === "User") {
    return (
      64 + textHeight(row.text, 60, 176) + (row.images.length > 0 ? 104 : 0)
    );
  }

  if (row._tag === "Assistant" || row._tag === "LiveAssistant") {
    return 40 + textHeight(row.text, 80, 4000);
  }

  if (row._tag === "WorkGroup") {
    return row.expanded ? 60 + Math.min(288, row.items.length * 32) : 52;
  }

  if (row._tag === "HtmlRender") {
    return (
      36 +
      htmlRenderFrameHeight(row.render, HTML_RENDER_COLUMN_WIDTH, Option.none())
    );
  }

  if (row._tag === "LiveWork") {
    return 60 + row.tools.length * 40;
  }

  if (row._tag === "PlanArtifact") {
    return row.artifact._tag === "ProposedPlan"
      ? 120 + textHeight(row.artifact.plan.markdown, 80, 384)
      : 56 + row.artifact.items.length * 24;
  }

  if (row._tag === "ChangedFiles") {
    return changedFilesHeight(row.capture);
  }

  if (row._tag === "Subagents") {
    return row.expanded ? 48 + row.children.length * 32 : 48;
  }

  if (row._tag === "SubagentNote") {
    return 40 + textHeight(noteBodyText(row.note), 80, 176);
  }

  if (row._tag === "BrainInput") {
    return 64 + textHeight(row.text, 80, 176);
  }

  return 48;
};

const setKey = (
  keys: ReadonlySet<string>,
  ...candidates: ReadonlyArray<string>
) => candidates.map((key) => (keys.has(key) ? "1" : "0")).join("");

const folderRevision = <Msg>(context: RowContext<Msg>): string =>
  Option.match(context.files, {
    onNone: () => "",
    onSome: (files) => files.folder.root,
  });

const titleAt = <Msg>(context: RowContext<Msg>, threadId: string): string =>
  Option.match(Option.fromUndefinedOr(context.places.get(threadId)), {
    onNone: () => "",
    onSome: placeText,
  });

const placeRevision = <Msg>(
  row: TimelineRow,
  context: RowContext<Msg>
): string => {
  if (row._tag === "Subagents") {
    return row.children
      .map(({ threadId }) => titleAt(context, threadId))
      .join(",");
  }

  return row._tag === "SubagentNote"
    ? titleAt(context, row.note.childThreadId)
    : Option.match(context.elsewhere, {
        onNone: () => "",
        onSome: ({ title }) => title,
      });
};

export const rowRevision = <Msg>(
  row: TimelineRow,
  context: RowContext<Msg>
): string =>
  `${folderRevision(context)}|${placeRevision(row, context)}|${rewindRevision(row, context)}|${contentRevision(row, context)}`;

const rewindRevision = <Msg>(
  row: TimelineRow,
  context: RowContext<Msg>
): string =>
  row._tag === "User" || (row._tag === "Assistant" && row.isTerminal)
    ? Option.match(context.rewind, {
        onNone: () => "-",
        onSome: (rewind) => (rewind.busy ? "b" : "r"),
      })
    : "";

const contentRevision = <Msg>(
  row: TimelineRow,
  context: RowContext<Msg>
): string => {
  if (row._tag === "User") {
    return `u:${String(row.text.length)}:${String(row.images.length)}:${setKey(context.expandedMessages, row.key)}:${row.groupedWithNext ? "g" : "s"}`;
  }

  if (row._tag === "Assistant") {
    return `a:${String(row.text.length)}:${row.isTerminal ? "t" : "m"}:${Option.getOrElse(row.stopReason, () => "")}:${setKey(context.wrapped, ...[...context.wrapped].filter((key) => key.startsWith(row.key)))}`;
  }

  if (row._tag === "WorkGroup") {
    return `g:${String(row.items.length)}:${row.expanded ? "o" : "c"}:${row.items.map((item) => `${item.status}${setKey(context.expandedItems, item.key)}`).join("")}`;
  }

  if (row._tag === "WorkItem") {
    return `i:${row.item.status}:${setKey(context.expandedItems, row.item.key)}:${row.item.kind === "thinking" ? String(Option.getOrElse(row.item.thinking, () => "").length) : ""}`;
  }

  return quietRevision(row, context);
};

const quietRevision = <Msg>(
  row: TimelineRow,
  context: RowContext<Msg>
): string => {
  if (row._tag === "BrainInput") {
    return `b:${String(row.text.length)}:${setKey(context.expandedMessages, row.key)}`;
  }

  if (row._tag === "PlanArtifact") {
    return row.artifact._tag === "ProposedPlan"
      ? `p:${String(row.artifact.plan.markdown.length)}:${row.actionable ? "a" : "s"}:${setKey(context.expandedMessages, row.key)}`
      : `t:${row.artifact.items.map((item) => `${item.status}${String(item.content.length)}`).join(",")}`;
  }

  if (row._tag === "SubagentNote") {
    return `n:${row.note.kind}:${row.note.title}:${row.note.word}:${row.note.facts.join(",")}:${String(noteBodyText(row.note).length)}:${setKey(context.expandedMessages, row.key)}:${setKey(context.wrapped, ...[...context.wrapped].filter((key) => key.startsWith(row.key)))}`;
  }

  if (row._tag === "Approval") {
    return `${row.line.approval.status}:${row.line.approval.route}:${isLinked(context, row.line.approvalId) ? "l" : ""}`;
  }

  return liveRevision(row);
};

const liveRevision = (row: TimelineRow): string => {
  if (row._tag === "TurnFold") {
    return `f:${row.label}:${row.expanded ? "o" : "c"}:${String(row.segments.length)}`;
  }

  if (row._tag === "LiveAssistant") {
    return `l:${String(row.text.length)}`;
  }

  if (row._tag === "LiveWork") {
    return `w:${String(row.thinking.length)}:${row.tools.map((slot) => `${slot.callId}${slot.status}`).join(",")}:${String(Object.values(row.toolOutput).reduce((total, chunk) => total + chunk.length, 0))}`;
  }

  if (row._tag === "AnsweredRequest") {
    return `r:${row.line.approval.status}:${String(row.summary.answer.length)}`;
  }

  if (row._tag === "Outbox") {
    return `o:${row.label}`;
  }

  if (row._tag === "Divider") {
    return `d:${dividerText(row)}:${Option.getOrElse(row.failure, () => "")}`;
  }

  if (row._tag === "ChangedFiles") {
    return `c:${String(row.turn)}:${String(row.capture.files.length)}:${String(row.capture.omittedFiles)}`;
  }

  return row._tag === "Subagents"
    ? `s:${row.label}:${row.expanded ? "o" : "c"}:${row.children.map((child) => child.title).join(",")}`
    : row._tag;
};
