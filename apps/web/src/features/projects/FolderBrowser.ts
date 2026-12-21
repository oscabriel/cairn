import { Option } from "effect";
import type { Renderer } from "effect/ui";
import type { Html } from "effect/ui/html";

import { Button, buttonDefaults, IconButton } from "../../kit/Button.ts";
import {
  classNames,
  FEEDBACK_MOTION,
  FOCUS_RING_INSET,
  HIT_HEIGHT,
  MEASURED,
  TYPE,
  WEIGHT_MEDIUM,
} from "../../kit/Classes.ts";
import { Icon, StatusGlyph } from "../../kit/Icons.ts";
import type { FolderEntry, FolderListing } from "../../queries/BrainWire.ts";

export interface FolderBrowserPlace {
  readonly label: string;
  readonly isTitled: boolean;
  readonly waiting: string;
  readonly opening: string;
}

export const BRAIN_FOLDERS: FolderBrowserPlace = {
  label: "Folders on the brain",
  isTitled: false,
  waiting: "Asking the brain for its folders",
  opening: "",
};

export interface FolderBrowserConfig<Msg> {
  readonly place: FolderBrowserPlace;
  readonly listing: Option.Option<FolderListing>;
  readonly error: Option.Option<string>;
  readonly isReading: boolean;
  readonly useLabel: string;
  readonly pathRef: Renderer.Ref<HTMLParagraphElement>;
  readonly onOpen: (path: string) => Msg;
  readonly onUse: Msg;
  readonly canUse: boolean;
  readonly note: Option.Option<string>;
  readonly onRetry: Option.Option<Msg>;
  readonly onClose: Option.Option<Msg>;
}

const FOLDER_ROW = classNames(
  "flex w-full cursor-pointer items-center gap-(--space-2) rounded-(--radius-small) px-(--space-2) py-(--space-1) text-start text-ink-1 hover:bg-select-1 [&_svg]:text-ink-3",
  TYPE.ui,
  HIT_HEIGHT,
  FOCUS_RING_INSET,
  FEEDBACK_MOTION
);

const folderRow = <Msg>(
  h: Html.H<Msg>,
  config: FolderBrowserConfig<Msg>,
  folder: FolderEntry
) =>
  h.li.key(folder.path).children(
    h.button
      .attrs({
        type: "button",
        "data-slot": "folder-option",
        "aria-label": folder.isRepo ? `${folder.name}, git repo` : folder.name,
      })
      .class(FOLDER_ROW)
      .on("click", config.onOpen(folder.path))
      .children(
        Icon(h, "Folder", "small"),
        h.span.class("min-w-0 flex-1 truncate").children(folder.name),
        folder.isRepo && Icon(h, "GitBranch", "small"),
        Icon(h, "ChevronRight", "small")
      )
  );

const folderList = <Msg>(
  h: Html.H<Msg>,
  config: FolderBrowserConfig<Msg>,
  listing: FolderListing
) =>
  listing.folders.length === 0
    ? h.p
        .class("p-(--space-3) text-ink-3", TYPE.small)
        .children("No folders in here.")
    : h.ul
        .key(listing.path)
        .attr("aria-label", "Folders")
        .class(
          "flex max-h-56 flex-col gap-px overflow-y-auto overscroll-contain p-(--space-1)"
        )
        .children(
          listing.folders.map((folder) => folderRow(h, config, folder))
        );

export const FolderBrowser = <Msg>(
  h: Html.H<Msg>,
  config: FolderBrowserConfig<Msg>
) => {
  const parent = Option.flatMap(config.listing, (listing) => listing.parent);

  return h.div
    .attrs({
      "data-slot": "folder-browser",
      role: "group",
      "aria-label": config.place.label,
      "aria-busy": config.isReading ? "true" : undefined,
    })
    .class(
      "flex min-w-0 flex-col overflow-hidden rounded-(--radius-small) border border-stroke-1"
    )
    .children(
      config.place.isTitled &&
        h.p
          .attr("data-slot", "folder-place")
          .class(
            "px-(--space-3) pt-(--space-2) text-ink-1 [overflow-wrap:anywhere]",
            TYPE.small,
            WEIGHT_MEDIUM
          )
          .children(config.place.label),
      h.div
        .class(
          "flex min-h-9 items-center gap-(--space-2) border-b border-stroke-1 py-(--space-1) ps-(--space-1) pe-(--space-2)"
        )
        .children(
          IconButton(
            h,
            {
              ...buttonDefaults<Msg>(),
              variant: "ghost",
              size: "small",
              isDisabled: Option.isNone(parent),
              onPress: Option.map(parent, config.onOpen),
            },
            "Up one folder",
            Icon(h, "CornerLeftUp", "small")
          ),
          h.p
            .ref(config.pathRef)
            .attrs({ "data-slot": "folder-path", tabindex: "-1" })
            .class(
              "min-w-0 flex-1 rounded-(--radius-small) px-(--space-1) break-all text-ink-2",
              MEASURED,
              TYPE.small,
              FOCUS_RING_INSET
            )
            .children(
              Option.match(config.listing, {
                onNone: () => config.place.opening,
                onSome: (listing) => listing.path,
              })
            ),
          config.isReading && StatusGlyph(h, "busy", "small")
        ),
      Option.match(config.listing, {
        onNone: () =>
          Option.isNone(config.error) &&
          h.p
            .class("p-(--space-3) text-ink-3", TYPE.small)
            .children(config.place.waiting),
        onSome: (listing) => folderList(h, config, listing),
      }),
      Option.isSome(config.note) &&
        h.p
          .attr("data-slot", "folder-note")
          .class(
            "border-t border-stroke-1 px-(--space-3) py-(--space-2) text-ink-3",
            TYPE.small
          )
          .children(config.note.value),
      Option.isSome(config.error) &&
        h.p
          .attr("role", "alert")
          .class(
            "px-(--space-3) py-(--space-2) text-tone-failed [overflow-wrap:anywhere]",
            TYPE.small
          )
          .children(config.error.value),
      h.div
        .class(
          "flex flex-wrap justify-end gap-(--space-2) border-t border-stroke-1 p-(--space-2)"
        )
        .children(
          Option.isSome(config.onRetry) &&
            Button(
              h,
              {
                ...buttonDefaults<Msg>(),
                size: "small",
                onPress: config.onRetry,
              },
              ["Try again"]
            ),
          Option.isSome(config.onClose) &&
            Button(
              h,
              {
                ...buttonDefaults<Msg>(),
                variant: "ghost",
                size: "small",
                onPress: config.onClose,
              },
              ["Close folders"]
            ),
          Button(
            h,
            {
              ...buttonDefaults<Msg>(),
              size: "small",
              isDisabled: Option.isNone(config.listing) || !config.canUse,
              onPress: Option.some(config.onUse),
            },
            [config.useLabel]
          )
        )
    );
};
