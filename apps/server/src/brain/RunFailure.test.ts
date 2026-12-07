import {
  fauxAssistantMessage,
  isRetryableAssistantError,
} from "@earendil-works/pi-ai";
import { assert, describe, it } from "@effect/vitest";
import { Option } from "effect";

import {
  classifyRunFailure,
  PLAN_QUOTA_PREFIX,
  usageLimitOf,
} from "./RunFailure.ts";

const classify = (message: string, reason?: string) =>
  classifyRunFailure({
    message,
    reason: Option.fromUndefinedOr(reason),
  });

const retried = (errorMessage: string) =>
  isRetryableAssistantError(
    fauxAssistantMessage("", { stopReason: "error", errorMessage })
  );

describe("run failure classes", () => {
  it("maps the bridge's plan-quota text to a usage limit that is not retried", () => {
    const failure = classify(
      `${PLAN_QUOTA_PREFIX}: the five hour window resets at 14:00.`,
      "model_error"
    );

    assert.strictEqual(failure.class, "usage_limit");
    assert.isFalse(failure.retryable);
  });

  it("does not take the prefix anywhere but the start", () => {
    const failure = classify(
      `Upstream said: ${PLAN_QUOTA_PREFIX}`,
      "model_error"
    );

    assert.strictEqual(failure.class, "provider_error");
  });

  it("tells network failures from provider answers", () => {
    assert.strictEqual(
      classify("fetch failed: ECONNRESET", "model_error").class,
      "transport_error"
    );
    assert.isTrue(classify("socket hang up", "model_error").retryable);
  });

  it("takes undici's bare `terminated` as a stream cut, but not the word inside a provider answer", () => {
    assert.strictEqual(
      classify("terminated", "model_error").class,
      "transport_error"
    );
    assert.strictEqual(
      classify("Request terminated by content policy", "model_error").class,
      "provider_error"
    );
  });

  it("marks permanent provider errors as not worth sending again", () => {
    const overloaded = classify("529 overloaded_error", "model_error");
    const unauthorized = classify("401 invalid api key", "model_error");

    assert.strictEqual(overloaded.class, "provider_error");
    assert.isTrue(overloaded.retryable);
    assert.strictEqual(unauthorized.class, "provider_error");
    assert.isFalse(unauthorized.retryable);
  });

  it("treats a run without a model as a provider error and an empty one as unknown", () => {
    assert.strictEqual(
      classify("No model configured", "no_model").class,
      "provider_error"
    );
    assert.strictEqual(classify("  ").class, "unknown");
  });

  it("maps OpenCode Go's limit errors to a usage limit with no reset", () => {
    for (const message of [
      '429 {"type":"error","error":{"type":"GoUsageLimitError","message":"Rolling usage limit reached"}}',
      "429 FreeUsageLimitError: free tier exhausted",
      "Monthly usage limit reached. Enable available balance to keep going.",
      "Usage limit reached; turn on usage from your available balance",
    ]) {
      const failure = classify(message, "model_error");

      assert.strictEqual(failure.class, "usage_limit", message);
      assert.isFalse(failure.retryable, message);
    }
  });

  it("names the plan whose limit was hit", () => {
    assert.deepStrictEqual(
      usageLimitOf(`${PLAN_QUOTA_PREFIX}: weekly`),
      Option.some("claude")
    );
    assert.deepStrictEqual(
      usageLimitOf("GoUsageLimitError"),
      Option.some("opencode-go")
    );
    assert.deepStrictEqual(
      usageLimitOf("429 rate limit, slow down"),
      Option.none()
    );

    assert.deepStrictEqual(
      classify("GoUsageLimitError", "model_error").plan,
      Option.some("opencode-go")
    );
    assert.deepStrictEqual(
      classify(`${PLAN_QUOTA_PREFIX}: weekly`, "model_error").plan,
      Option.some("claude")
    );
    assert.deepStrictEqual(
      classify("429 Too Many Requests", "model_error").plan,
      Option.none()
    );
  });

  it("tells a run a brain restart ended from a provider refusal", () => {
    for (const [message, reason] of [
      [
        "The host stopped while the model was answering, on attempt 1",
        "interrupted",
      ],
      [
        "The host stopped while the deferred answer was fetched, on attempt 4",
        "interrupted",
      ],
      [
        "The generation was interrupted 5 times in a row in its request phase",
        "restart_limit",
      ],
    ] as const) {
      const failure = classify(message, reason);

      assert.strictEqual(failure.class, "brain_restart", message);
      assert.isTrue(failure.retryable, message);
      assert.isTrue(Option.isNone(failure.plan), message);
    }

    assert.strictEqual(
      classify("The host stopped answering", "model_error").class,
      "provider_error"
    );
  });

  it("keeps a transient 429 a retryable provider error, not a usage limit", () => {
    const failure = classify("429 Too Many Requests", "model_error");

    assert.strictEqual(failure.class, "provider_error");
    assert.isTrue(failure.retryable);
  });

  it("agrees with pi-ai's retry rule on the limit texts pi-ai words itself", () => {
    for (const message of [
      '429 {"type":"error","error":{"type":"GoUsageLimitError"}}',
      "Monthly usage limit reached",
      `${PLAN_QUOTA_PREFIX}: the weekly window resets Friday.`,
    ]) {
      assert.isFalse(retried(message), message);
      assert.strictEqual(classify(message, "model_error").class, "usage_limit");
    }
  });
});
