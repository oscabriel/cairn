import { MAX_ATTACHMENTS_PER_MESSAGE } from "@cairn/domain/AttachmentLimits";
import type { AttachmentId, BrainId } from "@cairn/domain/Ids";
import { AttachmentRef } from "@cairn/domain/Types";
import type { PreparedAttachment } from "@cairn/domain/Types";
import type { UnavailableAttachment } from "@cairn/domain/wire/ThreadRequests";
import { Option, Schema } from "effect";
import { Mount } from "effect/ui";
import type { Html } from "effect/ui/html";

import {
  classNames,
  FEEDBACK_MOTION,
  FOCUS_RING,
  HIT_TARGET,
  MEASURED,
  TYPE,
  WEIGHT_MEDIUM,
} from "../../kit/Classes.ts";
import { Icon } from "../../kit/Icons.ts";
import type { IconName } from "../../kit/Icons.ts";
import { LoadAttachmentImage } from "./AttachmentImage.ts";
import type { StagedFile } from "./AttachmentQueue.ts";
import {
  formatBytes,
  inferMimeType,
  isImageType,
  sizeRefusalOf,
} from "./ImageFit.ts";

export const DraftAttachmentStatus = Schema.Literals([
  "preparing",
  "uploading",
  "ready",
  "failed",
  "reattach",
]);

export type DraftAttachmentStatus = typeof DraftAttachmentStatus.Type;

export const DraftAttachment = Schema.Struct({
  localId: Schema.String,
  name: Schema.String,
  sizeBytes: Schema.Finite,
  image: Schema.Boolean,
  status: DraftAttachmentStatus,
  progress: Schema.Finite,
  ref: Schema.Option(AttachmentRef),
  problem: Schema.Option(Schema.String),
  retryable: Schema.Boolean,
});

export type DraftAttachment = typeof DraftAttachment.Type;

export interface ChosenFile {
  readonly localId: string;
  readonly file: File;
}

export interface AddedFiles {
  readonly attachments: ReadonlyArray<DraftAttachment>;
  readonly staged: ReadonlyArray<ChosenFile>;
  readonly next: number;
  readonly left: ReadonlyArray<string>;
}

export const localIdOf = (scope: string, index: number): string =>
  `${scope}:${String(index)}`;

const failedItem = (
  localId: string,
  file: File,
  problem: string
): DraftAttachment => ({
  localId,
  name: file.name,
  sizeBytes: file.size,
  image: isImageType(inferMimeType(file.name, file.type)),
  status: "failed",
  progress: 0,
  ref: Option.none(),
  problem: Option.some(problem),
  retryable: false,
});

const preparingItem = (localId: string, file: File): DraftAttachment => ({
  localId,
  name: file.name,
  sizeBytes: file.size,
  image: isImageType(inferMimeType(file.name, file.type)),
  status: "preparing",
  progress: 0,
  ref: Option.none(),
  problem: Option.none(),
  retryable: false,
});

export const addedFiles = (
  scope: string,
  current: ReadonlyArray<DraftAttachment>,
  files: ReadonlyArray<File>,
  next: number
): AddedFiles => {
  const room = Math.max(0, MAX_ATTACHMENTS_PER_MESSAGE - current.length);
  const taken = files.slice(0, room);
  const attachments: Array<DraftAttachment> = [];
  const staged: Array<ChosenFile> = [];

  for (const [offset, file] of taken.entries()) {
    const localId = localIdOf(scope, next + offset);
    const refusal = sizeRefusalOf(file.name, file.size);

    if (Option.isSome(refusal)) {
      attachments.push(failedItem(localId, file, refusal.value));
    } else {
      attachments.push(preparingItem(localId, file));
      staged.push({ localId, file });
    }
  }

  return {
    attachments: [...current, ...attachments],
    staged,
    next: next + taken.length,
    left: files.slice(room).map((file) => file.name),
  };
};

export const leftOutNotice = (left: ReadonlyArray<string>): string =>
  `A message holds at most ${String(MAX_ATTACHMENTS_PER_MESSAGE)} attachments, so ${left.join(", ")} ${left.length === 1 ? "was" : "were"} left out.`;

export const REATTACH_PROBLEM =
  "The page reloaded before this file finished uploading. Remove it and attach it again.";

