import { ProjectId, ThreadId } from "@cairn/protocol/Ids";
import { Hello } from "@cairn/protocol/Rpc";
import { ShellSnapshot } from "@cairn/protocol/Shell";
import { ConversationView, Entry } from "@cairn/protocol/Thread";
import { Option, Schema } from "effect";

import { ComposerActivity } from "./card/Model.ts";
import { NumberedAttachmentEvent, NumberedRequest } from "./composer/Model.ts";
import { OutboxItem } from "./connection/Outbox.ts";
import { Connection } from "./connection/Reconnect.ts";
import { AppRoute } from "./Route.ts";
import { QueuedShellRequest } from "./shell/Model.ts";
import { BootData } from "./shell/ShellStore.ts";
import { LastRead } from "./storage/TabChanges.ts";
import { QueuedSend } from "./timeline/Model.ts";

export const SentTurn = Schema.Struct({
  item: OutboxItem,
  acknowledged: Schema.Boolean,
  fromScratch: Schema.Boolean,
});

export type SentTurn = typeof SentTurn.Type;

export const AwaitedSend = Schema.Struct({
  threadId: Schema.String,
  send: QueuedSend,
  since: Schema.Option(Schema.Int),
  launch: Schema.Boolean,
});

export type AwaitedSend = typeof AwaitedSend.Type;

export const ShownThread = Schema.Struct({
  threadId: Schema.Option(ThreadId),
  view: Schema.Option(ConversationView),
  older: Schema.Array(Entry),
  diffOpen: Schema.Boolean,
});

export type ShownThread = typeof ShownThread.Type;

export const noThread: ShownThread = {
  threadId: Option.none(),
  view: Option.none(),
  older: [],
  diffOpen: false,
};

export const ScratchShown = Schema.Struct({
  isOpen: Schema.Boolean,
  threadId: Schema.Option(ThreadId),
});

export type ScratchShown = typeof ScratchShown.Type;

export const Model = Schema.Struct({
  route: AppRoute,
  connection: Connection,
  hello: Schema.Option(Hello),
  shell: Schema.Option(ShellSnapshot),
  isMac: Schema.Boolean,
  outbox: Schema.Array(OutboxItem),
  outboxStored: Schema.Array(OutboxItem),
  outboxRead: Schema.Option(LastRead),
  outboxInFlight: Schema.Array(Schema.String),
  outboxAttempt: Schema.Record(Schema.String, Schema.Int),
  outboxResend: Schema.Array(Schema.String),
  sentTurns: Schema.Record(Schema.String, SentTurn),
  outboxSince: Schema.Record(Schema.String, Schema.Option(Schema.Int)),
  outboxEchoes: Schema.Array(AwaitedSend),
  outboxAdopted: Schema.Array(Schema.String),
  outboxLeft: Schema.Array(Schema.String),
  notice: Schema.Option(Schema.String),
  thread: ShownThread,
  scratchThread: ShownThread,
  scratch: ScratchShown,
  composerDraftKey: Schema.Option(Schema.String),
  draftProjectId: Schema.Option(ProjectId),
  retryDrafts: Schema.Array(Schema.String),
  attachmentEvents: Schema.Array(NumberedAttachmentEvent),
  composerRequests: Schema.Array(NumberedRequest),
  shellRequests: Schema.Array(QueuedShellRequest),
  composerActivity: ComposerActivity,
  toggleDiffSeq: Schema.Int,
});

export type Model = typeof Model.Type;

export const Flags = Schema.Struct({
  boot: Schema.Option(BootData),
  outbox: Schema.Array(OutboxItem),
  outboxRead: Schema.Option(LastRead),
  outboxUnread: Schema.Boolean,
});

export type Flags = typeof Flags.Type;

export const AppProps = Schema.Struct({
  route: AppRoute,
  flags: Flags,
});

export type AppProps = typeof AppProps.Type;
