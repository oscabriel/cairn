// Ported from github.com/pingdotgg/t3code, apps/web/src/components/chat/ChatComposer.tsx (the
// expanded image row, lines 6760 to 6930, the other-files list, lines 7015 to 7090, and the Attach
// button with its hidden file input, lines 7285 to 7322) and apps/web/src/components/ui/button.tsx
// (the `media-close`, `overlay` and `ghost` variants) at fe27e8e3dc12dcbb108e9a28fd9b8cb65f34ae92.
// Kept: images as 64 px thumbnails with the remove button in the corner, the progress strip along
// the bottom and the retry button bottom left; other files as rows with their name, size or
// progress, retry and remove; their class strings. Changed: no snap-shot frames, video previews,
// preview dialog or tooltips (the failure reason is the retry button's title); the Attach button is
// a label around the file input, so the picker opens without script (the iOS paste menu is
// unreliable, notes/edges.md); a ready image restored after a reload is shown from the brain. The
// tray is `AttachmentTray`, which reads the attachments component above it and sends it each click.
//
// MIT License. Copyright (c) 2026 T3 Tools Inc.
//
// Permission is hereby granted, free of charge, to any person obtaining a copy of this software and
// associated documentation files (the "Software"), to deal in the Software without restriction,
// including without limitation the rights to use, copy, modify, merge, publish, distribute,
// sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is
// furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in all copies or
// substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT
// NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
// NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM,
// DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT
// OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

import {
  formatFileSize,
  formatUploadProgress,
} from "@cairn/client-logic/AttachmentFiles";
import { Array, Option, Schema } from "effect";
import { UiSchema, View } from "effect/ui";
import { Html } from "effect/ui/html";

import { icon } from "../composer/Icon.ts";
import type { Child } from "../ui/Child.ts";
import { File as FileIcon, Paperclip, RefreshCw, X } from "../ui/Phosphor.ts";
import { AttachmentsComponent } from "./Attachments.ts";
import { Message } from "./Message.ts";
import { AttachmentStatus } from "./Model.ts";
import type { Item, Model } from "./Model.ts";
import { itemsOf, noticeFor, readyRef, waitsFor } from "./Update.ts";

/** What accepts the Attach button's picker offers (plan section 3, 3B). */
export const ATTACH_ACCEPT = "image/*,application/pdf,.docx,text/*";

/** The variant of the brain's attachment route a restored thumbnail is read from. */
export const ATTACHMENT_PREVIEW_VARIANT = "original";

/** Where the brain serves one variant of a stored attachment. */
export const attachmentUrl = (attachmentId: string, variant: string): string =>
  `/api/attachments/${encodeURIComponent(attachmentId)}/${variant}`;

const BUTTON_BASE =
  "[&_svg]:-mx-0.5 relative inline-flex shrink-0 cursor-pointer items-center justify-center gap-2 whitespace-nowrap rounded-[var(--control-radius)] border font-medium text-base outline-none transition-[box-shadow,scale] [&:not([aria-haspopup]):not(:disabled):not([aria-disabled=true])]:will-change-[scale] [&:active:not([aria-haspopup])]:scale-[0.97] before:pointer-events-none before:absolute before:inset-0 before:rounded-[calc(var(--control-radius)-1px)] pointer-coarse:after:absolute pointer-coarse:after:size-full pointer-coarse:after:min-h-11 pointer-coarse:after:min-w-11 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring focus-visible:ring-offset-1 focus-visible:ring-offset-background disabled:pointer-events-none disabled:opacity-64 aria-disabled:cursor-not-allowed aria-disabled:opacity-64 sm:text-sm [&_svg:not([class*='text-'])]:text-[var(--control-icon-color)] [&_svg:not([class*='size-'])]:size-4.5 sm:[&_svg:not([class*='size-'])]:size-4 [&_svg]:pointer-events-none [&_svg]:shrink-0";

const ICON_XS =
  "size-7 sm:size-6 not-in-data-[slot=input-group]:[&_svg:not([class*='size-'])]:size-4 sm:not-in-data-[slot=input-group]:[&_svg:not([class*='size-'])]:size-3.5";

