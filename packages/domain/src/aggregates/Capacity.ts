import * as Domain from "@alchemy.run/domain";
import { Effect, Schema } from "effect";

import { AuthMiddleware, Forbidden } from "../Auth.ts";
import { commandBrainWide } from "../CommandAccess.ts";
import { BRAIN_KEY, BrainSingletonKey, ThreadId } from "../Ids.ts";
import { NonNegativeInt, PositiveInt } from "../Types.ts";

export const DEFAULT_MAX_SLOTS = 8;

export const CapacityState = Schema.Struct({
  maxSlots: PositiveInt,
  slots: Schema.Array(ThreadId),
});

export type CapacityState = typeof CapacityState.Type;

export class CapacityConfigured extends Domain.Event("CapacityConfigured", {
  maxSlots: PositiveInt,
}) {}

export class SlotReserved extends Domain.Event("SlotReserved", {
  threadId: ThreadId,
}) {}

export class SlotReleased extends Domain.Event("SlotReleased", {
  threadId: ThreadId,
}) {}

export class CapacityFull extends Domain.Rejection(
  "CapacityFull",
  { maxSlots: PositiveInt, active: NonNegativeInt },
  { httpApiStatus: 409 }
) {}

export class SlotAlreadyReserved extends Domain.Rejection(
  "SlotAlreadyReserved",
  { threadId: ThreadId },
  { httpApiStatus: 409 }
) {}

export class SlotNotReserved extends Domain.Rejection(
  "SlotNotReserved",
  { threadId: ThreadId },
  { httpApiStatus: 409 }
) {}

export class InvalidCapacity extends Domain.Rejection(
  "InvalidCapacity",
  { maxSlots: Schema.Int, active: NonNegativeInt },
  { httpApiStatus: 400 }
) {}

export class ConfigureCapacity extends Domain.Command("ConfigureCapacity", {
  middleware: [AuthMiddleware],
  input: { maxSlots: Schema.Int },
  events: [CapacityConfigured],
  rejects: [InvalidCapacity, Forbidden],
}) {}

export class ReserveSlot extends Domain.Command("ReserveSlot", {
  input: { threadId: ThreadId },
  events: [SlotReserved],
  rejects: [CapacityFull, SlotAlreadyReserved],
}) {}

export class ReleaseSlot extends Domain.Command("ReleaseSlot", {
  input: { threadId: ThreadId },
  events: [SlotReleased],
  rejects: [SlotNotReserved],
}) {}

export const slotFor = (
  capacity: CapacityState,
  threadId: ThreadId
): SlotReserved | CapacityFull | SlotAlreadyReserved => {
  if (capacity.slots.includes(threadId)) {
    return new SlotAlreadyReserved({ threadId });
  }

  return capacity.slots.length >= capacity.maxSlots
    ? new CapacityFull({
        maxSlots: capacity.maxSlots,
        active: capacity.slots.length,
      })
    : new SlotReserved({ threadId });
};

export class Capacity extends Domain.Aggregate(
  "Capacity",
  {
    id: BrainSingletonKey,
    state: CapacityState,
    initial: { maxSlots: DEFAULT_MAX_SLOTS, slots: [] },
    invariants: {
      SlotsWithinMax: (capacity) =>
        capacity.maxSlots >= 1 && capacity.slots.length <= capacity.maxSlots,
      SlotsAreUnique: (capacity) =>
        new Set(capacity.slots).size === capacity.slots.length,
    },
    commands: [ConfigureCapacity, ReserveSlot, ReleaseSlot],
    keyOf: () => BRAIN_KEY,
    decide: {
      ConfigureCapacity: Effect.fn("Capacity.ConfigureCapacity")(
        function* (capacity, command) {
          yield* commandBrainWide();

          if (
            command.maxSlots < 1 ||
            command.maxSlots < capacity.slots.length
          ) {
            return yield* new InvalidCapacity({
              maxSlots: command.maxSlots,
              active: capacity.slots.length,
            });
          }

          return command.maxSlots === capacity.maxSlots
            ? []
            : [new CapacityConfigured({ maxSlots: command.maxSlots })];
        }
      ),
      ReserveSlot: (capacity, command) => {
        const reserved = slotFor(capacity, command.threadId);

        return reserved._tag === "SlotReserved" ? [reserved] : reserved;
      },
      ReleaseSlot: (capacity, command) =>
        capacity.slots.includes(command.threadId)
          ? [new SlotReleased({ threadId: command.threadId })]
          : new SlotNotReserved({ threadId: command.threadId }),
    },
    evolve: {
      CapacityConfigured: (capacity, event) =>
        event.maxSlots >= capacity.slots.length
          ? { ...capacity, maxSlots: event.maxSlots }
          : capacity,
      SlotReserved: (capacity, event) =>
        capacity.slots.includes(event.threadId) ||
        capacity.slots.length >= capacity.maxSlots
          ? capacity
          : { ...capacity, slots: [...capacity.slots, event.threadId] },
      SlotReleased: (capacity, event) => ({
        ...capacity,
        slots: capacity.slots.filter((threadId) => threadId !== event.threadId),
      }),
    },
  },
  {
    description:
      "This brain's live subagent slots: which child threads hold one, out of at most maxSlots.",
  }
) {}
