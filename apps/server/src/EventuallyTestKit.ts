import { Clock, Duration, Effect, Function, Option } from "effect";

export const TEST_SLACK = Math.max(
  1,
  Number(process.env.CAIRN_TEST_SLACK ?? "1") || 1
);

export const slackened = (base: Duration.Input): Duration.Duration =>
  Duration.times(Duration.fromInputUnsafe(base), TEST_SLACK);

export const testLimit = (millis: number): number =>
  Math.ceil(millis * TEST_SLACK);

export const slackenedTries = (tries: number): number =>
  Math.ceil(tries * TEST_SLACK);

export const EVENTUALLY_WITHIN = slackened(Duration.seconds(10));

const POLL = Duration.millis(20);

export const eventually = Effect.fnUntraced(function* <A, E, R>(
  read: Effect.Effect<A, E, R>,
  check: (value: A) => boolean,
  what = "the condition"
) {
  const deadline =
    (yield* Clock.currentTimeMillis) + Duration.toMillis(EVENTUALLY_WITHIN);

  let value = yield* read;

  while (!check(value)) {
    if ((yield* Clock.currentTimeMillis) > deadline) {
      return yield* Effect.die(
        `eventually: ${what} did not hold within ${Duration.format(EVENTUALLY_WITHIN)} (CAIRN_TEST_SLACK ${TEST_SLACK})`
      );
    }

    yield* Effect.sleep(POLL);
    value = yield* read;
  }

  return value;
});

export const eventuallySome = <A, E, R>(
  find: Effect.Effect<Option.Option<A>, E, R>,
  what = "the search"
) => eventually(find, Option.isSome, what).pipe(Effect.map(Option.getOrThrow));

export const eventuallyTrue = <E, R>(
  done: Effect.Effect<boolean, E, R>,
  what = "the check"
) => eventually(done, Function.identity, what);
