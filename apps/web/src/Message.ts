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

const frameEventFields = {
  GotComposerEvent: { event: ComposerEvents },
  GotThreadEvent: { event: ThreadPageEvents },
  GotScratchThreadEvent: { event: ThreadPageEvents },
  GotShellEvent: { event: ShellEvents },
  GotRequestCardEvent: { event: RequestCardEvents },
  ClickedDiffToggle: {},
  DismissedNotice: {},
} as const;

export const FrameEvents = UiSchema.TaggedEnum(frameEventFields);

export type FrameEvents = typeof FrameEvents.Type;

export const Message = UiSchema.TaggedEnum({
  ChangedRoute: { route: AppRoute },

  AcquiredConnection: { epoch: Schema.Int },
  FailedAcquireConnection: { epoch: Schema.Int, reason: Schema.String },
  LostConnection: { epoch: Schema.Int, reason: Schema.String },
  ElapsedBackoff: { epoch: Schema.Int, attempt: Schema.Int },
  WokeUp: {},

  SucceededHello: { epoch: Schema.Int, hello: Hello },
  ReceivedShellItem: { epoch: Schema.Int, item: ShellStreamItem },

  QueuedOutboxItem: { item: OutboxItem },
  AcknowledgedOutboxItem: { epoch: Schema.Int, key: Schema.String },
  FailedOutboxItem: {
    epoch: Schema.Int,
    key: Schema.String,
    retryable: Schema.Boolean,
    transport: Schema.Boolean,
    message: Schema.String,
  },
  ElapsedResend: { epoch: Schema.Int, key: Schema.String },
  CompletedSaveOutbox: {
    written: Schema.Array(OutboxItem),
    stored: Schema.Option(Schema.Array(OutboxItem)),
    read: Schema.Option(LastRead),
  },
  ChangedStoredOutbox: {},
  DetectedPlatform: { isMac: Schema.Boolean },

  GotPushEvent: { event: PushEvents },
  GotAttachmentsEvent: { event: AttachmentsEvents },

  ...frameEventFields,
});

export type Message = typeof Message.Type;
