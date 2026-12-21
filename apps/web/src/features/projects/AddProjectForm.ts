import { folderNameOf, joinFolder } from "@cairn/domain/FolderName";
import { parseGitHubRepo } from "@cairn/domain/GitHubRepo";
import { BrainId, ProjectId } from "@cairn/domain/Ids";
import { Title, WorkspacePath } from "@cairn/domain/Types";
import { Option, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import type { View } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { Button, buttonDefaults } from "../../kit/Button.ts";
import {
  classNames,
  FEEDBACK_MOTION,
  FOCUS_RING,
  HIT_HEIGHT,
  PRESS_FEEDBACK,
  TYPE,
  WEIGHT_MEDIUM,
} from "../../kit/Classes.ts";
import { fieldDefaults, TextField } from "../../kit/Field.ts";
import {
  BrowseFolders,
  CloneRepo,
  CreateRepo,
} from "../../queries/BrainCommands.ts";
import type { BrainCallFailed } from "../../queries/BrainCommands.ts";
import { brainLayer } from "../../queries/BrainScope.ts";
import { FolderListing } from "../../queries/BrainWire.ts";
import type { NewFolder } from "../../queries/BrainWire.ts";
import { CairnUi } from "../../queries/CairnUi.ts";
import { MintId } from "../../queries/ClientCommands.ts";
import { callFailureText, commandFailureText } from "../Describe.ts";
import { BRAIN_FOLDERS, FolderBrowser } from "./FolderBrowser.ts";

export const AddProjectSource = Schema.Literals(["folder", "github", "new"]);

export type AddProjectSource = typeof AddProjectSource.Type;

export const AddProjectMessage = UiSchema.TaggedEnum({
  PickedSource: { source: AddProjectSource },
  UpdatedTitle: { text: Schema.String },
  UpdatedRoot: { text: Schema.String },
  UpdatedAddress: { text: Schema.String },
  UpdatedParent: { text: Schema.String },
  ClickedBrowse: {},
  OpenedFolder: { path: Schema.String },
  ListedFolders: { listing: FolderListing },
  FailedBrowse: { reason: Schema.String, folder: Schema.Option(Schema.String) },
  ClickedUseFolder: {},
  ClickedAdd: {},
  PlacedFolder: { path: Schema.String, title: Schema.String },
  FailedPlace: { reason: Schema.String },
  MintedProject: { projectId: Schema.String },
  Added: { projectId: ProjectId },
  Failed: { reason: Schema.String },
  FailedScope: {},
});

export type AddProjectMessage = typeof AddProjectMessage.Type;

export const AddProjectEvents = UiSchema.TaggedEnum({
  Added: { projectId: ProjectId },
});

export const AddProjectProps = Schema.Struct({
  brainId: BrainId,
  submitLabel: Schema.String,
});

export type AddProjectProps = typeof AddProjectProps.Type;

export const AddProjectModel = Schema.Struct({
  source: AddProjectSource,
  title: Schema.String,
  root: Schema.String,
  address: Schema.String,
  parent: Schema.String,
  isPlacing: Schema.Boolean,
  isBrowsing: Schema.Boolean,
  listing: Schema.Option(FolderListing),
  browseError: Schema.Option(Schema.String),
  error: Schema.Option(Schema.String),
});

export type AddProjectModel = typeof AddProjectModel.Type;

const EMPTY_FORM: AddProjectModel = {
  source: "folder",
  title: "",
  root: "",
  address: "",
  parent: "",
  isPlacing: false,
  isBrowsing: false,
  listing: Option.none(),
  browseError: Option.none(),
  error: Option.none(),
};

const isTitle = Schema.is(Title);

const isRoot = Schema.is(WorkspacePath);

const isAbsolute = (folder: string): boolean => folder.startsWith("/");

const AddProjectDef = Html.component({
  name: "AddProjectForm",
  props: AddProjectProps,
  model: AddProjectModel,
  message: AddProjectMessage,
  events: AddProjectEvents,
});

export const FOLDER_REFUSALS: ReadonlyArray<string> = [
  "folder_unreadable",
  "folder_not_found",
  "folder_exists",
  "clone_failed",
  "clone_timed_out",
  "create_failed",
  "git_unavailable",
];

const folderFailureText = (failure: BrainCallFailed): string =>
  failure._tag === "BrainRequestFailed" &&
  Option.exists(failure.code, (code) => FOLDER_REFUSALS.includes(code))
    ? Option.getOrElse(failure.detail, () => callFailureText(failure))
    : callFailureText(failure);

export const lastSegmentOf = (folder: string): string =>
  folder.split("/").findLast((part) => part !== "") ?? "";

const browse = (brainId: BrainId, folder: Option.Option<string>) =>
  BrowseFolders.make({ brainId, folder }).pipe(
    Command.match({
      onSuccess: (listing) => AddProjectMessage.ListedFolders({ listing }),
      onFailure: (failure) =>
        AddProjectMessage.FailedBrowse({
          reason: folderFailureText(failure),
          folder,
        }),
    })
  );

const mint = MintId.make({ prefix: "project" }).pipe(
  Command.map((projectId) => AddProjectMessage.MintedProject({ projectId }))
);

const placed = (title: string) => ({
  onSuccess: (folder: NewFolder) =>
    AddProjectMessage.PlacedFolder({ path: folder.path, title }),
  onFailure: (failure: BrainCallFailed) =>
    AddProjectMessage.FailedPlace({ reason: folderFailureText(failure) }),
});

const FolderPath = Html.ref("AddProjectForm.folderPath", "p");

const handleListed = AddProjectDef.update("ListedFolders", ($, { listing }) => {
  const listed = $.evolve({ listing: Option.some(listing) });

  return Option.isSome($.model.listing)
    ? listed.run(HtmlCommand.focus(FolderPath, () => Component.noop))
    : listed;
});

const handleFailedBrowse = AddProjectDef.update(
  "FailedBrowse",
  ($, { reason, folder }) => {
    const failed = $.evolve({ browseError: Option.some(reason) });

    return Option.isNone($.model.listing) && Option.isSome(folder)
      ? failed.run(browse($.props.brainId, Option.none()))
      : failed;
  }
);

const handleBrowse = AddProjectDef.update("ClickedBrowse", ($) => {
  if ($.model.isBrowsing) {
    return $.evolve({ isBrowsing: false });
  }

  const typed = (
    $.model.source === "folder" ? $.model.root : $.model.parent
  ).trim();

  return $.evolve({
    isBrowsing: true,
    listing: Option.none(),
    browseError: Option.none(),
  }).run(
    browse(
      $.props.brainId,
      isAbsolute(typed) ? Option.some(typed) : Option.none()
    )
  );
});

const handleUseFolder = AddProjectDef.update("ClickedUseFolder", ($) =>
  Option.match($.model.listing, {
    onNone: () => $.model,
    onSome: ({ path }) =>
      $.model.source === "folder"
        ? $.evolve({
            root: path,
            title: (title) =>
              title.trim() === "" ? lastSegmentOf(path) : title,
            isBrowsing: false,
            error: Option.none(),
          })
        : $.evolve({
            parent: path,
            isBrowsing: false,
            error: Option.none(),
          }),
  })
);

const handleAdd = AddProjectDef.update("ClickedAdd", ($) => {
  const title = $.model.title.trim();
  const parent = $.model.parent.trim();

  if ($.model.isPlacing) {
    return $.model;
  }

  if ($.model.source === "folder") {
    if (!isTitle(title)) {
      return $.evolve({ error: Option.some("Name the project.") });
    }

    if (!isRoot($.model.root.trim())) {
      return $.evolve({
        error: Option.some("Give the project's folder on the brain's host."),
      });
    }

    return $.evolve({ error: Option.none() }).run(mint);
  }

  if ($.model.source === "github") {
    const repo = parseGitHubRepo($.model.address);

    if (Option.isNone(repo)) {
      return $.evolve({
        error: Option.some(
          "Enter a GitHub repo's address, such as https://github.com/owner/repo."
        ),
      });
    }

    if (!isAbsolute(parent)) {
      return $.evolve({
        error: Option.some("Pick the folder on the brain to clone into."),
      });
    }

    if (title !== "" && !isTitle(title)) {
      return $.evolve({ error: Option.some("Shorten the project's name.") });
    }

    return $.evolve({
      error: Option.none(),
      isPlacing: true,
      isBrowsing: false,
    }).run(
      CloneRepo.make({
        brainId: $.props.brainId,
        request: { address: $.model.address.trim(), parent },
      }).pipe(Command.match(placed(title === "" ? repo.value.name : title)))
    );
  }

  if (!isTitle(title) || Option.isNone(folderNameOf(title))) {
    return $.evolve({
      error: Option.some("Name the project with letters or numbers."),
    });
  }

  if (!isAbsolute(parent)) {
    return $.evolve({
      error: Option.some("Pick the folder on the brain to create it in."),
    });
  }

  return $.evolve({
    error: Option.none(),
    isPlacing: true,
    isBrowsing: false,
  }).run(
    CreateRepo.make({
      brainId: $.props.brainId,
      request: { title, parent },
    }).pipe(Command.match(placed(title)))
  );
});

const handleMinted = AddProjectDef.update(
  "MintedProject",
  ($, { projectId }) => {
    const minted = ProjectId.make(projectId);

    return $.run(
      CairnUi.AddProject.make({
        input: {
          projectId: minted,
          title: $.model.title.trim(),
          root: $.model.root.trim(),
          isScratch: false,
        },
      }).pipe(
        Command.match({
          onSuccess: () => AddProjectMessage.Added({ projectId: minted }),
          onFailure: (failure) =>
            AddProjectMessage.Failed({ reason: commandFailureText(failure) }),
        })
      )
    );
  }
);

const SOURCES: ReadonlyArray<readonly [AddProjectSource, string]> = [
  ["folder", "Existing folder"],
  ["github", "GitHub repo"],
  ["new", "New project"],
];

const USE_LABEL: Readonly<Record<AddProjectSource, string>> = {
  folder: "Use this folder",
  github: "Clone here",
  new: "Create here",
};

const PLACING_TEXT: Readonly<Record<AddProjectSource, string>> = {
  folder: "",
  github: "Cloning the repo onto the brain. A large one takes a while.",
  new: "Creating the repo on the brain.",
};

const submitTextOf = (source: AddProjectSource, folderText: string): string =>
  ({
    folder: folderText,
    github: "Clone and add",
    new: "Create and add",
  })[source];

const SOURCE_TAB = classNames(
  "h-7 min-w-0 flex-1 cursor-pointer truncate rounded-[6px] px-(--space-2)",
  TYPE.small,
  WEIGHT_MEDIUM,
  HIT_HEIGHT,
  FOCUS_RING,
  FEEDBACK_MOTION,
  PRESS_FEEDBACK
);

const sourcePicker = (
  h: Html.H<AddProjectMessage>,
  current: AddProjectSource
) =>
  h.div
    .attrs({
      "data-slot": "project-source",
      role: "group",
      "aria-label": "Where the project comes from",
    })
    .class("flex gap-0.5 rounded-[8px] bg-surface-sunken p-0.5")
    .children(
      SOURCES.map(([source, word]) =>
        h.button
          .key(source)
          .attrs({
            type: "button",
            "aria-pressed": source === current ? "true" : "false",
          })
          .class(
            SOURCE_TAB,
            source === current
              ? "bg-select-3 text-ink-1 shadow-xs"
              : "text-ink-3 hover:text-ink-1"
          )
          .on("click", AddProjectMessage.PickedSource({ source }))
          .children(word)
      )
    );

const destinationHint = (
  parent: string,
  name: Option.Option<string>,
  lead: string,
  otherwise: string
): string =>
  Option.match(
    Option.filter(name, () => isAbsolute(parent.trim())),
    {
      onNone: () => otherwise,
      onSome: (folder) => `${lead} ${joinFolder(parent.trim(), folder)}.`,
    }
  );

const browseButton = (h: Html.H<AddProjectMessage>, isBrowsing: boolean) =>
  Button(
    h,
    {
      ...buttonDefaults<AddProjectMessage>(),
      variant: "ghost",
      size: "small",
      isPressed: Option.some(isBrowsing),
      onPress: Option.some(AddProjectMessage.ClickedBrowse()),
    },
    ["Browse"]
  );

const titleField = (
  h: Html.H<AddProjectMessage>,
  model: AddProjectModel,
  placeholder: string,
  hint: Option.Option<string>
) =>
  TextField(h, {
    ...fieldDefaults("project-title", "Project name", model.title, (text) =>
      AddProjectMessage.UpdatedTitle({ text })
    ),
    placeholder: Option.some(placeholder),
    hint,
  });

const parentField = (
  h: Html.H<AddProjectMessage>,
  model: AddProjectModel,
  label: string,
  hint: string
) =>
  TextField(h, {
    ...fieldDefaults("project-parent", label, model.parent, (text) =>
      AddProjectMessage.UpdatedParent({ text })
    ),
    placeholder: Option.some("/home/me/code"),
    hint: Option.some(hint),
    trailing: Option.some(browseButton(h, model.isBrowsing)),
  });

const sourceFields = (
  h: Html.H<AddProjectMessage>,
  model: AddProjectModel,
  browser: View.Children<AddProjectMessage, never>[number]
) => {
  if (model.source === "folder") {
    return [
      titleField(h, model, "My app", Option.none()),
      TextField(h, {
        ...fieldDefaults(
          "project-root",
          "Folder on the brain",
          model.root,
          (text) => AddProjectMessage.UpdatedRoot({ text })
        ),
        placeholder: Option.some("/home/me/code/my-app"),
        hint: Option.some("The checkout the brain's arms work in."),
        trailing: Option.some(browseButton(h, model.isBrowsing)),
      }),
      browser,
    ];
  }

  if (model.source === "github") {
    const repo = Option.map(parseGitHubRepo(model.address), ({ name }) => name);

    return [
      TextField(h, {
        ...fieldDefaults(
          "project-address",
          "GitHub repo",
          model.address,
          (text) => AddProjectMessage.UpdatedAddress({ text })
        ),
        placeholder: Option.some("https://github.com/owner/repo"),
        hint: Option.some("Its address on GitHub, or owner/repo."),
      }),
      parentField(
        h,
        model,
        "Clone into",
        destinationHint(
          model.parent,
          repo,
          "Clones to",
          "The folder on the brain that will hold the clone."
        )
      ),
      browser,
      titleField(
        h,
        model,
        Option.getOrElse(repo, () => "My app"),
        Option.some("Leave empty to use the repo's name.")
      ),
    ];
  }

  return [
    titleField(h, model, "My app", Option.none()),
    parentField(
      h,
      model,
      "Create in",
      destinationHint(
        model.parent,
        folderNameOf(model.title),
        "Creates",
        "The folder on the brain that will hold the new repo."
      )
    ),
    browser,
  ];
};

export const AddProjectFormNoDeps = AddProjectDef.make({
  init: () => EMPTY_FORM,
  update: {
    PickedSource: ($, { source }) =>
      $.model.isPlacing
        ? $.model
        : $.evolve({ source, isBrowsing: false, error: Option.none() }),
    UpdatedTitle: ($, { text }) => $.evolve({ title: text }),
    UpdatedRoot: ($, { text }) => $.evolve({ root: text }),
    UpdatedAddress: ($, { text }) => $.evolve({ address: text }),
    UpdatedParent: ($, { text }) => $.evolve({ parent: text }),
    ClickedBrowse: handleBrowse,
    OpenedFolder: ($, { path }) =>
      $.evolve({ browseError: Option.none() }).run(
        browse($.props.brainId, Option.some(path))
      ),
    ListedFolders: handleListed,
    FailedBrowse: handleFailedBrowse,
    ClickedUseFolder: handleUseFolder,
    ClickedAdd: handleAdd,
    PlacedFolder: ($, { path, title }) =>
      $.evolve({
        source: "folder",
        root: path,
        title,
        isPlacing: false,
      }).run(mint),
    FailedPlace: ($, { reason }) =>
      $.evolve({ isPlacing: false, error: Option.some(reason) }),
    MintedProject: handleMinted,
    Added: ($, { projectId }) =>
      $.evolve(EMPTY_FORM).emit(AddProjectEvents.Added({ projectId })),
    Failed: ($, { reason }) => $.evolve({ error: Option.some(reason) }),
    FailedScope: ($) =>
      $.evolve({
        isPlacing: false,
        error: Option.some("The brain is not connected. Try again once it is."),
      }),
  },
  view: (h, model) =>
    h.form
      .attrs({ "data-slot": "add-project", "aria-label": "Add a project" })
      .class("flex flex-col gap-(--space-3)")
      .on("submit", AddProjectMessage.ClickedAdd())
      .children(
        h.input.attrs({
          type: "submit",
          hidden: "",
          tabindex: "-1",
          "aria-hidden": "true",
        }),
        sourcePicker(h, model.source),
        sourceFields(
          h,
          model,
          model.isBrowsing &&
            FolderBrowser(h, {
              place: BRAIN_FOLDERS,
              listing: model.listing,
              error: model.browseError,
              isReading: h.isRunning(BrowseFolders),
              useLabel: USE_LABEL[model.source],
              pathRef: FolderPath,
              onOpen: (path) => AddProjectMessage.OpenedFolder({ path }),
              onUse: AddProjectMessage.ClickedUseFolder(),
              canUse: true,
              note: Option.none(),
              onRetry: Option.none(),
              onClose: Option.none(),
            })
        ),
        model.isPlacing &&
          h.p
            .attr("role", "status")
            .class("text-ink-3", TYPE.small)
            .children(PLACING_TEXT[model.source]),
        h.div.class("flex justify-end").children(
          Button(
            h,
            {
              ...buttonDefaults<AddProjectMessage>(),
              variant: "primary",
              isBusy:
                model.isPlacing ||
                h.isRunning(MintId) ||
                h.isRunning(CairnUi.AddProject),
              onPress: Option.some(AddProjectMessage.ClickedAdd()),
            },
            [submitTextOf(model.source, h.props.submitLabel)]
          )
        ),
        Option.isSome(model.error) &&
          h.p
            .attr("role", "alert")
            .class("text-tone-failed", TYPE.small)
            .children(model.error.value)
      ),
});

export const AddProjectFormForBrain = Component.provide(
  AddProjectFormNoDeps,
  {
    key: (props: AddProjectProps) => props.brainId,
    layer: brainLayer,
  },
  { onFailure: () => AddProjectMessage.FailedScope() }
);