const MEDIA_CLOSE = `${BUTTON_BASE} ${ICON_XS} [--control-icon-color:currentColor] border-transparent bg-black/65 text-white shadow-sm ring-1 ring-white/20 [:hover,[data-pressed]]:bg-black/80 focus-visible:ring-white`;

const OVERLAY = `${BUTTON_BASE} ${ICON_XS} [--control-icon-color:currentColor] border-transparent bg-black/70 text-white/65 [:hover,[data-pressed]]:bg-black/90`;

const GHOST = `${BUTTON_BASE} ${ICON_XS} [--control-icon-color:var(--contrast-muted-foreground)] border-transparent text-foreground data-pressed:bg-accent [:hover,[data-pressed]]:bg-accent`;

/** t3code's footer button look (ghost, icon-sm), on the label that opens the picker. */
const ATTACH_LABEL = `${BUTTON_BASE} size-8 sm:size-7 [--control-icon-color:var(--contrast-muted-foreground)] border-transparent text-foreground data-pressed:bg-accent [:hover,[data-pressed]]:bg-accent focus-within:ring-2 focus-within:ring-inset focus-within:ring-ring`;

/** What a drag must carry for the composer's form to take it: files. */
export const ATTACH_DROP_ACCEPTS: ReadonlyArray<string> = ["Files"];

/** The tray's own Messages: the clicks it sends on to the attachments component. */
export const TrayMessage = UiSchema.TaggedEnum({
  ClickedRemove: { localId: Schema.String },
  ClickedRetry: { localId: Schema.String },
  ClickedDismissNotice: {},
});

export type TrayMessage = typeof TrayMessage.Type;

type H = Html.H<TrayMessage>;

const stateName = (item: Item): string =>
  AttachmentStatus.match(item.status, {
    Preparing: () => "preparing",
    Queued: () => "queued",
    Uploading: () => "uploading",
    Ready: () => "ready",
    Failed: () => "failed",
  });

const progressOf = (item: Item): Option.Option<number> =>
  AttachmentStatus.match(item.status, {
    Preparing: () => Option.some(0),
    Queued: () => Option.some(0),
    Uploading: ({ progress }) => Option.some(progress),
    Ready: () => Option.none(),
    Failed: () => Option.none(),
  });

/** Why the item failed, when it did. */
const failureOf = (item: Item): Option.Option<string> =>
  AttachmentStatus.is("Failed")(item.status)
    ? Option.some(item.status.reason)
    : Option.none();

/** The reason of a failure another attempt may fix, which earns a retry button. */
const retryableFailureOf = (item: Item): Option.Option<string> =>
  AttachmentStatus.is("Failed")(item.status) && item.status.retryable
    ? Option.some(item.status.reason)
    : Option.none();

/** The attributes judges and the paste timing read off every chip; an absent one is left out. */
const chipData = (item: Item): Html.Attributes => ({
  "data-testid": "attachment-chip",
  "data-attachment-state": stateName(item),
  "data-attachment-name": item.name,
  "data-attachment-kind": item.isImage ? "image" : "file",
  title: Option.getOrUndefined(failureOf(item)),
  "data-attachment-id": Option.getOrUndefined(
    Option.map(readyRef(item), (ref) => ref.id)
  ),
  "data-paste-to-request-ms": Option.getOrUndefined(
    Option.map(item.pasteToRequestMs, (ms) => String(Math.round(ms)))
  ),
});

const removeButton = (h: H, item: Item, className: string) =>
  h.button
    .attr("type", "button")
    .attr("data-slot", "button")
    .attr("aria-label", `Remove ${item.name}`)
    .class(className)
    .on("click", TrayMessage.ClickedRemove({ localId: item.localId }))
    .children(icon(h, X, "x", ""));

const retryButton = (h: H, item: Item, reason: string, className: string) =>
  h.button
    .attr("type", "button")
    .attr("data-slot", "button")
    .attr("aria-label", `Retry upload for ${item.name}`)
    .attr("title", reason)
    .class(className)
    .on("click", TrayMessage.ClickedRetry({ localId: item.localId }))
    .children(icon(h, RefreshCw, "refresh-cw", ""));

