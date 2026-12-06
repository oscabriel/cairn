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

export type PageContext = Pick<
  ThreadPageProps,
  "threadId" | "epoch" | "hasClient" | "launching" | "toggleDiffSeq"
>;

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

const snapshotBase = (model: Model): Model["view"] =>
  Option.orElse(model.view, () =>
    Option.map(
      Array.findFirst(model.parked, (parked) =>
        Option.contains(model.threadId, parked.threadId)
      ),
      (parked) => parked.state
    )
  );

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

const sameShownView = (left: Model["view"], right: Model["view"]): boolean =>
  Option.match(left, {
    onNone: () => Option.isNone(right),
    onSome: (shown) =>
      Option.exists(
        right,
        (other) => shown.view === other.view && shown.older === other.older
      ),
  });

const threadStateChanged = (before: Model, after: Model): boolean =>
  !Equal.equals(before.threadId, after.threadId) ||
  isDiffOpen(before.diff) !== isDiffOpen(after.diff) ||
  !sameShownView(before.view, after.view);

const reportingThreadState = (
  before: Model,
  step: ThreadPageStep
): ThreadPageStep =>
  threadStateChanged(before, step.model)
    ? { ...step, events: [...step.events, threadStateOf(step.model)] }
    : step;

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
              parked: snapshot
                ? Array.filter(
                    model.parked,
                    (entry) => !Option.contains(model.threadId, entry.threadId)
                  )
                : model.parked,
            }),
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

export const update = (
  model: Model,
  message: ThreadPageMessage,
  props: PageContext
): ThreadPageStep =>
  reportingThreadState(model, step(inform(model, props), message, props));

export const init = (props: PageContext): ThreadPageStep => {
  const model = inform(
    { ...initial, toggleDiffSeq: props.toggleDiffSeq },
    props
  );

  return { model, commands: [], events: [threadStateOf(model)] };
};
