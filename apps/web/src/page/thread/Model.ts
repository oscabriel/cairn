// The thread page's state and what the root passes it. The Model holds which thread it shows, the
// connection it may stream over (followed from its props), the client's copy of the thread's
// projected view and the diff panel's opening. The transcript and the diff panel are components of
// their own and hold the rest of their state themselves.

import { ThreadId } from "@cairn/protocol/Ids";
import { ConversationView, Entry } from "@cairn/protocol/Thread";
import { Option, Schema } from "effect";
import { UiSchema } from "effect/ui";

import { closedDiffPanel, DiffPanelState } from "../../diff/Model.ts";
import { QueuedSend } from "../../timeline/Model.ts";
import { TimelineProps } from "../../timeline/Timeline.ts";
import { LaunchFailure } from "./LaunchFailure.ts";

/** The client's copy of one thread's view; the Model form of client-logic's `ThreadViewState`. */
export const ThreadViewModel = Schema.Struct({
  seq: Schema.Int,
  view: ConversationView,
  entriesOffset: Schema.Int,
  hasMoreHistory: Schema.Boolean,
  older: Schema.Array(Entry),
});

export type ThreadViewModel = typeof ThreadViewModel.Type;

/** Where the page's thread stream is. */
export const ThreadStatus = UiSchema.TaggedEnum({
  /** Waiting for the first snapshot of the current subscription. */
  Loading: {},
  /** The view is current. */
  Ready: {},
  /** The brain has no such thread, and no launch of it is on its way. */
  Missing: {},
  /** The stream failed for another reason; it is opened again after a short wait. */
  Failed: { message: Schema.String },
});

export type ThreadStatus = typeof ThreadStatus.Type;

/** What the root passes the thread page, from the route, the connection, the outbox and the shell. */
export const ThreadPageProps = Schema.Struct({
  /** The thread the route names, when its id is well formed. */
  threadId: Schema.Option(ThreadId),
  /** The root connection's epoch; every stream belongs to one. */
  epoch: Schema.Int,
  /** True while the root's client for `epoch` exists. */
  hasClient: Schema.Boolean,
  /**
   * True while the thread's launch is on its way: the outbox holds it, or the shell row is
   * `preparing`. A NotFound then means "not yet", so the page keeps loading and subscribes again.
   */
  launching: Schema.Boolean,
  /** The thread's working directory, for the transcript's paths. */
  workspaceRoot: TimelineProps.fields.workspaceRoot,
  /** Why the thread's launch failed, from its shell row (`launchFailureOf`). */
  launchFailure: Schema.Option(LaunchFailure),
  /** The shell rows the transcript's subagent rows read. */
  subagents: TimelineProps.fields.subagents,
  /** The sends to the routed thread waiting in the outbox. */
  queuedSends: Schema.Array(QueuedSend),
  /** Bumped by the chat header's diff toggle (`headerControls`); each bump toggles the panel. */
  toggleDiffSeq: Schema.Int,
});

export type ThreadPageProps = typeof ThreadPageProps.Type;

/** The page's Model. */
export const ThreadPageModel = Schema.Struct({
  /** The thread the props last named. */
  threadId: Schema.Option(ThreadId),
  /** The epoch the props last named. */
  epoch: Schema.Int,
  /** Whether the props last said the epoch's client exists. */
  hasClient: Schema.Boolean,
  /** Whether the props last said the thread's launch is on its way. */
  launching: Schema.Boolean,
  /** Bumped to open a fresh subscription (and so a fresh snapshot) on the same connection. */
  watch: Schema.Int,
  /** Resubscribes since the last snapshot; picks the next wait (`Command.ts`). */
  retries: Schema.Int,
  status: ThreadStatus,
  view: Schema.Option(ThreadViewModel),
  /**
   * The last view of threads left with history paged in, most recently left last, at most
   * `PARKED_VIEW_LIMIT`: coming back, the first snapshot keeps those pages while its window starts
   * where they end (`applyThreadStreamItem`), as the transcript keeps the list's place.
   */
  parked: Schema.Array(
    Schema.Struct({ threadId: ThreadId, state: ThreadViewModel })
  ),
  /** The diff panel's opening (closed until a changed-files card or the header's toggle opens it). */
  diff: DiffPanelState,
  /** The `toggleDiffSeq` the page last acted on; a different one in the props toggles the panel. */
  toggleDiffSeq: Schema.Int,
});

export type ThreadPageModel = typeof ThreadPageModel.Type;

/**
 * How many left threads keep their paged-in history: a few, since each holds its pages whole; the
 * transcript keeps the list's place for its own `SAVED_THREAD_LIMIT` threads.
 */
export const PARKED_VIEW_LIMIT = 5;

/** A page with no thread and no connection yet; `init` brings it up to its props (`inform`). */
export const initial: ThreadPageModel = {
  threadId: Option.none(),
  epoch: 0,
  hasClient: false,
  launching: false,
  watch: 0,
  retries: 0,
  status: ThreadStatus.Loading(),
  view: Option.none(),
  parked: [],
  diff: closedDiffPanel,
  toggleDiffSeq: 0,
};
