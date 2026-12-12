import { ThreadId } from "@cairn/domain/Ids";
import { Option, Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { buttonDefaults, IconButton } from "../../kit/Button.ts";
import { Icon } from "../../kit/Icons.ts";
import { PanelRequest, PanelTab, RequestPanel } from "./PanelRequests.ts";

export const OpenBesideMessage = UiSchema.TaggedEnum({ Clicked: {} });

export type OpenBesideMessage = typeof OpenBesideMessage.Type;

export const OpenBesideProps = Schema.Struct({
  threadId: ThreadId,
  child: ThreadId,
  title: Schema.String,
});

export const openBesideLabel = (title: string): string =>
  `Open ${title} beside`;

export const openBesideRequest = (child: ThreadId, title: string) =>
  PanelRequest.Open({ tab: PanelTab.Thread({ threadId: child, title }) });

export const OpenBeside = Html.component({
  name: "OpenBeside",
  props: OpenBesideProps,
  model: Schema.Struct({}),
  message: OpenBesideMessage,
}).make({
  init: () => ({}),
  update: {
    Clicked: ($) =>
      $.run(
        RequestPanel.make({
          threadId: $.props.threadId,
          request: openBesideRequest($.props.child, $.props.title),
        })
      ),
  },
  view: (h) =>
    IconButton(
      h,
      {
        ...buttonDefaults<OpenBesideMessage>(),
        variant: "ghost",
        size: "small",
        onPress: Option.some(OpenBesideMessage.Clicked()),
      },
      openBesideLabel(h.props.title),
      Icon(h, "PanelRight", "small")
    ),
});
