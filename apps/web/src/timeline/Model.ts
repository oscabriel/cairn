import { Option, Schema } from "effect";

import * as List from "./list/Model.ts";

export const ThreadUi = Schema.Struct({
  list: List.Model,
  expandedTurnIds: Schema.Array(Schema.String),
  expandedWorkGroupIds: Schema.Array(Schema.String),
  expandedUserMessageIds: Schema.Array(Schema.String),
  expandedChangedFilesIds: Schema.Array(Schema.String),
  retriedTurnId: Schema.Option(Schema.String),
});

export type ThreadUi = typeof ThreadUi.Type;

export const QueuedSend = Schema.Struct({
  requestId: Schema.String,
  text: Schema.String,
  attachments: Schema.Array(Schema.String),
  attachmentNames: Schema.Array(Schema.String),
  skillRefs: Schema.Array(Schema.String),
  sent: Schema.Boolean,
});

export type QueuedSend = typeof QueuedSend.Type;

export const HistoryState = Schema.Literals(["idle", "loading", "failed"]);

export type HistoryState = typeof HistoryState.Type;

export const Model = Schema.Struct({
  threadId: Schema.Option(Schema.String),
  ui: ThreadUi,
  saved: Schema.Record(Schema.String, ThreadUi),
  savedOrder: Schema.Array(Schema.String),
  history: HistoryState,
  historyRequest: Schema.Int,
  copiedRowId: Schema.Option(Schema.String),
  copyVersion: Schema.Int,
  highlightedLanguages: Schema.Array(Schema.String),
  highlightedCode: Schema.Int,
  queuedSends: Schema.Array(QueuedSend),
});

export type Model = typeof Model.Type;

export const SAVED_THREAD_LIMIT = 20;

export const listIdOf = (threadId: Option.Option<string>): string =>
  `timeline-${Option.getOrElse(threadId, () => "none").replaceAll(/[^A-Za-z0-9_-]/gu, "_")}`;

export const freshUi = (threadId: Option.Option<string>): ThreadUi => ({
  list: List.init(listIdOf(threadId)),
  expandedTurnIds: [],
  expandedWorkGroupIds: [],
  expandedUserMessageIds: [],
  expandedChangedFilesIds: [],
  retriedTurnId: Option.none(),
});

export const initial: Model = {
  threadId: Option.none(),
  ui: freshUi(Option.none()),
  saved: {},
  savedOrder: [],
  history: "idle",
  historyRequest: 0,
  copiedRowId: Option.none(),
  copyVersion: 0,
  highlightedLanguages: [],
  highlightedCode: 0,
  queuedSends: [],
};

export const promptKey = (
  text: string,
  attachments: ReadonlyArray<string>,
  skillRefs: ReadonlyArray<string>
): string =>
  JSON.stringify([
    text,
    attachments,
    skillRefs.filter((skill) => skill.trim() !== ""),
  ]);

export const sameSends = (
  left: ReadonlyArray<QueuedSend>,
  right: ReadonlyArray<QueuedSend>
): boolean =>
  left.length === right.length &&
  left.every(
    (send, index) =>
      send.requestId === right[index]?.requestId &&
      send.sent === right[index]?.sent
  );

export const isQueuedPrompt = (
  queued: ReadonlyArray<QueuedSend>,
  key: string
): boolean =>
  queued.some(
    (send) => promptKey(send.text, send.attachments, send.skillRefs) === key
  );

export const isFollowingEnd = (model: Model): boolean =>
  List.isFollowingEnd(model.ui.list);
