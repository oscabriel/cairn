import type { ThreadId } from "@cairn/protocol/Ids";
import type { ThreadActivity, ThreadShell } from "@cairn/protocol/Shell";
import { Data, DateTime, Option } from "effect";

import { hasUnseenCompletion } from "./PresentThreadShell.ts";
import type { SubagentRequest } from "./SubagentRollup.ts";
import { threadWokeAt } from "./ThreadSettled.ts";

export type ThreadStatus =
  | "approval"
  | "go"
  | "input"
  | "asking-parent"
  | "working"
  | "waiting"
  | "failed"
  | "limited"
  | "ready";

export type ThreadCategory =
  | "active"
  | "waiting-on-you"
  | "held"
  | "resting"
  | "failed";

export type ThreadLabelKind = Exclude<ThreadStatus, "ready"> | "woke" | "done";

export type ThreadTone =
  | "info"
  | "muted"
  | "attention"
  | "question"
  | "warning"
  | "error"
  | "success";

export type StateMark =
  | "busy"
  | "needs"
  | "done"
  | "failed"
  | "todo"
  | "idle"
  | "info"
  | "warning";

export interface StateLook {
  readonly word: string;
  readonly tone: ThreadTone;
  readonly mark: StateMark;
}

export type StateName =
  | ThreadLabelKind
  | "idle"
  | "stopped"
  | "stopping"
  | "declined"
  | "sent-back"
  | "expired"
  | "cancelled"
  | "unstarted"
  | "waiting-for-slot"
  | "now"
  | "todo"
  | "queued"
  | "held"
  | "unknown"
  | "refused";

export const STATE_LOOKS: Readonly<Record<StateName, StateLook>> = {
  approval: { word: "Approval", tone: "attention", mark: "needs" },
  go: { word: "Waiting for Go", tone: "attention", mark: "needs" },
  input: { word: "Input", tone: "question", mark: "needs" },
  "asking-parent": { word: "Asked its parent", tone: "muted", mark: "idle" },
  working: { word: "Working", tone: "info", mark: "busy" },
  waiting: { word: "Waiting", tone: "muted", mark: "idle" },
  failed: { word: "Failed", tone: "error", mark: "failed" },
  limited: { word: "Limited", tone: "warning", mark: "warning" },
  woke: { word: "Woke", tone: "warning", mark: "info" },
  done: { word: "Done", tone: "success", mark: "done" },
  idle: { word: "Idle", tone: "muted", mark: "idle" },
  stopped: { word: "Stopped", tone: "muted", mark: "idle" },
  stopping: { word: "Stopping", tone: "info", mark: "busy" },
  declined: { word: "Declined", tone: "muted", mark: "idle" },
  "sent-back": { word: "Sent back", tone: "muted", mark: "idle" },
  expired: { word: "Expired", tone: "muted", mark: "idle" },
  cancelled: { word: "Cancelled", tone: "muted", mark: "idle" },
  unstarted: { word: "Not started", tone: "error", mark: "failed" },
  "waiting-for-slot": {
    word: "Waiting for a Claude slot",
    tone: "info",
    mark: "busy",
  },
  now: { word: "Now", tone: "info", mark: "busy" },
  todo: { word: "To do", tone: "muted", mark: "todo" },
  queued: { word: "Queued", tone: "muted", mark: "todo" },
  held: { word: "Held", tone: "warning", mark: "warning" },
  unknown: { word: "Unknown", tone: "warning", mark: "warning" },
  refused: { word: "Refused", tone: "muted", mark: "idle" },
};

export interface ThreadLabel extends StateLook {
  readonly kind: ThreadLabelKind;
}

const labelOfKind = (kind: ThreadLabelKind): ThreadLabel => ({
  kind,
  ...STATE_LOOKS[kind],
});

export const THREAD_LABELS: Readonly<Record<ThreadLabelKind, ThreadLabel>> = {
  approval: labelOfKind("approval"),
  go: labelOfKind("go"),
  input: labelOfKind("input"),
  "asking-parent": labelOfKind("asking-parent"),
  working: labelOfKind("working"),
  waiting: labelOfKind("waiting"),
  failed: labelOfKind("failed"),
  limited: labelOfKind("limited"),
  woke: labelOfKind("woke"),
  done: labelOfKind("done"),
};

export type ThreadHold = Data.TaggedEnum<{
  Limited: { readonly resetsAt: ThreadShell["usageLimitResetAt"] };
  WaitingForSlot: { readonly threadId: ThreadId };
}>;

export const ThreadHold = Data.taggedEnum<ThreadHold>();

export const HOLD_LABELS: Readonly<Record<ThreadHold["_tag"], StateLook>> = {
  Limited: STATE_LOOKS.limited,
  WaitingForSlot: STATE_LOOKS["waiting-for-slot"],
};

export type ThreadStateRow = Pick<
  ThreadShell,
  | "id"
  | "activity"
  | "queueLength"
  | "lastErrorClass"
  | "usageLimitResetAt"
  | "waitingFor"
  | "pendingRuntimeRequest"
  | "subagents"
