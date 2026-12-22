import type { ToolSwitches } from "@cairn/domain/aggregates/Thread";
import { BrainId, ThreadId } from "@cairn/domain/Ids";
import { ThreadToolsListing } from "@cairn/domain/wire/ThreadRequests";
import type { ThreadSkillListing } from "@cairn/domain/wire/ThreadRequests";
import { Effect, Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Query, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import {
  classNames,
  FEEDBACK_MOTION,
  FOCUS_RING_INSET,
  TYPE,
  WEIGHT_MEDIUM,
} from "../../kit/Classes.ts";
import { Sheet } from "../../kit/Sheet.ts";
import { BrainAccess } from "../../queries/BrainAccess.ts";
import { BrainCallFailed } from "../../queries/BrainCommands.ts";
import { BrainHttp } from "../../queries/BrainHttp.ts";
import { CairnUi } from "../../queries/CairnUi.ts";
import { callFailureText, commandFailureText } from "../Describe.ts";
import { threadOf } from "./ThreadDetailResult.ts";

export class ThreadToolsQuery extends Query.Service<ThreadToolsQuery>()(
  "cairn/web/ThreadToolsQuery",
  {
    args: { brainId: BrainId, threadId: ThreadId },
    success: ThreadToolsListing,
    error: BrainCallFailed,
    staleTime: "30 seconds",
  }
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const access = yield* BrainAccess;
      const http = yield* BrainHttp;

      return ({ brainId, threadId }) =>
        Effect.flatMap(access.targetOf(brainId), (target) =>
          http.listThreadTools(target, threadId)
        );
    })
  );
}

export const TOOLS_SHEET_TITLE = "Tools";

export const TOOLS_SHEET_INTRO =
  "Switch skills off for this thread. Its next run is offered only the skills left on, and a switched off skill's command is not expanded.";

export const NO_SKILLS_TEXT =
  "This thread's folder offers no skills. Skills come from pi's skill folders and settings.";

export const PEER_TOOLS_TEXT =
  "This thread runs on another brain, which offers it that brain's skills, so they cannot be switched here.";

export const ThreadToolsMessage = UiSchema.TaggedEnum({
  Toggled: { name: Schema.String },
  Succeeded: {},
  Failed: { reason: Schema.String },
  RequestedClose: {},
});

export type ThreadToolsMessage = typeof ThreadToolsMessage.Type;

export const ThreadToolsEvents = UiSchema.TaggedEnum({ Closed: {} });

export const ThreadToolsProps = Schema.Struct({
  brainId: BrainId,
  threadId: ThreadId,
});

export const ThreadToolsModel = Schema.Struct({
  error: Schema.Option(Schema.String),
});

const ThreadToolsDef = Html.component({
  name: "ThreadToolsSheet",
  props: ThreadToolsProps,
  model: ThreadToolsModel,
  message: ThreadToolsMessage,
  events: ThreadToolsEvents,
  queries: {
    detail: {
      query: CairnUi.ThreadDetailView,
      args: ({ props }) => ({ key: props.threadId }),
    },
    tools: {
      query: ThreadToolsQuery,
      args: ({ props }) => ({
        brainId: props.brainId,
        threadId: props.threadId,
      }),
    },
  },
});

export const toggledSkill = (
  switches: ToolSwitches,
  name: string
): ToolSwitches => ({
  disabledSkills: switches.disabledSkills.includes(name)
    ? switches.disabledSkills.filter((each) => each !== name)
    : [...switches.disabledSkills, name],
});

const handleToggled = ThreadToolsDef.update("Toggled", ($, { name }) =>
  Option.match(threadOf($.queries.detail), {
    onNone: () => $.model,
    onSome: (thread) =>
      $.evolve({ error: Option.none() }).run(
        CairnUi.SetToolSwitches.make({
          input: {
            threadId: $.props.threadId,
            toolSwitches: toggledSkill(thread.toolSwitches, name),
          },
        }).pipe(
          Command.match({
            onSuccess: () => ThreadToolsMessage.Succeeded(),
            onFailure: (failure) =>
              ThreadToolsMessage.Failed({
                reason: commandFailureText(failure),
              }),
          })
        )
      ),
  })
);

const ROW = classNames(
  "flex w-full cursor-pointer items-center gap-(--space-3) rounded-(--radius-medium) px-(--space-3) py-(--space-2) text-start hover:bg-select-1",
  FOCUS_RING_INSET,
  FEEDBACK_MOTION
);

