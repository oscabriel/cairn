import type { JsonValue } from "@earendil-works/chord/json";
import type { JsonObject } from "@earendil-works/pi-durable";
import { Option, Predicate } from "effect";

import type { RunFailureInfo, UsageLimitPlan } from "./HarnessSeam.ts";

export const PLAN_QUOTA_PREFIX = "Claude plan quota exceeded";

const GO_LIMIT_PATTERN =
  /GoUsageLimitError|FreeUsageLimitError|Monthly usage limit reached|available balance/iu;

const TRANSPORT_PATTERN =
  /ECONNRESET|ECONNREFUSED|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|EPIPE|socket hang up|fetch failed|network error|connection (?:reset|closed|refused)|timed? ?out|^terminated$/iu;

const PERMANENT_PATTERN =
  /\b(?:400|401|403|404|422)\b|invalid[_ ]api[_ ]key|unauthori[sz]ed|not[_ ]found|invalid[_ ]request/iu;

const BRAIN_RESTART_REASONS: ReadonlySet<string> = new Set([
  "interrupted",
  "restart_limit",
]);

export interface RunFailureInput {
  readonly message: string;
  readonly reason: Option.Option<string>;
}

export const usageLimitOf = (
  message: string
): Option.Option<UsageLimitPlan> => {
  const text = message.trim();

  if (text.startsWith(PLAN_QUOTA_PREFIX)) {
    return Option.some("claude");
  }

  if (GO_LIMIT_PATTERN.test(text)) {
    return Option.some("opencode-go");
  }

  return Option.none();
};

export const classifyRunFailure = (input: RunFailureInput): RunFailureInfo => {
  const message = input.message.trim();

  if (
    Option.exists(input.reason, (reason) => BRAIN_RESTART_REASONS.has(reason))
  ) {
    return {
      class: "brain_restart",
      retryable: true,
      plan: Option.none(),
    };
  }

  const plan = usageLimitOf(message);

  if (Option.isSome(plan)) {
    return {
      class: "usage_limit",
      retryable: false,
      plan,
    };
  }

  if (Option.contains(input.reason, "no_model")) {
    return {
      class: "provider_error",
      retryable: false,
      plan: Option.none(),
    };
  }

  if (message === "") {
    return {
      class: "unknown",
      retryable: false,
      plan: Option.none(),
    };
  }

  if (TRANSPORT_PATTERN.test(message)) {
    return {
      class: "transport_error",
      retryable: true,
      plan: Option.none(),
    };
  }

  return {
    class: "provider_error",
    retryable: !PERMANENT_PATTERN.test(message),
    plan: Option.none(),
  };
};

export const UNKNOWN_RUN_FAILURE: RunFailureInfo = {
  class: "unknown",
  retryable: false,
  plan: Option.none(),
};

const NOT_FAILED_REASONS: ReadonlySet<string> = new Set([
  "reset",
  "turn_limit",
]);

export interface RecordedRunFailure {
  readonly reason: Option.Option<string>;
  readonly detail: Option.Option<string>;
}

const isObject = (value: JsonValue | undefined): value is JsonObject =>
  Predicate.isObject(value) && !Array.isArray(value);

export const recordedRunFailureOf = (
  live: JsonObject | null | undefined
): Option.Option<RecordedRunFailure> => {
  const failure = live?.runFailure;

  if (live?.run !== undefined || !isObject(failure)) {
    return Option.none();
  }

  return Option.some({
    reason: Option.liftPredicate(failure.reason, Predicate.isString),
    detail: Option.liftPredicate(failure.detail, Predicate.isString),
  });
};

export const reportsFailed = (recorded: RecordedRunFailure): boolean =>
  !(
    Option.exists(recorded.reason, (found) => NOT_FAILED_REASONS.has(found)) ||
    (Option.contains(recorded.reason, "aborted") &&
      Option.isNone(recorded.detail))
  );

export const classifyRecordedRunFailure = (
  recorded: RecordedRunFailure
): Option.Option<RunFailureInfo> => {
  const { reason, detail } = recorded;

  if (!reportsFailed(recorded)) {
    return Option.none();
  }

  return Option.some(
    classifyRunFailure({
      message: Option.getOrElse(
        Option.orElse(detail, () => reason),
        () => ""
      ),
      reason,
    })
  );
};