>;

const RUN_LIVE: Readonly<Record<ThreadActivity, boolean>> = {
  idle: false,
  preparing: true,
  running: true,
  waiting: true,
  failed: false,
};

export const isRunLive = (
  thread: Pick<ThreadShell, "activeRunId" | "activity">
): boolean => Option.isSome(thread.activeRunId) || RUN_LIVE[thread.activity];

const isUsageLimited = (
  thread: Pick<ThreadShell, "activity" | "lastErrorClass">
): boolean =>
  thread.activity === "failed" &&
  Option.contains(thread.lastErrorClass, "usage_limit");

export const threadHold = (
  thread: Pick<
    ThreadShell,
    "id" | "activity" | "lastErrorClass" | "usageLimitResetAt" | "waitingFor"
  >
): Option.Option<ThreadHold> => {
  if (isUsageLimited(thread)) {
    return Option.some(
      ThreadHold.Limited({ resetsAt: thread.usageLimitResetAt })
    );
  }

  if (thread.waitingFor === "claude_slot") {
    return Option.some(ThreadHold.WaitingForSlot({ threadId: thread.id }));
  }

  return Option.none();
};

const hasChildrenAtWork = (thread: Pick<ThreadShell, "subagents">): boolean =>
  thread.subagents.working + thread.subagents.asking > 0;

export const threadStatus = (
  thread: ThreadStateRow,
  subagentRequest: Option.Option<SubagentRequest>
): ThreadStatus => {
  const own = Option.map(thread.pendingRuntimeRequest, ({ kind }) => kind);

  if (
    Option.exists(
      own,
      (kind) =>
        kind === "tool-call" || kind === "executor-call" || kind === "criteria"
    ) ||
    Option.contains(subagentRequest, "approval")
  ) {
    return "approval";
  }

  if (Option.contains(own, "brief") || Option.contains(subagentRequest, "go")) {
    return "go";
  }

  if (Option.isSome(own) || Option.contains(subagentRequest, "input")) {
    return "input";
  }

  if (thread.waitingFor === "parent") {
    return "asking-parent";
  }

  if (
    thread.activity === "preparing" ||
    thread.activity === "running" ||
    (thread.activity === "idle" && thread.queueLength > 0)
  ) {
    return "working";
  }

  if (thread.activity === "waiting") {
    return "waiting";
  }

  if (thread.activity === "failed") {
    return Option.contains(thread.lastErrorClass, "usage_limit")
      ? "limited"
      : "failed";
  }

  return hasChildrenAtWork(thread) ? "waiting" : "ready";
};

const STATUS_CATEGORIES: Readonly<Record<ThreadStatus, ThreadCategory>> = {
  approval: "waiting-on-you",
  go: "waiting-on-you",
  input: "waiting-on-you",
  "asking-parent": "held",
  working: "active",
  waiting: "active",
  failed: "failed",
  limited: "held",
  ready: "resting",
};

const categoryOf = (
  status: ThreadStatus,
  hold: Option.Option<ThreadHold>
): ThreadCategory => {
  const category = STATUS_CATEGORIES[status];

  return category === "active" && Option.isSome(hold) ? "held" : category;
};

export const isThreadWoke = (thread: ThreadShell, now: DateTime.Utc): boolean =>
  Option.exists(threadWokeAt(thread, now), (wokeAt) =>
    Option.match(thread.lastVisitedAt, {
      onNone: () => true,
      onSome: (visitedAt) => DateTime.isLessThan(visitedAt, wokeAt),
    })
  );

export interface ThreadState {
  readonly status: ThreadStatus;
  readonly category: ThreadCategory;
  readonly label: Option.Option<ThreadLabel>;
  readonly hold: Option.Option<ThreadHold>;
  readonly isUnread: boolean;
  readonly isWoke: boolean;
  readonly showsDuration: boolean;
}

export interface ThreadStateContext {
  readonly now: DateTime.Utc;
  readonly subagentRequest: Option.Option<SubagentRequest>;
}

const labelOf = (
  status: ThreadStatus,
  isUnread: boolean,
  isWoke: boolean
): Option.Option<ThreadLabel> => {
  if (status !== "ready") {
    return Option.some(THREAD_LABELS[status]);
  }

  if (isWoke) {
    return Option.some(THREAD_LABELS.woke);
  }

  return isUnread ? Option.some(THREAD_LABELS.done) : Option.none();
};

export const threadState = (
  thread: ThreadShell,
  context: ThreadStateContext
): ThreadState => {
  const status = threadStatus(thread, context.subagentRequest);
  const hold = threadHold(thread);
  const isUnread = hasUnseenCompletion(thread);
  const isWoke = isThreadWoke(thread, context.now);

  return {
    status,
    category: categoryOf(status, hold),
    label: labelOf(status, isUnread, isWoke),
    hold,
    isUnread,
    isWoke,
    showsDuration: status === "working",
  };
};
