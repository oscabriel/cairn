import { Effect, Option, Schema, Stream } from "effect";
import { Subscription, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { Banner } from "../../kit/Banner.ts";
import { TYPE } from "../../kit/Classes.ts";
import { BrainHttp, SlowRequest } from "../../queries/BrainHttp.ts";
import {
  SLOW_REQUESTS_TITLE,
  slowRequestLine,
  slowRequestsText,
} from "../Describe.ts";
import { LOCAL_ZONE } from "../thread/TimeFormat.ts";

export const SlowRequestsMessage = UiSchema.TaggedEnum({
  ChangedSlow: { requests: Schema.Array(SlowRequest) },
});

export type SlowRequestsMessage = typeof SlowRequestsMessage.Type;

export const SlowRequestsModel = Schema.Struct({
  requests: Schema.Array(SlowRequest),
});

export type SlowRequestsModel = typeof SlowRequestsModel.Type;

export const SLOW_REQUESTS_SUBSCRIPTION = "slow-requests";

const slowChanges = Subscription.make(
  SLOW_REQUESTS_SUBSCRIPTION,
  Stream.unwrap(
    Effect.gen(function* () {
      const http = yield* BrainHttp;

      return http.slowRequests.pipe(
        Stream.map((requests) => SlowRequestsMessage.ChangedSlow({ requests }))
      );
    })
  )
);

export const SlowRequests = Html.component({
  name: "SlowRequests",
  model: SlowRequestsModel,
  message: SlowRequestsMessage,
}).make({
  init: () => ({ requests: [] }),
  update: {
    ChangedSlow: ($, { requests }) => $.evolve({ requests }),
  },
  subscriptions: () => [slowChanges],
  view: (h, model) =>
    h.div
      .attr("data-slot", "slow-requests")
      .class(
        model.requests.length === 0 ? "hidden" : "px-(--space-4) pt-(--space-2)"
      )
      .children(
        model.requests.length > 0 && [
          Banner(h, {
            tone: "waiting",
            mark: Option.some("busy"),
            title: SLOW_REQUESTS_TITLE,
            detail: Option.some(slowRequestsText(model.requests)),
            actions: [],
          }),
          h.ul
            .attr("data-slot", "slow-request-list")
            .class("mt-(--space-1) px-(--space-3) text-ink-2", TYPE.small)
            .children(
              model.requests.map((request) =>
                h.li
                  .key(`slow-request:${String(request.id)}`)
                  .class("break-words")
                  .children(slowRequestLine(request, LOCAL_ZONE))
              )
            ),
        ]
      ),
});
