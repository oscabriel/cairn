import { ApprovalId, BRAIN_KEY, BrainId, ThreadId } from "@cairn/domain/Ids";
import type { Machines } from "@cairn/domain/views/MachinesView";
import type {
  ApprovalLine,
  ThreadDetail,
} from "@cairn/domain/views/ThreadDetailView";
import { Function, Option, Schema } from "effect";
import { Component, Mount, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { Button, buttonDefaults } from "../../kit/Button.ts";
import {
  classNames,
  FOCUS_RING,
  FOCUS_RING_INSET,
  TYPE,
  WEIGHT_MEDIUM,
} from "../../kit/Classes.ts";
import { Icon } from "../../kit/Icons.ts";
import { CairnUi } from "../../queries/CairnUi.ts";
import { titleOr } from "../Describe.ts";
import { FocusWasLost, TOUCH_CONTROLS } from "../machines/MachineParts.ts";
import { machinesOf } from "../machines/MachinePlace.ts";
import { ApprovalCardNoDeps, approvalTitle } from "./ApprovalCard.ts";
import { handAskOf, handAskWants, handAskWho, isHandAsk } from "./HandAsk.ts";
import { detailOf } from "./ThreadDetailResult.ts";

export const ThreadRequestsMessage = UiSchema.TaggedEnum({
  ClickedAsk: { threadId: ThreadId },
  PickedAsk: { approvalId: ApprovalId },
  EnteredAsk: { approvalId: ApprovalId },
  SawSettled: { focusLost: Schema.Boolean },
});

export type ThreadRequestsMessage = typeof ThreadRequestsMessage.Type;

export const ThreadRequestsEvents = UiSchema.TaggedEnum({
  OpenedThread: { threadId: ThreadId },
  SettledLast: {},
});

export const ThreadRequestsProps = Schema.Struct({
  threadId: ThreadId,
  brainId: Schema.optionalKey(BrainId),
});

export const ThreadRequestsModel = Schema.Struct({
  picked: Schema.Option(ApprovalId),
  entered: Schema.Option(ApprovalId),
});

const ShownAsk = Html.ref("ThreadRequests.shown", "section");

const focusShown = HtmlCommand.focus(ShownAsk, () => Component.noop);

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

const ThreadRequestsDef = Html.component({
  name: "ThreadRequests",
  props: ThreadRequestsProps,
  model: ThreadRequestsModel,
  message: ThreadRequestsMessage,
  events: ThreadRequestsEvents,
  queries: {
    detail: {
      query: CairnUi.ThreadDetailView,
      args: ({ props }) => ({ key: props.threadId }),
    },
    machines: {
      query: CairnUi.MachinesView,
      args: ({ props, queries }) =>
        descendantAsksOf(detailOf(queries.detail), props.threadId).some(
          ({ line }) => isHandAsk(line.approval)
        )
          ? { key: BRAIN_KEY }
          : undefined,
    },
  },
});

export const shownAskOf = (
  asks: ReadonlyArray<DescendantAsk>,
  picked: Option.Option<ApprovalId>
): Option.Option<DescendantAsk> =>
  Option.orElse(
    Option.flatMap(picked, (approvalId) =>
      Option.fromUndefinedOr(
        asks.find(({ line }) => line.approvalId === approvalId)
      )
    ),
    () => Option.fromUndefinedOr(asks[0])
  );

const waitingLabel = (count: number): string =>
  count === 1
    ? "1 more request waiting"
    : `${String(count)} more requests waiting`;

export const requestCard = <Msg>(
  h: Html.H<Msg>,
  line: ApprovalLine,
  brainId: Option.Option<BrainId> = Option.none(),
  pinsActions = false
) =>
  ApprovalCardNoDeps(h, {
    key: line.approvalId,
    props: {
      threadId: line.approval.threadId,
      approvalId: line.approvalId,
      approval: line.approval,
      ...Option.match(brainId, {
        onNone: () => ({}),
        onSome: (known) => ({ brainId: known }),
      }),
      ...(pinsActions ? { pinsActions } : {}),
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

const askRowTitle = (
  h: Html.H<ThreadRequestsMessage>,
  { line: { approval } }: DescendantAsk,
  machines: Option.Option<Machines>
) =>
  Option.match(handAskOf(approval, machines), {
    onNone: () =>
      h.span
        .class("truncate", WEIGHT_MEDIUM)
        .children(approvalTitle(approval, machines)),
    onSome: (hand) =>
      h.span
        .class("flex min-w-0 gap-[0.3em]", WEIGHT_MEDIUM)
        .children(
          h.span.class("min-w-0 truncate").children(handAskWho(hand)),
          h.span.class("shrink-0").children(` ${handAskWants(hand)}`)
        ),
  });

const askRow = (
  h: Html.H<ThreadRequestsMessage>,
  ask: DescendantAsk,
  machines: Option.Option<Machines>
) =>
  h.li.key(ask.line.approvalId).children(
    h.button
      .attrs({ type: "button", "data-slot": "waiting-ask" })
      .class(
        classNames(
          "flex min-h-(--hit-target) w-full min-w-0 cursor-pointer items-center gap-(--space-2) rounded-(--radius-medium) bg-(--approval-bg) px-(--space-3) py-1.5 text-start text-ink-1 shadow-[inset_0_0_0_1px_var(--approval-ring)] hover:bg-select-2",
          FOCUS_RING_INSET
        ),
        TYPE.small
      )
      .on(
        "click",
        ThreadRequestsMessage.PickedAsk({ approvalId: ask.line.approvalId })
      )
      .children(
        h.span
          .class("flex min-w-0 flex-1 flex-col")
          .children(
            askRowTitle(h, ask, machines),
            h.span
              .class("truncate text-ink-2", TYPE.micro)
              .children(`From ${ask.childTitle}`)
          ),
        Icon(h, "ChevronRight", "small")
      )
  );

const askView = (
  h: Html.H<ThreadRequestsMessage>,
  ask: DescendantAsk,
  brainId: Option.Option<BrainId>
) => {
  const pinsActions = isHandAsk(ask.line.approval);

  return h.section
    .key(ask.line.approvalId)
    .attrs({
      "data-slot": "descendant-request",
      "aria-label": `From ${ask.childTitle}`,
      tabindex: "-1",
    })
    .ref(ShownAsk)
    .on("focusin", ({ within }) =>
      within
        ? undefined
        : ThreadRequestsMessage.EnteredAsk({ approvalId: ask.line.approvalId })
    )
    .class(
      "flex min-h-0 flex-col gap-(--space-1) rounded-(--radius-medium) short:shrink-0",
      FOCUS_RING
    )
    .children(
      h.div
        .class(
          "flex min-w-0 shrink-0 items-center justify-between gap-(--space-2)",
          TOUCH_CONTROLS
        )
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
      h.div
        .attr("data-slot", "descendant-request-body")
        .class(
          pinsActions
            ? "flex min-h-0 flex-col short:shrink-0"
            : "min-h-0 overflow-y-auto overscroll-contain"
        )
        .children(requestCard(h, ask.line, brainId, pinsActions))
    );
};

export const ThreadRequestsNoDeps = ThreadRequestsDef.make({
  init: () => ({ picked: Option.none(), entered: Option.none() }),
  update: {
    ClickedAsk: ($, { threadId }) =>
      $.emit(ThreadRequestsEvents.OpenedThread({ threadId })),
    PickedAsk: ($, { approvalId }) =>
      $.evolve({ picked: Option.some(approvalId) }).run(focusShown),
    EnteredAsk: ($, { approvalId }) =>
      $.evolve({ entered: Option.some(approvalId) }),
    SawSettled: ($, { focusLost }) => {
      const next = $.evolve({ entered: Option.none() });

      if (!focusLost) {
        return next;
      }

      return descendantAsksOf(detailOf($.queries.detail), $.props.threadId)
        .length > 0
        ? next.run(focusShown)
        : next.emit(ThreadRequestsEvents.SettledLast());
    },
  },
  view: (h, model) => {
    const asks = descendantAsksOf(detailOf(h.queries.detail), h.props.threadId);
    const askers = new Set(asks.map((ask) => ask.line.approval.threadId)).size;
    const asking =
      askers === 1
        ? "A subagent is asking you"
        : `${String(askers)} subagents are asking you`;

    const machines = machinesOf(h.queries.machines);
    const shown = shownAskOf(asks, model.picked);
    const others = asks.filter(
      (ask) =>
        !Option.exists(
          shown,
          ({ line }) => line.approvalId === ask.line.approvalId
        )
    );

    const settled = Option.filter(
      model.entered,
      (approvalId) => !asks.some(({ line }) => line.approvalId === approvalId)
    );

    return h.div.class("contents").children(
      Option.isSome(settled) &&
        h.span
          .key(`settled:${settled.value}`)
          .attr("hidden", "")
          .onMount(
            FocusWasLost().pipe(
              Mount.map((focusLost) =>
                ThreadRequestsMessage.SawSettled({ focusLost })
              )
            )
          ),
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
          .class(
            "flex max-h-[66vh] shrink-0 flex-col supports-[height:1dvh]:max-h-[66dvh] short:max-h-[50vh] short:supports-[height:1dvh]:max-h-[50dvh] short:overflow-y-auto short:overscroll-contain",
            others.length === 0 &&
              "md:max-h-[50vh] md:supports-[height:1dvh]:max-h-[50dvh]"
          )
          .children(
            h.div
              .class(
                "mx-auto flex min-h-0 w-full max-w-(--chat-content-max-width) flex-col gap-(--space-3) px-(--space-5) pt-(--space-2) pb-(--space-2) short:shrink-0"
              )
              .children(
                Option.isSome(shown) &&
                  askView(
                    h,
                    shown.value,
                    Option.fromUndefinedOr(h.props.brainId)
                  ),
                others.length > 0 &&
                  h.ul
                    .attr("aria-label", waitingLabel(others.length))
                    .class(
                      "flex max-h-38 shrink-0 flex-col gap-(--space-1) overflow-y-auto overscroll-contain"
                    )
                    .children(others.map((ask) => askRow(h, ask, machines)))
              )
          )
    );
  },
});