export const reattachMarker = (
  scope: string,
  index: number,
  name: string
): DraftAttachment => ({
  localId: localIdOf(scope, index),
  name,
  sizeBytes: 0,
  image: false,
  status: "reattach",
  progress: 0,
  ref: Option.none(),
  problem: Option.some(REATTACH_PROBLEM),
  retryable: false,
});

export const restoredAttachment = (
  scope: string,
  index: number,
  ref: AttachmentRef
): DraftAttachment => ({
  localId: localIdOf(scope, index),
  name: ref.name,
  sizeBytes: ref.sizeBytes,
  image: ref.kind === "image",
  status: "ready",
  progress: 1,
  ref: Option.some(ref),
  problem: Option.none(),
  retryable: false,
});

const changed = (
  attachments: ReadonlyArray<DraftAttachment>,
  localId: string,
  change: (held: DraftAttachment) => DraftAttachment
): ReadonlyArray<DraftAttachment> =>
  attachments.map((held) => (held.localId === localId ? change(held) : held));

export const withStaged = (
  attachments: ReadonlyArray<DraftAttachment>,
  localId: string,
  staged: StagedFile
) =>
  changed(attachments, localId, (held) => ({
    ...held,
    name: staged.name,
    sizeBytes: staged.sizeBytes,
    image: staged.image,
    status: "uploading",
    progress: 0,
    problem: Option.none(),
  }));

export const withProgress = (
  attachments: ReadonlyArray<DraftAttachment>,
  localId: string,
  fraction: number
) =>
  changed(attachments, localId, (held) =>
    held.status === "uploading"
      ? { ...held, progress: Math.min(1, Math.max(0, fraction)) }
      : held
  );

export const withUploaded = (
  attachments: ReadonlyArray<DraftAttachment>,
  localId: string,
  attachment: PreparedAttachment
) =>
  changed(attachments, localId, (held) => ({
    ...held,
    name: attachment.ref.name,
    sizeBytes: attachment.ref.sizeBytes,
    image: attachment.ref.kind === "image",
    status: "ready",
    progress: 1,
    ref: Option.some(attachment.ref),
    problem: Option.none(),
  }));

export const withFailure = (
  attachments: ReadonlyArray<DraftAttachment>,
  localId: string,
  problem: string,
  retryable: boolean
) =>
  changed(attachments, localId, (held) => ({
    ...held,
    status: "failed",
    progress: 0,
    problem: Option.some(problem),
    retryable,
  }));

export const withRetrying = (
  attachments: ReadonlyArray<DraftAttachment>,
  localId: string
) =>
  changed(attachments, localId, (held) => ({
    ...held,
    status: "uploading",
    progress: 0,
    problem: Option.none(),
  }));

export const withFailedRetrying = (
  attachments: ReadonlyArray<DraftAttachment>
): ReadonlyArray<DraftAttachment> =>
  attachments.map((held) =>
    held.status === "failed"
      ? { ...held, status: "uploading", progress: 0, problem: Option.none() }
      : held
  );

export const withRecoverableRetrying = (
  attachments: ReadonlyArray<DraftAttachment>
): ReadonlyArray<DraftAttachment> =>
  attachments.map((held) =>
    held.status === "failed" && held.retryable
      ? { ...held, status: "uploading", progress: 0, problem: Option.none() }
      : held
  );

const GONE_REASON: Readonly<Record<UnavailableAttachment["reason"], string>> = {
  missing:
    "The brain no longer holds this file. Remove it and attach it again.",
  claimed_elsewhere:
    "This file was already sent in another thread. Remove it and attach it again.",
};

export const withUnavailable = (
  attachments: ReadonlyArray<DraftAttachment>,
  unavailable: ReadonlyArray<UnavailableAttachment>
): ReadonlyArray<DraftAttachment> =>
  attachments.map((held) => {
    const gone = unavailable.find((entry) =>
      Option.exists(held.ref, (ref) => ref.id === entry.attachmentId)
    );

    return gone === undefined
      ? held
      : {
          ...held,
          status: "failed",
          progress: 0,
          problem: Option.some(GONE_REASON[gone.reason]),
          retryable: false,
        };
  });

export const isBusy = (attachment: DraftAttachment): boolean =>
  attachment.status === "preparing" || attachment.status === "uploading";

export const isHeldBack = (attachment: DraftAttachment): boolean =>
  attachment.status === "reattach" ||
  (attachment.status === "failed" && !attachment.retryable);

export const isRecoverable = (attachment: DraftAttachment): boolean =>
  attachment.status === "failed" && attachment.retryable;

