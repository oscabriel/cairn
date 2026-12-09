import * as Domain from "@alchemy.run/domain";
import { DateTime, Effect, Option, Schema } from "effect";

import { UNCLAIMED_TTL_MILLIS } from "../AttachmentLimits.ts";
import { AuthMiddleware, Forbidden } from "../Auth.ts";
import { commandBrainWide } from "../CommandAccess.ts";
import { AttachmentId, ThreadId } from "../Ids.ts";
import { RequestId } from "../Ports.ts";
import { AttachmentPreparation, AttachmentRef } from "../Types.ts";

export const AttachmentClaim = Schema.Struct({
  threadId: ThreadId,
  requestId: RequestId,
});

export type AttachmentClaim = typeof AttachmentClaim.Type;

export const PendingAttachment = Schema.TaggedStruct("Pending", {
  ref: AttachmentRef,
  preparation: AttachmentPreparation,
  registeredAt: Schema.DateTimeUtc,
});

export type PendingAttachment = typeof PendingAttachment.Type;

export const ClaimedAttachment = Schema.TaggedStruct("Claimed", {
  ref: AttachmentRef,
  preparation: AttachmentPreparation,
  threadId: ThreadId,
  requestId: RequestId,
  claimedAt: Schema.DateTimeUtc,
});

export type ClaimedAttachment = typeof ClaimedAttachment.Type;

export const AttachmentState = Schema.Union([
  Schema.TaggedStruct("Absent", {}),
  PendingAttachment,
  ClaimedAttachment,
  Schema.TaggedStruct("Discarded", { discardedAt: Schema.DateTimeUtc }),
]);

export type AttachmentState = typeof AttachmentState.Type;

export class AttachmentRegistered extends Domain.Event("AttachmentRegistered", {
  ref: AttachmentRef,
  preparation: AttachmentPreparation,
}) {}

export class AttachmentClaimed extends Domain.Event("AttachmentClaimed", {
  threadId: ThreadId,
  requestId: RequestId,
}) {}

export class AttachmentDiscarded extends Domain.Event(
  "AttachmentDiscarded",
  {}
) {}

export class AttachmentNotFound extends Domain.Rejection(
  "AttachmentNotFound",
  { attachmentId: AttachmentId },
  { httpApiStatus: 404 }
) {}

export class AttachmentAlreadyExists extends Domain.Rejection(
  "AttachmentAlreadyExists",
  { attachmentId: AttachmentId },
  { httpApiStatus: 409 }
) {}

export class AttachmentNotPending extends Domain.Rejection(
  "AttachmentNotPending",
  { attachmentId: AttachmentId },
  { httpApiStatus: 409 }
) {}

export class AttachmentAlreadyClaimed extends Domain.Rejection(
  "AttachmentAlreadyClaimed",
  { attachmentId: AttachmentId },
  { httpApiStatus: 409 }
) {}

export class RegisterAttachment extends Domain.Command("RegisterAttachment", {
  input: {
    ref: AttachmentRef,
    preparation: AttachmentPreparation,
    claim: Schema.OptionFromNullOr(AttachmentClaim),
  },
  events: [AttachmentRegistered, AttachmentClaimed],
  rejects: [AttachmentAlreadyExists],
}) {}

export class ClaimAttachment extends Domain.Command("ClaimAttachment", {
  input: {
    attachmentId: AttachmentId,
    threadId: ThreadId,
    requestId: RequestId,
  },
  events: [AttachmentClaimed],
  rejects: [AttachmentNotFound, AttachmentAlreadyClaimed],
}) {}

export class DiscardAttachment extends Domain.Command("DiscardAttachment", {
  middleware: [AuthMiddleware],
  input: { attachmentId: AttachmentId },
  events: [AttachmentDiscarded],
  rejects: [AttachmentNotFound, AttachmentNotPending, Forbidden],
}) {}

