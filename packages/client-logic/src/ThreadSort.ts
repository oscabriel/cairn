import { Array, DateTime, Option, Order } from "effect";

const millisOr = (
  time: Option.Option<DateTime.Utc>,
  fallback: number
): number =>
  Option.match(time, {
    onNone: () => fallback,
    onSome: DateTime.toEpochMillis,
  });

export interface SettledSortInput {
  readonly id: string;
  readonly settledAt: Option.Option<DateTime.Utc>;
  readonly latestUserMessageAt: Option.Option<DateTime.Utc>;
  readonly latestRunRequestedAt: Option.Option<DateTime.Utc>;
  readonly latestRunStartedAt: Option.Option<DateTime.Utc>;
  readonly latestRunCompletedAt: Option.Option<DateTime.Utc>;
  readonly updatedAt: DateTime.Utc;
}

export const resolveSettledThreadTimestamp = (
  thread: SettledSortInput
): DateTime.Utc =>
  Option.getOrElse(
    Option.orElse(thread.settledAt, () =>
      Array.reduce(
        Array.getSomes([
          thread.latestUserMessageAt,
          thread.latestRunRequestedAt,
          thread.latestRunStartedAt,
          thread.latestRunCompletedAt,
        ]),
        Option.none<DateTime.Utc>(),
        (latest, candidate) =>
          Option.match(latest, {
            onNone: () => Option.some(candidate),
            onSome: (current) => Option.some(DateTime.max(current, candidate)),
          })
      )
    ),
    () => thread.updatedAt
  );

const byId = Order.mapInput(
  Order.String,
  (thread: { readonly id: string }) => thread.id
);

export const sortSettledThreads = <T extends SettledSortInput>(
  threads: ReadonlyArray<T>
): Array<T> => {
  const stamped = threads.map((thread) => ({
    thread,
    at: DateTime.toEpochMillis(resolveSettledThreadTimestamp(thread)),
  }));

  type Stamped = (typeof stamped)[number];

  return Array.sort(
    stamped,
    Order.combine(
      Order.mapInput(Order.flip(Order.Number), (entry: Stamped) => entry.at),
      Order.mapInput(byId, (entry: Stamped) => entry.thread)
    )
  ).map((entry) => entry.thread);
};

export interface ActiveSortInput {
  readonly id: string;
  readonly createdAt: DateTime.Utc;
  readonly unsettledAt: Option.Option<DateTime.Utc>;
  readonly activeOrderKey: Option.Option<string>;
}

export const activeThreadAnchorTimestampMs = (thread: {
  readonly createdAt: DateTime.Utc;
  readonly unsettledAt: Option.Option<DateTime.Utc>;
}): number =>
  Math.max(
    DateTime.toEpochMillis(thread.createdAt),
    millisOr(thread.unsettledAt, 0)
  );

const activeOrder =
  <T extends ActiveSortInput>(): Order.Order<T> =>
  (left, right) => {
    const order = Option.match(left.activeOrderKey, {
      onNone: () =>
        Option.match(right.activeOrderKey, {
          onNone: () =>
            Order.flip(Order.Number)(
              activeThreadAnchorTimestampMs(left),
              activeThreadAnchorTimestampMs(right)
            ),
          onSome: () => -1 as const,
        }),
      onSome: (leftKey) =>
        Option.match(right.activeOrderKey, {
          onNone: () => 1 as const,
          onSome: (rightKey) => Order.String(leftKey, rightKey),
        }),
    });

    return order === 0 ? byId(left, right) : order;
  };

export const sortActiveThreadsByOrderKey = <T extends ActiveSortInput>(
  threads: ReadonlyArray<T>
): Array<T> => Array.sort(threads, activeOrder<T>());

export interface PinnedSortInput {
  readonly id: string;
  readonly createdAt: DateTime.Utc;
  readonly pinOrderKey: Option.Option<string>;
}

export const sortPinnedThreadsByOrderKey = <T extends PinnedSortInput>(
  threads: ReadonlyArray<T>
): Array<T> => {
  const keyed = Array.filter(threads, (thread) =>
    Option.isSome(thread.pinOrderKey)
  );

  const keyless = Array.filter(threads, (thread) =>
    Option.isNone(thread.pinOrderKey)
  );

  const sortedKeyed = Array.sort(
    keyed,
    Order.combine(
      Order.mapInput(Order.String, (thread: T) =>
        Option.getOrElse(thread.pinOrderKey, () => "")
      ),
      byId
    )
  );

  const sortedKeyless = Array.sort(
    keyless,
    Order.combine(
      Order.mapInput(Order.flip(Order.Number), (thread: T) =>
        DateTime.toEpochMillis(thread.createdAt)
      ),
      byId
    )
  );

  return [...sortedKeyed, ...sortedKeyless];
};
