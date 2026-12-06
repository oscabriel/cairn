// The thread page's update. Items go through client-logic's `applyThreadStreamItem`, which checks
// every op before applying it; a refused item opens a fresh subscription, whose first item is
// always a snapshot. A stream that ends is opened again after a short, growing wait (`Command.ts`),
// except a NotFound for a thread with no launch on its way, which is Missing until the shell learns
// of the thread. The hero opens the page in the same update that queues the launch, so the first
// subscribe can reach the brain before the launch does.
//
// Both functions are pure: `inform` brings the Model up to the props (run by `init` and by the
// `ChangedProps` Message a keyed Subscription sends on every change, `Subscription.ts`), and
// `update` answers each Message with the Model, the Commands to run and the Events for the root.
// Every step that changes what the root reads of the page ends with `ChangedThreadState`.

import {
  applyThreadStreamItem,
  prependHistoryAt,
} from "@cairn/client-logic/ThreadView";
import { Array, Equal, Option, Predicate, Result } from "effect";

import {
  closeDiff,
  isOpen as isDiffOpen,
  openDiff,
  toggleDiff,
} from "../../diff/Model.ts";
import type { DiffPanelState } from "../../diff/Model.ts";
import { DIFF_PANEL_ENABLED } from "../../diff/Panel.ts";
import { latestAcross } from "../../diff/ToggleView.ts";
import { WaitToResubscribe } from "./Command.ts";
import type { ThreadPageCommand } from "./Command.ts";
import { ThreadPageEvents, ThreadPageMessage } from "./Message.ts";
import { initial, PARKED_VIEW_LIMIT, ThreadStatus } from "./Model.ts";
import type { ThreadPageModel, ThreadPageProps } from "./Model.ts";

type Model = ThreadPageModel;

/** What the page does for one Message: its next Model, the Commands to run and the Events to emit. */
export interface ThreadPageStep {
  readonly model: Model;
  readonly commands: ReadonlyArray<ThreadPageCommand>;
  readonly events: ReadonlyArray<ThreadPageEvents>;
}

const stay = (model: Model): ThreadPageStep => ({
  model,
  commands: [],
  events: [],
});

/** The props `inform` reads; the rest go to the view alone. */
export type PageContext = Pick<
  ThreadPageProps,
  "threadId" | "epoch" | "hasClient" | "launching" | "toggleDiffSeq"
>;

/**
 * The parked views once the page leaves its thread: that thread's view joins them, last, when it
 * holds paged-in history; the least recently left go past `PARKED_VIEW_LIMIT`.
 */
const park = (model: Model): Model["parked"] => {
  const others = Array.filter(
    model.parked,
    (parked) => !Option.contains(model.threadId, parked.threadId)
  );

  const leaving = Option.flatMap(
    Option.all([model.threadId, model.view]),
    ([threadId, state]) =>
      state.older.length > 0 ? Option.some({ threadId, state }) : Option.none()
  );

  return Option.match(leaving, {
    onNone: () => others,
    onSome: (parked) => [...others, parked].slice(-PARKED_VIEW_LIMIT),
  });
};

/**
 * What a snapshot is applied over: the view on screen, or, right after coming back to a thread, the
 * view it was left with, so the pages it held can be kept.
 */
const snapshotBase = (model: Model): Model["view"] =>
  Option.orElse(model.view, () =>
    Option.map(
      Array.findFirst(model.parked, (parked) =>
        Option.contains(model.threadId, parked.threadId)
      ),
      (parked) => parked.state
    )
  );

