import { ThreadId } from "@cairn/domain/Ids";
import { Option, Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { TYPE } from "../../kit/Classes.ts";
import { Icon } from "../../kit/Icons.ts";
import { CairnUi } from "../../queries/CairnUi.ts";
import { MakeProjectThreadNoDeps } from "./MakeProjectThread.ts";
import { threadOf } from "./ThreadDetailResult.ts";

export const ReadOnlyBarMessage = UiSchema.TaggedEnum({});

export const ReadOnlyBarProps = Schema.Struct({ threadId: ThreadId });

const ReadOnlyBarDef = Html.component({
  name: "ReadOnlyBar",
  props: ReadOnlyBarProps,
  model: Schema.Struct({}),
  message: ReadOnlyBarMessage,
  queries: {
    detail: {
      query: CairnUi.ThreadDetailView,
      args: ({ props }) => ({ key: props.threadId }),
    },
  },
});

export const ReadOnlyBarNoDeps = ReadOnlyBarDef.make({
  init: () => ({}),
  update: {},
  view: (h) => {
    const archived = Option.filter(
      threadOf(h.queries.detail),
      (shown) => shown.archived
    );

    return h.div.class("contents").children(
      Option.isSome(archived) &&
        h.div
          .attr("data-slot", "read-only-bar")
          .class(
            "flex flex-wrap items-center gap-(--space-2) border-t border-stroke-1 bg-surface-sunken px-(--space-4) py-(--space-3) text-ink-2",
            TYPE.ui
          )
          .children(
            Icon(h, "Lock", "small"),
            h.span
              .attr("role", "status")
              .class("min-w-0 flex-1 basis-56")
              .children(
                Option.isSome(archived.value.lineage)
                  ? "This archived thread is read only."
                  : "This earlier project thread is read only."
              ),
            Option.isNone(archived.value.lineage) &&
              MakeProjectThreadNoDeps(h, {
                key: h.props.threadId,
                props: {
                  projectId: archived.value.projectId,
                  threadId: h.props.threadId,
                },
              })
          )
    );
  },
});
