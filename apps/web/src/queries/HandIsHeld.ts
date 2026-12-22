import { HandHeldRefusal } from "@cairn/domain/HandRequests";
import { Schema } from "effect";

export class HandIsHeld extends Schema.TaggedError<HandIsHeld>()("HandIsHeld", {
  ...HandHeldRefusal.fields,
}) {}
