import { Effect, Schema, SchemaTransformation } from "effect";

import { MAX_ATTACHMENTS_PER_MESSAGE } from "../AttachmentLimits.ts";
import { AttachmentId } from "../Ids.ts";
import { RequestId } from "../Ports.ts";
import {
  NonNegativeInt,
  SECRET_VALUE_MAX_LENGTH,
  TrimmedNonEmptyString,
} from "../Types.ts";

export const TurnMode = Schema.Literals(["follow_up", "steer"]);

export type TurnMode = typeof TurnMode.Type;

export const MessageRequest = Schema.Struct({
  text: Schema.String.pipe(Schema.withDecodingDefaultKey(Effect.succeed(""))),
  attachments: Schema.optionalKey(
    Schema.Array(AttachmentId).check(
      Schema.isMaxLength(MAX_ATTACHMENTS_PER_MESSAGE)
    )
  ),
  requestId: Schema.optionalKey(RequestId),
  mode: Schema.optionalKey(TurnMode),
  continue: Schema.optionalKey(Schema.Literal(true)),
});

export type MessageRequest = typeof MessageRequest.Type;

export const AcceptedTurn = Schema.Struct({
  accepted: Schema.Boolean,
  requestId: RequestId,
});

export type AcceptedTurn = typeof AcceptedTurn.Type;

export const UnavailableAttachment = Schema.Struct({
  attachmentId: AttachmentId,
  reason: Schema.Literals(["missing", "claimed_elsewhere"]),
});

export type UnavailableAttachment = typeof UnavailableAttachment.Type;

export const AttachmentsRefused = Schema.Struct({
  code: Schema.Literal("attachment_unavailable"),
  message: Schema.optionalKey(Schema.String),
  attachments: Schema.Array(UnavailableAttachment),
});

export type AttachmentsRefused = typeof AttachmentsRefused.Type;

export const QueueItemChange = Schema.Union([
  Schema.Struct({ action: Schema.Literal("steer") }),
  Schema.Struct({ action: Schema.Literal("remove") }),
  Schema.Struct({ action: Schema.Literal("edit"), text: Schema.String }),
  Schema.Struct({
    action: Schema.Literal("move"),
    before: Schema.OptionFromNullOr(NonNegativeInt),
  }),
]);

export type QueueItemChange = typeof QueueItemChange.Type;

export const QueueChanged = Schema.Struct({ outcome: Schema.String });

export type QueueChanged = typeof QueueChanged.Type;

export const ClearQueueRequest = Schema.Struct({
  action: Schema.Literal("remove_all"),
});

export const QueueCleared = Schema.Struct({ removed: Schema.Int });

export type QueueCleared = typeof QueueCleared.Type;

export const BackgroundCommandStopped = Schema.Struct({
  outcome: Schema.Literal("stopped"),
});

export type BackgroundCommandStopped = typeof BackgroundCommandStopped.Type;

export const ProvideSecretRequest = Schema.Struct({
  value: Schema.RedactedFromValue(
    Schema.String.pipe(
      Schema.decodeTo(
        TrimmedNonEmptyString.check(
          Schema.isMaxLength(SECRET_VALUE_MAX_LENGTH)
        ),
        SchemaTransformation.trim()
      )
    )
  ),
});

export const SecretProvided = Schema.Struct({ provided: Schema.Literal(true) });

export type SecretProvided = typeof SecretProvided.Type;

export const SlashCommandKind = Schema.Literals([
  "builtin",
  "template",
  "skill",
]);

export const SlashCommand = Schema.Struct({
  kind: SlashCommandKind,
  name: Schema.String,
  description: Schema.String,
  argumentHint: Schema.OptionFromNullOr(Schema.String),
});

export type SlashCommand = typeof SlashCommand.Type;

export const SlashCommandList = Schema.Struct({
  commands: Schema.Array(SlashCommand),
});

export type SlashCommandList = typeof SlashCommandList.Type;

export const ThreadSkillListing = Schema.Struct({
  name: Schema.String,
  description: Schema.String,
});

export type ThreadSkillListing = typeof ThreadSkillListing.Type;

export const ThreadToolsListing = Schema.Struct({
  skills: Schema.Array(ThreadSkillListing),
  runsOnPeer: Schema.Boolean,
});

export type ThreadToolsListing = typeof ThreadToolsListing.Type;
