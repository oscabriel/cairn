import { CommandId, RequestId, ThreadId } from "@cairn/protocol/Ids";
import { Clock, Effect, Random, Schema } from "effect";

const hex = (byte: number): string => byte.toString(16).padStart(2, "0");

export const mintUuid7: Effect.Effect<string> = Effect.gen(function* () {
  const millis = yield* Clock.currentTimeMillis;

  const bytes = Uint8Array.from(
    yield* Effect.replicateEffect(Random.nextIntBetween(0, 255), 16)
  );

  let time = millis;

  for (let index = 5; index >= 0; index -= 1) {
    bytes[index] = time % 256;
    time = Math.floor(time / 256);
  }

  bytes[6] = 0x70 + ((bytes[6] ?? 0) % 16);
  bytes[8] = 0x80 + ((bytes[8] ?? 0) % 64);

  const digits = Array.from(bytes, hex).join("");

  return `${digits.slice(0, 8)}-${digits.slice(8, 12)}-${digits.slice(12, 16)}-${digits.slice(16, 20)}-${digits.slice(20)}`;
});

const decodeThreadId = Schema.decodeEffect(ThreadId);

const decodeCommandId = Schema.decodeEffect(CommandId);

const decodeRequestId = Schema.decodeEffect(RequestId);

export const mintThreadId = Effect.flatMap(mintUuid7, (id) =>
  Effect.orDie(decodeThreadId(id))
);

export const mintCommandId = Effect.flatMap(mintUuid7, (id) =>
  Effect.orDie(decodeCommandId(id))
);

export const mintRequestId = Effect.flatMap(mintUuid7, (id) =>
  Effect.orDie(decodeRequestId(`req-${id}`))
);

export const draftIdAsThreadId = Schema.decodeUnknownOption(ThreadId);
