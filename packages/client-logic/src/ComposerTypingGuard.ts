import { Array, Option, Schema } from "effect";

export const COMPOSER_TYPING_IDLE_MS = 1500;

export const TypingGuardState = Schema.Struct({
  seen: Schema.Array(Schema.String),
  held: Schema.Array(Schema.String),
  focused: Schema.Boolean,
  lastTypedAt: Schema.Option(Schema.Finite),
});

export type TypingGuardState = typeof TypingGuardState.Type;

export const initialTypingGuard: TypingGuardState = {
  seen: [],
  held: [],
  focused: false,
  lastTypedAt: Option.none(),
};

export const TypingGuardEvent = Schema.TaggedUnion({
  Requests: { requestIds: Schema.Array(Schema.String), now: Schema.Finite },
  Typed: { now: Schema.Finite },
  Focused: {},
  Blurred: {},
  Sent: {},
  Idled: {},
});

export type TypingGuardEvent = typeof TypingGuardEvent.Type;

const isTyping = (state: TypingGuardState, now: number): boolean =>
  state.focused &&
  Option.exists(
    state.lastTypedAt,
    (typedAt) => now - typedAt < COMPOSER_TYPING_IDLE_MS
  );

const release = (
  state: TypingGuardState,
  focused: boolean
): TypingGuardState => ({
  ...state,
  held: [],
  lastTypedAt: Option.none(),
  focused,
});

export const updateTypingGuard = (
  state: TypingGuardState,
  event: TypingGuardEvent
): TypingGuardState =>
  TypingGuardEvent.match(event, {
    Requests: ({ now, requestIds }) => {
      const fresh = Array.filter(requestIds, (id) => !state.seen.includes(id));

      const stillHeld = Array.filter(state.held, (id) =>
        requestIds.includes(id)
      );

      return {
        ...state,
        seen: Array.dedupe([...state.seen, ...requestIds]),
        held: isTyping(state, now)
          ? Array.dedupe([...stillHeld, ...fresh])
          : stillHeld,
      };
    },
    Typed: ({ now }) => ({ ...state, lastTypedAt: Option.some(now) }),
    Focused: () => ({ ...state, focused: true }),
    Blurred: () => release(state, false),
    Sent: () => release(state, state.focused),
    Idled: () => release(state, state.focused),
  });
