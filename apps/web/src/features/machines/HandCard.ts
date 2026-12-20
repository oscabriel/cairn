import { HandReadiness } from "@cairn/domain/HandStatus";
import { BRAIN_KEY, BrainId, ThreadId } from "@cairn/domain/Ids";
import { HandMachine, ProjectLocation } from "@cairn/domain/views/MachinesView";
import type { SidebarFacts } from "@cairn/domain/views/ShellSidebarView";
import { Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { StatusBadge } from "../../kit/Badge.ts";
import { TYPE, WEIGHT_STRONG } from "../../kit/Classes.ts";
import { Icon } from "../../kit/Icons.ts";
import { CairnUi } from "../../queries/CairnUi.ts";
import { CheckHand, RemoveHand } from "../../queries/HandCalls.ts";
import { titleOr } from "../Describe.ts";
import { HandEditFormNoDeps } from "./HandEditForm.ts";
import { HandFoldersNoDeps } from "./HandFolders.ts";
import {
  forcedRemovalText,
  HandHold,
  holdingStatuses,
  holdText,
} from "./MachineHeld.ts";
import {
  checkedLine,
  CODE_TEXT,
  confirmRow,
  handFailureText,
  heldLine,
  noticeLine,
  press,
  problemLine,
  statusRow,
} from "./MachineParts.ts";
import { shownMachineTitle } from "./MachinePlace.ts";
import {
  agentStatus,
  checkedText,
  reachStatus,
  runtimeStatus,
  statusAdvice,
  systemText,
} from "./MachineStatus.ts";

export const HandCardMessage = UiSchema.TaggedEnum({
  ClickedCheck: {},
  Checked: { readiness: HandReadiness },
  CheckFailed: { reason: Schema.String },
  ClickedEdit: {},
  Edited: {},
  CancelledEdit: {},
  BeganSave: {},
  WasHeld: { hold: HandHold },
  AskedRemove: {},
  CancelledRemove: {},
  ConfirmedRemove: { force: Schema.Boolean },
  Removed: {},
  RemoveFailed: { reason: Schema.String },
  OpenedThread: { threadId: ThreadId },
});

export type HandCardMessage = typeof HandCardMessage.Type;

export const HandCardEvents = UiSchema.TaggedEnum({
  Removing: {},
  OpenedThread: { threadId: ThreadId },
});

export const HandCardProps = Schema.Struct({
  brainId: BrainId,
  machine: HandMachine,
  projects: Schema.Array(ProjectLocation),
});

export const HandCardModel = Schema.Struct({
  mode: Schema.Literals(["idle", "editing", "removing"]),
  notice: Schema.Option(Schema.String),
  checked: Schema.Option(HandReadiness),
  problem: Schema.Option(Schema.String),
  held: Schema.Option(HandHold),
  checking: Schema.Boolean,
  removing: Schema.Boolean,
});

const HandCardDef = Html.component({
  name: "HandCard",
  props: HandCardProps,
  model: HandCardModel,
  message: HandCardMessage,
  events: HandCardEvents,
  queries: {
    sidebar: {
      query: CairnUi.ShellSidebarView,
      args: ({ model }) =>
        Option.isSome(model.held) ? { key: BRAIN_KEY } : undefined,
    },
  },
});

const EditButton = Html.ref("HandCard.edit", "button");

const RemoveButton = Html.ref("HandCard.remove", "button");

const KeepButton = Html.ref("HandCard.keep", "button");

const focusEdit = HtmlCommand.focus(EditButton, () => Component.noop);

const focusRemove = HtmlCommand.focus(RemoveButton, () => Component.noop);

const focusKeep = HtmlCommand.focus(KeepButton, () => Component.noop);

const canForce = ({ mode, held }: typeof HandCardModel.Type): boolean =>
  mode === "removing" &&
  Option.exists(held, ({ code }) => code === "hand_unconfirmed");

type SidebarResult = AsyncResult.AsyncResult<
  { readonly state: Option.Option<SidebarFacts> },
  unknown
>;

const threadTitlesOf = (result: SidebarResult): ReadonlyMap<string, string> =>
  new Map(
    AsyncResult.isSuccess(result)
      ? Option.match(result.value.state, {
          onNone: () => [],
          onSome: ({ threads }) =>
            threads.map(
              ({ threadId, title }) =>
                [threadId, titleOr(title, "Untitled thread")] as const
            ),
        })
      : []
  );

const handleCheck = HandCardDef.update("ClickedCheck", ($) => {
  if ($.model.checking) {
    return $.model;
  }

  return $.evolve({
    checking: true,
    checked: Option.none(),
    notice: Option.none(),
    problem: Option.none(),
    held: Option.none(),
  }).run(
    CheckHand.make({
      brainId: $.props.brainId,
      request: { name: $.props.machine.name },
    }).pipe(
      Command.match({
        onSuccess: ({ readiness }) => HandCardMessage.Checked({ readiness }),
        onFailure: (failure) =>
          HandCardMessage.CheckFailed({ reason: handFailureText(failure) }),
      })
    )
  );
});

const handleRemove = HandCardDef.update("ConfirmedRemove", ($, { force }) => {
  if ($.model.removing) {
    return $.model;
  }

  return $.evolve({
    removing: true,
    problem: Option.none(),
    held: force ? $.model.held : Option.none(),
  })
    .emit(HandCardEvents.Removing())
    .run(
      RemoveHand.make({
        brainId: $.props.brainId,
        request: { name: $.props.machine.name, ...(force ? { force } : {}) },
      }).pipe(
        Command.match({
          onSuccess: () => HandCardMessage.Removed(),
          onFailure: (failure) =>
            failure._tag === "HandIsHeld"
              ? HandCardMessage.WasHeld({ hold: failure })
              : HandCardMessage.RemoveFailed({
                  reason: handFailureText(failure),
                }),
        })
      )
    );
});

const facts = (h: Html.H<HandCardMessage>, machine: HandMachine) => {
  const { status } = machine;

  return h.dl.class("flex min-w-0 flex-col gap-(--space-2)").children(
    statusRow(
      h,
      "hand-reach",
      "SSH",
      reachStatus(status),
      Option.orElse(status.detail, () => systemText(status))
    ),
    status.runtime === "missing" &&
      statusRow(
        h,
        "hand-runtime",
        "Runtime",
        runtimeStatus(status.runtime),
        Option.some(machine.runtime)
      ),
    statusRow(
      h,
      "hand-agent",
      "Codex",
      agentStatus(status.agent),
      status.agent.state === "missing"
        ? Option.some(machine.agent)
        : Option.none()
    )
  );
};

export const HandCardNoDeps = HandCardDef.make({
  init: () => ({
    mode: "idle",
    notice: Option.none(),
    checked: Option.none(),
    problem: Option.none(),
    held: Option.none(),
    checking: false,
    removing: false,
  }),
  update: {
    ClickedCheck: handleCheck,
    Checked: ($, { readiness }) =>
      $.evolve({ checking: false, checked: Option.some(readiness) }),
    CheckFailed: ($, { reason }) =>
      $.evolve({ checking: false, problem: Option.some(reason) }),
    ClickedEdit: ($) =>
      $.evolve({
        mode: "editing",
        checked: Option.none(),
        notice: Option.none(),
        problem: Option.none(),
        held: Option.none(),
      }),
    Edited: ($) =>
      $.evolve({
        mode: "idle",
        notice: Option.some("Saved."),
        held: Option.none(),
      }).run(focusEdit),
    CancelledEdit: ($) =>
      $.evolve({ mode: "idle", held: Option.none() }).run(focusEdit),
    BeganSave: ($) => $.evolve({ held: Option.none() }),
    WasHeld: ($, { hold }) => {
      const next = $.evolve({ removing: false, held: Option.some(hold) });

      return canForce(next.model) ? next.run(focusKeep) : next;
    },
    AskedRemove: ($) =>
      $.evolve({
        mode: "removing",
        checked: Option.none(),
        notice: Option.none(),
        problem: Option.none(),
        held: Option.none(),
      }).run(focusKeep),
    CancelledRemove: ($) =>
      $.evolve({
        mode: "idle",
        problem: Option.none(),
        held: Option.none(),
      }).run(focusRemove),
    ConfirmedRemove: handleRemove,
    Removed: ($) => $.evolve({ mode: "idle", removing: false }),
    RemoveFailed: ($, { reason }) =>
      $.evolve({ removing: false, problem: Option.some(reason) }),
    OpenedThread: ($, { threadId }) =>
      $.emit(HandCardEvents.OpenedThread({ threadId })),
  },
  view: (h, model) => {
    const { machine, brainId, projects } = h.props;
    const { name, host, status } = machine;
    const title = shownMachineTitle(name, machine.title);
    const titles = threadTitlesOf(h.queries.sidebar);
    const forces = canForce(model);

    return h.li
      .attrs({ "data-slot": "hand-card", "data-hand": name })
      .class(
        "flex min-w-0 flex-col gap-(--space-3) border-t border-stroke-1 py-(--space-4)"
      )
      .children(
        h.div
          .class("flex min-w-0 flex-wrap items-start gap-(--space-2)")
          .children(
            h.span
              .class("flex h-5 shrink-0 items-center text-ink-3")
              .children(Icon(h, "Desktop", "regular")),
            h.div
              .class("min-w-0 flex-1 basis-40")
              .children(
                h.h3
                  .class(
                    "text-ink-1 [overflow-wrap:anywhere]",
                    TYPE.body,
                    WEIGHT_STRONG
                  )
                  .children(title),
                h.p.class("text-ink-3", CODE_TEXT).children(`${name} · ${host}`)
              ),
            holdingStatuses(machine).map((shown) => StatusBadge(h, shown)),
            h.span
              .class(
                "inline-flex shrink-0 flex-wrap gap-(--space-1) max-sm:w-full max-sm:justify-end"
              )
              .children(
                press(
                  h,
                  model.checking ? "Checking" : "Check",
                  HandCardMessage.ClickedCheck(),
                  { busy: model.checking, name: `Check ${title}` }
                ).key("check"),
                model.mode !== "editing" &&
                  press(h, "Edit", HandCardMessage.ClickedEdit(), {
                    variant: "ghost",
                    name: `Edit ${title}`,
                    ref: EditButton,
                  }).key("edit"),
                model.mode !== "removing" &&
                  press(h, "Remove", HandCardMessage.AskedRemove(), {
                    variant: "ghost",
                    name: `Remove ${title}`,
                    ref: RemoveButton,
                  }).key("remove")
              )
          ),
        facts(h, machine),
        statusAdvice(status).map((text) =>
          h.p.key(text).class("text-ink-2", TYPE.small).children(text)
        ),
        h.p
          .attr("data-slot", "hand-checked")
          .class("text-ink-3", TYPE.small)
          .children(checkedText(status.checkedAt)),
        checkedLine(h, "hand-check-notice", model.checked),
        noticeLine(h, "hand-notice", model.notice),
        model.mode === "editing" &&
          HandEditFormNoDeps(h, {
            key: `edit:${name}`,
            props: { brainId, machine },
            onEmit: {
              Saved: () => HandCardMessage.Edited(),
              Cancelled: () => HandCardMessage.CancelledEdit(),
              Began: () => HandCardMessage.BeganSave(),
              Held: ({ hold }) => HandCardMessage.WasHeld({ hold }),
            },
          }),
        model.mode === "removing" &&
          !forces &&
          confirmRow(h, {
            slot: "hand-remove",
            label: `Remove ${title}?`,
            text: `Remove ${title}? Threads that ran there keep their history, and nothing new can be sent to it.`,
            keep: "Keep",
            confirm: "Remove machine",
            keepRef: KeepButton,
            busy: model.removing,
            onKeep: HandCardMessage.CancelledRemove(),
            onConfirm: HandCardMessage.ConfirmedRemove({ force: false }),
          }),
        Option.isSome(model.held) &&
          heldLine(h, {
            brainId,
            message: holdText(
              title,
              model.held.value,
              model.mode === "editing" ? "connection" : "removal"
            ),
            threads: model.held.value.threadIds.map((threadId) => ({
              threadId,
              title: titles.get(threadId) ?? "A thread not in the list",
            })),
            onOpen: (threadId) => HandCardMessage.OpenedThread({ threadId }),
          }),
        forces &&
          confirmRow(h, {
            slot: "hand-remove-anyway",
            label: `Remove ${title} anyway?`,
            text: forcedRemovalText(title),
            keep: "Keep",
            confirm: "Remove anyway",
            keepRef: KeepButton,
            busy: model.removing,
            onKeep: HandCardMessage.CancelledRemove(),
            onConfirm: HandCardMessage.ConfirmedRemove({ force: true }),
          }),
        problemLine(h, "hand-problem", model.problem),
        HandFoldersNoDeps(h, {
          key: `folders:${name}`,
          props: {
            brainId,
            name,
            title,
            folders: machine.folders,
            projects,
          },
        })
      );
  },
});
