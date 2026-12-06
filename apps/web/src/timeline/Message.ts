import { AttachmentId, EntryId } from "@cairn/protocol/Ids";
import { HistoryPage } from "@cairn/protocol/Thread";
import { Schema } from "effect";
import { UiSchema } from "effect/ui";

import { OutboxItem } from "../connection/Outbox.ts";
import { Message as ListMessage } from "./list/Message.ts";

export const Message = UiSchema.TaggedEnum({
  GotListMessage: { message: ListMessage },
  ToggledTurnFold: { turnId: Schema.String },
  ToggledWorkGroup: { groupId: Schema.String },
  ToggledUserMessage: { rowId: Schema.String },
  ToggledChangedFiles: { rowId: Schema.String },
  ClickedScrollToEnd: {},
  ClickedLoadEarlier: { threadId: Schema.String, before: EntryId },
  LoadedEarlier: {
    threadId: Schema.String,
    request: Schema.Int,
    before: EntryId,
    page: HistoryPage,
  },
  FailedEarlier: { threadId: Schema.String, request: Schema.Int },
  ClickedRetry: {
    threadId: Schema.String,
    turnId: Schema.String,
    text: Schema.String,
    attachments: Schema.Array(AttachmentId),
    skillRefs: Schema.Array(Schema.String),
  },
  PreparedRetry: { item: OutboxItem },
  ClickedCopy: { rowId: Schema.String, text: Schema.String },
  CompletedCopy: {
    rowId: Schema.String,
    version: Schema.Int,
    copied: Schema.Boolean,
  },
  ExpiredCopied: { version: Schema.Int },
  LoadedLanguage: { language: Schema.String },
  HighlightedCode: { language: Schema.String },
  FailedLanguage: { language: Schema.String },
  ClickedOpenDiff: { turn: Schema.Int, path: Schema.Option(Schema.String) },
});

export type Message = typeof Message.Type;

export const Events = UiSchema.TaggedEnum({
  ReceivedHistory: { before: EntryId, page: HistoryPage },
  RequestedSend: { item: OutboxItem },
  RequestedDiff: { turn: Schema.Int, path: Schema.Option(Schema.String) },
});

export type Events = typeof Events.Type;

export const OutMessage = Events;

export type OutMessage = Events;
