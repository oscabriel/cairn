import { BRAIN_KEY, BrainId, ThreadId } from "@cairn/domain/Ids";
import { HandName } from "@cairn/domain/Types";
import { handMachinesOf } from "@cairn/domain/views/MachinesView";
import type {
  Machines,
  ProjectLocation,
} from "@cairn/domain/views/MachinesView";
import { Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, Mount, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import {
  classNames,
  FOCUS_RING,
  TYPE,
  WEIGHT_MEDIUM,
  WEIGHT_STRONG,
} from "../../kit/Classes.ts";
import { Icon } from "../../kit/Icons.ts";
import { Sheet } from "../../kit/Sheet.ts";
import { CairnUi } from "../../queries/CairnUi.ts";
import { AddHandFormNoDeps } from "./AddHandForm.ts";
import { HandCardNoDeps } from "./HandCard.ts";
import {
  CODE_TEXT,
  FocusWasLost,
  press,
  TOUCH_CONTROLS,
} from "./MachineParts.ts";
import { machinesOf } from "./MachinePlace.ts";
import { NOT_ON_A_HAND_TEXT } from "./MachineStatus.ts";

export const MachinesSectionMessage = UiSchema.TaggedEnum({
  ClickedAdd: {},
  ClosedAdd: {},
  BeganRemoval: { name: HandName },
  SawRemoval: { focusLost: Schema.Boolean },
  OpenedThread: { threadId: ThreadId },
});

export type MachinesSectionMessage = typeof MachinesSectionMessage.Type;

export const MachinesSectionEvents = UiSchema.TaggedEnum({
  OpenedThread: { threadId: ThreadId },
});

const MachinesSectionDef = Html.component({
  name: "MachinesSection",
  props: Schema.Struct({ brainId: BrainId, brainName: Schema.String }),
  model: Schema.Struct({
    adding: Schema.Boolean,
    leaving: Schema.Option(HandName),
  }),
  message: MachinesSectionMessage,
  events: MachinesSectionEvents,
  queries: {
    machines: {
      query: CairnUi.MachinesView,
      args: () => ({ key: BRAIN_KEY }),
    },
  },
});

const AddButton = Html.ref("MachinesSection.add", "button");

type H = Html.H<MachinesSectionMessage>;

const SHOWN_PROJECTS = 4;

const projectRow = (h: H, { projectId, title, root }: ProjectLocation) =>
  h.li
    .key(projectId)
    .attr("data-slot", "brain-folder")
    .class("flex min-w-0 flex-col")
    .children(
      h.span
        .attr("title", title)
        .class("truncate text-ink-1", TYPE.small, WEIGHT_MEDIUM)
        .children(title),
      h.code.class("text-ink-3", CODE_TEXT).children(root)
    );

const projectList = (h: H, projects: ReadonlyArray<ProjectLocation>) => {
  const list = h.ul
    .attr("aria-label", "Project folders on this brain")
    .class("flex min-w-0 flex-col gap-(--space-2)")
    .children(projects.map((project) => projectRow(h, project)));

  return projects.length <= SHOWN_PROJECTS
    ? list
    : h.details
        .class("flex min-w-0 flex-col")
        .children(
          h.summary
            .class(
              classNames(
                "flex cursor-pointer items-center gap-(--space-1) rounded-(--radius-small) text-ink-2",
                FOCUS_RING
              ),
              TYPE.small
            )
            .children(
              Icon(h, "Folder", "small"),
              `${String(projects.length)} project folders`
            ),
          h.div.class("pt-(--space-2)").children(list)
        );
};

const brainRow = (h: H, brainName: string, machines: Machines) =>
  h.li
    .attr("data-slot", "brain-machine")
    .class("flex min-w-0 flex-col gap-(--space-3) py-(--space-4) first:pt-0")
    .children(
      h.div
        .class("flex min-w-0 items-start gap-(--space-2)")
        .children(
          h.span
            .class("flex h-5 shrink-0 items-center text-ink-3")
            .children(Icon(h, "Brain", "regular")),
          h.div
            .class("min-w-0 flex-1")
            .children(
              h.h3
                .class(
                  "text-ink-1 [overflow-wrap:anywhere]",
                  TYPE.body,
                  WEIGHT_STRONG
                )
                .children(
                  Option.getOrElse(machines.brainName, () => brainName)
                ),
              h.p
                .class("text-ink-2", TYPE.small)
                .children(
                  "This brain. Projects, captain threads and their history live here."
                )
            )
        ),
      machines.projects.length === 0
        ? h.p
            .class("text-ink-3", TYPE.small)
            .children("No folder projects yet.")
        : projectList(h, machines.projects)
    );

const NO_MACHINES: Machines = {
  brainName: Option.none(),
  projects: [],
  hands: [],
  threads: [],
};

export const MachinesSectionNoDeps = MachinesSectionDef.make({
  init: () => ({ adding: false, leaving: Option.none() }),
  update: {
    ClickedAdd: ($) => $.evolve({ adding: true }),
    ClosedAdd: ($) => $.evolve({ adding: false }),
    BeganRemoval: ($, { name }) => $.evolve({ leaving: Option.some(name) }),
    SawRemoval: ($, { focusLost }) => {
      const next = $.evolve({ leaving: Option.none() });

      return focusLost
        ? next.run(HtmlCommand.focus(AddButton, () => Component.noop))
        : next;
    },
    OpenedThread: ($, { threadId }) =>
      $.emit(MachinesSectionEvents.OpenedThread({ threadId })),
  },
  view: (h, model) => {
    const { brainId, brainName } = h.props;
    const result = h.queries.machines;
    const machines = Option.getOrElse(machinesOf(result), () => NO_MACHINES);
    const hands = handMachinesOf(machines);
    const left = Option.filter(
      model.leaving,
      (name) =>
        AsyncResult.isSuccess(result) &&
        !hands.some((machine) => machine.name === name)
    );

    return h.div
      .class("flex min-w-0 flex-col gap-(--space-4)", TOUCH_CONTROLS)
      .children(
        h.div
          .class("flex flex-wrap items-center justify-between gap-3")
          .children(
            h.div
              .class("flex min-w-0 flex-1 basis-60 flex-col gap-0.5")
              .children(
                h.h2
                  .class(
                    "tracking-[-0.015em] text-ink-1",
                    TYPE.title,
                    WEIGHT_STRONG
                  )
                  .children("Machines"),
                h.p
                  .class("text-ink-3", TYPE.small)
                  .children(
                    "Where work runs: this brain's host, and each hand, a machine you trust that runs its own Codex with its own files and login."
                  )
              ),
            press(h, "Add a machine", MachinesSectionMessage.ClickedAdd(), {
              variant: "primary",
              ref: AddButton,
            })
          ),
        Option.isSome(left) &&
          h.span
            .key(`left:${left.value}`)
            .attr("hidden", "")
            .onMount(
              FocusWasLost().pipe(
                Mount.map((focusLost) =>
                  MachinesSectionMessage.SawRemoval({ focusLost })
                )
              )
            ),
        AsyncResult.isSuccess(result)
          ? h.ul.class("flex min-w-0 flex-col").children(
              brainRow(h, brainName, machines),
              hands.map((machine) =>
                HandCardNoDeps(h, {
                  key: `hand:${machine.name}`,
                  props: { brainId, machine, projects: machines.projects },
                  onEmit: {
                    Removing: () =>
                      MachinesSectionMessage.BeganRemoval({
                        name: machine.name,
                      }),
                    OpenedThread: ({ threadId }) =>
                      MachinesSectionMessage.OpenedThread({ threadId }),
                  },
                })
              )
            )
          : h.p
              .attr("role", AsyncResult.isFailure(result) ? "alert" : undefined)
              .class("text-ink-3", TYPE.small)
              .children(
                AsyncResult.isFailure(result)
                  ? "The brain did not list its machines. Check its connection."
                  : "Loading"
              ),
        AsyncResult.isSuccess(result) &&
          hands.length === 0 &&
          h.p
            .attr("data-slot", "no-hands")
            .class("text-ink-2", TYPE.small)
            .children(
              "No other machine yet. Add one, link a project folder on it, and a captain can place part of the work there when you ask."
            ),
        hands.length > 0 &&
          h.p
            .attr("data-slot", "hand-unsupported")
            .class("text-ink-3", TYPE.small)
            .children(NOT_ON_A_HAND_TEXT),
        Sheet(h, {
          id: "add-machine",
          title: "Add a machine",
          kind: "dialog",
          layout: "text",
          role: "dialog",
          open: model.adding,
          closeLabel: "Close",
          onClose: () => MachinesSectionMessage.ClosedAdd(),
          body: [
            AddHandFormNoDeps(h, {
              key: `add:${brainId}`,
              props: { brainId, taken: hands.map(({ name }) => name) },
              onEmit: {
                Added: () => MachinesSectionMessage.ClosedAdd(),
                Cancelled: () => MachinesSectionMessage.ClosedAdd(),
              },
            }),
          ],
          actions: [],
        })
      );
  },
});
