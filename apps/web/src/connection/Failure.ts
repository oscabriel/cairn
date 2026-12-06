import { Cause, Option, Predicate } from "effect";

export interface CallFailure {
  readonly _tag: string;
}

export const failureMessage = (
  failure: CallFailure,
  fallback: string
): string =>
  Predicate.hasProperty(failure, "message") &&
  Predicate.isString(failure.message) &&
  failure.message.length > 0
    ? failure.message
    : fallback;

export const failureMessageOrTag = (failure: CallFailure): string =>
  failureMessage(failure, `The request failed (${failure._tag}).`);

export const isTransport = (failure: CallFailure): boolean =>
  !(
    Predicate.hasProperty(failure, "retryable") &&
    Predicate.isBoolean(failure.retryable)
  );

export const isRetryable = (failure: CallFailure): boolean =>
  Predicate.hasProperty(failure, "retryable") &&
  Predicate.isBoolean(failure.retryable)
    ? failure.retryable
    : true;

export const causeMessage = (
  cause: Cause.Cause<unknown>,
  interrupted: string,
  failed: string
): string =>
  Option.match(Cause.findErrorOption(cause), {
    onNone: () => interrupted,
    onSome: (failure) =>
      Predicate.hasProperty(failure, "message") &&
      Predicate.isString(failure.message) &&
      failure.message.length > 0
        ? failure.message
        : failed,
  });

export interface FailureTexts {
  readonly reconnecting: string;
  readonly cutOff: string;
  readonly fallback: string;
}

export const callFailureText = (
  failure: CallFailure,
  texts: FailureTexts
): string => {
  if (Predicate.isTagged(failure, "ConnectionUnavailable")) {
    return texts.reconnecting;
  }

  if (Predicate.isTagged(failure, "CutOff")) {
    return texts.cutOff;
  }

  return failureMessage(failure, texts.fallback);
};
