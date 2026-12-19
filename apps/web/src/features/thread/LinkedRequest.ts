import type { RequestedApproval } from "@cairn/domain/aggregates/Approval";
import { ApprovalId, BrainId, ThreadId } from "@cairn/domain/Ids";
import type { ShellSidebar } from "@cairn/domain/views/ShellSidebarView";
import type { ThreadDetail } from "@cairn/domain/views/ThreadDetailView";
import { Duration, Effect, Option, Schema, Stream } from "effect";
import { Command, Component, Subscription, UiSchema } from "effect/ui";
import type { View } from "effect/ui";
import { Html } from "effect/ui/html";

import { classNames, TYPE, WEIGHT_MEDIUM } from "../../kit/Classes.ts";
import { DelayedStatus } from "../../kit/DelayedStatus.ts";
import { StatusGlyph } from "../../kit/Icons.ts";
import { ROW_KEY } from "../../timeline/list/Place.ts";
import { ANSWERED_MARK, answeredSummaryOf } from "./AnsweredRequest.ts";

export const UNKNOWN_REQUEST_TEXT =
  "The request this link names is not in this thread. It may have settled a while ago.";

export const REQUEST_CARD_POLL = Duration.millis(50);

export const REQUEST_CARD_POLLS = 40;

export const FOCUS_HOLD_POLLS = 8;

export const NARROW_VIEWPORT = "(max-width: 1023px)";

export const LinkedRequest = Schema.Struct({
  brainId: BrainId,
  threadId: ThreadId,
  approvalId: ApprovalId,
});

export type LinkedRequest = typeof LinkedRequest.Type;

export const OpenedLink = Schema.Struct({
  opened: Schema.Int,
  live: Schema.Boolean,
  request: Schema.Option(LinkedRequest),
});

export type OpenedLink = typeof OpenedLink.Type;

export const OpenedLinkKey = Component.sharedKey({
  name: "OpenedLink",
  schema: OpenedLink,
});

export const OpenedLinkOwner = Html.component({
  name: "OpenedLink",
  props: OpenedLink,
  model: Schema.Struct({}),
  message: UiSchema.TaggedEnum({}),
  shares: {
    key: OpenedLinkKey,
    value: ({ props }) => props,
    schema: OpenedLink,
  },
}).make({ init: () => ({}), update: {}, parts: () => ({}) });

export interface ShownLink {
  readonly approvalId: ApprovalId;
  readonly landing: string;
  readonly live: boolean;
}

export const linkShownIn = (
  link: OpenedLink | undefined,
  brainId: BrainId,
  threadId: ThreadId
): Option.Option<ShownLink> =>
  link === undefined
    ? Option.none()
    : Option.map(
        Option.filter(
          link.request,
          (request) =>
            request.brainId === brainId && request.threadId === threadId
        ),
        ({ approvalId }) => ({
          approvalId,
          landing: `${approvalId}:${String(link.opened)}`,
          live: link.live,
        })
      );

export type LinkedState =
  | { readonly _tag: "Loading" }
  | { readonly _tag: "Waiting" }
  | { readonly _tag: "Settled"; readonly approval: RequestedApproval }
  | { readonly _tag: "Unknown" };

export const linkedStateOf = (
  detail: Option.Option<ThreadDetail>,
  approvalId: ApprovalId
): LinkedState => {
  if (Option.isNone(detail) || detail.value.thread._tag !== "Thread") {
    return { _tag: "Loading" };
  }

  return Option.match(
    Option.fromUndefinedOr(
      detail.value.approvals.find((line) => line.approvalId === approvalId)
    ),
    {
      onNone: (): LinkedState => ({ _tag: "Unknown" }),
      onSome: ({ approval }) =>
        approval.status === "pending"
          ? { _tag: "Waiting" }
          : { _tag: "Settled", approval },
    }
  );
};

export const hasLanding = ({ _tag }: LinkedState): boolean =>
  _tag === "Waiting" || _tag === "Settled";

