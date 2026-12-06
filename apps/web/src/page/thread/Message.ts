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

export const ThreadPageMessage = UiSchema.TaggedEnum({
  ChangedProps: {},
  ReceivedThreadItem: {
    epoch: Schema.Int,
    watch: Schema.Int,
    item: ThreadStreamItem,
  },
  EndedThreadStream: {
    epoch: Schema.Int,
    watch: Schema.Int,
    missing: Schema.Boolean,
    reason: Schema.String,
  },
  ElapsedResubscribeWait: { epoch: Schema.Int, watch: Schema.Int },
  ReceivedHistory: { before: EntryId, page: HistoryPage },
  RequestedSend: { item: OutboxItem },
  RequestedDiff: { turn: Schema.Int, path: Schema.Option(Schema.String) },
  ClosedDiffPanel: {},
  ChangedDiffWhitespace: { ignoreWhitespace: Schema.Boolean },
});

export type ThreadPageMessage = typeof ThreadPageMessage.Type;

export const ThreadPageEvents = UiSchema.TaggedEnum({
  RequestedSend: { item: OutboxItem },
  ChangedThreadState: {
    threadId: Schema.Option(ThreadId),
    view: Schema.Option(ConversationView),
    older: Schema.Array(Entry),
    diffOpen: Schema.Boolean,
  },
});

export type ThreadPageEvents = typeof ThreadPageEvents.Type;
