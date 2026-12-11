import { ThreadId } from "@cairn/domain/Ids";
import type {
  ApprovalLine,
  ThreadDetail,
} from "@cairn/domain/views/ThreadDetailView";
import { Function, Option, Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { Banner } from "../../kit/Banner.ts";
import { Button, buttonDefaults } from "../../kit/Button.ts";
import { CairnUi } from "../../queries/CairnUi.ts";
import { ApprovalCardNoDeps, approvalTitle } from "./ApprovalCard.ts";
import { detailOf } from "./ThreadDetailResult.ts";

export const ThreadRequestsMessage = UiSchema.TaggedEnum({
  ClickedAsk: { threadId: ThreadId },
});

export type ThreadRequestsMessage = typeof ThreadRequestsMessage.Type;

export const ThreadRequestsEvents = UiSchema.TaggedEnum({
  OpenedThread: { threadId: ThreadId },
});

export const ThreadRequestsProps = Schema.Struct({ threadId: ThreadId });

const ThreadRequestsDef = Html.component({
  name: "ThreadRequests",
  props: ThreadRequestsProps,
  model: Schema.Struct({}),
  message: ThreadRequestsMessage,
  events: ThreadRequestsEvents,
  queries: {
    detail: {
      query: CairnUi.ThreadDetailView,
      args: ({ props }) => ({ key: props.threadId }),
    },
  },
});

export const descendantAsksOf = (
  detail: Option.Option<ThreadDetail>,
  threadId: ThreadId
): ReadonlyArray<ApprovalLine> =>
  Option.match(detail, {
    onNone: (): ReadonlyArray<ApprovalLine> => [],
    onSome: (state) =>
      state.descendantRequests.filter(
        (line) =>
          line.approval.status === "pending" &&
          line.approval.route === "user" &&
          line.approval.threadId !== threadId
      ),
  });

export const parentHeldQuestionsOf = (
  detail: Option.Option<ThreadDetail>
): ReadonlyArray<ApprovalLine> =>
  Option.match(detail, {
    onNone: (): ReadonlyArray<ApprovalLine> => [],
    onSome: (state) =>
      state.approvals.filter(
        (line) =>
          line.approval.status === "pending" &&
          line.approval.kind === "question" &&
          line.approval.route === "parent"
      ),
  });

export const requestCard = <Msg>(h: Html.H<Msg>, line: ApprovalLine) =>
  ApprovalCardNoDeps(h, {
    key: line.approvalId,
    props: {
      threadId: line.approval.threadId,
      approvalId: line.approvalId,
      approval: line.approval,
    },
    onEmit: { Answered: Function.constUndefined },
  });

export const requestCardPlaceholder = <Msg>(
  h: Html.H<Msg>,
  line: ApprovalLine
) =>
  h.div
    .class("rounded-(--radius-medium) border border-stroke-1 p-(--space-4)")
    .children(approvalTitle(line.approval));

export const ThreadRequestsNoDeps = ThreadRequestsDef.make({
  init: () => ({}),
  update: {
    ClickedAsk: ($, { threadId }) =>
      $.emit(ThreadRequestsEvents.OpenedThread({ threadId })),
  },
  view: (h) => {
    const detail = detailOf(h.queries.detail);
    const asks = descendantAsksOf(detail, h.props.threadId);
    const held = parentHeldQuestionsOf(detail);

    return h.div.class("contents").children(
      held.length > 0 &&
        h.div
          .class("max-h-[50dvh] shrink-0 overflow-y-auto overscroll-contain")
          .children(
            held.map((line) =>
              h.div
                .key(line.approvalId)
                .class(
                  "mx-auto w-full max-w-(--chat-content-max-width) px-(--space-5) pt-(--space-2) pb-(--space-2)"
                )
                .children(requestCard(h, line))
            )
          ),
      asks.length > 0 &&
        h.div.class("px-(--space-4) pt-(--space-2)").children(
          Banner(h, {
            tone: "waiting",
            mark: Option.some("needs"),
            title:
              asks.length === 1
                ? "A subagent is asking you"
                : `${String(asks.length)} subagents are asking you`,
            detail: Option.none(),
            actions: asks.map((line) =>
              Button(
                h,
                {
                  ...buttonDefaults<ThreadRequestsMessage>(),
                  variant: "secondary",
                  size: "small",
                  onPress: Option.some(
                    ThreadRequestsMessage.ClickedAsk({
                      threadId: line.approval.threadId,
                    })
                  ),
                },
                [approvalTitle(line.approval)]
              )
            ),
          })
        )
    );
  },
});
