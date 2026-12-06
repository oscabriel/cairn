// The root Messages. Everything a socket produces carries the epoch it belongs to, so a late
// Message from a released client is recognised and dropped. What the page components report reaches
// the root through the frame (`Frame.ts`), whose events are the root's own Messages
// (`FrameEvents`), and through the headless owners around it (push, attachments).

import { Hello } from "@cairn/protocol/Rpc";
import { ShellStreamItem } from "@cairn/protocol/Shell";
import { Schema } from "effect";
import { UiSchema } from "effect/ui";

import { Events as AttachmentsEvents } from "./attachments/Message.ts";
import { RequestCardEvents } from "./card/Message.ts";
import { ComposerEvents } from "./composer/Message.ts";
import { OutboxItem } from "./connection/Outbox.ts";
import { ThreadPageEvents } from "./page/thread/Message.ts";
import { Events as PushEvents } from "./push/Message.ts";
import { AppRoute } from "./Route.ts";
import { Events as ShellEvents } from "./shell/Message.ts";
import { LastRead } from "./storage/TabChanges.ts";

/** What the frame reports: its children's events, and the clicks on the root's own markup. */
const frameEventFields = {
  /** The composer told its parent something. */
  GotComposerEvent: { event: ComposerEvents },
  /** The routed thread's page told its parent something. */
  GotThreadEvent: { event: ThreadPageEvents },
  /** The scratch thread's page, in the shell's overlay, told its parent something. */
  GotScratchThreadEvent: { event: ThreadPageEvents },
  /** The shell asked something of the root. */
  GotShellEvent: { event: ShellEvents },
  /** The request card asked something of the root. */
  GotRequestCardEvent: { event: RequestCardEvents },
  /** The chat header's diff toggle was pressed. */
  ClickedDiffToggle: {},
  /** The user closed the notice bar. */
  DismissedNotice: {},
} as const;

/** The frame's events: each is the root Message of the same name. */
export const FrameEvents = UiSchema.TaggedEnum(frameEventFields);

export type FrameEvents = typeof FrameEvents.Type;

/** Everything the root reacts to. */
export const Message = UiSchema.TaggedEnum({
  /** The Router moved to another route. */
  ChangedRoute: { route: AppRoute },

  /** The client for `epoch` was built and handed to the connection. */
  AcquiredConnection: { epoch: Schema.Int },
  /** Building the client for `epoch` failed. */
  FailedAcquireConnection: { epoch: Schema.Int, reason: Schema.String },
  /** Something on the epoch's socket failed: the shell stream, hello or a call. */
  LostConnection: { epoch: Schema.Int, reason: Schema.String },
  /** The wait before attempt `attempt` of `epoch` is over. */
  ElapsedBackoff: { epoch: Schema.Int, attempt: Schema.Int },
  /** The page came back online, was shown again, or became visible. */
  WokeUp: {},

  SucceededHello: { epoch: Schema.Int, hello: Hello },
  ReceivedShellItem: { epoch: Schema.Int, item: ShellStreamItem },

  /** A new mutation for the brain; it waits in the outbox until acknowledged. */
  QueuedOutboxItem: { item: OutboxItem },
  /** The brain acknowledged the outbox item with `key`. */
  AcknowledgedOutboxItem: { epoch: Schema.Int, key: Schema.String },
  /**
   * Sending the outbox item with `key` failed. `transport` is a failure of the socket, not an
   * answer: the connection reports the loss, and the next one sends the item again.
   */
  FailedOutboxItem: {
    epoch: Schema.Int,
    key: Schema.String,
    retryable: Schema.Boolean,
    transport: Schema.Boolean,
    message: Schema.String,
  },
  /** The wait before sending the outbox item with `key` again, after a retryable failure, is over. */
  ElapsedResend: { epoch: Schema.Int, key: Schema.String },
  /**
   * The outbox was written as `written`; `stored` is what storage held afterwards, with other tabs'
   * items, read at `read`, or none when storage was full or refused.
   */
  CompletedSaveOutbox: {
    written: Schema.Array(OutboxItem),
    stored: Schema.Option(Schema.Array(OutboxItem)),
    read: Schema.Option(LastRead),
  },
  /** Another tab wrote the saved outbox. */
  ChangedStoredOutbox: {},
  /** The platform was read once at start: whether the keys read as an Apple platform's. */
  DetectedPlatform: { isMac: Schema.Boolean },

  /** The push component asked for a path inside the app (a tapped notification). */
  GotPushEvent: { event: PushEvents },
  /** The attachments component told the composer's parent of an upload. */
  GotAttachmentsEvent: { event: AttachmentsEvents },

  ...frameEventFields,
});

export type Message = typeof Message.Type;
