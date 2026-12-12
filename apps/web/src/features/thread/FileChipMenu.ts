import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { classNames, FOCUS_RING } from "../../kit/Classes.ts";
import { Icon } from "../../kit/Icons.ts";
import { DrawnTriggerMenu, menuAction } from "../../kit/Menu.ts";
import type { MenuAction } from "../../kit/Menu.ts";
import {
  FileTarget,
  folderOf,
  fullPathText,
  relativePathText,
} from "./FileLinks.ts";

export const FileChipAction = {
  open: "open",
  reveal: "reveal",
  download: "download",
  copyRelative: "copy-relative",
  copyFull: "copy-full",
} as const;

export const FileChipMenuProps = Schema.Struct({
  root: Schema.String,
  target: FileTarget,
  isFolder: Schema.Boolean,
  canDownload: Schema.Boolean,
  shown: Schema.String,
  copied: Schema.Boolean,
});

export type FileChipMenuProps = typeof FileChipMenuProps.Type;

export const FileChipMenuModel = Schema.Struct({
  open: Schema.Boolean,
});

export type FileChipMenuModel = typeof FileChipMenuModel.Type;

export const FileChipMenuMessage = UiSchema.TaggedEnum({
  ChangedOpen: { open: Schema.Boolean },
  Picked: { value: Schema.String },
});

export type FileChipMenuMessage = typeof FileChipMenuMessage.Type;

export const FileChipMenuEvents = UiSchema.TaggedEnum({
  Opened: { target: FileTarget },
  Copied: { text: Schema.String },
  Downloaded: { target: FileTarget },
});

export const fileChipActions = (
  target: FileTarget,
  canDownload: boolean
): ReadonlyArray<MenuAction> => [
  menuAction(FileChipAction.open, "Open in panel"),
  ...(target.path === ""
    ? []
    : [menuAction(FileChipAction.reveal, "Show in folder")]),
  ...(canDownload ? [menuAction(FileChipAction.download, "Download")] : []),
  menuAction(FileChipAction.copyRelative, "Copy relative path"),
  menuAction(FileChipAction.copyFull, "Copy full path"),
];

const TRIGGER_CLASS = classNames(
  "relative inline-flex shrink-0 cursor-pointer items-center self-stretch rounded-(--radius-mark) bg-select-2 px-0.5 text-ink-3 hover:bg-select-3 hover:text-ink-1 data-popup-open:bg-select-3 data-popup-open:text-ink-1 after:absolute after:-inset-1 after:content-[''] pointer-coarse:after:-inset-2.5",
  FOCUS_RING
);

const FileChipMenuDef = Html.component({
  name: "FileChipMenu",
  props: FileChipMenuProps,
  model: FileChipMenuModel,
  message: FileChipMenuMessage,
  events: FileChipMenuEvents,
});

export const FileChipMenuNoDeps = FileChipMenuDef.make({
  init: () => ({ open: false }),
  update: {
    ChangedOpen: ($, { open }) => $.evolve({ open }),
    Picked: ($, { value }) => {
      const closed = $.evolve({ open: false });
      const { props } = $;

      switch (value) {
        case FileChipAction.open: {
          return closed.emit(
            FileChipMenuEvents.Opened({ target: props.target })
          );
        }
        case FileChipAction.reveal: {
          return closed.emit(
            FileChipMenuEvents.Opened({ target: folderOf(props.target) })
          );
        }
        case FileChipAction.download: {
          return closed.emit(
            FileChipMenuEvents.Downloaded({ target: props.target })
          );
        }
        case FileChipAction.copyRelative: {
          return closed.emit(
            FileChipMenuEvents.Copied({ text: relativePathText(props.target) })
          );
        }
        case FileChipAction.copyFull: {
          return closed.emit(
            FileChipMenuEvents.Copied({
              text: fullPathText(props.root, props.target),
            })
          );
        }
        default: {
          return closed;
        }
      }
    },
  },
  view: (h, model) => {
    const { props } = h;
    const label = props.copied ? "Copied" : `Actions for ${props.shown}`;

    return DrawnTriggerMenu(h, {
      key: "menu",
      label,
      open: model.open,
      actions: fileChipActions(
        props.target,
        props.canDownload && !props.isFolder
      ),
      triggerClass: TRIGGER_CLASS,
      triggerContent: Icon(h, props.copied ? "Check" : "ChevronDown", "small"),
      onOpenChange: (open) => FileChipMenuMessage.ChangedOpen({ open }),
      onPick: (value) => FileChipMenuMessage.Picked({ value }),
    });
  },
});