/** The thumbnail's source: the local preview, else the brain's copy of a ready image. */
const thumbnailSource = (item: Item): Option.Option<string> =>
  Option.orElse(item.previewUrl, () =>
    AttachmentStatus.is("Ready")(item.status)
      ? Option.some(
          attachmentUrl(item.status.ref.id, ATTACHMENT_PREVIEW_VARIANT)
        )
      : Option.none()
  );

const thumbnail = (h: H, item: Item): Child<TrayMessage> =>
  Option.match(thumbnailSource(item), {
    onNone: () =>
      h.div
        .class(
          "flex h-full w-full items-center justify-center px-1 text-center text-3xs text-secondary-label"
        )
        .children(item.name),
    onSome: (src) =>
      h.img
        .attr("src", src)
        .attr("alt", item.name)
        // A restored chip loads the whole original for a 64 px tile; at least not before it is
        // shown, and not on the main thread (T54).
        .attr("loading", "lazy")
        .attr("decoding", "async")
        .attr("draggable", "false")
        .class("h-full w-full object-cover"),
  });

/**
 * An image's tile: t3code's expanded-image tile, with the chip's judge attributes on the picture
 * inside it (where t3code has its preview button), so the tile keeps t3code's landmark.
 */
const imageChip = (h: H, item: Item) =>
  h.div
    .key(item.localId)
    .attr("data-chat-composer-expanded-image", "true")
    .class(
      "group/attachment shrink-0 snap-start bg-background relative h-16 w-16 overflow-hidden rounded-lg border border-border/80"
    )
    .children(
      h.div
        .attrs(chipData(item))
        .class("h-full w-full")
        .children(thumbnail(h, item)),
      Option.match(progressOf(item), {
        onNone: () => null,
        onSome: (progress) =>
          h.span
            .class(
              "pointer-events-none absolute inset-x-0 bottom-0 bg-background/85 px-1 text-center text-3xs text-foreground"
            )
            .children(formatUploadProgress(progress)),
      }),
      Option.match(retryableFailureOf(item), {
        onNone: () => null,
        onSome: (reason) =>
          retryButton(h, item, reason, `${OVERLAY} absolute bottom-1 left-1`),
      }),
      h.span
        .class("absolute right-1 top-1 flex")
        .children(removeButton(h, item, MEDIA_CLOSE))
    );

const fileStatusText = (item: Item): string =>
  AttachmentStatus.match(item.status, {
    Preparing: () => formatUploadProgress(0),
    Queued: () => formatUploadProgress(0),
    Uploading: ({ progress }) => formatUploadProgress(progress),
    Ready: () => formatFileSize(item.sizeBytes),
    Failed: () => "Not uploaded",
  });

const fileRow = (h: H, item: Item) =>
  h.div
    .key(item.localId)
    .attrs(chipData(item))
    .class("flex min-w-0 items-center gap-2 py-1 text-sm text-foreground")
    .children(
      icon(h, FileIcon, "file", "size-4 shrink-0 text-muted-foreground"),
      h.span
        .attr("title", item.name)
        .class("min-w-0 flex-1 truncate text-left")
        .children(item.name),
      h.span
        .class("shrink-0 text-xs text-secondary-label")
        .children(fileStatusText(item)),
      Option.match(retryableFailureOf(item), {
        onNone: () => null,
        onSome: (reason) => retryButton(h, item, reason, GHOST),
      }),
      removeButton(h, item, GHOST)
    );

const noticeView = (
  h: H,
  model: Model,
  draftKey: string
): Child<TrayMessage> => {
  if (waitsFor(model, draftKey)) {
    return h.div
      .attr("data-testid", "attachment-waiting")
      .attr("role", "status")
      .class("mb-2 text-muted-foreground text-xs")
      .children("Sending when the uploads finish.");
  }

  return Option.match(noticeFor(model, draftKey), {
    onNone: () => null,
    onSome: (text) =>
      h.div
        .attr("data-testid", "attachment-notice")
        .attr("role", "status")
        .class(
          "mb-2 flex items-start gap-2 text-destructive-foreground text-xs"
        )
        .children(
          h.span.class("min-w-0 flex-1").children(text),
          h.button
            .attr("type", "button")
            .attr("aria-label", "Dismiss")
            .class("shrink-0 underline-offset-4 hover:underline")
            .on("click", TrayMessage.ClickedDismissNotice())
            .children("Dismiss")
        ),
  });
};

