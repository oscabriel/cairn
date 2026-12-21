import { BrainId, ProjectId } from "@cairn/domain/Ids";
import { HandName, HandPath } from "@cairn/domain/Types";
import {
  HandFolderLine,
  ProjectLocation,
} from "@cairn/domain/views/MachinesView";
import { Option, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import type { Renderer } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { Button, buttonDefaults } from "../../kit/Button.ts";
import {
  classNames,
  FEEDBACK_MOTION,
  FOCUS_RING,
  MEASURED,
  TOUCH_INPUT_TEXT,
  TYPE,
  WEIGHT_MEDIUM,
} from "../../kit/Classes.ts";
import { fieldDefaults, TextField } from "../../kit/Field.ts";
import { Icon } from "../../kit/Icons.ts";
import { ClearHandFolder, SetHandFolder } from "../../queries/HandCalls.ts";
import { decodeHandFolder, handFolderProblem } from "./HandFields.ts";
import { HandFolderPickerNoDeps } from "./HandFolderPicker.ts";
import {
  CODE_TEXT,
  confirmRow,
  handFailureText,
  noticeLine,
  press,
  problemLine,
} from "./MachineParts.ts";
import { checkedText } from "./MachineStatus.ts";

const FolderDraft = Schema.Struct({
  projectId: Schema.Option(ProjectId),
  folder: Schema.String,
  isChange: Schema.Boolean,
  isPicked: Schema.Boolean,
  isBrowsing: Schema.Boolean,
});

export const HandFoldersMessage = UiSchema.TaggedEnum({
  ClickedLink: {},
  ClickedChange: { projectId: ProjectId, folder: Schema.String },
  PickedProject: { projectId: Schema.Option(ProjectId) },
  UpdatedFolder: { text: Schema.String },
  ClickedBrowse: {},
  ClosedPicker: {},
  PickedFolder: { folder: HandPath },
  ClickedSave: {},
  Saved: { projectId: ProjectId, notice: Schema.String },
  SaveFailed: { projectId: ProjectId, reason: Schema.String },
  CancelledDraft: {},
  AskedClear: { projectId: ProjectId },
  CancelledClear: {},
  ConfirmedClear: {},
  Cleared: {},
  ClearFailed: { reason: Schema.String },
});

export type HandFoldersMessage = typeof HandFoldersMessage.Type;

export const HandFoldersProps = Schema.Struct({
  brainId: BrainId,
  name: HandName,
  title: Schema.String,
  folders: Schema.Array(HandFolderLine),
  projects: Schema.Array(ProjectLocation),
});

export type HandFoldersProps = typeof HandFoldersProps.Type;

export const HandFoldersModel = Schema.Struct({
  draft: Schema.Option(FolderDraft),
  clearing: Schema.Option(ProjectId),
  notice: Schema.Option(Schema.String),
  problem: Schema.Option(Schema.String),
  clearProblem: Schema.Option(Schema.String),
  saving: Schema.Boolean,
  unlinking: Schema.Boolean,
});

export type HandFoldersModel = typeof HandFoldersModel.Type;

const HandFoldersDef = Html.component({
  name: "HandFolders",
  props: HandFoldersProps,
  model: HandFoldersModel,
  message: HandFoldersMessage,
});

const Heading = Html.ref("HandFolders.heading", "h4");

const LinkButton = Html.ref("HandFolders.link", "button");

const ChangeButton = Html.ref("HandFolders.change", "button");

const UnlinkButton = Html.ref("HandFolders.unlink", "button");

const KeepButton = Html.ref("HandFolders.keep", "button");

const ProjectPicker = Html.ref("HandFolders.project", "select");

const FolderField = Html.ref("HandFolders.folder", "input");

const BrowseButton = Html.ref("HandFolders.browse", "button");

const focusOn = <N extends HTMLElement>(ref: Renderer.Ref<N>) =>
  HtmlCommand.focus(ref, () => Component.noop);

type H = Html.H<HandFoldersMessage>;

interface Shown {
  readonly props: HandFoldersProps;
  readonly model: HandFoldersModel;
}

export const gitText = ({
  isGit,
  branch,
}: Pick<HandFolderLine, "isGit" | "branch">): string =>
  Option.match(branch, {
    onNone: () => (isGit ? "Git, no branch" : "No Git repository"),
    onSome: (name) => `Branch ${name}`,
  });

export const foundText = (
  title: string,
  found: Pick<HandFolderLine, "folder" | "isGit" | "branch">
): string => {
  const at = Option.match(found.branch, {
    onNone: () => (found.isGit ? "" : ", without a Git repository"),
    onSome: (branch) => `, on branch ${branch}`,
  });

  return `Found ${found.folder} on ${title}${at}. Linked.`;
};

export const linkableProjects = ({
  projects,
  folders,
}: Pick<
  HandFoldersProps,
  "projects" | "folders"
>): ReadonlyArray<ProjectLocation> =>
  projects.filter(
    ({ projectId }) => !folders.some((held) => held.projectId === projectId)
  );

const folderInDraft = ({
  folder,
  isPicked,
}: Pick<typeof FolderDraft.Type, "folder" | "isPicked">) =>
  decodeHandFolder(isPicked ? folder : folder.trim());

const isPickerOpen = ({ draft }: HandFoldersModel): boolean =>
  Option.exists(draft, ({ isBrowsing }) => isBrowsing);

const handleSave = HandFoldersDef.update("ClickedSave", ($) => {
  if ($.model.saving || isPickerOpen($.model)) {
    return $.model;
  }

  const ready = Option.flatMap($.model.draft, (draft) =>
    Option.all({ projectId: draft.projectId, folder: folderInDraft(draft) })
  );

  return Option.match(ready, {
    onNone: () =>
      $.evolve({
        problem: Option.some(
          "Choose a project and enter its absolute folder on that machine."
        ),
      }),
    onSome: ({ projectId, folder }) =>
      $.evolve({
        problem: Option.none(),
        notice: Option.none(),
        saving: true,
      }).run(
        SetHandFolder.make({
          brainId: $.props.brainId,
          request: { name: $.props.name, projectId, folder },
        }).pipe(
          Command.match({
            onSuccess: ({ found }) =>
              HandFoldersMessage.Saved({
                projectId,
                notice: foundText($.props.title, found),
              }),
            onFailure: (failure) =>
              HandFoldersMessage.SaveFailed({
                projectId,
                reason: handFailureText(failure),
              }),
          })
        )
      ),
  });
});

const isDraftOf = (
  { draft }: HandFoldersModel,
  projectId: ProjectId
): boolean =>
  Option.exists(draft, (shown) => Option.contains(shown.projectId, projectId));

const handleSaved = HandFoldersDef.update(
  "Saved",
  ($, { projectId, notice }) => {
    const next = $.evolve({ saving: false, notice: Option.some(notice) });

    if (!isDraftOf($.model, projectId)) {
      return next;
    }

    const closed = next.evolve({ draft: Option.none() });

    if (Option.exists($.model.draft, ({ isChange }) => isChange)) {
      return closed.run(focusOn(ChangeButton.at(projectId)));
    }

    const linksMore = linkableProjects($.props).some(
      (project) => project.projectId !== projectId
    );

    return closed.run(linksMore ? focusOn(LinkButton) : focusOn(Heading));
  }
);

const handleCancelledDraft = HandFoldersDef.update("CancelledDraft", ($) => {
  const changed = Option.flatMap(
    Option.filter($.model.draft, ({ isChange }) => isChange),
    ({ projectId }) => projectId
  );

  return $.evolve({ draft: Option.none(), problem: Option.none() }).run(
    focusOn(
      Option.match(changed, {
        onNone: () => LinkButton,
        onSome: (projectId) => ChangeButton.at(projectId),
      })
    )
  );
});

const handleCancelledClear = HandFoldersDef.update("CancelledClear", ($) => {
  const closed = $.evolve({ clearing: Option.none() });

  return Option.match($.model.clearing, {
    onNone: () => closed,
    onSome: (projectId) => closed.run(focusOn(UnlinkButton.at(projectId))),
  });
});

const handleClear = HandFoldersDef.update("ConfirmedClear", ($) => {
  if ($.model.unlinking) {
    return $.model;
  }

  return Option.match($.model.clearing, {
    onNone: () => $.model,
    onSome: (projectId) =>
      $.evolve({ unlinking: true, clearProblem: Option.none() }).run(
        ClearHandFolder.make({
          brainId: $.props.brainId,
          request: { name: $.props.name, projectId },
        }).pipe(
          Command.match({
            onSuccess: () => HandFoldersMessage.Cleared(),
            onFailure: (failure) =>
              HandFoldersMessage.ClearFailed({
                reason: handFailureText(failure),
              }),
          })
        )
      ),
  });
});

const projectPicker = (
  h: H,
  picked: Option.Option<ProjectId>,
  projects: ReadonlyArray<ProjectLocation>
) =>
  h.label
    .class(
      "flex min-w-0 flex-col gap-(--space-1) text-ink-1",
      TYPE.ui,
      WEIGHT_MEDIUM
    )
    .children(
      "Project",
      h.select
        .ref(ProjectPicker)
        .attrs({ "aria-label": "Project", name: "project" })
        .class(
          classNames(
            "h-8 w-full min-w-0 rounded-(--radius-small) bg-select-2 px-2 text-ink-1 hover:bg-select-3 pointer-coarse:min-h-(--hit-target)",
            FOCUS_RING,
            FEEDBACK_MOTION,
            TOUCH_INPUT_TEXT
          ),
          TYPE.ui
        )
        .value(Option.getOrElse(picked, () => ""))
        .on("change", ({ value }) =>
          HandFoldersMessage.PickedProject({
            projectId: Option.map(
              Option.fromUndefinedOr(
                projects.find(({ projectId }) => projectId === value)
              ),
              ({ projectId }) => projectId
            ),
          })
        )
        .children(
          h.option
            .key("none")
            .attr("value", "")
            .selected(Option.isNone(picked))
            .children("Choose a project"),
          projects.map(({ projectId, title }) =>
            h.option
              .key(projectId)
              .attr("value", projectId)
              .selected(Option.contains(picked, projectId))
              .children(title)
          )
        )
    );

const browseButton = (h: H, title: string, isBrowsing: boolean) =>
  Button(
    h,
    {
      ...buttonDefaults<HandFoldersMessage>(),
      variant: "ghost",
      size: "small",
      isPressed: Option.some(isBrowsing),
      label: Option.some(`Browse folders on ${title}`),
      element: Option.some(h.button.ref(BrowseButton)),
      onPress: Option.some(HandFoldersMessage.ClickedBrowse()),
    },
    ["Browse"]
  );

const folderForm = (
  h: H,
  { props, model }: Shown,
  draft: typeof FolderDraft.Type,
  shownAbove: Option.Option<string> = Option.none()
) => {
  const heldId = `hand-folder-held-${props.name}`;
  const showsWhole =
    draft.isPicked &&
    !draft.isBrowsing &&
    !Option.contains(shownAbove, draft.folder);

  return h.form
    .attr("data-slot", "folder-form")
    .class(
      "flex min-w-0 flex-col gap-(--space-3) rounded-(--radius-medium) bg-select-1 p-(--space-3)"
    )
    .on("submit", HandFoldersMessage.ClickedSave(), { preventDefault: true })
    .children(
      !draft.isChange &&
        projectPicker(h, draft.projectId, linkableProjects(props)),
      h.div.class("flex min-w-0 flex-col gap-(--space-1)").children(
        TextField(h, {
          ...fieldDefaults(
            `hand-folder-${props.name}`,
            `Folder on ${props.title}`,
            draft.folder,
            (text) => HandFoldersMessage.UpdatedFolder({ text })
          ),
          holds: "path",
          enter: Option.some("done"),
          inputRef: Option.some(FolderField),
          placeholder: Option.some("/Users/me/code/project"),
          hint: showsWhole
            ? Option.none()
            : Option.some("Its absolute path on that machine."),
          error: Option.orElse(
            handFolderProblem(draft.folder),
            () => model.problem
          ),
          keepsOutOfPasswordManagers: true,
          trailing: Option.some(browseButton(h, props.title, draft.isBrowsing)),
        }),
        showsWhole &&
          h.p
            .attr("data-slot", "folder-chosen")
            .class("break-all text-ink-2", MEASURED, TYPE.small)
            .children(draft.folder)
      ),
      draft.isBrowsing &&
        HandFolderPickerNoDeps(h, {
          key: `browse:${props.name}`,
          props: {
            brainId: props.brainId,
            name: props.name,
            title: props.title,
            start: folderInDraft(draft),
          },
          onEmit: {
            Picked: ({ folder }) => HandFoldersMessage.PickedFolder({ folder }),
            Closed: () => HandFoldersMessage.ClosedPicker(),
          },
        }),
      h.input.attrs({ type: "submit", hidden: "", tabindex: "-1" }),
      draft.isBrowsing &&
        h.p
          .attrs({ id: heldId, "data-slot": "folder-held" })
          .class("text-end text-ink-3", TYPE.small)
          .children(
            `Use a folder or close the folders before you ${draft.isChange ? "save" : "link"}.`
          ),
      h.div.class("flex flex-wrap justify-end gap-(--space-2)").children(
        press(h, "Cancel", HandFoldersMessage.CancelledDraft(), {
          variant: "ghost",
        }),
        press(
          h,
          draft.isChange ? "Save folder" : "Link folder",
          HandFoldersMessage.ClickedSave(),
          {
            variant: "primary",
            busy: model.saving,
            ...(draft.isBrowsing ? { describedBy: heldId } : {}),
            disabled:
              draft.isBrowsing ||
              Option.isNone(draft.projectId) ||
              Option.isNone(folderInDraft(draft)),
          }
        )
      )
    );
};

const folderRow = (h: H, shown: Shown, line: HandFolderLine) => {
  const { props, model } = shown;
  const changing = Option.filter(
    model.draft,
    (draft) =>
      draft.isChange && Option.contains(draft.projectId, line.projectId)
  );
  const isClearing = Option.contains(model.clearing, line.projectId);

  return h.li
    .key(line.projectId)
    .attrs({ "data-slot": "hand-folder", "data-project": line.projectId })
    .class(
      "flex min-w-0 flex-col gap-(--space-2) border-t border-stroke-1 py-(--space-2) first:border-t-0"
    )
    .children(
      h.div
        .class("flex min-w-0 flex-wrap items-center gap-(--space-2)")
        .children(
          h.div
            .class("flex min-w-0 flex-1 basis-52 flex-col max-sm:basis-full")
            .children(
              h.span
                .class("truncate text-ink-1", TYPE.ui, WEIGHT_MEDIUM)
                .attr("title", line.projectTitle)
                .children(line.projectTitle),
              h.code.class("text-ink-2", CODE_TEXT).children(line.folder),
              h.span
                .class("text-ink-3", TYPE.small)
                .children(
                  `${gitText(line)} · ${checkedText(Option.some(line.checkedAt))}`
                )
            ),
          Option.isNone(changing) &&
            !isClearing &&
            h.span.class("ms-auto inline-flex gap-(--space-1)").children(
              press(
                h,
                "Change",
                HandFoldersMessage.ClickedChange({
                  projectId: line.projectId,
                  folder: line.folder,
                }),
                {
                  variant: "ghost",
                  name: `Change the folder of ${line.projectTitle}`,
                  ref: ChangeButton.at(line.projectId),
                }
              ).key("change"),
              press(
                h,
                "Unlink",
                HandFoldersMessage.AskedClear({ projectId: line.projectId }),
                {
                  variant: "ghost",
                  name: `Unlink ${line.projectTitle}`,
                  ref: UnlinkButton.at(line.projectId),
                }
              ).key("unlink")
            )
        ),
      Option.isSome(changing) &&
        folderForm(h, shown, changing.value, Option.some(line.folder)),
      isClearing &&
        confirmRow(h, {
          slot: "folder-clear",
          label: `Unlink ${line.projectTitle}?`,
          text: `Unlink this folder? The files stay on ${props.title}, and no new work of this project starts there.`,
          keep: "Keep",
          confirm: "Unlink folder",
          keepRef: KeepButton,
          busy: model.unlinking,
          onKeep: HandFoldersMessage.CancelledClear(),
          onConfirm: HandFoldersMessage.ConfirmedClear(),
        }),
      isClearing && problemLine(h, "folder-clear-error", model.clearProblem)
    );
};

export const SEPARATE_COPY_TEXT =
  "Each folder is its own copy of the project. Cairn does not sync it with the brain's copy.";

export const HandFoldersNoDeps = HandFoldersDef.make({
  init: () => ({
    draft: Option.none(),
    clearing: Option.none(),
    notice: Option.none(),
    problem: Option.none(),
    clearProblem: Option.none(),
    saving: false,
    unlinking: false,
  }),
  update: {
    ClickedLink: ($) => {
      const linkable = linkableProjects($.props);

      return $.evolve({
        draft: Option.some({
          projectId:
            linkable.length === 1
              ? Option.map(
                  Option.fromUndefinedOr(linkable[0]),
                  ({ projectId }) => projectId
                )
              : Option.none(),
          folder: "",
          isChange: false,
          isPicked: false,
          isBrowsing: false,
        }),
        clearing: Option.none(),
        notice: Option.none(),
        problem: Option.none(),
      }).run(focusOn(ProjectPicker));
    },
    ClickedChange: ($, { projectId, folder }) =>
      $.evolve({
        draft: Option.some({
          projectId: Option.some(projectId),
          folder,
          isChange: true,
          isPicked: true,
          isBrowsing: false,
        }),
        clearing: Option.none(),
        notice: Option.none(),
        problem: Option.none(),
      }).run(focusOn(FolderField)),
    PickedProject: ($, { projectId }) =>
      $.evolve({
        draft: Option.map((draft) => ({ ...draft, projectId })),
        problem: Option.none(),
      }),
    UpdatedFolder: ($, { text }) =>
      $.evolve({
        draft: Option.map((draft) => ({
          ...draft,
          folder: text,
          isPicked: false,
          isBrowsing: false,
        })),
        problem: Option.none(),
      }),
    ClickedBrowse: ($) =>
      $.evolve({
        draft: Option.map((draft) => ({
          ...draft,
          isBrowsing: !draft.isBrowsing,
        })),
      }),
    ClosedPicker: ($) =>
      $.evolve({
        draft: Option.map((draft) => ({ ...draft, isBrowsing: false })),
      }).run(focusOn(BrowseButton)),
    PickedFolder: ($, { folder }) =>
      $.evolve({
        draft: Option.map((draft) => ({
          ...draft,
          folder,
          isPicked: true,
          isBrowsing: false,
        })),
        problem: Option.none(),
      }).run(focusOn(BrowseButton)),
    ClickedSave: handleSave,
    Saved: handleSaved,
    SaveFailed: ($, { projectId, reason }) =>
      $.evolve({
        saving: false,
        problem: isDraftOf($.model, projectId)
          ? Option.some(reason)
          : $.model.problem,
      }),
    CancelledDraft: handleCancelledDraft,
    AskedClear: ($, { projectId }) =>
      $.evolve({
        clearing: Option.some(projectId),
        draft: Option.none(),
        notice: Option.none(),
        clearProblem: Option.none(),
      }).run(focusOn(KeepButton)),
    CancelledClear: handleCancelledClear,
    ConfirmedClear: handleClear,
    Cleared: ($) =>
      $.evolve({
        unlinking: false,
        clearing: Option.none(),
        notice: Option.some("Folder unlinked."),
      }).run(focusOn(Heading)),
    ClearFailed: ($, { reason }) =>
      $.evolve({ unlinking: false, clearProblem: Option.some(reason) }),
  },
  view: (h, model) => {
    const { folders, projects, title } = h.props;
    const shown: Shown = { props: h.props, model };
    const linking = Option.filter(model.draft, (draft) => !draft.isChange);
    const canLink = linkableProjects(h.props).length > 0;

    return h.section
      .attrs({
        "data-slot": "hand-folders",
        "aria-label": `Project folders on ${title}`,
      })
      .class("flex min-w-0 flex-col gap-(--space-2)")
      .children(
        h.div
          .class("flex flex-wrap items-center justify-between gap-(--space-2)")
          .children(
            h.h4
              .ref(Heading)
              .attr("tabindex", "-1")
              .class(
                classNames("rounded-(--radius-small) text-ink-1", FOCUS_RING),
                TYPE.ui,
                WEIGHT_MEDIUM
              )
              .children("Project folders"),
            Option.isNone(linking) &&
              canLink &&
              h.span.class("contents").children(
                press(
                  h,
                  "Link a project folder",
                  HandFoldersMessage.ClickedLink(),
                  {
                    name: `Link a project folder on ${title}`,
                    ref: LinkButton,
                  }
                )
              )
          ),
        folders.length > 0 &&
          h.ul.children(folders.map((line) => folderRow(h, shown, line))),
        folders.length === 0 &&
          h.p
            .class("flex items-start gap-(--space-1) text-ink-3", TYPE.small)
            .children(
              Icon(h, "Folder", "small"),
              projects.length === 0
                ? "This brain has no folder project to link yet."
                : "No folder linked yet. A captain can place work here once its project has one."
            ),
        Option.isSome(linking) && folderForm(h, shown, linking.value),
        noticeLine(h, "folder-notice", model.notice),
        (folders.length > 0 || Option.isSome(linking)) &&
          h.p.class("text-ink-3", TYPE.small).children(SEPARATE_COPY_TEXT)
      );
  },
});