export interface OtherRequests {
  readonly count: number;
  readonly next: {
    readonly threadId: ThreadId;
    readonly approvalId: ApprovalId;
  };
}

export const otherRequestsOf = (
  sidebar: Option.Option<ShellSidebar>,
  rootThreadId: ThreadId,
  approvalId: ApprovalId,
  onScreen: ReadonlySet<string>
): Option.Option<OtherRequests> => {
  const waiting = Option.match(sidebar, {
    onNone: () => [],
    onSome: ({ requests }) =>
      requests.filter(
        (request) =>
          request.rootThreadId === rootThreadId ||
          request.threadId === rootThreadId
      ),
  });
  const at = waiting.findIndex((request) => request.approvalId === approvalId);
  const others = [
    ...waiting.slice(at + 1),
    ...waiting.slice(0, Math.max(at, 0)),
  ].filter((request) => !onScreen.has(request.approvalId));

  return Option.map(
    Option.fromUndefinedOr(others[0]),
    ({ approvalId: nextId, threadId }) => ({
      count: others.length,
      next: { threadId, approvalId: nextId },
    })
  );
};

const landingSelector = (threadId: string, approvalId: string): string => {
  const view = `[data-slot="thread-view"][data-thread="${CSS.escape(threadId)}"]`;
  const request = CSS.escape(approvalId);

  return [
    `${view} [data-${ROW_KEY}] [data-linked-request="${request}"]`,
    `${view} [data-settled-request="${request}"]`,
  ].join(", ");
};

const landingOf = (threadId: string, approvalId: string) =>
  Option.fromNullishOr(
    globalThis.document.querySelector<HTMLElement>(
      landingSelector(threadId, approvalId)
    )
  );

const drawnLanding = Effect.fnUntraced(function* (
  threadId: string,
  approvalId: string
) {
  for (let poll = 0; poll < REQUEST_CARD_POLLS; poll += 1) {
    const landing = landingOf(threadId, approvalId);

    if (Option.isSome(landing)) {
      return landing;
    }

    yield* Effect.sleep(REQUEST_CARD_POLL);
  }

  return landingOf(threadId, approvalId);
});

const USER_ACTS = ["pointerdown", "touchstart", "keydown"] as const;

const userActs = Effect.map(
  Effect.acquireRelease(
    Effect.sync(() => {
      const controller = new AbortController();
      const user = { controller, acted: false };

      for (const act of USER_ACTS) {
        globalThis.document.addEventListener(
          act,
          () => {
            user.acted = true;
          },
          { capture: true, passive: true, signal: controller.signal }
        );
      }

      return user;
    }),
    ({ controller }) =>
      Effect.sync(() => {
        controller.abort();
      })
  ),
  (user) => () => user.acted
);

export const focusLinkedRequest = Effect.fnUntraced(function* (
  threadId: string,
  approvalId: string
) {
  const hasActed = yield* userActs;

  yield* drawnLanding(threadId, approvalId);

  for (let poll = 0; poll <= FOCUS_HOLD_POLLS && !hasActed(); poll += 1) {
    for (const landing of Option.toArray(landingOf(threadId, approvalId))) {
      if (globalThis.document.activeElement !== landing) {
        landing.focus({ preventScroll: true });
      }
    }

    yield* Effect.sleep(REQUEST_CARD_POLL);
  }
}, Effect.scoped);

export const FocusLinkedRequest = Command.make(
  "FocusLinkedRequest",
  {
    args: { threadId: Schema.String, approvalId: Schema.String },
    mode: "switch",
  },
  ({ approvalId, threadId }) => focusLinkedRequest(threadId, approvalId)
);

export const RequestLanding = Schema.Struct({
  approvalId: ApprovalId,
  landing: Schema.String,
});

export type RequestLanding = typeof RequestLanding.Type;

export const RequestLanderMessage = UiSchema.TaggedEnum({
  Reached: RequestLanding.fields,
});

