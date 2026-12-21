import { HandFolderListing } from "@cairn/domain/HandRequests";
import { BrainId } from "@cairn/domain/Ids";
import { HandName, HandPath } from "@cairn/domain/Types";
import { Option, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { BrowseHandFolders } from "../../queries/HandCalls.ts";
import { FolderBrowser } from "../projects/FolderBrowser.ts";
import { isBareEscape } from "../shell/KeyBindings.ts";
import { decodeHandFolder } from "./HandFields.ts";
import { handFailureText, refusalCodeOf } from "./MachineParts.ts";

export const HandFolderPickerMessage = UiSchema.TaggedEnum({
  Opened: { folder: Schema.Option(HandPath) },
  ClickedRetry: {},
  Listed: { request: Schema.Int, listing: HandFolderListing },
  Refused: {
    request: Schema.Int,
    reason: Schema.String,
    isAboutFolder: Schema.Boolean,
  },
  ClickedUse: {},
  ClickedClose: {},
});

export type HandFolderPickerMessage = typeof HandFolderPickerMessage.Type;

export const HandFolderPickerEvents = UiSchema.TaggedEnum({
  Picked: { folder: HandPath },
  Closed: {},
});

export const HandFolderPickerProps = Schema.Struct({
  brainId: BrainId,
  name: HandName,
  title: Schema.String,
  start: Schema.Option(HandPath),
});

export type HandFolderPickerProps = typeof HandFolderPickerProps.Type;

export const HandFolderPickerModel = Schema.Struct({
  request: Schema.Int,
  asked: Schema.Option(HandPath),
  failed: Schema.Option(Schema.Option(HandPath)),
  listing: Schema.Option(HandFolderListing),
  problem: Schema.Option(Schema.String),
});

const PickerDef = Html.component({
  name: "HandFolderPicker",
  props: HandFolderPickerProps,
  model: HandFolderPickerModel,
  message: HandFolderPickerMessage,
  events: HandFolderPickerEvents,
});

const ABOUT_THE_FOLDER: ReadonlySet<string> = new Set([
  "folder_missing",
  "folder_not_directory",
  "folder_unreadable",
]);

const FolderPath = Html.ref("HandFolderPicker.path", "p");

const focusPath = HtmlCommand.focus(FolderPath, () => Component.noop);

const browse = (
  { brainId, name }: HandFolderPickerProps,
  request: number,
  folder: Option.Option<HandPath>
) =>
  BrowseHandFolders.make({
    brainId,
    request: {
      name,
      ...Option.match(folder, {
        onNone: () => ({}),
        onSome: (path) => ({ folder: path }),
      }),
    },
  }).pipe(
    Command.match({
      onSuccess: (listing) =>
        HandFolderPickerMessage.Listed({ request, listing }),
      onFailure: (failure) =>
        HandFolderPickerMessage.Refused({
          request,
          reason: handFailureText(failure),
          isAboutFolder: ABOUT_THE_FOLDER.has(refusalCodeOf(failure)),
        }),
    })
  );

const handleListed = PickerDef.update("Listed", ($, { request, listing }) => {
  if (request !== $.model.request) {
    return $.model;
  }

  const listed = $.evolve({
    listing: Option.some(listing),
    failed: Option.none(),
  });

  return Option.isSome($.model.listing) ? listed.run(focusPath) : listed;
});

const handleRefused = PickerDef.update(
  "Refused",
  ($, { request, reason, isAboutFolder }) => {
    if (request !== $.model.request) {
      return $.model;
    }

    const goesHome =
      isAboutFolder &&
      Option.isNone($.model.listing) &&
      Option.isSome($.model.asked);
    const refused = $.evolve({
      problem: Option.some(
        goesHome ? `${reason} Showing the home folder instead.` : reason
      ),
      failed: goesHome ? Option.none() : Option.some($.model.asked),
    });

    return goesHome
      ? refused
          .evolve({ request: request + 1, asked: Option.none() })
          .run(browse($.props, request + 1, Option.none()))
      : refused;
  }
);

const handleRetry = PickerDef.update("ClickedRetry", ($) =>
  Option.match($.model.failed, {
    onNone: () => $.model,
    onSome: (folder) =>
      $.evolve({
        request: $.model.request + 1,
        asked: folder,
        failed: Option.none(),
        problem: Option.none(),
      })
        .run(browse($.props, $.model.request + 1, folder))
        .run(focusPath),
  })
);

const moreText = (listing: HandFolderListing): string =>
  `Only ${String(listing.folders.length)} of the folders in here are shown. Type the path above to reach another.`;

export const HandFolderPickerNoDeps = PickerDef.make({
  init: ($) =>
    $.set({
      request: 0,
      asked: $.props.start,
      failed: Option.none(),
      listing: Option.none(),
      problem: Option.none(),
    })
      .run(browse($.props, 0, $.props.start))
      .run(focusPath),
  update: {
    Opened: ($, { folder }) =>
      $.evolve({
        request: $.model.request + 1,
        asked: folder,
        failed: Option.none(),
        problem: Option.none(),
      }).run(browse($.props, $.model.request + 1, folder)),
    ClickedRetry: handleRetry,
    Listed: handleListed,
    Refused: handleRefused,
    ClickedUse: ($) =>
      Option.match($.model.listing, {
        onNone: () => $.model,
        onSome: ({ path }) =>
          $.emit(HandFolderPickerEvents.Picked({ folder: path })),
      }),
    ClickedClose: ($) => $.emit(HandFolderPickerEvents.Closed()),
  },
  view: (h, model) => {
    const { title } = h.props;
    const isReading = h.isRunning(BrowseHandFolders);

    return FolderBrowser(h, {
      place: {
        label: `Folders on ${title}`,
        isTitled: true,
        waiting: `Asking ${title} for its folders`,
        opening: Option.getOrElse(model.asked, () => "Home folder"),
      },
      listing: model.listing,
      error: model.problem,
      isReading,
      useLabel: "Use this folder",
      pathRef: FolderPath,
      onOpen: (path) =>
        HandFolderPickerMessage.Opened({ folder: decodeHandFolder(path) }),
      onUse: HandFolderPickerMessage.ClickedUse(),
      canUse: !isReading,
      note: Option.map(
        Option.filter(model.listing, ({ hasMore }) => hasMore),
        moreText
      ),
      onRetry: Option.map(
        Option.filter(model.failed, () => !isReading),
        () => HandFolderPickerMessage.ClickedRetry()
      ),
      onClose: Option.some(HandFolderPickerMessage.ClickedClose()),
    }).on(
      "keydown",
      (press) =>
        isBareEscape(press)
          ? HandFolderPickerMessage.ClickedClose()
          : undefined,
      { preventDefault: true }
    );
  },
});
