import { ThreadId } from "@cairn/domain/Ids";
import { Option, Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { Banner } from "../../kit/Banner.ts";
import { CairnUi } from "../../queries/CairnUi.ts";
import { runFailureText } from "../Describe.ts";
import { threadOf } from "./ThreadDetailResult.ts";

export const RunBannerMessage = UiSchema.TaggedEnum({});

export const RunBannerProps = Schema.Struct({ threadId: ThreadId });

const RunBannerDef = Html.component({
  name: "RunBanner",
  props: RunBannerProps,
  model: Schema.Struct({}),
  message: RunBannerMessage,
  queries: {
    detail: {
      query: CairnUi.ThreadDetailView,
      args: ({ props }) => ({ key: props.threadId }),
    },
  },
});

export const RunBannerNoDeps = RunBannerDef.make({
  init: () => ({}),
  update: {},
  view: (h) => {
    const runFailure = Option.flatMap(threadOf(h.queries.detail), (shown) =>
      shown.run.activity === "failed" ? shown.run.errorClass : Option.none()
    );

    return h.div.class("contents").children(
      Option.isSome(runFailure) &&
        h.div.class("px-(--space-4) pb-(--space-2)").children(
          Banner(h, {
            tone: "failed",
            mark: Option.none(),
            title: "This thread's last run failed.",
            detail: Option.some(runFailureText(runFailure.value)),
            actions: [],
          })
        )
    );
  },
});
