import { BrainId, ThreadId } from "@cairn/domain/Ids";
import { Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { classNames, FOCUS_RING, TYPE } from "../../kit/Classes.ts";
import { Icon } from "../../kit/Icons.ts";
import type { BrainCallFailed } from "../../queries/BrainCommands.ts";
import { FilePreviewQuery } from "../../queries/FileQueries.ts";
import type { FilePreview } from "../../queries/FileQueries.ts";
import type { FolderImage, FolderImageView } from "./ChatMarkdown.ts";

export const MarkdownImageProps = Schema.Struct({
  brainId: BrainId,
  threadId: ThreadId,
  path: Schema.String,
  alt: Schema.String,
});

export type MarkdownImageProps = typeof MarkdownImageProps.Type;

const ImageOutcome = Schema.Literals(["loaded", "failed"]);

export const MarkdownImageModel = Schema.Struct({
  settled: Schema.Option(
    Schema.Struct({ url: Schema.String, outcome: ImageOutcome })
  ),
});

export type MarkdownImageModel = typeof MarkdownImageModel.Type;

export const MarkdownImageMessage = UiSchema.TaggedEnum({
  LoadedImage: { url: Schema.String },
  FailedImage: { url: Schema.String },
  ClickedImage: { url: Schema.String },
});

export type MarkdownImageMessage = typeof MarkdownImageMessage.Type;

export const MarkdownImageEvents = UiSchema.TaggedEnum({
  Opened: { url: Schema.String, alt: Schema.String },
});

const REFUSAL_DETAIL: Readonly<Record<string, string>> = {
  not_found: "nothing is at this path",
  outside_folder: "outside the thread's folder",
  no_folder: "this thread has no folder",
  not_a_file: "not a regular file",
};

export const unavailableDetail = (failure: BrainCallFailed): string =>
  failure._tag === "BrainUnavailable"
    ? "the brain is not connected"
    : Option.getOrElse(
        Option.flatMap(failure.code, (code) =>
          Option.fromUndefinedOr(REFUSAL_DETAIL[code])
        ),
        () => "the brain could not read it"
      );

const imageUrlOf = (preview: FilePreview): Option.Option<string> =>
  preview._tag === "Media" && preview.kind === "image"
    ? Option.some(preview.url)
    : Option.none();

interface ShownImage {
  readonly path: string;
  readonly alt: string;
}

const nameOf = (image: ShownImage): string =>
  image.alt === ""
    ? image.path.slice(image.path.lastIndexOf("/") + 1)
    : image.alt;

const FRAME =
  "my-(--space-1) inline-flex max-w-full overflow-hidden rounded-(--radius-medium) border border-stroke-1 align-top";

export const folderImageFrame = <Msg>(h: Html.H<Msg>, image: ShownImage) =>
  h.span
    .attrs({
      "data-slot": "markdown-image",
      "data-state": "loading",
      role: "status",
      "aria-label": `Loading image ${nameOf(image)}`,
      title: image.path,
    })
    .class(
      FRAME,
      "aspect-video w-[min(100%,30rem)] items-center justify-center bg-surface-sunken text-ink-3"
    )
    .children(Icon(h, "Image"));

const unavailableNote = (
  h: Html.H<MarkdownImageMessage>,
  props: MarkdownImageProps,
  detail: string
) =>
  h.span
    .attrs({
      "data-slot": "markdown-image",
      "data-state": "unavailable",
      title: props.path,
    })
    .class(
      "inline-flex max-w-full items-center gap-1.5 rounded-(--radius-medium) border border-dashed border-stroke-2 px-2 py-0.5 align-middle text-ink-3",
      TYPE.small
    )
    .children(
      Icon(h, "TriangleAlert", "small"),
      h.span
        .class("min-w-0 break-words")
        .children(
          ["Image unavailable", props.alt, detail]
            .filter((part) => part !== "")
            .join(" · ")
        )
    );

const picture = (
  h: Html.H<MarkdownImageMessage>,
  props: MarkdownImageProps,
  url: string,
  loaded: boolean
) =>
  h.button
    .attrs({
      type: "button",
      "data-slot": "markdown-image",
      "data-state": loaded ? "loaded" : "loading",
      "aria-label": `Open image ${nameOf(props)}`,
      title: props.path,
    })
    .class(
      classNames(
        FRAME,
        "group/image relative cursor-zoom-in bg-surface-sunken data-[state=loading]:aspect-video data-[state=loading]:w-[min(100%,30rem)]",
        FOCUS_RING
      )
    )
    .on("click", MarkdownImageMessage.ClickedImage({ url }))
    .children(
      h.img
        .attrs({
          src: url,
          alt: props.alt,
          loading: "lazy",
          decoding: "async",
          referrerpolicy: "no-referrer",
        })
        .class(
          "block h-auto max-h-[30rem] w-auto max-w-full object-contain group-data-[state=loading]/image:absolute group-data-[state=loading]/image:inset-0 group-data-[state=loading]/image:opacity-0"
        )
        .on("load", MarkdownImageMessage.LoadedImage({ url }))
        .on("error", MarkdownImageMessage.FailedImage({ url }))
    );

const settledAs = (
  model: MarkdownImageModel,
  url: string
): Option.Option<"loaded" | "failed"> =>
  Option.flatMap(model.settled, (settled) =>
    settled.url === url ? Option.some(settled.outcome) : Option.none()
  );

export const MarkdownImageNoDeps = Html.component({
  name: "MarkdownImage",
  props: MarkdownImageProps,
  model: MarkdownImageModel,
  message: MarkdownImageMessage,
  events: MarkdownImageEvents,
  queries: {
    preview: {
      query: FilePreviewQuery,
      args: ({ props }) => ({
        brainId: props.brainId,
        threadId: props.threadId,
        path: props.path,
      }),
    },
  },
}).make({
  init: () => ({ settled: Option.none() }),
  update: {
    LoadedImage: ($, { url }) =>
      $.evolve({ settled: Option.some({ url, outcome: "loaded" as const }) }),
    FailedImage: ($, { url }) =>
      $.evolve({ settled: Option.some({ url, outcome: "failed" as const }) }),
    ClickedImage: ($, { url }) =>
      $.emit(MarkdownImageEvents.Opened({ url, alt: $.props.alt })),
  },
  view: (h, model) => {
    const { props } = h;

    return AsyncResult.matchWithError(h.queries.preview, {
      onInitial: () => folderImageFrame(h, props),
      onError: (failure) =>
        unavailableNote(h, props, unavailableDetail(failure)),
      onDefect: () => unavailableNote(h, props, "the brain could not read it"),
      onSuccess: ({ value }) =>
        Option.match(imageUrlOf(value), {
          onNone: () => unavailableNote(h, props, "not an image"),
          onSome: (url) =>
            Option.match(settledAs(model, url), {
              onNone: () => picture(h, props, url, false),
              onSome: (outcome) =>
                outcome === "loaded"
                  ? picture(h, props, url, true)
                  : unavailableNote(h, props, "it could not be loaded"),
            }),
        }),
    });
  },
});

export interface FolderImageSource {
  readonly brainId: BrainId;
  readonly threadId: ThreadId;
}

export const folderImageView =
  <Msg>(
    source: FolderImageSource,
    onOpen: (url: string, alt: string) => Msg
  ): FolderImageView<Msg, FilePreviewQuery> =>
  (h: Html.H<Msg>, image: FolderImage) =>
    MarkdownImageNoDeps(h, {
      key: image.key,
      props: {
        brainId: source.brainId,
        threadId: source.threadId,
        path: image.path,
        alt: image.alt,
      },
      onEmit: { Opened: ({ alt, url }) => onOpen(url, alt) },
    });
