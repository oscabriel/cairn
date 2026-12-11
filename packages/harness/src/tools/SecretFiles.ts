import { ApprovalId } from "@cairn/domain/Ids";
import type { ThreadId } from "@cairn/domain/Ids";
import { Context, Schema } from "effect";
import type { Effect, Option } from "effect";

export const SecretFilePath = Schema.String.check(
  Schema.isPattern(/^\//u),
  Schema.isMaxLength(4096)
).pipe(Schema.brand("SecretFilePath"));

export type SecretFilePath = typeof SecretFilePath.Type;

export class SecretDeliveryFailed extends Schema.TaggedError<SecretDeliveryFailed>()(
  "SecretDeliveryFailed",
  {
    approvalId: ApprovalId,
    message: Schema.String,
    retryable: Schema.Boolean,
  }
) {}

export class SecretFiles extends Context.Service<
  SecretFiles,
  {
    deliver(
      approvalId: ApprovalId,
      threadId: ThreadId
    ): Effect.Effect<Option.Option<SecretFilePath>, SecretDeliveryFailed>;
  }
>()("cairn/harness/tools/SecretFiles") {}
