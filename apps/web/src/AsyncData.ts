// Lightweight async data state machine for fetched server slices (settings, spend ledger).
// Keeps the five states (`Idle`, `Loading`, `Revalidating`, `Failure`, `Success`) as a plain
// Effect Schema union so Models remain serialisable.

import { Data, Option, Schema } from "effect";
import { UiSchema } from "effect/ui";

const EmptyStates = UiSchema.TaggedEnum({
  Idle: {},
  Loading: {},
});

type PayloadStatesBase<A, E> = Data.TaggedEnum<{
  readonly Revalidating: { readonly data: A };
  readonly Failure: { readonly error: E };
  readonly Success: { readonly data: A };
}>;

interface PayloadStatesDef extends Data.TaggedEnum.WithGenerics<2> {
  readonly taggedEnum: PayloadStatesBase<this["A"], this["B"]>;
}

const PayloadStates = Data.taggedEnum<PayloadStatesDef>();

const IdleTag = Schema.TaggedStruct("Idle", {});

const LoadingTag = Schema.TaggedStruct("Loading", {});

const RevalidatingTag = <A extends Schema.Top>(data: A) =>
  Schema.TaggedStruct("Revalidating", { data });

const FailureTag = <E extends Schema.Top>(error: E) =>
  Schema.TaggedStruct("Failure", { error });

const SuccessTag = <A extends Schema.Top>(data: A) =>
  Schema.TaggedStruct("Success", { data });

/** An async value: not yet fetched, loading, refreshing with stale data, failed, or ready. */
export type AsyncData<A, E> = typeof EmptyStates.Type | PayloadStatesBase<A, E>;

const IDLE_VALUE = EmptyStates.Idle();

const LOADING_VALUE = EmptyStates.Loading();

const isIdleTag = Schema.is(IdleTag);

const isLoadingTag = Schema.is(LoadingTag);

/** Idle state constructor. */
export const Idle = <A = never, E = never>(): AsyncData<A, E> => IDLE_VALUE;

/** Loading state constructor. */
export const Loading = <A = never, E = never>(): AsyncData<A, E> =>
  LOADING_VALUE;

/** Revalidating state constructor, keeping the last good data visible. */
export const Revalidating = <A, E = never>(data: A): AsyncData<A, E> =>
  PayloadStates.Revalidating<A, E>({ data });

/** Ready state constructor. */
export const succeed = <A, E = never>(data: A): AsyncData<A, E> =>
  PayloadStates.Success<A, E>({ data });

/** Failed state constructor. */
export const fail = <E, A = never>(error: E): AsyncData<A, E> =>
  PayloadStates.Failure<A, E>({ error });

/** Builds an Effect Schema for `AsyncData<A, E>`. */
export const schema = <A extends Schema.Top, E extends Schema.Top>(
  data: A,
  error: E
) =>
  Schema.Union([
    IdleTag,
    LoadingTag,
    RevalidatingTag(data),
    FailureTag(error),
    SuccessTag(data),
  ]);

/** True while an initial load is in flight. */
export const isLoading = <A, E>(data: AsyncData<A, E>): boolean =>
  isLoadingTag(data);

/** True while either an initial load or a revalidation is in flight. */
export const isPending = <A, E>(data: AsyncData<A, E>): boolean =>
  isLoadingTag(data) ||
  (!isIdleTag(data) && PayloadStates.$is("Revalidating")(data));

/** The current data when ready or revalidating; none otherwise. */
export const getData = <A, E>(data: AsyncData<A, E>): Option.Option<A> => {
  if (isIdleTag(data) || isLoadingTag(data)) {
    return Option.none();
  }

  if (PayloadStates.$is("Success")(data)) {
    return Option.some(data.data);
  }

  if (PayloadStates.$is("Revalidating")(data)) {
    return Option.some(data.data);
  }

  return Option.none();
};

/**
 * Transitions into a fetch: `Success` becomes `Revalidating` (keeping stale data visible), `Idle`
 * or `Failure` becomes `Loading`, and an already-pending state returns `None`.
 */
export const revalidateOrLoad = <A, E>(
  data: AsyncData<A, E>
): Option.Option<AsyncData<A, E>> => {
  if (isIdleTag(data)) {
    return Option.some(Loading<A, E>());
  }

  if (isLoadingTag(data)) {
    return Option.none();
  }

  if (PayloadStates.$is("Failure")(data)) {
    return Option.some(Loading<A, E>());
  }

  if (PayloadStates.$is("Success")(data)) {
    return Option.some(Revalidating<A, E>(data.data));
  }

  return Option.none();
};

/** Folds `data` into a view or value, grouping `Success` and `Revalidating` with a flag. */
export const matchData = <A, E, B>(
  data: AsyncData<A, E>,
  handlers: {
    readonly onIdle: () => B;
    readonly onLoading: () => B;
    readonly onFailure: (error: E) => B;
    readonly onData: (value: A, isRevalidating: boolean) => B;
  }
): B => {
  if (isIdleTag(data)) {
    return handlers.onIdle();
  }

  if (isLoadingTag(data)) {
    return handlers.onLoading();
  }

  if (PayloadStates.$is("Failure")(data)) {
    return handlers.onFailure(data.error);
  }

  if (PayloadStates.$is("Revalidating")(data)) {
    return handlers.onData(data.data, true);
  }

  return handlers.onData(data.data, false);
};
