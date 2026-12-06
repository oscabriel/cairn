import { Match, Option, Schema } from "effect";
import { UiSchema } from "effect/ui";

export const ConnectionState = UiSchema.TaggedEnum({
  Connecting: { attempt: Schema.Int },
  Syncing: { attempt: Schema.Int },
  Live: {},
  Backoff: { attempt: Schema.Int },
});

export type ConnectionState = typeof ConnectionState.Type;

export const Connection = Schema.Struct({
  epoch: Schema.Int,
  state: ConnectionState,
});

export type Connection = typeof Connection.Type;

export const initialConnection: Connection = {
  epoch: 0,
  state: ConnectionState.Connecting({ attempt: 0 }),
};

export const BACKOFF_STEPS_MS: ReadonlyArray<number> = [0, 100, 200, 400, 800];

export const BACKOFF_CEILING_MS = 1000;

export const BACKOFF_JITTER = 0.2;

export const backoffDelayMs = (attempt: number, random: number): number => {
  const base = BACKOFF_STEPS_MS[attempt - 1] ?? BACKOFF_CEILING_MS;

  return Math.round(base * (1 - BACKOFF_JITTER + 2 * BACKOFF_JITTER * random));
};

export const BUILD_CHECK_AFTER = 3;

export const BUILD_CHECK_EVERY = 10;

export const checksBuild = (attempt: number): boolean =>
  attempt >= BUILD_CHECK_AFTER &&
  (attempt - BUILD_CHECK_AFTER) % BUILD_CHECK_EVERY === 0;

export const hasClient = (connection: Connection): boolean =>
  ConnectionState.match(connection.state, {
    Connecting: () => false,
    Syncing: () => true,
    Live: () => true,
    Backoff: () => false,
  });

export const isLive = (connection: Connection): boolean =>
  ConnectionState.match(connection.state, {
    Connecting: () => false,
    Syncing: () => false,
    Live: () => true,
    Backoff: () => false,
  });

export const isBackingOff = (connection: Connection): boolean =>
  ConnectionState.match(connection.state, {
    Connecting: () => false,
    Syncing: () => false,
    Live: () => false,
    Backoff: () => true,
  });

export const acquired = (connection: Connection): Connection =>
  ConnectionState.match(connection.state, {
    Connecting: ({ attempt }) => ({
      ...connection,
      state: ConnectionState.Syncing({ attempt }),
    }),
    Syncing: () => connection,
    Live: () => connection,
    Backoff: () => connection,
  });

export const synchronized = (connection: Connection): Connection =>
  ConnectionState.match(connection.state, {
    Connecting: () => connection,
    Syncing: () => ({ ...connection, state: ConnectionState.Live() }),
    Live: () => connection,
    Backoff: () => connection,
  });

const nextAttempt = (state: ConnectionState): number =>
  ConnectionState.match(state, {
    Connecting: ({ attempt }) => attempt + 1,
    Syncing: ({ attempt }) => attempt + 1,
    Live: () => 1,
    Backoff: ({ attempt }) => attempt,
  });

export interface BackoffWait {
  readonly epoch: number;
  readonly attempt: number;
}

export const lost = (
  connection: Connection
): Readonly<{ connection: Connection; wait: Option.Option<BackoffWait> }> =>
  Match.value(connection.state).pipe(
    Match.tag("Backoff", () => ({ connection, wait: Option.none() })),
    Match.orElse((state) => {
      const attempt = nextAttempt(state);

      return {
        connection: {
          ...connection,
          state: ConnectionState.Backoff({ attempt }),
        },
        wait: Option.some({ epoch: connection.epoch, attempt }),
      };
    })
  );

const retry = (connection: Connection, attempt: number): Connection => ({
  epoch: connection.epoch + 1,
  state: ConnectionState.Connecting({ attempt }),
});

export const elapsed = (
  connection: Connection,
  epoch: number,
  attempt: number
): Connection =>
  Match.value(connection.state).pipe(
    Match.tag("Backoff", (state) =>
      connection.epoch === epoch && state.attempt === attempt
        ? retry(connection, attempt)
        : connection
    ),
    Match.orElse(() => connection)
  );

export const woke = (connection: Connection): Connection =>
  Match.value(connection.state).pipe(
    Match.tag("Backoff", ({ attempt }) => retry(connection, attempt)),
    Match.orElse(() => connection)
  );
