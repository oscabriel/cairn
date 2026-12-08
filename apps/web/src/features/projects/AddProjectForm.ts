import { BrainId, ProjectId } from "@cairn/domain/Ids";
import { Title, WorkspacePath } from "@cairn/domain/Types";
import { Option, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { Button, buttonDefaults } from "../../kit/Button.ts";
import { TYPE } from "../../kit/Classes.ts";
import { fieldDefaults, TextField } from "../../kit/Field.ts";
import { brainLayer } from "../../queries/BrainScope.ts";
import { CairnUi } from "../../queries/CairnUi.ts";
import { MintId } from "../../queries/ClientCommands.ts";
import { commandFailureText } from "../Describe.ts";

export const AddProjectMessage = UiSchema.TaggedEnum({
  UpdatedTitle: { text: Schema.String },
  UpdatedRoot: { text: Schema.String },
  ClickedAdd: {},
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
  title: Schema.String,
  root: Schema.String,
  error: Schema.Option(Schema.String),
});

export type AddProjectModel = typeof AddProjectModel.Type;

const isTitle = Schema.is(Title);

const isRoot = Schema.is(WorkspacePath);

const AddProjectDef = Html.component({
  name: "AddProjectForm",
  props: AddProjectProps,
  model: AddProjectModel,
  message: AddProjectMessage,
  events: AddProjectEvents,
});

const handleAdd = AddProjectDef.update("ClickedAdd", ($) => {
  if (!isTitle($.model.title.trim())) {
    return $.evolve({ error: Option.some("Name the project.") });
  }

  if (!isRoot($.model.root.trim())) {
    return $.evolve({
      error: Option.some("Give the project's folder on the brain's host."),
    });
  }

  return $.evolve({ error: Option.none() }).run(
    MintId.make({ prefix: "project" }).pipe(
      Command.map((projectId) => AddProjectMessage.MintedProject({ projectId }))
    )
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

export const AddProjectFormNoDeps = AddProjectDef.make({
  init: () => ({ title: "", root: "", error: Option.none() }),
  update: {
    UpdatedTitle: ($, { text }) => $.evolve({ title: text }),
    UpdatedRoot: ($, { text }) => $.evolve({ root: text }),
    ClickedAdd: handleAdd,
    MintedProject: handleMinted,
    Added: ($, { projectId }) =>
      $.evolve({ title: "", root: "" }).emit(
        AddProjectEvents.Added({ projectId })
      ),
    Failed: ($, { reason }) => $.evolve({ error: Option.some(reason) }),
    FailedScope: ($) =>
      $.evolve({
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
        TextField(h, {
          ...fieldDefaults(
            "project-title",
            "Project name",
            model.title,
            (text) => AddProjectMessage.UpdatedTitle({ text })
          ),
          placeholder: Option.some("My app"),
        }),
        TextField(h, {
          ...fieldDefaults(
            "project-root",
            "Folder on the brain",
            model.root,
            (text) => AddProjectMessage.UpdatedRoot({ text })
          ),
          placeholder: Option.some("/home/me/code/my-app"),
          hint: Option.some("The checkout the brain's arms work in."),
        }),
        h.div.class("flex justify-end").children(
          Button(
            h,
            {
              ...buttonDefaults<AddProjectMessage>(),
              variant: "primary",
              isBusy: h.isRunning(MintId) || h.isRunning(CairnUi.AddProject),
              onPress: Option.some(AddProjectMessage.ClickedAdd()),
            },
            [h.props.submitLabel]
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