const TRACK =
  "relative inline-flex h-5 w-9 shrink-0 items-center rounded-(--radius-round) transition-colors";

const KNOB =
  "absolute size-4 rounded-(--radius-round) bg-surface-raised shadow-(--elevation-1) transition-transform";

const skillRow = (
  h: Html.H<ThreadToolsMessage>,
  skill: ThreadSkillListing,
  on: boolean
) =>
  h.li.key(`skill:${skill.name}`).children(
    h.button
      .attrs({
        type: "button",
        role: "switch",
        "aria-checked": on ? "true" : "false",
        "aria-label": skill.name,
        "aria-description":
          skill.description === "" ? undefined : skill.description,
        "data-slot": "tool-switch",
        "data-skill": skill.name,
      })
      .class(ROW)
      .on("click", () => ThreadToolsMessage.Toggled({ name: skill.name }))
      .children(
        h.span
          .class("flex min-w-0 flex-1 flex-col gap-0.5")
          .children(
            h.span
              .class("truncate text-ink-1", TYPE.ui, WEIGHT_MEDIUM)
              .children(skill.name),
            skill.description !== "" &&
              h.span
                .class(
                  "line-clamp-2 text-ink-3 max-sm:line-clamp-3",
                  TYPE.small
                )
                .children(skill.description)
          ),
        h.span
          .attr("aria-hidden", "true")
          .class(TRACK, on ? "bg-accent-fill" : "bg-select-3")
          .children(
            h.span.class(KNOB, on ? "translate-x-4.5" : "translate-x-0.5")
          )
      )
  );

const notice = (
  h: Html.H<ThreadToolsMessage>,
  text: string,
  role: "status" | "alert"
) =>
  h.p
    .attrs({ role, "data-slot": "tools-notice" })
    .class(
      "px-(--space-3) py-(--space-2)",
      role === "alert" ? "text-tone-failed" : "text-ink-3",
      TYPE.ui
    )
    .children(text);

const listingBody = (
  h: Html.H<ThreadToolsMessage>,
  listing: ThreadToolsListing,
  disabled: ReadonlyArray<string>
) => {
  if (listing.runsOnPeer) {
    return notice(h, PEER_TOOLS_TEXT, "status");
  }

  if (listing.skills.length === 0) {
    return notice(h, NO_SKILLS_TEXT, "status");
  }

  return h.section
    .attrs({ "aria-label": "Skills", "data-slot": "tool-skills" })
    .class("flex flex-col gap-(--space-1)")
    .children(
      h.h3
        .class("px-(--space-3) text-ink-3", TYPE.micro, WEIGHT_MEDIUM)
        .children("Skills"),
      h.ul
        .class("flex flex-col")
        .children(
          listing.skills.map((skill) =>
            skillRow(h, skill, !disabled.includes(skill.name))
          )
        )
    );
};

export const ThreadToolsSheetNoDeps = ThreadToolsDef.make({
  init: () => ({ error: Option.none() }),
  update: {
    Toggled: handleToggled,
    Succeeded: ($) => $.model,
    Failed: ($, { reason }) => $.evolve({ error: Option.some(reason) }),
    RequestedClose: ($) => $.emit(ThreadToolsEvents.Closed()),
  },
  view: (h, model) => {
    const disabled = Option.match(threadOf(h.queries.detail), {
      onNone: (): ReadonlyArray<string> => [],
      onSome: (thread) => thread.toolSwitches.disabledSkills,
    });
    const onPeer = Option.exists(
      AsyncResult.value(h.queries.tools),
      (listing) => listing.runsOnPeer
    );

    return Sheet(h, {
      id: `thread-tools-${h.props.threadId}`,
      title: TOOLS_SHEET_TITLE,
      kind: "panel",
      layout: "list",
      role: "dialog",
      open: true,
      closeLabel: "Close tools",
      onClose: () => ThreadToolsMessage.RequestedClose(),
      body: [
        !onPeer &&
          h.p
            .class("px-(--space-3) pt-(--space-1) text-ink-2", TYPE.small)
            .children(TOOLS_SHEET_INTRO),
        Option.isSome(model.error) && notice(h, model.error.value, "alert"),
        AsyncResult.matchWithError(h.queries.tools, {
          onInitial: () => notice(h, "Loading skills", "status"),
          onError: (failure) => notice(h, callFailureText(failure), "alert"),
          onDefect: () =>
            notice(h, "This thread's skills could not be listed.", "alert"),
          onSuccess: ({ value }) => listingBody(h, value, disabled),
        }),
      ],
      actions: [],
    });
  },
});