export const isUnclaimedExpired = (
  pending: PendingAttachment,
  now: DateTime.Utc
): boolean =>
  DateTime.toEpochMillis(now) - DateTime.toEpochMillis(pending.registeredAt) >=
  UNCLAIMED_TTL_MILLIS;

const sameRegistration = (
  state: PendingAttachment | ClaimedAttachment,
  command: RegisterAttachment
): boolean =>
  state.ref.sha256 === command.ref.sha256 &&
  state.ref.sizeBytes === command.ref.sizeBytes &&
  state.ref.kind === command.ref.kind;

const registered = (command: RegisterAttachment) => [
  new AttachmentRegistered({
    ref: command.ref,
    preparation: command.preparation,
  }),
  ...Option.toArray(
    Option.map(
      command.claim,
      (claim) =>
        new AttachmentClaimed({
          threadId: claim.threadId,
          requestId: claim.requestId,
        })
    )
  ),
];

export class Attachment extends Domain.Aggregate(
  "Attachment",
  {
    id: AttachmentId,
    state: AttachmentState,
    initial: { _tag: "Absent" },
    commands: [RegisterAttachment, ClaimAttachment, DiscardAttachment],
    keyOf: (command) =>
      command._tag === "RegisterAttachment"
        ? command.ref.id
        : command.attachmentId,
    decide: {
      RegisterAttachment: (attachment, command) => {
        if (attachment._tag === "Absent") {
          return registered(command);
        }

        return attachment._tag !== "Discarded" &&
          sameRegistration(attachment, command)
          ? []
          : new AttachmentAlreadyExists({ attachmentId: command.ref.id });
      },
      ClaimAttachment: (attachment, command, context) => {
        const missing = new AttachmentNotFound({
          attachmentId: command.attachmentId,
        });

        if (attachment._tag === "Absent" || attachment._tag === "Discarded") {
          return missing;
        }

        if (attachment._tag === "Claimed") {
          return attachment.threadId === command.threadId
            ? []
            : new AttachmentAlreadyClaimed({
                attachmentId: command.attachmentId,
              });
        }

        return isUnclaimedExpired(attachment, context.now)
          ? missing
          : [
              new AttachmentClaimed({
                threadId: command.threadId,
                requestId: command.requestId,
              }),
            ];
      },
      DiscardAttachment: Effect.fn("Attachment.DiscardAttachment")(
        function* (attachment, command) {
          yield* commandBrainWide();

          if (attachment._tag === "Absent") {
            return yield* new AttachmentNotFound({
              attachmentId: command.attachmentId,
            });
          }

          if (attachment._tag === "Claimed") {
            return yield* new AttachmentNotPending({
              attachmentId: command.attachmentId,
            });
          }

          return attachment._tag === "Discarded"
            ? []
            : [new AttachmentDiscarded({})];
        }
      ),
    },
    evolve: {
      AttachmentRegistered: (attachment, event, envelope) =>
        attachment._tag === "Absent"
          ? {
              _tag: "Pending" as const,
              ref: event.ref,
              preparation: event.preparation,
              registeredAt: envelope.at,
            }
          : attachment,
      AttachmentClaimed: (attachment, event, envelope) =>
        attachment._tag === "Pending"
          ? {
              _tag: "Claimed" as const,
              ref: attachment.ref,
              preparation: attachment.preparation,
              threadId: event.threadId,
              requestId: event.requestId,
              claimedAt: envelope.at,
            }
          : attachment,
      AttachmentDiscarded: (attachment, _, envelope) =>
        attachment._tag === "Pending"
          ? { _tag: "Discarded" as const, discardedAt: envelope.at }
          : attachment,
    },
  },
  {
    description:
      "A file the user attached: its reference and what the brain prepared from it at upload, pending until a message claims it for one thread, or discarded before that. A claim by the same thread again changes nothing; another thread is refused. A pending attachment older than a day can no longer be claimed.",
  }
) {}