export const RequestLander = Html.component({
  name: "RequestLander",
  props: Schema.Struct({ landing: Schema.Option(RequestLanding) }),
  model: Schema.Struct({}),
  message: RequestLanderMessage,
  events: RequestLanderMessage,
}).make({
  init: () => ({}),
  update: {
    Reached: ($, reached) => $.emit(RequestLanderMessage.Reached(reached)),
  },
  subscriptions: ({ props }) =>
    Option.toArray(
      Option.map(props.landing, ({ approvalId, landing }) =>
        Subscription.make("linked-request-landing", landing, () =>
          Stream.succeed(RequestLanderMessage.Reached({ approvalId, landing }))
        )
      )
    ),
  view: (h) => h.span.attrs({ "data-slot": "request-lander", hidden: "" }),
});

const settledNotice = <Msg>(h: Html.H<Msg>, approval: RequestedApproval) => {
  const summary = answeredSummaryOf(approval);

  return h.div
    .key("linked-request-settled")
    .attrs({
      "data-slot": "linked-request-outcome",
      "data-outcome": summary.outcome,
    })
    .class("flex min-w-0 items-start gap-(--space-2)")
    .children(
      h.span
        .class("mt-0.5")
        .children(StatusGlyph(h, ANSWERED_MARK[summary.outcome], "small")),
      h.div
        .class("flex min-w-0 flex-1 flex-col gap-0.5")
        .children(
          h.p
            .class("line-clamp-3 min-w-0 break-words text-ink-1")
            .children(
              h.span.class(WEIGHT_MEDIUM).children("Settled: "),
              summary.answer,
              Option.isSome(summary.by) &&
                h.span.class("text-ink-2").children(` · by ${summary.by.value}`)
            ),
          h.p
            .class("line-clamp-2 min-w-0 break-words text-ink-2", TYPE.small)
            .children(`${summary.kind} · ${summary.subject}`)
        )
    );
};

const unknownNotice = <Msg>(h: Html.H<Msg>, unknown: boolean) =>
  DelayedStatus(h, {
    key: "linked-request-unknown",
    props: {
      status: unknown ? Option.some(UNKNOWN_REQUEST_TEXT) : Option.none(),
    },
    view: ({ shown }) =>
      h.p
        .attr("data-slot", "linked-request-unknown")
        .class("my-(--space-2) min-w-0 break-words text-ink-2 empty:hidden")
        .children(unknown && Option.isSome(shown) && shown.value),
  });

export const REQUEST_STRIP_SLOT = "linked-request-strip";

export const linkedRequestStrip = <Msg>(
  h: Html.H<Msg>,
  approvalId: ApprovalId,
  state: LinkedState,
  live: boolean,
  more: View.Input<Msg>
) => {
  const settled = state._tag === "Settled";

  return h.div
    .attr("data-slot", REQUEST_STRIP_SLOT)
    .class(
      "mx-auto w-full max-w-(--chat-content-max-width) shrink-0 px-(--space-5)"
    )
    .children(
      h.div
        .class(
          classNames(
            "flex min-w-0 flex-col sm:flex-row sm:items-center",
            settled
              ? "my-(--space-2) items-start gap-(--space-2) rounded-(--radius-medium) border border-stroke-1 px-(--space-3) py-(--space-2) has-[[data-settled-request]:focus-visible]:outline-2 has-[[data-settled-request]:focus-visible]:-outline-offset-1 has-[[data-settled-request]:focus-visible]:outline-solid has-[[data-settled-request]:focus-visible]:outline-stroke-focus"
              : "items-end sm:gap-x-(--space-3)"
          ),
          TYPE.ui
        )
        .children(
          h.div
            .key("linked-request-notice")
            .attrs({
              "data-slot": "linked-request-notice",
              "data-settled-request": settled ? approvalId : undefined,
              role: "status",
              tabindex: settled ? "-1" : undefined,
            })
            .class("min-w-0 flex-1 self-stretch outline-none")
            .children(
              settled && settledNotice(h, state.approval),
              unknownNotice(h, live && state._tag === "Unknown")
            ),
          more
        )
    );
};