export const uploadingNames = (
  attachments: ReadonlyArray<DraftAttachment>
): ReadonlyArray<string> =>
  attachments
    .filter((held) => isBusy(held) || held.status === "reattach")
    .map((held) => held.name);

export const readyRefs = (
  attachments: ReadonlyArray<DraftAttachment>
): ReadonlyArray<AttachmentRef> =>
  attachments.flatMap((held) =>
    held.status === "ready" ? Option.toArray(held.ref) : []
  );

export const readyIds = (
  attachments: ReadonlyArray<DraftAttachment>
): ReadonlyArray<AttachmentId> => readyRefs(attachments).map((ref) => ref.id);

export const failedAttachments = (
  attachments: ReadonlyArray<DraftAttachment>
): ReadonlyArray<DraftAttachment> =>
  attachments.filter(
    (held) => held.status === "failed" || held.status === "reattach"
  );

export const heldFailureText = (
  failed: ReadonlyArray<DraftAttachment>
): string => {
  const names = failed.map((held) => held.name);
  const pronoun = names.length === 1 ? "it" : "them";
  const remedy = failed.some((held) => held.retryable)
    ? `Retry or remove ${pronoun}`
    : `Remove ${pronoun}`;
  return `${names.join(", ")} did not upload. ${remedy}, then send again.`;
};

export const goneFailureText = (names: ReadonlyArray<string>): string =>
  `The brain no longer holds ${names.join(", ")}. Remove ${names.length === 1 ? "it" : "them"} and send again.`;

export interface TrayHandlers<Msg> {
  readonly brainId: BrainId;
  readonly onRemove: (localId: string) => Msg;
  readonly onRetry: (localId: string) => Msg;
  readonly onImageLoad: Msg;
}

const statusText = (attachment: DraftAttachment): string => {
  if (attachment.status === "preparing") {
    return "Preparing";
  }

  if (attachment.status === "uploading") {
    return `Uploading ${String(Math.round(attachment.progress * 100))}%`;
  }

  if (attachment.status === "reattach") {
    return "Attach again";
  }

  return attachment.status === "failed" ? "Not uploaded" : "Ready";
};

const QUIET_ICON_BUTTON = classNames(
  "inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-(--radius-round) text-ink-2 hover:bg-select-2 hover:text-ink-1",
  FOCUS_RING,
  FEEDBACK_MOTION,
  HIT_TARGET
);

const removeButton = <Msg>(
  h: Html.H<Msg>,
  attachment: DraftAttachment,
  handlers: TrayHandlers<Msg>,
  floating: boolean
) =>
  h.button
    .attrs({
      type: "button",
      "aria-label": `Remove ${attachment.name}`,
      title: `Remove ${attachment.name}`,
      "data-slot": "attachment-remove",
    })
    .class(
      QUIET_ICON_BUTTON,
      floating &&
        "absolute -top-1.5 -right-1.5 bg-surface-overlay shadow-(--elevation-2)"
    )
    .on("click", handlers.onRemove(attachment.localId))
    .children(Icon(h, "X", "small"));

const retryButton = <Msg>(
  h: Html.H<Msg>,
  attachment: DraftAttachment,
  handlers: TrayHandlers<Msg>
) =>
  h.button
    .attrs({
      type: "button",
      "aria-label": `Retry ${attachment.name}`,
      title: `Retry ${attachment.name}`,
      "data-slot": "attachment-retry",
    })
    .class(QUIET_ICON_BUTTON)
    .on("click", handlers.onRetry(attachment.localId))
    .children(Icon(h, "RotateCw", "small"));

const progressBar = <Msg>(h: Html.H<Msg>, attachment: DraftAttachment) =>
  isBusy(attachment) &&
  h.span
    .attrs({
      role: "progressbar",
      "aria-label": `${attachment.name} upload`,
      "aria-valuemin": "0",
      "aria-valuemax": "100",
      "aria-valuenow": String(Math.round(attachment.progress * 100)),
    })
    .class(
      "absolute inset-x-1.5 bottom-1.5 h-1 overflow-hidden rounded-(--radius-round) bg-select-2"
    )
    .children(
      h.span
        .class(
          "block h-full rounded-(--radius-round) bg-ink-1 transition-[width] duration-(--duration-feedback)",
          attachment.status === "preparing" && "w-1/3 motion-safe:animate-pulse"
        )
        .style(
          attachment.status === "uploading"
            ? {
                width: `${String(Math.max(4, attachment.progress * 100))}%`,
              }
            : {}
        )
    );

