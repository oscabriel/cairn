import { ThreadId } from "@cairn/domain/Ids";
import { Schema } from "effect";

export const HandRemoved = Schema.Struct({ removed: Schema.Literal(true) });

export type HandRemoved = typeof HandRemoved.Type;

export const HandFolderCleared = Schema.Struct({
  cleared: Schema.Literal(true),
});

export type HandFolderCleared = typeof HandFolderCleared.Type;

export const HandHeldCode = Schema.Literals(["hand_busy", "hand_unconfirmed"]);

export type HandHeldCode = typeof HandHeldCode.Type;

export const HandHeldRefusal = Schema.Struct({
  code: HandHeldCode,
  message: Schema.String,
  threadIds: Schema.Array(ThreadId),
  unconfirmed: Schema.Array(ThreadId),
});

export class HandIsHeld extends Schema.TaggedError<HandIsHeld>()("HandIsHeld", {
  ...HandHeldRefusal.fields,
}) {}
