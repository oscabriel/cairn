// The root Model: the route, the connection, the shell, the outbox, and what the root reads of the
// components it places. Each page component keeps its own state (`Frame.ts` binds them, so leaving a
// page and coming back keeps it); the root holds only what crosses between them: what a thread page
// reports of the thread it shows, the scratch overlay the shell reports, what the composer reports
// of its drafts, and the numbered requests and events it hands the composer and the shell.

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

/**
 * A turn handed to the outbox, kept until the brain has it so a refusal can put it back in the
 * composer: a send until it is acknowledged, a launch until its thread starts or fails. The item
 * carries the refs of its attachments (`outboxAttachments`).
 */
export const SentTurn = Schema.Struct({
  item: OutboxItem,
  /** The brain acknowledged it; a launch then waits for its shell row to leave `preparing`. */
  acknowledged: Schema.Boolean,
  /** Sent from the scratch overlay, so a refusal puts its words back there, not in the composer. */
  fromScratch: Schema.Boolean,
});

export type SentTurn = typeof SentTurn.Type;

/**
 * A send (or a launch's first message) the brain acknowledged whose own row has not reached its
 * thread's transcript yet: its pending row stays, marked sent, until that row or the brain's queue
 * shows it, or the page leaves the thread.
 */
export const AwaitedSend = Schema.Struct({
  threadId: Schema.String,
  send: QueuedSend,
  /** The newest entry its thread showed before it was sent: its own row comes after it. */
  since: Schema.Option(Schema.Int),
  /** A launch's first message: it goes if the launch fails, since no row will come. */
  launch: Schema.Boolean,
});

export type AwaitedSend = typeof AwaitedSend.Type;

/**
 * What a thread page last reported of the thread it shows (`ChangedThreadState`): the thread, its
 * view once a snapshot came, the history paged in front of it, and whether its diff panel is open.
 */
export const ShownThread = Schema.Struct({
  threadId: Schema.Option(ThreadId),
  view: Schema.Option(ConversationView),
  older: Schema.Array(Entry),
  diffOpen: Schema.Boolean,
});

export type ShownThread = typeof ShownThread.Type;

/** A thread page that shows nothing yet. */
export const noThread: ShownThread = {
  threadId: Option.none(),
  view: Option.none(),
  older: [],
  diffOpen: false,
};

/** The scratch overlay as the shell last reported it (`ChangedScratch`). */
export const ScratchShown = Schema.Struct({
  isOpen: Schema.Boolean,
  threadId: Schema.Option(ThreadId),
});

export type ScratchShown = typeof ScratchShown.Type;

/** The root Model. */
export const Model = Schema.Struct({
  route: AppRoute,
  connection: Connection,
  /** The current epoch's `session.hello`, once it answered. */
  hello: Schema.Option(Hello),
  /** The shell as of its last applied item; none until boot data or the first snapshot. */
  shell: Schema.Option(ShellSnapshot),
  /** Whether the keys read as an Apple platform's, for the settings page. */
  isMac: Schema.Boolean,
  /** Mutations waiting for the brain, oldest first. */
  outbox: Schema.Array(OutboxItem),
  /** The outbox as this tab last read or wrote it in storage; a save writes what changed since. */
  outboxStored: Schema.Array(OutboxItem),
  /** When this tab last read the outbox in storage; none when storage refused. */
  outboxRead: Schema.Option(LastRead),
  /** The keys of the outbox items sent on the current epoch and not yet answered, one per lane. */
  outboxInFlight: Schema.Array(Schema.String),
  /** Retryable failures in a row, by the key of the lane head they befell; its resend waits by them. */
  outboxAttempt: Schema.Record(Schema.String, Schema.Int),
  /**
   * The keys of the items waiting out their resend backoff after the brain answered "not now";
   * nothing more of their lanes is sent until a timer elapses, or a new epoch starts.
   */
  outboxResend: Schema.Array(Schema.String),
  /** Turns not yet settled by the brain, by outbox key. Kept in memory only. */
  sentTurns: Schema.Record(Schema.String, SentTurn),
  /**
   * The newest entry id each queued send's thread showed when this tab first saw the send queued, by
   * outbox key: its own row is a user row past it, so an earlier row with the same words is not it.
   * None for an item this page did not queue (read from storage at start, or adopted from another
   * tab), or queued while no page showed its thread's view: its row may already be there, or come
   * in the view that arrives, so once acknowledged it is matched against any row.
   * Kept in memory only.
   */
  outboxSince: Schema.Record(Schema.String, Schema.Option(Schema.Int)),
  /** Acknowledged sends still drawn as pending rows, oldest first. Kept in memory only. */
  outboxEchoes: Schema.Array(AwaitedSend),
  /**
   * Keys of the items another tab queued, folded in from storage after this page started. This tab
   * sends them too, but a refused turn is the queuing tab's to put back, so it comes back once, in
   * the tab it was written in.
   */
  outboxAdopted: Schema.Array(Schema.String),
  /**
   * Adopted turns the brain refused here: left in the outbox for the tab that queued them, and not
   * sent from this tab again.
   */
  outboxLeft: Schema.Array(Schema.String),
  /** A message for the user about something that did not work. */
  notice: Schema.Option(Schema.String),
  /** What the routed thread's page last reported. */
  thread: ShownThread,
  /** What the scratch thread's page, in the shell's overlay, last reported. */
  scratchThread: ShownThread,
  /** The scratch overlay as the shell last reported it. */
  scratch: ScratchShown,
  /** The draft the composer edits now, which the attachments component files into. */
  composerDraftKey: Schema.Option(Schema.String),
  /** The project the composer's open draft launches in; the shell's rail follows it (U-21). */
  draftProjectId: Schema.Option(ProjectId),
  /** The retry drafts the composer holds (`retryDraftId`), for a failed launch's line. */
  retryDrafts: Schema.Array(Schema.String),
  /** The attachments component's events, numbered, for the composer (`appendAttachmentEvent`). */
  attachmentEvents: Schema.Array(NumberedAttachmentEvent),
  /** The root's requests of the composer, numbered (`appendRequest`). */
  composerRequests: Schema.Array(NumberedRequest),
  /** The root's requests of the shell, numbered; each is applied once. */
  shellRequests: Schema.Array(QueuedShellRequest),
  /** The composer's focus, keystrokes and sends, for the request card's typing guard (W-1). */
  composerActivity: ComposerActivity,
  /** Bumped by the chat header's diff toggle; the routed thread's page toggles its panel. */
  toggleDiffSeq: Schema.Int,
});

export type Model = typeof Model.Type;

/** What the page starts with, read before the first update: boot data and the saved outbox. */
export const Flags = Schema.Struct({
  boot: Schema.Option(BootData),
  outbox: Schema.Array(OutboxItem),
  /** When the outbox was read; none when storage refused. */
  outboxRead: Schema.Option(LastRead),
  /** Storage also holds outbox items this build cannot decode, kept as they are, not told about yet. */
  outboxUnread: Schema.Boolean,
});

export type Flags = typeof Flags.Type;

/** The root component's props: the route the Router opened at, and the flags. */
export const AppProps = Schema.Struct({
  route: AppRoute,
  flags: Flags,
});

export type AppProps = typeof AppProps.Type;
