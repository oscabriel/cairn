// The thread page's Messages and the Events it hands the root. Stream Messages carry the epoch and
// watch number they were opened under, so a late item from a closed subscription is recognised and
// dropped.

import { EntryId, ThreadId } from "@cairn/protocol/Ids";
import {
  ConversationView,
  Entry,
  HistoryPage,
  ThreadStreamItem,
} from "@cairn/protocol/Thread";
import { Schema } from "effect";
import { UiSchema } from "effect/ui";

import { OutboxItem } from "../../connection/Outbox.ts";

/** Everything the thread page reacts to. */
export const ThreadPageMessage = UiSchema.TaggedEnum({
  /** The props name another thread, epoch, client, launch state or diff toggle press. */
  ChangedProps: {},
  /** One item of the thread stream. */
  ReceivedThreadItem: {
    epoch: Schema.Int,
    watch: Schema.Int,
    item: ThreadStreamItem,
  },
  /** The thread stream ended or failed. `missing` when the brain has no such thread. */
  EndedThreadStream: {
    epoch: Schema.Int,
    watch: Schema.Int,
    missing: Schema.Boolean,
    reason: Schema.String,
  },
  /** The wait after the stream with this stamp ended is over: subscribe again. */
  ElapsedResubscribeWait: { epoch: Schema.Int, watch: Schema.Int },
  /** The transcript paged in an older page, to put in front of the view. */
  ReceivedHistory: { before: EntryId, page: HistoryPage },
  /** The transcript's Retry asked for a turn to be queued. */
  RequestedSend: { item: OutboxItem },
  /** A changed-files card asked for the diff panel at a turn (and a file in it). */
  RequestedDiff: { turn: Schema.Int, path: Schema.Option(Schema.String) },
  /** The user closed the diff panel. */
  ClosedDiffPanel: {},
  /** The user flipped the diff panel's whitespace switch. */
  ChangedDiffWhitespace: { ignoreWhitespace: Schema.Boolean },
});

export type ThreadPageMessage = typeof ThreadPageMessage.Type;

/** What the thread page tells the root. */
export const ThreadPageEvents = UiSchema.TaggedEnum({
  /** A turn to queue in the outbox (the transcript's Retry). */
  RequestedSend: { item: OutboxItem },
  /**
   * The shown thread, its view, the history paged in front of it, or the diff panel's openness
   * changed: what the root's shell, composer, request card and chat header read of the page.
   */
  ChangedThreadState: {
    threadId: Schema.Option(ThreadId),
    view: Schema.Option(ConversationView),
    older: Schema.Array(Entry),
    diffOpen: Schema.Boolean,
  },
});

export type ThreadPageEvents = typeof ThreadPageEvents.Type;
