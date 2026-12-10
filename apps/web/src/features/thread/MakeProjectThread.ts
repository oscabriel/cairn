import { BRAIN_KEY, ProjectId, ThreadId } from "@cairn/domain/Ids";
import type { ShellSidebar } from "@cairn/domain/views/ShellSidebarView";
import { Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { Button, buttonDefaults } from "../../kit/Button.ts";
import { TYPE } from "../../kit/Classes.ts";
import { Icon } from "../../kit/Icons.ts";
import { CairnUi } from "../../queries/CairnUi.ts";
import { commandFailureText } from "../Describe.ts";

export const MakeProjectThreadMessage = UiSchema.TaggedEnum({
  ClickedMake: {},
  SucceededMake: {},
  FailedMake: { reason: Schema.String },
});

export type MakeProjectThreadMessage = typeof MakeProjectThreadMessage.Type;

export const MakeProjectThreadProps = Schema.Struct({
  projectId: ProjectId,
  threadId: ThreadId,
});

export const MakeProjectThreadModel = Schema.Struct({
  error: Schema.Option(Schema.String),
});

const MakeProjectThreadDef = Html.component({
  name: "MakeProjectThread",
  props: MakeProjectThreadProps,
  model: MakeProjectThreadModel,
  message: MakeProjectThreadMessage,
  queries: {
    sidebar: {
      query: CairnUi.ShellSidebarView,
      args: () => ({ key: BRAIN_KEY }),
    },
  },
});

export const projectLacksProjectThread = (
  sidebar: ShellSidebar,
  projectId: ProjectId
): boolean =>
  sidebar.rows.some(
    (row) =>
      row.projectId === projectId &&
      !row.isScratch &&
      Option.isNone(row.projectThread)
  );

export const MakeProjectThreadNoDeps = MakeProjectThreadDef.make({
  init: () => ({ error: Option.none() }),
  update: {
    ClickedMake: ($) =>
      $.evolve({ error: Option.none() }).run(
        CairnUi.UnarchiveProjectThread.make({
          input: { projectId: $.props.projectId, threadId: $.props.threadId },
        }).pipe(
          Command.match({
            onSuccess: () => MakeProjectThreadMessage.SucceededMake(),
            onFailure: (failure) =>
              MakeProjectThreadMessage.FailedMake({
                reason: commandFailureText(failure),
              }),
          })
        )
      ),
    SucceededMake: ($) => $.model,
    FailedMake: ($, { reason }) => $.evolve({ error: Option.some(reason) }),
  },
  view: (h, model) => {
    const offered =
      AsyncResult.isSuccess(h.queries.sidebar) &&
      Option.exists(h.queries.sidebar.value.state, (sidebar) =>
        projectLacksProjectThread(sidebar, h.props.projectId)
      );

    return h.div.class("contents").children(
      offered &&
        Button(
          h,
          {
            ...buttonDefaults<MakeProjectThreadMessage>(),
            variant: "secondary",
            size: "small",
            isBusy: h.isRunning(CairnUi.UnarchiveProjectThread),
            onPress: Option.some(MakeProjectThreadMessage.ClickedMake()),
          },
          [Icon(h, "LockOpen", "small"), "Make this the project thread"]
        ),
      Option.isSome(model.error) &&
        h.p
          .attr("role", "alert")
          .class("basis-full text-tone-failed", TYPE.small)
          .children(model.error.value)
    );
  },
});