/** The route, connection and launch half of `inform`. */
const informStream = (model: Model, context: PageContext): Model => {
  if (!Equal.equals(model.threadId, context.threadId)) {
    return {
      ...model,
      threadId: context.threadId,
      epoch: context.epoch,
      hasClient: context.hasClient,
      launching: context.launching,
      retries: 0,
      status: ThreadStatus.Loading(),
      view: Option.none(),
      parked: park(model),
      diff: closeDiff(model.diff),
    };
  }

  if (model.epoch !== context.epoch || model.hasClient !== context.hasClient) {
    return {
      ...model,
      epoch: context.epoch,
      hasClient: context.hasClient,
      launching: context.launching,
      status:
        model.epoch === context.epoch ? model.status : ThreadStatus.Loading(),
    };
  }

  if (model.launching !== context.launching) {
    const known =
      context.launching && Predicate.isTagged(model.status, "Missing");

    return {
      ...model,
      launching: context.launching,
      watch: known ? model.watch + 1 : model.watch,
      status: known ? ThreadStatus.Loading() : model.status,
    };
  }

  return model;
};

/**
 * The header's toggle: closes an open panel, or opens the thread's whole diff up to its newest
 * checkpointed turn; a closed panel stays closed while the thread has no checkpoint yet.
 */
const toggledDiff = (model: Model): DiffPanelState => {
  if (isDiffOpen(model.diff)) {
    return closeDiff(model.diff);
  }

  const target = Option.zipWith(
    model.threadId,
    Option.flatMap(model.view, (state) =>
      latestAcross(state.older, state.view.entries)
    ),
    (threadId, turn) => ({ threadId, turn })
  );

  return Option.match(target, {
    onNone: () => model.diff,
    onSome: (found) => toggleDiff(model.diff, found),
  });
};

/**
 * Brings the page in line with its props. A different thread starts from nothing but the history
 * paged into it when it was last shown (`park`), with the diff panel closed; a new connection keeps
 * the view on screen until its fresh snapshot replaces it. A thread shown as Missing is subscribed
 * again once its launch is known to be on its way. A new `toggleDiffSeq` toggles the diff panel,
 * once. The same Model when nothing changed, so it may run on every props change.
 */
export const inform = (model: Model, context: PageContext): Model => {
  const streamed = informStream(model, context);

  return streamed.toggleDiffSeq === context.toggleDiffSeq
    ? streamed
    : {
        ...streamed,
        toggleDiffSeq: context.toggleDiffSeq,
        diff: toggledDiff(streamed),
      };
};

/** What the root reads of the page, as the Event that tells it. */
export const threadStateOf = (model: Model): ThreadPageEvents =>
  ThreadPageEvents.ChangedThreadState({
    threadId: model.threadId,
    view: Option.map(model.view, (state) => state.view),
    older: Option.match(model.view, {
      onNone: () => [],
      onSome: (state) => state.older,
    }),
    diffOpen: DIFF_PANEL_ENABLED && isDiffOpen(model.diff),
  });

/** Whether two views hold the same projected view and the same older entries, by reference. */
const sameShownView = (left: Model["view"], right: Model["view"]): boolean =>
  Option.match(left, {
    onNone: () => Option.isNone(right),
    onSome: (shown) =>
      Option.exists(
        right,
        (other) => shown.view === other.view && shown.older === other.older
      ),
  });

/** Whether the root reads anything different of `after` than of `before`. */
const threadStateChanged = (before: Model, after: Model): boolean =>
  !Equal.equals(before.threadId, after.threadId) ||
  isDiffOpen(before.diff) !== isDiffOpen(after.diff) ||
  !sameShownView(before.view, after.view);

/** `step`, with `ChangedThreadState` after its Events when it changed what the root reads. */
const reportingThreadState = (
  before: Model,
  step: ThreadPageStep
): ThreadPageStep =>
  threadStateChanged(before, step.model)
    ? { ...step, events: [...step.events, threadStateOf(step.model)] }
    : step;

/** Waits, then subscribes again; the wait grows with each attempt since the last snapshot. */
const resubscribeLater = (
  model: Model,
  status: ThreadStatus
): ThreadPageStep => ({
  model: { ...model, status, retries: model.retries + 1 },
  commands: [
    WaitToResubscribe.make({
      epoch: model.epoch,
      watch: model.watch,
      attempt: model.retries,
    }),
  ],
  events: [],
});