/**
 * The open draft's attachments: image thumbnails in a wrapping row, other files as rows below,
 * then a note (a refusal, or a send waiting on uploads). Nothing when the draft has none.
 */
export const trayView = (h: H, model: Model, draftKey: Option.Option<string>) =>
  Option.match(draftKey, {
    onNone: () => null,
    onSome: (key) => {
      const items = itemsOf(model, key);
      const images = Array.filter(items, (item) => item.isImage);
      const files = Array.filter(items, (item) => !item.isImage);

      const hasNote =
        waitsFor(model, key) || Option.isSome(noticeFor(model, key));

      if (items.length === 0 && !hasNote) {
        return null;
      }

      return h.div
        .attr("data-testid", "attachment-tray")
        .children(
          images.length === 0
            ? null
            : h.div
                .class("mb-3 flex max-w-full flex-wrap gap-2")
                .children(...images.map((item) => imageChip(h, item))),
          files.length === 0
            ? null
            : h.div
                .class("mb-3 flex flex-col gap-1")
                .children(...files.map((item) => fileRow(h, item))),
          noticeView(h, model, key)
        );
    },
  });

/** The tray's props: the draft that is open now. */
const TrayProps = Schema.Struct({ draftKey: Schema.Option(Schema.String) });

/**
 * The open draft's tray, drawn between the editor and the footer: it reads the attachments
 * component above it and sends it each click.
 */
export const AttachmentTray = Html.component({
  name: "AttachmentTray",
  props: TrayProps,
  model: Schema.Null,
  message: TrayMessage,
  reads: { attachments: AttachmentsComponent },
}).make({
  init: () => null,
  update: ($, message) =>
    $.send(
      AttachmentsComponent,
      TrayMessage.match(message, {
        ClickedRemove: ({ localId }) => Message.ClickedRemove({ localId }),
        ClickedRetry: ({ localId }) => Message.ClickedRetry({ localId }),
        ClickedDismissNotice: () => Message.ClickedDismissNotice(),
      })
    ),
  // A draft with nothing to show draws an empty text node: a component always draws one node.
  view: (h) =>
    trayView(h, h.reads.attachments, h.props.draftKey) ?? View.text(""),
});

/**
 * The footer's Attach button: a label around a visually hidden multi-file input, so a tap opens
 * the picker directly (and keyboard focus reaches the input). `onPicked` makes the composer's
 * Message from the picked files, which it sends on as `Message.PickedFiles` (`pickedFiles`).
 */
export const attachButton = <Msg>(
  h: Html.H<Msg>,
  onPicked: (files: ReadonlyArray<File>) => Msg
) =>
  h.label
    .attr("data-slot", "tooltip-trigger")
    .attr("title", "Attach files")
    .class(ATTACH_LABEL)
    .children(
      icon(h, Paperclip, "paperclip", ""),
      h.input
        .attr("type", "file")
        .attr("multiple", "")
        .attr("accept", ATTACH_ACCEPT)
        .attr("aria-label", "Attach files")
        .class("sr-only")
        .value("")
        .on("change", ({ files }) => onPicked(files))
    );

/** The Message a pick of `files` in a file input sends (the composer's paperclip). */
export const pickedFiles = (files: ReadonlyArray<File>): Message =>
  Message.PickedFiles({ files });

/**
 * The Message a drop of `files` on the composer's form sends. The form takes drops with
 * `.dropTarget({ accepts: ATTACH_DROP_ACCEPTS }).on("drop", ({ files }) => ...)`, and mounts
 * `AttachmentPaste` (`Paste.ts`) for pastes.
 */
export const droppedFiles = (files: ReadonlyArray<File>): Message =>
  Message.DroppedFiles({ files });
