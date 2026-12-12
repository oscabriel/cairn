import {
  hasSettledResult,
  hasUnseenResult,
  rewoundVisit,
  UNREAD_REWIND,
} from "@cairn/domain/aggregates/ThreadVisit";
import { BRAIN_KEY, RunId, ThreadId } from "@cairn/domain/Ids";
import type {
  ShellSidebar,
  SidebarThread,
} from "@cairn/domain/views/ShellSidebarView";
import {
  isLiveActivity,
  lastVisitOf,
} from "@cairn/domain/views/ShellSidebarView";
import { DateTime, Option, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, UiSchema } from "effect/ui";
import { Html, HtmlSubscription } from "effect/ui/html";

import { CairnUi } from "../../queries/CairnUi.ts";

export const ThreadVisitsMessage = UiSchema.TaggedEnum({
  SawSidebar: {},
  ChangedVisibility: { visible: Schema.Boolean },
  Visited: {},
  FailedVisit: { runId: RunId },
});

export type ThreadVisitsMessage = typeof ThreadVisitsMessage.Type;

export const ThreadVisitsEvents = UiSchema.TaggedEnum({
  OpenedUnseen: { lastVisitMs: Schema.Finite },
});

export const ThreadVisitsProps = Schema.Struct({ threadId: ThreadId });

export type ThreadVisitsProps = typeof ThreadVisitsProps.Type;

export const ThreadVisitsModel = Schema.Struct({
  visible: Schema.Boolean,
  watchedLive: Schema.Boolean,
  markedRun: Schema.Option(RunId),
  lineShown: Schema.Boolean,
});

export type ThreadVisitsModel = typeof ThreadVisitsModel.Type;

const ThreadVisitsDef = Html.component({
  name: "ThreadVisits",
  props: ThreadVisitsProps,
  model: ThreadVisitsModel,
  message: ThreadVisitsMessage,
  events: ThreadVisitsEvents,
  queries: {
    sidebar: {
      query: CairnUi.ShellSidebarView,
      args: () => ({ key: BRAIN_KEY }),
      onChange: () => ThreadVisitsMessage.SawSidebar(),
    },
  },
});

const sidebarOf = (
  result: AsyncResult.AsyncResult<
    { readonly state: Option.Option<ShellSidebar> },
    unknown
  >
): Option.Option<ShellSidebar> =>
  AsyncResult.isSuccess(result) ? result.value.state : Option.none();

export interface ShownThread extends SidebarThread {
  readonly lastVisitedAt: Option.Option<DateTime.Utc>;
}

export const shownThreadOf = (
  sidebar: Option.Option<ShellSidebar>,
  threadId: ThreadId
): Option.Option<ShownThread> =>
  Option.flatMap(sidebar, (shown) =>
    Option.map(
      Option.fromUndefinedOr(
        shown.threads.find((thread) => thread.threadId === threadId)
      ),
      (thread) => ({ ...thread, lastVisitedAt: lastVisitOf(shown, threadId) })
    )
  );

export const unseenRunOf = (thread: ShownThread): Option.Option<RunId> =>
  hasUnseenResult(thread, thread.lastVisitedAt)
    ? thread.run.runId
    : Option.none();

const markedUnread = (thread: ShownThread): boolean =>
  Option.exists(
    Option.all({
      visitedAt: thread.lastVisitedAt,
      endedAt: thread.run.endedAt,
    }),
    ({ endedAt, visitedAt }) =>
      DateTime.Equivalence(visitedAt, rewoundVisit(endedAt))
  );

export const visitLineOf = (thread: ShownThread): Option.Option<number> =>
  Option.map(
    markedUnread(thread)
      ? Option.orElse(
          Option.map(thread.run.startedAt, (startedAt) =>
            DateTime.subtractDuration(startedAt, UNREAD_REWIND)
          ),
          () => thread.lastVisitedAt
        )
      : thread.lastVisitedAt,
    DateTime.toEpochMillis
  );

export type VisitStep =
  | { readonly _tag: "Wait"; readonly model: ThreadVisitsModel }
  | {
      readonly _tag: "Visit";
      readonly model: ThreadVisitsModel;
      readonly runId: RunId;
      readonly line: Option.Option<number>;
    };

export const visitStep = (
  model: ThreadVisitsModel,
  thread: Option.Option<ShownThread>
): VisitStep => {
  if (!model.visible || Option.isNone(thread)) {
    return { _tag: "Wait", model };
  }

  const shown = thread.value;
  const watched = {
    ...model,
    watchedLive: model.watchedLive || isLiveActivity(shown.run.activity),
  };
  const due = Option.filter(
    unseenRunOf(shown),
    (runId) => !Option.contains(model.markedRun, runId)
  );

  if (Option.isNone(due)) {
    return {
      _tag: "Wait",
      model: hasSettledResult(shown.run)
        ? { ...watched, markedRun: shown.run.runId }
        : watched,
    };
  }

  const line =
    watched.lineShown || watched.watchedLive
      ? Option.none()
      : visitLineOf(shown);

  return {
    _tag: "Visit",
    model: { ...watched, markedRun: due, lineShown: true },
    runId: due.value,
    line,
  };
};

const markVisited = (threadId: ThreadId, runId: RunId) =>
  CairnUi.MarkThreadVisited.make({ input: { threadId } }).pipe(
    Command.match({
      onSuccess: () => ThreadVisitsMessage.Visited(),
      onFailure: () => ThreadVisitsMessage.FailedVisit({ runId }),
    })
  );

const planOf = (
  model: ThreadVisitsModel,
  sidebar: Option.Option<ShellSidebar>,
  threadId: ThreadId
) => {
  const step = visitStep(model, shownThreadOf(sidebar, threadId));

  return step._tag === "Wait"
    ? { model: step.model, events: [], commands: [] }
    : {
        model: step.model,
        events: Option.toArray(
          Option.map(step.line, (lastVisitMs) =>
            ThreadVisitsEvents.OpenedUnseen({ lastVisitMs })
          )
        ),
        commands: [markVisited(threadId, step.runId)],
      };
};

export const ThreadVisitsNoDeps = ThreadVisitsDef.make({
  init: () => ({
    visible: false,
    watchedLive: false,
    markedRun: Option.none(),
    lineShown: false,
  }),
  update: {
    SawSidebar: ($) => {
      const plan = planOf(
        $.model,
        sidebarOf($.queries.sidebar),
        $.props.threadId
      );

      return $.set(plan.model)
        .emit(...plan.events)
        .run(...plan.commands);
    },
    ChangedVisibility: ($, { visible }) => {
      const plan = planOf(
        { ...$.model, visible },
        sidebarOf($.queries.sidebar),
        $.props.threadId
      );

      return $.set(plan.model)
        .emit(...plan.events)
        .run(...plan.commands);
    },
    Visited: ($) => $.model,
    FailedVisit: ($, { runId }) =>
      Option.contains($.model.markedRun, runId)
        ? { ...$.model, markedRun: Option.none() }
        : $.model,
  },
  subscriptions: () => [
    HtmlSubscription.onVisibility((visible) =>
      ThreadVisitsMessage.ChangedVisibility({ visible })
    ),
  ],
  view: (h) => h.span.attrs({ "data-slot": "thread-visits", hidden: "" }),
});
