import { ThreadId } from "@cairn/domain/Ids";
import type {
  ApprovalLine,
  ThreadDetail,
} from "@cairn/domain/views/ThreadDetailView";
import { Function, Option, Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { Button, buttonDefaults } from "../../kit/Button.ts";
import { TYPE, WEIGHT_MEDIUM } from "../../kit/Classes.ts";
import { CairnUi } from "../../queries/CairnUi.ts";
import { titleOr } from "../Describe.ts";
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

export interface DescendantAsk {
  readonly line: ApprovalLine;
  readonly childTitle: string;
}

const childTitleOf = (state: ThreadDetail, threadId: ThreadId): string =>
  titleOr(
    Option.flatMap(
      Option.fromUndefinedOr(
        state.children.find((child) => child.threadId === threadId)
      ),
      (child) => child.thread.title
    ),
    "a subagent"
  );

export const descendantAsksOf = (
  detail: Option.Option<ThreadDetail>,
  threadId: ThreadId
): ReadonlyArray<DescendantAsk> =>
  Option.match(detail, {
    onNone: (): ReadonlyArray<DescendantAsk> => [],
    onSome: (state) =>
      state.descendantRequests
        .filter(
          (line) =>
            line.approval.status === "pending" &&
            line.approval.route === "user" &&
            line.approval.threadId !== threadId
        )
        .map((line) => ({
          line,
          childTitle: childTitleOf(state, line.approval.threadId),
        })),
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

const askView = (h: Html.H<ThreadRequestsMessage>, ask: DescendantAsk) =>
  h.section
    .key(ask.line.approvalId)
    .attrs({
      "data-slot": "descendant-request",
      "aria-label": `From ${ask.childTitle}`,
    })
    .class("flex flex-col gap-(--space-1)")
    .children(
      h.div
        .class("flex min-w-0 items-center justify-between gap-(--space-2)")
        .children(
          h.p
            .class("min-w-0 truncate text-ink-2", TYPE.small)
            .children(
              "From ",
              h.span.class(WEIGHT_MEDIUM).children(ask.childTitle)
            ),
          Button(
            h,
            {
              ...buttonDefaults<ThreadRequestsMessage>(),
              variant: "ghost",
              size: "small",
              label: Option.some(`Open thread ${ask.childTitle}`),
              onPress: Option.some(
                ThreadRequestsMessage.ClickedAsk({
                  threadId: ask.line.approval.threadId,
                })
              ),
            },
            ["Open thread"]
          )
        ),
      requestCard(h, ask.line)
    );

export const ThreadRequestsNoDeps = ThreadRequestsDef.make({
  init: () => ({}),
  update: {
    ClickedAsk: ($, { threadId }) =>
      $.emit(ThreadRequestsEvents.OpenedThread({ threadId })),
  },
  view: (h) => {
    const asks = descendantAsksOf(detailOf(h.queries.detail), h.props.threadId);
    const askers = new Set(asks.map((ask) => ask.line.approval.threadId)).size;
    const asking =
      askers === 1
        ? "A subagent is asking you"
        : `${String(askers)} subagents are asking you`;

    return h.div.class("contents").children(
      h.p
        .attrs({ role: "status", "data-slot": "descendant-requests-status" })
        .class("sr-only")
        .children(asks.length > 0 && asking),
      asks.length > 0 &&
        h.div
          .attrs({
            "data-slot": "descendant-requests",
            role: "region",
            "aria-label": asking,
          })
          .class("max-h-[50dvh] shrink-0 overflow-y-auto overscroll-contain")
          .children(
            h.div
              .class(
                "mx-auto flex w-full max-w-(--chat-content-max-width) flex-col gap-(--space-3) px-(--space-5) pt-(--space-2) pb-(--space-2)"
              )
              .children(asks.map((ask) => askView(h, ask)))
          )
    );
  },
});