const isCurrent = (
  model: Model,
  stamp: Readonly<{ epoch: number; watch: number }>
): boolean => stamp.epoch === model.epoch && stamp.watch === model.watch;

const step = (
  model: Model,
  message: ThreadPageMessage,
  props: PageContext
): ThreadPageStep =>
  ThreadPageMessage.match(message, {
    ChangedProps: () => stay(inform(model, props)),
    ReceivedThreadItem: (received) => {
      if (!isCurrent(model, received)) {
        return stay(model);
      }

      const snapshot = Predicate.isTagged(received.item, "Snapshot");

      return Result.match(
        applyThreadStreamItem(
          snapshot ? snapshotBase(model) : model.view,
          received.item
        ),
        {
          onSuccess: (view) =>
            stay({
              ...model,
              view: Option.some(view),
              status: ThreadStatus.Ready(),
              retries: snapshot ? 0 : model.retries,
              // The thread is on screen again: its parked view is the view now.
              parked: snapshot
                ? Array.filter(
                    model.parked,
                    (entry) => !Option.contains(model.threadId, entry.threadId)
                  )
                : model.parked,
            }),
          // The item could not be applied: resubscribe for a fresh snapshot.
          onFailure: () =>
            stay({
              ...model,
              watch: model.watch + 1,
              status: ThreadStatus.Loading(),
            }),
        }
      );
    },
    EndedThreadStream: (ended) => {
      if (!isCurrent(model, ended)) {
        return stay(model);
      }

      if (!ended.missing) {
        return resubscribeLater(
          model,
          ThreadStatus.Failed({ message: ended.reason })
        );
      }

      // The launch may not have reached the brain yet: "not yet", not "never".
      if (model.launching) {
        return resubscribeLater(model, ThreadStatus.Loading());
      }

      return stay({
        ...model,
        status: ThreadStatus.Missing(),
        view: Option.none(),
      });
    },
    ElapsedResubscribeWait: (elapsed) =>
      isCurrent(model, elapsed)
        ? stay({
            ...model,
            watch: model.watch + 1,
            status: Predicate.isTagged(model.status, "Ready")
              ? model.status
              : ThreadStatus.Loading(),
          })
        : stay(model),
    // A page asked from a window a snapshot has since replaced is dropped (T41).
    ReceivedHistory: ({ before, page }) =>
      Option.match(
        Option.flatMap(model.view, (state) =>
          prependHistoryAt(state, before, page)
        ),
        {
          onNone: () => stay(model),
          onSome: (state) => stay({ ...model, view: Option.some(state) }),
        }
      ),
    RequestedSend: ({ item }) => ({
      model,
      commands: [],
      events: [ThreadPageEvents.RequestedSend({ item })],
    }),
    RequestedDiff: ({ path, turn }) =>
      Option.match(model.threadId, {
        onNone: () => stay(model),
        onSome: (threadId) =>
          stay({ ...model, diff: openDiff(model.diff, threadId, turn, path) }),
      }),
    ClosedDiffPanel: () => stay({ ...model, diff: closeDiff(model.diff) }),
    ChangedDiffWhitespace: ({ ignoreWhitespace }) =>
      stay({ ...model, diff: { ...model.diff, ignoreWhitespace } }),
  });

/** The thread page's update, given the props it is mounted with. */
export const update = (
  model: Model,
  message: ThreadPageMessage,
  props: PageContext
): ThreadPageStep =>
  reportingThreadState(model, step(inform(model, props), message, props));

/**
 * The page's first Model: `initial` brought up to `props`, holding the toggle press they carry as
 * already acted on, and the Event that tells the root what it shows.
 */
export const init = (props: PageContext): ThreadPageStep => {
  const model = inform(
    { ...initial, toggleDiffSeq: props.toggleDiffSeq },
    props
  );

  return { model, commands: [], events: [threadStateOf(model)] };
};