const imageTile = <Msg>(
  h: Html.H<Msg>,
  attachment: DraftAttachment,
  handlers: TrayHandlers<Msg>
) =>
  h.li
    .key(attachment.localId)
    .attrs({
      "data-slot": "attachment",
      "data-status": attachment.status,
      "aria-label": `${attachment.name}, ${statusText(attachment)}`,
    })
    .class("relative size-14 shrink-0")
    .children(
      h.span
        .class(
          "image-frame flex size-full items-center justify-center overflow-hidden rounded-(--radius-medium) border border-stroke-1 bg-surface-sunken"
        )
        .children(
          h.img
            .attrs({
              alt: attachment.name,
              crossorigin: "anonymous",
              decoding: "async",
            })
            .class("size-full object-cover", isBusy(attachment) && "opacity-60")
            .onMount(
              LoadAttachmentImage({
                brainId: handlers.brainId,
                localId: Option.some(attachment.localId),
                attachmentId: Option.map(attachment.ref, (ref) => ref.id),
              }).pipe(Mount.map(() => handlers.onImageLoad))
            ),
          h.span
            .attrs({
              "data-slot": "image-fallback",
              role: "img",
              "aria-label": attachment.name,
            })
            .class("items-center justify-center text-ink-3")
            .children(Icon(h, "Image", "small"))
        ),
      progressBar(h, attachment),
      removeButton(h, attachment, handlers, true)
    );

const KIND_ICON: Readonly<Record<string, IconName>> = {
  image: "Image",
  pdf: "File",
  docx: "File",
  text: "File",
};

const fileRow = <Msg>(
  h: Html.H<Msg>,
  attachment: DraftAttachment,
  handlers: TrayHandlers<Msg>
) => {
  const failed =
    attachment.status === "failed" || attachment.status === "reattach";
  const kind = Option.match(attachment.ref, {
    onNone: () => "file",
    onSome: (ref) => ref.kind,
  });

  return h.li
    .key(attachment.localId)
    .attrs({
      "data-slot": "attachment",
      "data-status": attachment.status,
      "aria-label": `${attachment.name}, ${statusText(attachment)}`,
    })
    .class(
      "relative flex min-h-14 max-w-full min-w-0 items-center gap-2 rounded-(--radius-medium) border py-1.5 ps-2.5 pe-1.5",
      failed
        ? "border-tone-failed/40 bg-tone-failed-wash sm:max-w-[22rem]"
        : "border-stroke-1 bg-surface-sunken sm:max-w-[16rem]"
    )
    .children(
      h.span
        .class(failed ? "text-tone-failed" : "text-ink-2")
        .children(
          Icon(
            h,
            failed ? "CircleAlert" : (KIND_ICON[kind] ?? "FileIcon"),
            "regular"
          )
        ),
      h.span.class("flex min-w-0 flex-1 flex-col").children(
        h.span
          .attr("title", attachment.name)
          .class("truncate text-ink-1", TYPE.small, WEIGHT_MEDIUM)
          .children(attachment.name),
        h.span
          .class(
            failed ? "text-tone-failed" : "text-ink-3",
            failed ? "" : MEASURED,
            TYPE.micro
          )
          .children(
            Option.match(attachment.problem, {
              onSome: (problem) => problem,
              onNone: () =>
                attachment.status === "ready"
                  ? formatBytes(attachment.sizeBytes)
                  : `${formatBytes(attachment.sizeBytes)} · ${statusText(attachment)}`,
            })
          )
      ),
      failed && attachment.retryable && retryButton(h, attachment, handlers),
      removeButton(h, attachment, handlers, false),
      !failed && progressBar(h, attachment)
    );
};

export const attachmentTray = <Msg>(
  h: Html.H<Msg>,
  attachments: ReadonlyArray<DraftAttachment>,
  handlers: TrayHandlers<Msg>
) =>
  attachments.length > 0 &&
  h.ul
    .attrs({ "data-slot": "attachment-tray", "aria-label": "Attachments" })
    .class("flex flex-wrap gap-2 px-1.5 pt-1.5 pb-1")
    .children(
      attachments.map((attachment) =>
        attachment.image &&
        attachment.status !== "failed" &&
        attachment.status !== "reattach"
          ? imageTile(h, attachment, handlers)
          : fileRow(h, attachment, handlers)
      )
    );
